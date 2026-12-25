// The file with the networks and channels. People edit it by hand, and /join and
// /part change it.
import { watch } from "node:fs";
import { rename } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { isChannel } from "./commands.ts";

export interface NetworkConfig {
  name: string;
  host: string;
  port: number;
  tls: boolean;
  nick: string;
  username?: string;
  realname?: string;
  channels: string[];
}

export function parseChannels(json: string): NetworkConfig[] {
  const file = JSON.parse(json) as { networks?: unknown };
  if (!Array.isArray(file?.networks)) throw new Error('"networks" must be a list');
  const names = new Set<string>();
  return file.networks.map((n, i) => {
    const bad = (why: string) => new Error(`Network ${n?.name ?? i + 1}: ${why}`);
    const word = (v: unknown): v is string => typeof v === "string" && /^[^\s\x00-\x1f]+$/.test(v);
    if (!word(n?.name)) throw bad('"name" must be one word');
    if (names.has(n.name)) throw bad("the name is used twice");
    names.add(n.name);
    if (!word(n.host)) throw bad('"host" is missing');
    if (!word(n.nick)) throw bad('"nick" is missing');
    const port = n.port ?? 6697;
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw bad('"port" is not a port');
    const channels: unknown = n.channels ?? [];
    if (!Array.isArray(channels)) throw bad('"channels" must be a list');
    const wrong = channels.find((c) => typeof c !== "string" || !isChannel(c));
    if (wrong !== undefined) throw bad(`${JSON.stringify(wrong)} is not a channel`);
    return { ...n, port, tls: n.tls ?? true, channels } as NetworkConfig;
  });
}

export class ChannelFile {
  networks: NetworkConfig[] = [];
  #text = "";

  private constructor(private path: string) {}

  static async open(path: string, changed: () => void): Promise<ChannelFile> {
    const file = new ChannelFile(path);
    if (!(await Bun.file(path).exists())) await Bun.write(path, '{\n  "networks": []\n}\n');
    await file.#load();
    // Watch the folder, because editors replace the file.
    let timer: Timer | undefined;
    watch(dirname(path), (_, name) => {
      if (name !== basename(path)) return;
      clearTimeout(timer);
      timer = setTimeout(async () => {
        try {
          if (await file.#load()) changed();
        } catch (error) {
          console.error(`${path} has a mistake, so the old list stays in use. ${error instanceof Error ? error.message : error}`);
        }
      }, 200);
    });
    return file;
  }

  async #load(): Promise<boolean> {
    const text = await Bun.file(this.path).text();
    if (text === this.#text) return false;
    this.networks = parseChannels(text);
    this.#text = text;
    return true;
  }

  async change(network: string, channel: string, keep: boolean): Promise<void> {
    const found = this.networks.find((n) => n.name === network);
    if (!found) return;
    const others = found.channels.filter((c) => c.toLowerCase() !== channel.toLowerCase());
    if (keep && others.length < found.channels.length) return;
    found.channels = keep ? [...others, channel] : others;
    this.#text = `${JSON.stringify({ networks: this.networks }, null, 2)}\n`;
    // Rename, so a crash never leaves half a file.
    await Bun.write(`${this.path}.new`, this.#text);
    await rename(`${this.path}.new`, this.path);
  }
}
