import type { Channel, ClientEvent, Member, Message, Network, ServerEvent } from "../src/protocol.ts";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const log = $("log");
const input = $<HTMLInputElement>("text");
const BARS = "▁▂▃▄▅▆▇█";

let socket: WebSocket | null = null;
let networks: Network[] = [];
let current: { net: string; chan: string } | null = null;
let oldest: number | undefined;
let more = false;
let loading = false;
let retry = 0;
let lastDay = "";
let alarmTimer = 0;
let membersTimer = 0;

/** All text from IRC goes through textContent, never through HTML. */
function el(tag: string, cls = "", text = ""): HTMLElement {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
}

const send = (event: ClientEvent): boolean => {
  if (socket?.readyState !== WebSocket.OPEN) return false;
  socket.send(JSON.stringify(event));
  return true;
};
const find = (net: string, chan: string): [Network, Channel] | null => {
  const network = networks.find((n) => n.id === net);
  const channel = network?.channels.find((c) => c.name === chan);
  return network && channel ? [network, channel] : null;
};
const isCurrent = (net: string, chan: string) => current?.net === net && current.chan === chan;
const visible = () => !document.hidden && (document.body.dataset.view === "chat" || innerWidth >= 800);
const atEnd = () => log.scrollHeight - log.scrollTop - log.clientHeight < 40;

function hue(nick: string): number {
  let h = 0;
  for (const c of nick.toLowerCase()) h = (h * 31 + c.codePointAt(0)!) >>> 0;
  return h % 360;
}

function alarm(text: string, seconds = 0): void {
  clearTimeout(alarmTimer);
  $("alarm").textContent = text;
  $("alarm").hidden = !text;
  if (seconds) alarmTimer = window.setTimeout(checkLinks, seconds * 1000);
}

function checkLinks(): void {
  if (socket?.readyState !== WebSocket.OPEN) return alarm("NO CONTACT WITH SERVER. RECONNECTING");
  const down = networks.filter((n) => n.state !== "up");
  const since = (n: Network) => new Date(n.since).toTimeString().slice(0, 5);
  alarm(down.map((n) => `${n.name.toUpperCase()} LINK DOWN SINCE ${since(n)}`).join("  ·  "));
}

function drawStrips(): void {
  // The buttons are made again, so give the focus back.
  const focused = [...$("strips").querySelectorAll("button")].indexOf(document.activeElement as HTMLButtonElement);
  $("links").replaceChildren(
    ...networks.map((n) => {
      const link = el("span", `link ${n.state}`, n.name);
      link.title = `${n.name}: ${n.state}`;
      return link;
    }),
  );
  $("strips").replaceChildren(
    ...networks.flatMap((n) => [
      el("h2", n.state, `${n.name} ${n.state === "up" ? n.nick : n.state}`),
      ...n.channels.map((c) => {
        const strip = el("button", "strip");
        if (isCurrent(n.id, c.name)) strip.setAttribute("aria-current", "true");
        if (c.unread) strip.classList.add("unread");
        if (c.mentions) strip.classList.add("mention");
        const peak = Math.max(6, ...c.traffic);
        const traffic = el("span", "traffic", c.traffic.some((v) => v > 0) ? c.traffic.map((v) => BARS[Math.round((v / peak) * 7)]).join("") : "");
        traffic.setAttribute("aria-hidden", "true");
        const count = el("span", "count", c.mentions ? `@${c.mentions}` : c.unread ? String(Math.min(c.unread, 999)) : "");
        strip.append(el("span", "name", c.name), traffic, count);
        strip.onclick = () => open(n.id, c.name);
        return strip;
      }),
    ]),
  );
  if (focused >= 0) $("strips").querySelectorAll("button")[focused]?.focus({ preventScroll: true });
}

const wide = () => innerWidth >= 800;

function drawPeople(): void {
  const channel = current && find(current.net, current.chan)?.[1];
  const count = channel?.members ?? 0;
  const shown = count > 0 && document.body.dataset.members === "on";
  $("people").hidden = count === 0;
  $("people").textContent = `${count} ${count === 1 ? "MEMBER" : "MEMBERS"}`;
  $("people").setAttribute("aria-expanded", String(shown));
  if (shown && $("members").hidden) askMembers();
  $("members").hidden = !shown;
}

/** Many people can join or leave at once, so wait a moment. */
function askMembers(): void {
  clearTimeout(membersTimer);
  membersTimer = window.setTimeout(() => {
    if (current && document.body.dataset.members === "on") send({ t: "members", ...current });
  }, 200);
}

function drawMembers(members: Member[]): void {
  const order = (m: Member) => "~&@%+".indexOf(m.rank || " ") >>> 0;
  members.sort((a, b) => order(a) - order(b) || a.nick.localeCompare(b.nick, undefined, { sensitivity: "base" }));
  const top = $("members").scrollTop;
  $("members").replaceChildren(
    ...members.map((m) => {
      const line = el("div", "member");
      const nick = el("span", "from", m.nick);
      nick.style.setProperty("--h", String(hue(m.nick)));
      line.append(el("span", "rank", m.rank), nick);
      return line;
    }),
  );
  $("members").scrollTop = top;
}

