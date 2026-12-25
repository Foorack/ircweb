// Made-up networks and people, to try the page without IRC.
import type { Backend } from "./backend.ts";
import { parseInput } from "./commands.ts";
import { find } from "./find.ts";
import { type Channel, type ClientEvent, type Listed, type Message, type Network, SYSTEM, type ServerEvent } from "./protocol.ts";

const NICK = "you";
const PEOPLE = ["kestrel", "ada_l", "mothwing", "Bitrot", "sparks", "n0va", "tove", "gridlock", "piet", "wren"];
const LINES = [
  "power is back in field C, please check your switches",
  "anyone near the workshop with a spare fibre patch?",
  "uplink looks clean now, 0 errors in the last 10 minutes",
  "coffee is ready behind the info desk",
  "the forecast says wind after 18:00, tie down your antennas",
  `${NICK}: can you look at the access point by the bar?`,
  "draft of the map: https://example.org/map",
  "that was me, sorry, wrong breaker",
  "who has the keys for the red container?",
  "radio check on channel 4",
  "copy that, on my way",
  "talk in tent 2 is moved to 15:30",
  "found a blue bottle, it is at the info desk",
  "+1",
  "the display is fixed, it was the ribbon cable",
];
const TOPICS: Record<string, Record<string, string>> = {
  campnet: {
    "#lobby": "Welcome | Be excellent to each other | https://example.org",
    "#noc": "Network operations | Uplink: green | Report outages here",
    "#power": "Generators and distribution. Ask before you plug in a kettle",
    "#volunteers": "Shifts open for tonight: info desk, bar, parking",
    "#radio": "DECT, LoRa, amateur radio",
    "#lost-found": "Lost it? Found it? Write it here",
  },
  hackint: { "#hackspace": "Open tonight from 19:00", "#electronics": "No magic smoke", "#synth": "Bleeps and bloops" },
  libera: { "#bun": "Fast things", "#self-hosting": "It was DNS" },
};

const WELCOME = ["Connected", "Welcome to the demo", "The networks and people here are made up", "Type /list to find channels"];
const THINGS = ["antennas", "bikes", "cheese", "drones", "fonts", "gardens", "keyboards", "lasers", "maps", "modems", "printers", "robots", "tea", "trains"];
const OTHERS: Listed[] = THINGS.flatMap((thing, i) => [
  { name: `#${thing}`, topic: `All about ${thing}`, members: 240 - i * 13 },
  { name: `#${thing}-help`, topic: `Questions about ${thing}. Be patient`, members: 60 - i * 3 },
]);

const pick = <T>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)]!;

export class DemoBackend implements Backend {
  #listeners: ((event: ServerEvent) => void)[] = [];
  #logs = new Map<string, Message[]>();
  #networks: Network[];
  #next = 0;

  constructor() {
    const now = Date.now();
    this.#networks = Object.entries(TOPICS).map(([id, topics], n) => ({
      id,
      name: id,
      nick: NICK,
      state: n === 2 ? "down" : "up",
      since: now - (n === 2 ? 4 : 5000) * 60_000,
      channels: Object.entries(topics).map(([name, topic], c) => {
        const busy = Math.max(0.15, 1 - c * 0.17) * (n ? 0.5 : 1);
        const count = Math.round(90 * busy);
        const log = Array.from({ length: count }, (_, i) => this.#message(now - (count - i) * (30_000 / busy), i % 17 === 4));
        this.#logs.set(`${id} ${name}`, log);
        return {
          name,
          topic,
          members: PEOPLE.length + 1,
          unread: c === 0 ? 0 : Math.round(12 * busy * Math.random()),
          mentions: id === "campnet" && c === 1 ? 2 : 0,
          traffic: Array.from({ length: 15 }, () => Math.round(busy * 8 * Math.random())),
        } satisfies Channel;
      }),
    }));
    for (const n of this.#networks) {
      n.channels.unshift({ name: SYSTEM, topic: "", members: 0, unread: 0, mentions: 0, traffic: new Array(15).fill(0) });
      this.#logs.set(`${n.id} ${SYSTEM}`, WELCOME.map((text) => ({ id: String(this.#next++), time: n.since, from: n.name, text, kind: "system" })));
    }
    setInterval(() => this.#chatter(), 2500);
  }

  networks(): Network[] {
    return this.#networks;
  }

  onEvent(listener: (event: ServerEvent) => void): void {
    this.#listeners.push(listener);
  }

  handle(event: ClientEvent, reply: (event: ServerEvent) => void): void {
    const { net, chan } = event;
    const network = this.#networks.find((n) => n.id === net);
    const channel = network?.channels.find((c) => c.name === chan);
    const log = this.#logs.get(`${net} ${chan}`);
    if (!network || !channel || !log) return reply({ t: "error", text: "No such channel" });

    if (event.t === "list") {
      if (network.state !== "up") return reply({ t: "list", net, text: event.text, found: [], matches: 0, error: `${network.name} is not connected` });
      const own = network.channels.filter((c) => c.name !== SYSTEM);
      reply(find(net, event.text, [...own, ...OTHERS]));
    } else if (event.t === "read") {
      channel.unread = channel.mentions = 0;
    } else if (event.t === "members") {
      if (chan === SYSTEM) return;
      const members = [NICK, ...PEOPLE].map((nick, i) => ({ nick, rank: i === 2 ? "@" : i === 5 ? "+" : "" }));
      reply({ t: "members", net, chan, members });
    } else if (event.t === "history") {
      const older = log.filter((m) => m.time < (event.before ?? Infinity));
      reply({ t: "history", net, chan, msgs: older.slice(-50), more: older.length > 50 });
    } else if (network.state !== "up") {
      reply({ t: "error", text: `${network.name} is not connected. The message was not sent.` });
    } else {
      const input = parseInput(event.text, chan);
      if (input.do === "error") return reply({ t: "error", text: input.text });
      if (input.do === "help") return reply({ t: "info", net, chan, lines: input.text });
      if (input.do === "list") return reply({ t: "find", net, text: input.text });
      if ((input.do !== "say" && input.do !== "action") || input.target !== chan) return reply({ t: "error", text: "This does not work in the demo" });
      const kind = input.do === "action" ? "action" : "msg";
      this.#add(network, channel, { ...this.#message(Date.now(), false), from: network.nick, text: input.text, kind, own: true, mention: false });
    }
  }

  #message(time: number, event: boolean): Message {
    const id = String(this.#next++);
    const from = pick(PEOPLE);
    if (event) return { id, time, from, text: pick(["joined", "left (Quit: bye)", "left (Ping timeout)"]), kind: "event" };
    if (Math.random() < 0.05) return { id, time, from, text: "waves from the roof", kind: "action" };
    const text = pick(LINES);
    return { id, time, from, text, kind: "msg", mention: text.startsWith(`${NICK}:`) };
  }

  #add(network: Network, channel: Channel, m: Message): void {
    this.#logs.get(`${network.id} ${channel.name}`)!.push(m);
    if (!m.own && m.kind !== "event") {
      channel.unread++;
      if (m.mention) channel.mentions++;
    }
    channel.traffic[channel.traffic.length - 1]!++;
    for (const listener of this.#listeners) listener({ t: "msg", net: network.id, chan: channel.name, m });
  }

  #chatter(): void {
    const network = pick(this.#networks.filter((n) => n.state === "up"));
    const channels = network.channels.filter((c) => c.name !== SYSTEM);
    const channel = channels[Math.floor(Math.random() ** 2 * channels.length)]!;
    this.#add(network, channel, this.#message(Date.now(), Math.random() < 0.08));
  }
}
