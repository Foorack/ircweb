// What a user types. Text that starts with "/" is never sent as a message, so a
// mistyped "/msg NickServ identify" does not show a password to a channel.
import { SYSTEM } from "./protocol.ts";

export type Input =
  | { do: "say" | "action" | "notice"; target: string; text: string }
  | { do: "join" | "part" | "query"; target: string; text: string }
  | { do: "list"; text: string }
  | { do: "raw"; line: string }
  | { do: "help"; text: string[] }
  | { do: "error"; text: string };

const HELP = [
  "/me TEXT              say what you do",
  "/msg NICK TEXT        private message",
  "/query NICK           open a private chat",
  "/notice TARGET TEXT   notice",
  "/join #CHANNEL        join, and keep it",
  "/part [#CHANNEL]      leave",
  "/list [TEXT]          find channels",
  "/topic [TEXT]         show or set the topic",
  "/whois NICK           who is this",
  "/nick NAME            change your nick",
  "/away [TEXT]          set or clear away",
  "//TEXT                send text that starts with /",
  "",
  "Alt+Up, Alt+Down      previous or next channel",
  "Alt+Shift+Up, +Down   the same, only channels with new messages",
  "Alt+A                 next mention, or else next new message",
  "PageUp, PageDown      scroll the messages",
  "Alt+M                 show or hide the members",
  "Escape                newest message, and back to typing",
];

/** A nick or a channel: one word, and not something IRC reads as more. */
const NAME = /^[^\s,:*?!@\x00-\x1f][^\s,\x00-\x1f]{0,99}$/;
export const isChannel = (name: string): boolean => /^[#&+!][^\s,\x00-\x1f]{1,99}$/.test(name);

export function parseInput(typed: string, chan: string): Input {
  if (chan === SYSTEM && !/^\/[^/]/.test(typed)) return { do: "error", text: "Nobody reads this here. Type a command, such as /list" };
  if (!typed.startsWith("/")) return { do: "say", target: chan, text: typed };
  if (typed.startsWith("//")) return { do: "say", target: chan, text: typed.slice(1) };

  const [, command = "", rest = ""] = /^\/(\S*)\s*(.*)$/s.exec(typed)!;
  const [, first = "", text = ""] = /^(\S*)\s*(.*)$/s.exec(rest)!;
  const usage = (help: string): Input => ({ do: "error", text: `Use: ${help}` });

  switch (command.toLowerCase()) {
    case "help":
      return { do: "help", text: HELP };
    case "me":
      if (chan === SYSTEM) return usage("/me in a channel");
      return rest ? { do: "action", target: chan, text: rest } : usage("/me TEXT");
    case "msg":
      return NAME.test(first) && text ? { do: "say", target: first, text } : usage("/msg NICK TEXT");
    case "notice":
      return NAME.test(first) && text ? { do: "notice", target: first, text } : usage("/notice TARGET TEXT");
    case "query":
      return NAME.test(first) && !isChannel(first) ? { do: "query", target: first, text } : usage("/query NICK");
    case "join":
      return isChannel(first) && !text ? { do: "join", target: first, text } : usage("/join #CHANNEL");
    case "part": {
      const target = isChannel(first) ? first : chan;
      if (target === SYSTEM) return usage("/part #CHANNEL");
      return { do: "part", target, text: target === first ? text : rest };
    }
    case "list":
      return { do: "list", text: rest.slice(0, 100) };
    case "topic":
      if (!isChannel(chan)) return usage("/topic in a channel");
      return { do: "raw", line: rest ? `TOPIC ${chan} :${rest}` : `TOPIC ${chan}` };
    case "whois":
      return NAME.test(first) && !text ? { do: "raw", line: `WHOIS ${first} ${first}` } : usage("/whois NICK");
    case "nick":
      return NAME.test(first) && !text ? { do: "raw", line: `NICK ${first}` } : usage("/nick NAME");
    case "away":
      return { do: "raw", line: rest ? `AWAY :${rest}` : "AWAY" };
    default:
      return { do: "error", text: `Unknown command /${command}. Nothing was sent. Try /help` };
  }
}