function setMembers(on: boolean): void {
  document.body.dataset.members = on ? "on" : "off";
  drawPeople();
}

function body(text: string): Node[] {
  return text.split(/(https?:\/\/[^\s<>"]+)/).map((part, i) => {
    if (i % 2 === 0) return document.createTextNode(part);
    const link = el("a", "", part) as HTMLAnchorElement;
    link.href = part;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    return link;
  });
}

function row(m: Message): HTMLElement {
  const line = el("div", `line ${m.kind}${m.mention ? " mention" : ""}${m.own ? " own" : ""}`);
  const date = new Date(m.time);
  const time = el("time", "", date.toTimeString().slice(0, 5)) as HTMLTimeElement;
  time.dateTime = date.toISOString();
  time.title = date.toLocaleString();
  const from = el("span", "from", m.from);
  from.style.setProperty("--h", String(hue(m.from)));
  const text = el("span", "text");
  text.append(...body(m.text));
  line.append(time, from, text);
  return line;
}

function rows(msgs: Message[]): HTMLElement[] {
  return msgs.flatMap((m) => {
    const day = new Date(m.time).toDateString();
    const divider = day === lastDay ? [] : [el("div", "day", day)];
    lastDay = day;
    return [...divider, row(m)];
  });
}

function open(net: string, chan: string): void {
  const found = find(net, chan);
  if (!found) return;
  const [network, channel] = found;
  current = { net, chan };
  oldest = undefined;
  more = false;
  lastDay = "";
  localStorage.setItem("channel", JSON.stringify(current));
  document.body.dataset.view = "chat";
  $("title").textContent = chan;
  $("topic").textContent = channel.topic || "No topic";
  $("nick").textContent = `${network.nick}>`;
  input.disabled = $<HTMLButtonElement>("send").disabled = false;
  input.placeholder = `Transmit to ${chan}`;
  log.replaceChildren();
  $("latest").hidden = true;
  $("members").replaceChildren();
  if (!wide()) setMembers(false);
  drawPeople();
  askMembers();
  loading = send({ t: "history", net, chan });
  markRead();
  if (matchMedia("(pointer: fine)").matches) input.focus();
}

function markRead(): void {
  const found = current && find(current.net, current.chan);
  if (!found || !visible()) return;
  if (found[1].unread || found[1].mentions) send({ t: "read", ...current! });
  found[1].unread = found[1].mentions = 0;
  drawStrips();
}

function receive(event: ServerEvent): void {
  switch (event.t) {
    case "state": {
      networks = event.networks;
      drawStrips();
      checkLinks();
      const view = document.body.dataset.view;
      const saved = current ?? JSON.parse(localStorage.getItem("channel") ?? "null");
      if (saved) open(saved.net, saved.chan);
      if (view) document.body.dataset.view = view;
      break;
    }
    case "link": {
      const network = networks.find((n) => n.id === event.net);
      if (network) Object.assign(network, { state: event.state, since: event.since });
      drawStrips();
      checkLinks();
      break;
    }
    case "history": {
      if (!isCurrent(event.net, event.chan)) return;
      const first = oldest === undefined;
      const height = log.scrollHeight;
      const keep = lastDay;
      lastDay = "";
      if (first) log.replaceChildren(...rows(event.msgs));
      else {
        log.prepend(...rows(event.msgs));
        lastDay = keep;
      }
      log.scrollTop = first ? log.scrollHeight : log.scrollTop + log.scrollHeight - height;
      oldest = event.msgs[0]?.time ?? oldest;
      more = event.more;
      loading = false;
      break;
    }
    case "msg": {
      const channel = find(event.net, event.chan)?.[1];
      if (!channel) return;
      channel.traffic[channel.traffic.length - 1]!++;
      const shown = isCurrent(event.net, event.chan);
      if (!event.m.own && event.m.kind !== "event") {
        channel.unread++;
        if (event.m.mention) channel.mentions++;
      }
      if (shown && !loading) {
        const stay = atEnd() || event.m.own;
        log.append(...rows([event.m]));
        if (stay) log.scrollTop = log.scrollHeight;
        else $("latest").hidden = false;
      }
      if (shown && event.m.kind === "event") askMembers();
      if (shown && visible()) markRead();
      else drawStrips();
      break;
    }
    case "networks":
      networks = event.networks;
      drawStrips();
      checkLinks();
      break;
    case "channels": {
      const network = networks.find((n) => n.id === event.net);
      if (!network) return;
      Object.assign(network, { nick: event.nick, channels: event.channels });
      const shown = current?.net === event.net && event.channels.find((c) => c.name === current!.chan);
      if (shown) {
        $("topic").textContent = shown.topic || "No topic";
        $("nick").textContent = `${event.nick}>`;
      }
      drawStrips();
      if (shown) {
        drawPeople();
        askMembers();
      }
      if (shown && visible()) markRead();
      break;
    }
    case "members": {
      const channel = find(event.net, event.chan)?.[1];
      if (!channel || !isCurrent(event.net, event.chan)) return;
      channel.members = event.members.length;
      drawPeople();
      drawMembers(event.members);
      break;
    }
    case "open":
      open(event.net, event.chan);
      break;
    case "info":
      if (!isCurrent(event.net, event.chan)) return;
      log.append(...event.lines.map((text) => el("div", "info", text || " ")));
      log.scrollTop = log.scrollHeight;
      break;
    case "error":
      alarm(event.text.toUpperCase(), 6);
  }
}

function connect(): void {
  socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  socket.onopen = () => (retry = 0);
  socket.onmessage = (e) => receive(JSON.parse(e.data));
  socket.onclose = () => {
    checkLinks();
    setTimeout(connect, Math.min(15_000, 500 * 2 ** retry++));
  };
}

$("composer").onsubmit = (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text || !current) return;
  // Keep the text if it was not sent.
  if (send({ t: "send", ...current, text })) input.value = "";
  else alarm("NOT SENT. NO CONTACT WITH SERVER");
};
$("people").onclick = () => {
  setMembers(document.body.dataset.members !== "on");
  // On a phone the list covers the messages, so it never starts open.
  if (wide()) localStorage.setItem("members", document.body.dataset.members!);
};
setMembers(wide() && localStorage.getItem("members") !== "off");
$("back").onclick = () => (document.body.dataset.view = "list");
$("latest").onclick = () => (log.scrollTop = log.scrollHeight);
log.onscroll = () => {
  if (atEnd()) $("latest").hidden = true;
  if (log.scrollTop < 80 && more && !loading && current) loading = send({ t: "history", ...current, before: oldest });
};
document.addEventListener("visibilitychange", markRead);

