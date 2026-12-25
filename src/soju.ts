// Gets everything from soju, which stays connected to the IRC networks. There is
// one connection to manage the networks, and one for each network.
import type { Backend } from "./backend.ts";
import { ChannelFile, type NetworkConfig } from "./channels.ts";
import { isChannel, parseInput } from "./commands.ts";
import { find } from "./find.ts";
import { Connection, type Line, type Server, formatTags, parseTags, plain, split } from "./irc.ts";
import { type Channel, type ClientEvent, type LinkState, type Listed, type Message, type Network, SYSTEM, type ServerEvent } from "./protocol.ts";

const KEEP = 400;
const PAGE = 50;
const SLOT = 120_000;
const SLOTS = 15;
/** How long a list of all channels is used, and how long to wait for one */
const LIST_AGE = 600_000;
const LIST_WAIT = 30_000;
const NEEDS = "sasl server-time batch echo-message soju.im/bouncer-networks";
const WANTS = ["message-tags", "draft/chathistory", "draft/read-marker", "soju.im/bouncer-networks-notify"];

export interface SojuOptions extends Server {
  user: string;
  password: string;
}
type Reply = (event: ServerEvent) => void;

/** Logs in to soju. Without `netid`, the connection manages the networks. */
function login(o: SojuOptions, netid: string | null, ready: (nick: string) => void, line: (l: Line) => void, lost: () => void): Connection {
  const c: Connection = new Connection(o, {
    open: () => {
      c.send("CAP LS 302");
      c.send("NICK ircweb");
      c.send("USER ircweb 0 * ircweb");
    },
    close: lost,
    line: (l) => {
      if (l.command === "PING") c.send(`PONG :${l.params[0] ?? ""}`);
      // "*" means that more lines follow.
      else if (l.command === "CAP" && l.params[1] === "LS" && l.params[2] !== "*") {
        c.send(`CAP REQ :${NEEDS}`);
        for (const cap of WANTS) c.send(`CAP REQ :${cap}`);
      } else if (l.command === "CAP" && l.params[1] === "ACK" && l.params[2]?.includes("sasl")) c.send("AUTHENTICATE PLAIN");
      else if (l.command === "CAP" && l.params[1] === "NAK" && l.params[2]?.includes("sasl")) console.error("This soju is too old");
      else if (l.command === "AUTHENTICATE") c.send(`AUTHENTICATE ${btoa(`\0${o.user}\0${o.password}`)}`);
      else if (l.command === "903") {
        if (netid) c.send(`BOUNCER BIND ${netid}`);
        c.send("CAP END");
      } else if (l.command === "904") console.error("soju refused the user or password");
      else if (l.command === "001") {
        c.ready();
        ready(l.params[0]!);
      } else line(l);
    },
  });
  return c;
}

class Room {
  topic = "";
  /** Nick to rank, such as "@" */
  members = new Map<string, string>();
  recent: Message[] = [];
  read = 0;
  full = false;
  constructor(public name: string) {}

  view(): Channel {
    const said = this.recent.filter((m) => m.kind !== "system");
    const unread = said.filter((m) => m.time > this.read && !m.own && m.kind !== "event");
    const start = Date.now() - SLOT * SLOTS;
    const traffic = new Array<number>(SLOTS).fill(0);
    for (const m of said) if (m.time > start) traffic[Math.min(SLOTS - 1, Math.floor((m.time - start) / SLOT))]!++;
    return {
      name: this.name,
      topic: this.topic,
      members: this.members.size,
      unread: unread.length,
      mentions: unread.filter((m) => m.mention).length,
      traffic,
    };
  }
}

class Link {
  nick = "";
  state: LinkState = "connecting";
  since = Date.now();
  #c: Connection;
  #rooms = new Map<string, Room>([[SYSTEM, new Room(SYSTEM)]]);
  /** All channels on the network, and who waits for them */
  #all: { time: number; channels: Listed[] } | null = null;
  #reading: Listed[] = [];
  #waiting: ((error?: string) => void)[] = [];
  #listTimer: Timer | undefined;
  #startTimer: Timer | undefined;
  #ready = false;
  #batches = new Map<string, { target: string; msgs: Message[] }>();
  #history = new Map<string, ((msgs: Message[]) => void)[]>();
  /** Channels that the user joins or leaves now. Only these change the file. */
  #joining = new Set<string>();
  #parting = new Set<string>();
  /** The page that asked something, to get the answer */
  #asked: { reply: Reply; chan: string; until: number } | null = null;

