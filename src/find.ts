import type { Listed, ServerEvent } from "./protocol.ts";

const MOST = 100;

/** The biggest channels with this text in the name or topic. */
export function find(net: string, text: string, all: Listed[]): ServerEvent {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = all.filter((c) => {
    const where = `${c.name} ${c.topic}`.toLowerCase();
    return words.every((w) => where.includes(w));
  });
  matches.sort((a, b) => b.members - a.members || a.name.localeCompare(b.name));
  return { t: "list", net, text, found: matches.slice(0, MOST), matches: matches.length };
}