/** Opens the next channel that matches, and starts again at the end of the list. */
function step(by: 1 | -1, ...wanted: ((c: Channel) => boolean)[]): void {
  const all = networks.flatMap((n) => n.channels.map((c) => ({ net: n.id, c })));
  const at = all.findIndex(({ net, c }) => isCurrent(net, c.name));
  const start = at < 0 && by < 0 ? 0 : at;
  const order = all.map((_, i) => all[(start + by * (i + 1) + all.length * 2) % all.length]!);
  for (const want of wanted) {
    const next = order.find(({ net, c }) => want(c) && !isCurrent(net, c.name));
    if (!next) continue;
    open(next.net, next.c.name);
    input.focus();
    $("strips").querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
    return;
  }
}

document.addEventListener("keydown", (e) => {
  if (e.isComposing || e.ctrlKey || e.metaKey) return;
  // By place on the keyboard, because Option+A types another letter on a Mac.
  const key = e.altKey ? `Alt+${e.shiftKey ? "Shift+" : ""}${e.code}` : e.key;
  const page = log.clientHeight * 0.9;
  const inList = document.activeElement === log || document.activeElement === $("members");
  const keys: Record<string, () => void> = {
    "Alt+ArrowDown": () => step(1, () => true),
    "Alt+ArrowUp": () => step(-1, () => true),
    "Alt+Shift+ArrowDown": () => step(1, (c) => c.unread > 0),
    "Alt+Shift+ArrowUp": () => step(-1, (c) => c.unread > 0),
    "Alt+KeyA": () => step(1, (c) => c.mentions > 0, (c) => c.unread > 0),
    "Alt+KeyM": () => $("people").click(),
    Escape: () => {
      log.scrollTop = log.scrollHeight;
      input.focus();
    },
  };
  // The browser already scrolls a list that has the focus.
  if (!inList) {
    keys.PageUp = () => log.scrollBy(0, -page);
    keys.PageDown = () => log.scrollBy(0, page);
  }
  if (!Object.hasOwn(keys, key)) return;
  e.preventDefault();
  keys[key]!();
});

function setSun(on: boolean): void {
  document.documentElement.classList.toggle("sun", on);
  $("sun").setAttribute("aria-pressed", String(on));
  document.querySelector('meta[name="theme-color"]')!.setAttribute("content", on ? "#ffffff" : "#000000");
  localStorage.setItem("sun", on ? "1" : "");
}
$("sun").onclick = () => setSun(!document.documentElement.classList.contains("sun"));
setSun(Boolean(localStorage.getItem("sun")));

const tick = () => {
  const now = new Date();
  $("clock").textContent = now.toTimeString().slice(0, 8);
  $("utc").textContent = `${now.toISOString().slice(11, 16)}Z`;
};
tick();
setInterval(tick, 1000);
connect();
