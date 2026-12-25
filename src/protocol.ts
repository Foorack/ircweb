// The messages between the page and the server, as JSON over one WebSocket.

export type LinkState = "up" | "connecting" | "down";
export type Kind = "msg" | "action" | "notice" | "event" | "system";

/** The channel with messages from the server itself. No real channel has this name. */
export const SYSTEM = "*";

export interface Message {
  id: string;
  /** Milliseconds since 1970 */
  time: number;
  from: string;
  text: string;
  kind: Kind;
  /** Someone said our nick */
  mention?: boolean;
  /** We sent it */
  own?: boolean;
}

export interface Channel {
  name: string;
  topic: string;
  members: number;
  unread: number;
  mentions: number;
  /** Messages per 2 minutes over the last half hour, the oldest first */
  traffic: number[];
}

export interface Member {
  nick: string;
  /** The highest rank: "@" for an operator, "+" for voice, or empty */
  rank: string;
}

/** A channel on the network, also when we are not in it */
export interface Listed {
  name: string;
  topic: string;
  members: number;
}

export interface Network {
  id: string;
  name: string;
  nick: string;
  state: LinkState;
  /** When the state last changed */
  since: number;
  channels: Channel[];
}

export type ServerEvent =
  | { t: "state"; user: string; networks: Network[] }
  | { t: "link"; net: string; state: LinkState; since: number }
  | { t: "msg"; net: string; chan: string; m: Message }
  | { t: "history"; net: string; chan: string; msgs: Message[]; more: boolean }
  /** Who is in the channel, only for the page that asked */
  | { t: "members"; net: string; chan: string; members: Member[] }
  /** Networks were added or removed */
  | { t: "networks"; networks: Network[] }
  | { t: "channels"; net: string; nick: string; channels: Channel[] }
  /** Show this channel, after /join or /msg */
  | { t: "open"; net: string; chan: string }
  /** The answer to a command, only for the page that asked */
  | { t: "info"; net: string; chan: string; lines: string[] }
  /** Open the page to find channels, after /list */
  | { t: "find"; net: string; text: string }
  /** Channels that match the text. `matches` also counts those that are not in `found` */
  | { t: "list"; net: string; text: string; found: Listed[]; matches: number; error?: string }
  | { t: "error"; text: string };

export type ClientEvent =
  | { t: "history"; net: string; chan: string; before?: number }
  | { t: "send"; net: string; chan: string; text: string }
  | { t: "members"; net: string; chan: string }
  | { t: "read"; net: string; chan: string }
  | { t: "list"; net: string; chan: string; text: string };

const str = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max;

/** Checks what a page sent. Returns null for anything that is not a valid event. */
export function parseClientEvent(raw: string): ClientEvent | null {
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null || !str(v.net, 64) || !str(v.chan, 200)) return null;
  const { net, chan } = v;
  switch (v.t) {
    case "read":
    case "members":
      return { t: v.t, net, chan };
    case "history":
      if (v.before !== undefined && !Number.isFinite(v.before)) return null;
      return { t: "history", net, chan, before: v.before as number | undefined };
    case "list":
      if (typeof v.text !== "string" || v.text.length > 100) return null;
      return { t: "list", net, chan, text: v.text };
    case "send": {
      // A line break would start a new IRC command.
      if (!str(v.text, 400) || /[\r\n\0]/.test(v.text) || !v.text.trim()) return null;
      return { t: "send", net, chan, text: v.text };
    }
    default:
      return null;
  }
}