  constructor(
    readonly id: string,
    private config: () => NetworkConfig | undefined,
    o: SojuOptions,
    private emit: (e: ServerEvent) => void,
    private keep: (channel: string, keep: boolean) => void,
  ) {
    this.#c = login(o, id, (nick) => (this.nick = nick), (l) => this.#line(l), () => {
      this.#ready = false;
      this.#batches.clear();
      for (const waiting of this.#history.values()) for (const done of waiting) done([]);
      this.#history.clear();
      this.#listed("The connection was lost");
    });
  }

  get name(): string {
    return this.config()?.name ?? this.id;
  }

  view(): Network {
    const order = (r: Room) => (r.name === SYSTEM ? 0 : isChannel(r.name) ? 1 : 2);
    const rooms = [...this.#rooms.values()].sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name));
    return { id: this.id, name: this.name, nick: this.nick, state: this.state, since: this.since, channels: rooms.map((r) => r.view()) };
  }

  close(): void {
    this.#c.close();
  }

  setState(state: LinkState, error = ""): void {
    if (state === this.state) return;
    this.state = state;
    this.since = Date.now();
    this.emit({ t: "link", net: this.id, state, since: this.since });
    if (state === "up") {
      this.#system("Connected");
      this.#start();
    } else if (state === "down") {
      this.#system(`Not connected${error ? `: ${plain(error)}` : ""}`);
      this.#listed("The connection was lost");
    }
  }

  /** When both soju and the network are ready. soju ignores what comes too early. */
  #start(): void {
    clearTimeout(this.#startTimer);
    this.#startTimer = setTimeout(() => {
      if (!this.#ready || this.state !== "up") return;
      this.sync();
      this.#c.send("MOTD");
    }, 1000);
  }

  #system(text: string, from = this.name, tags: Line["tags"] = {}): void {
    this.#add(SYSTEM, { id: Bun.randomUUIDv7(), time: Date.parse(tags.time ?? "") || Date.now(), from, text, kind: "system" });
  }

  /** Reading all channels is slow for the server, so the list is kept for a while. */
  #list(text: string, reply: Reply): void {
    const answer = (error?: string) => {
      if (error) reply({ t: "list", net: this.id, text, found: [], matches: 0, error });
      else reply(find(this.id, text, this.#all?.channels ?? []));
    };
    if (this.#all && Date.now() - this.#all.time < LIST_AGE) return answer();
    if (!this.#ready || this.state !== "up") return answer(`${this.name} is not connected`);
    this.#waiting.push(answer);
    if (this.#waiting.length > 1) return;
    this.#reading = [];
    this.#c.send("LIST");
    this.#listWait();
  }

  #listWait(): void {
    clearTimeout(this.#listTimer);
    this.#listTimer = setTimeout(() => this.#listed("The server did not send the list"), LIST_WAIT);
  }

  #listed(error?: string): void {
    clearTimeout(this.#listTimer);
    if (!this.#waiting.length) return;
    if (!error) this.#all = { time: Date.now(), channels: this.#reading };
    this.#reading = [];
    for (const done of this.#waiting.splice(0)) done(error);
  }

  /** Joins and leaves channels, so that they match the file. */
  sync(): void {
    const config = this.config();
    // soju ignores a JOIN while the network is not connected.
    if (!config || !this.#ready || this.state !== "up") return;
    const wanted = new Set(config.channels.map((c) => c.toLowerCase()));
    for (const c of config.channels) if (!this.#rooms.has(c.toLowerCase())) this.#c.send(`JOIN ${c}`);
    for (const [key, room] of this.#rooms) if (isChannel(room.name) && !wanted.has(key)) this.#c.send(`PART ${room.name}`);
  }

  handle(event: ClientEvent, reply: Reply): void {
    if (event.t === "list") return this.#list(event.text, reply);
    const room = this.#rooms.get(event.chan.toLowerCase());
    if (!room) return reply({ t: "error", text: "You are not in this channel" });
    if (event.t === "members") {
      const members = [...room.members].map(([nick, rank]) => ({ nick, rank }));
      reply({ t: "members", net: this.id, chan: event.chan, members });
    } else if (event.t === "read") {
      const last = room.recent.at(-1)?.time ?? 0;
      if (last <= room.read || room.name === SYSTEM) return;
      room.read = last;
      if (this.#ready) this.#c.send(`MARKREAD ${room.name} timestamp=${new Date(last).toISOString()}`);
      this.changed();
    } else if (event.t === "history") {
      const answer = (msgs: Message[], more: boolean) => reply({ t: "history", net: this.id, chan: event.chan, msgs, more });
      if (room.name === SYSTEM) return answer(event.before === undefined ? room.recent : [], false);
      if (event.before === undefined) return answer(room.recent.slice(-PAGE), room.recent.length > PAGE || room.full);
      if (!this.#ready) return answer([], false);
      const before = new Date(event.before).toISOString();
      this.#fetch(room.name, `BEFORE ${room.name} timestamp=${before} ${PAGE}`, (msgs) => answer(msgs, msgs.length === PAGE));
    } else this.#type(event, reply);
  }

  changed(): void {
    this.emit({ t: "channels", net: this.id, nick: this.nick, channels: this.view().channels });
  }

  #type(event: { chan: string; text: string }, reply: Reply): void {
    const input = parseInput(event.text, event.chan);
    if (input.do === "error") return reply({ t: "error", text: input.text });
    if (input.do === "help") return reply({ t: "info", net: this.id, chan: event.chan, lines: input.text });
    if (input.do === "list") return reply({ t: "find", net: this.id, text: input.text });
    if (input.do === "query") {
      this.#room(input.target);
      this.changed();
      reply({ t: "open", net: this.id, chan: input.target });
      if (!input.text) return;
    }
    if (input.do === "part" && !isChannel(input.target)) {
      this.#rooms.delete(input.target.toLowerCase());
      return this.changed();
    }
    if (!this.#ready || this.state !== "up") return reply({ t: "error", text: `${this.name} is not connected. Nothing was sent` });
    this.#asked = { reply, chan: event.chan, until: Date.now() + 10_000 };
    if (input.do === "raw") return this.#c.send(input.line);
    if (input.do === "join") {
      this.#joining.add(input.target.toLowerCase());
      return this.#c.send(`JOIN ${input.target}`);
    }
    if (input.do === "part") this.#parting.add(input.target.toLowerCase());
    if (input.do === "part") return this.#c.send(`PART ${input.target}${input.text ? ` :${input.text}` : ""}`);
    for (const text of split(input.text)) {
      if (input.do === "action") this.#c.send(`PRIVMSG ${input.target} :\x01ACTION ${text}\x01`);
      else this.#c.send(`${input.do === "notice" ? "NOTICE" : "PRIVMSG"} ${input.target} :${text}`);
    }
  }

  #room(name: string): Room {
    const key = name.toLowerCase();
    let room = this.#rooms.get(key);
    if (!room) {
      room = new Room(name);
      this.#rooms.set(key, room);
    }
    return room;
  }

  #fetch(target: string, command: string, done: (msgs: Message[]) => void): void {
    const key = target.toLowerCase();
    this.#history.set(key, [...(this.#history.get(key) ?? []), done]);
    this.#c.send(`CHATHISTORY ${command}`);
  }

  #fetched(target: string, msgs: Message[]): void {
    this.#history.get(target.toLowerCase())?.shift()?.(msgs);
  }

  #answer(event: (a: { reply: Reply; chan: string }) => void): void {
    if (this.#asked && this.#asked.until > Date.now()) event(this.#asked);
  }

  #message(l: Line): Message {
    let text = l.params[1] ?? "";
    let kind: Message["kind"] = l.command === "NOTICE" ? "notice" : "msg";
    if (text.startsWith("\x01ACTION ")) {
      kind = "action";
      text = text.slice(8);
    }
    const own = l.from.toLowerCase() === this.nick.toLowerCase();
    text = plain(text);
    // Do not show a password again after it is sent to a service.
    if (own && /^(nick|chan)serv$/i.test(l.params[0] ?? "")) text = text.replace(/^((?:\S*identify|register|set password|ghost|recover|release)\b).*/i, "$1 ********");
    const nick = this.nick.replace(/[^\w]/g, "\\$&");
    const mention = !own && new RegExp(`(^|[^\\w])${nick}($|[^\\w])`, "i").test(text);
    const time = Date.parse(l.tags.time ?? "") || Date.now();
    return { id: l.tags.msgid ?? Bun.randomUUIDv7(), time, from: l.from, text, kind, own, mention };
  }

  #add(name: string, m: Message): void {
    const room = this.#room(name);
    room.recent.push(m);
    if (room.recent.length > KEEP) {
      room.recent.shift();
      room.full = true;
    }
    this.emit({ t: "msg", net: this.id, chan: room.name, m });
  }

  #event(names: string[], from: string, text: string, tags: Line["tags"]): void {
    const time = Date.parse(tags.time ?? "") || Date.now();
    for (const name of names) if (this.#rooms.has(name.toLowerCase())) this.#add(name, { id: Bun.randomUUIDv7(), time, from, text, kind: "event" });
  }

  #with(nick: string): string[] {
    return [...this.#rooms.values()].filter((r) => r.members.has(nick)).map((r) => r.name);
  }

  #line(l: Line): void {
    const [a = "", b = "", c = ""] = l.params;
    const self = l.from.toLowerCase() === this.nick.toLowerCase();
    const batch = this.#batches.get(l.tags.batch ?? "");
    if (batch && (l.command === "PRIVMSG" || l.command === "NOTICE")) return void batch.msgs.push(this.#message(l));
    const said = plain(b);

    switch (l.command) {
      case "BATCH":
        if (a.startsWith("+") && b === "chathistory") this.#batches.set(a.slice(1), { target: c, msgs: [] });
        else if (a.startsWith("-")) {
          const done = this.#batches.get(a.slice(1));
          this.#batches.delete(a.slice(1));
          if (done) this.#fetched(done.target, done.msgs);
        }
        break;
      case "376":
      case "422":
        // Later, this is the end of the answer to MOTD.
        if (this.#ready) break;
        this.#ready = true;
        // soju sends the channels it is in right after this.
        this.#start();
        break;
      case "PRIVMSG":
      case "NOTICE": {
        // CTCP requests, such as VERSION, are not for people.
        if (b.startsWith("\x01") && !b.startsWith("\x01ACTION ")) break;
        // Servers have a dot in their name, and nicks do not.
        if (!l.from || l.from.includes(".")) {
          if (said) this.#system(said, l.from || this.name, l.tags);
          break;
        }
        const target = isChannel(a) ? a : self ? a : l.from;
        const fresh = !this.#rooms.has(target.toLowerCase());
        this.#add(target, this.#message(l));
        if (fresh) this.changed();
        if (fresh && self) this.#answer((q) => q.reply({ t: "open", net: this.id, chan: target }));
        break;
      }
      case "JOIN": {
        const room = self ? this.#room(a) : this.#rooms.get(a.toLowerCase());
        if (!room) break;
        room.members.set(l.from, "");
        if (!self) return this.#event([a], l.from, "joined", l.tags);
        room.members.clear();
        this.#fetch(a, `LATEST ${a} * 100`, (msgs) => {
          const last = msgs.at(-1)?.time ?? 0;
          room.recent = [...msgs, ...room.recent.filter((m) => m.time > last)];
          room.full = msgs.length === 100;
          this.changed();
        });
        this.#c.send(`NAMES ${a}`);
        this.changed();
        if (this.#joining.delete(a.toLowerCase())) {
          this.keep(a, true);
          this.#answer((q) => q.reply({ t: "open", net: this.id, chan: a }));
        }
        break;
      }
      case "PART":
      case "KICK": {
        const who = l.command === "KICK" ? b : l.from;
        this.#rooms.get(a.toLowerCase())?.members.delete(who);
        if (who.toLowerCase() !== this.nick.toLowerCase()) {
          this.#event([a], who, l.command === "KICK" ? `was kicked by ${l.from} (${plain(c)})` : `left${said ? ` (${said})` : ""}`, l.tags);
          break;
        }
        // After a kick, the channel stays in the file and on the page.
        if (l.command === "KICK") this.#event([a], this.nick, `was kicked by ${l.from} (${plain(c)}). Type /join ${a} to go back`, l.tags);
        else {
          this.#rooms.delete(a.toLowerCase());
          if (this.#parting.delete(a.toLowerCase())) this.keep(a, false);
        }
        this.changed();
        break;
      }
      case "QUIT": {
        const rooms = this.#with(l.from);
        for (const r of rooms) this.#room(r).members.delete(l.from);
        this.#event(rooms, l.from, `quit${a ? ` (${plain(a)})` : ""}`, l.tags);
        break;
      }
      case "NICK": {
        const rooms = this.#with(l.from);
        for (const r of rooms) {
          const { members } = this.#room(r);
          const rank = members.get(l.from) ?? "";
          members.delete(l.from);
          members.set(a, rank);
        }
        if (self) this.nick = a;
        this.#event(rooms, l.from, `is now ${a}`, l.tags);
        if (self) this.changed();
        break;
      }
      case "TOPIC":
      case "332": {
        const [name, topic] = l.command === "TOPIC" ? [a, b] : [b, c];
        const room = this.#rooms.get(name.toLowerCase());
        if (!room) break;
        room.topic = plain(topic);
        if (l.command === "TOPIC") this.#event([name], l.from, `set the topic: ${room.topic}`, l.tags);
        this.changed();
        break;
      }
      case "353": {
        const room = this.#rooms.get(c.toLowerCase());
        for (const n of (l.params[3] ?? "").split(" ")) if (n) room?.members.set(n.replace(/^[~&@%+]+/, "").split("!")[0]!, /^[~&@%+]/.exec(n)?.[0] ?? "");
        break;
      }
      case "MODE":
        // Someone can have a new rank.
        if (this.#rooms.has(a.toLowerCase())) this.#c.send(`NAMES ${a}`);
        break;
      case "366":
        this.changed();
        break;
      case "372":
        this.#system(said.replace(/^- ?/, ""), l.from, l.tags);
        break;
      case "322":
        if (isChannel(b)) this.#reading.push({ name: b, members: Number(c) || 0, topic: plain(l.params[3] ?? "").slice(0, 300) });
        if (this.#waiting.length) this.#listWait();
        break;
      case "323":
        this.#listed();
        break;
      case "263":
        // The server is busy.
        if (b === "LIST") this.#listed(plain(c));
        else this.#answer((q) => q.reply({ t: "error", text: plain(c) }));
        break;
      case "MARKREAD": {
        const room = this.#rooms.get(a.toLowerCase());
        const read = Date.parse(b.replace("timestamp=", ""));
        if (!room || !(read > room.read)) break;
        room.read = read;
        this.changed();
        break;
      }
      case "FAIL":
        if (a === "CHATHISTORY") this.#fetched(l.params.find((p) => this.#history.has(p.toLowerCase())) ?? "", []);
        break;
      default: {
        // Numbers: the answer to /whois and /away, or an error.
        const code = Number(l.command);
        const text = plain(l.params.slice(1).join(" "));
        if ([301, 305, 306, 311, 312, 313, 317, 319, 330, 338, 671].includes(code)) {
          this.#answer((q) => q.reply({ t: "info", net: this.id, chan: q.chan, lines: [text] }));
        } else if (code >= 400 && code < 600) {
          this.#system(text, l.from, l.tags);
          this.#answer((q) => q.reply({ t: "error", text }));
        }
      }
    }
  }
}

export class SojuBackend implements Backend {
  #listeners: ((event: ServerEvent) => void)[] = [];
  #links = new Map<string, Link>();
  /** What soju says about each network */
  #known = new Map<string, Record<string, string>>();
  #control: Connection;
  #listed = false;
  /** Names of networks that soju is adding now */
  #adding = new Set<string>();

  private constructor(
    private options: SojuOptions,
    private file: ChannelFile,
  ) {
    this.#control = login(options, null, () => this.#control.send("BOUNCER LISTNETWORKS"), (l) => this.#line(l), () => {
      this.#listed = false;
      this.#adding.clear();
      this.#known.clear();
      for (const link of this.#links.values()) link.setState("down");
    });
    setInterval(() => {
      for (const link of this.#links.values()) link.changed();
    }, SLOT);
  }

  static async start(options: SojuOptions, path: string): Promise<SojuBackend> {
    let backend: SojuBackend | undefined;
    const file = await ChannelFile.open(path, () => backend?.sync());
    backend = new SojuBackend(options, file);
    return backend;
  }

  networks(): Network[] {
    const order = this.file.networks.map((n) => n.name);
    return [...this.#links.values()].sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name)).map((l) => l.view());
  }

  handle(event: ClientEvent, reply: Reply): void {
    const link = this.#links.get(event.net);
    if (link) link.handle(event, reply);
    else reply({ t: "error", text: "No such network" });
  }

  onEvent(listener: (event: ServerEvent) => void): void {
    this.#listeners.push(listener);
  }

  #emit = (event: ServerEvent): void => {
    for (const listener of this.#listeners) listener(event);
  };

  /** Makes soju match the file. Networks that are only in soju are left alone. */
  sync(): void {
    if (!this.#listed) return;
    const before = this.#links.size;
    let removed = false;
    for (const n of this.file.networks) {
      const attrs: Record<string, string> = { name: n.name, host: n.host, port: String(n.port), tls: n.tls ? "1" : "0", nickname: n.nick };
      if (n.username) attrs.username = n.username;
      if (n.realname) attrs.realname = n.realname;
      const [id, known] = [...this.#known].find(([, k]) => k.name === n.name) ?? [];
      if (!id || !known) {
        if (!this.#adding.has(n.name)) this.#control.send(`BOUNCER ADDNETWORK ${formatTags(attrs)}`);
        this.#adding.add(n.name);
        continue;
      }
      // The nick can change with /nick, so it is not compared.
      if (known.host !== attrs.host || (known.port ?? attrs.port) !== attrs.port || (known.tls ?? "1") !== attrs.tls) {
        this.#control.send(`BOUNCER CHANGENETWORK ${id} ${formatTags(attrs)}`);
      }
      if (!this.#links.has(id)) {
        const config = () => this.file.networks.find((x) => x.name === n.name);
        const keep = (channel: string, keep: boolean) =>
          void this.file.change(n.name, channel, keep).catch((e) => this.#emit({ t: "error", text: `The channel file was not saved: ${e.message}` }));
        this.#links.set(id, new Link(id, config, this.options, this.#emit, keep));
      }
      this.#state(id);
    }
    for (const [id, link] of this.#links) {
      const name = this.#known.get(id)?.name;
      if (this.file.networks.some((n) => n.name === name)) link.sync();
      else {
        link.close();
        this.#links.delete(id);
        removed = true;
      }
    }
    if (removed || this.#links.size !== before) this.#emit({ t: "networks", networks: this.networks() });
  }

  #state(id: string): void {
    const { state, error } = this.#known.get(id) ?? {};
    this.#links.get(id)?.setState(state === "connected" ? "up" : state === "disconnected" ? "down" : "connecting", error);
  }

  #line(l: Line): void {
    if (l.command === "FAIL" && l.params[0] === "BOUNCER") {
      this.#adding.clear();
      console.error(`soju: ${l.params.join(" ")}`);
      this.#emit({ t: "error", text: `soju: ${l.params.at(-1)}` });
    }
    if (l.command === "BATCH" && l.params[0]?.startsWith("-") && !this.#listed) {
      this.#listed = true;
      this.sync();
    }
    if (l.command !== "BOUNCER" || l.params[0] !== "NETWORK") return;
    const id = l.params[1]!;
    if (l.params[2] === "*") this.#known.delete(id);
    else {
      const fresh = !this.#known.has(id);
      this.#known.set(id, { ...this.#known.get(id), ...parseTags(l.params[2] ?? "") });
      this.#adding.delete(this.#known.get(id)!.name ?? "");
      if (!fresh) return this.#state(id);
    }
    this.sync();
  }
}
