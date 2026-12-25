// IRC lines, and a connection that sends and receives them.

export interface Line {
  tags: Record<string, string>;
  /** The nick or server that sent it */
  from: string;
  command: string;
  params: string[];
}

const ESCAPES: Record<string, string> = { ":": ";", s: " ", "\\": "\\", r: "\r", n: "\n" };

export function parseTags(raw: string): Record<string, string> {
  const tags: Record<string, string> = {};
  for (const part of raw.split(";")) {
    if (!part) continue;
    const at = part.indexOf("=");
    const value = at < 0 ? "" : part.slice(at + 1);
    tags[at < 0 ? part : part.slice(0, at)] = value.replace(/\\(.?)/g, (_, c: string) => ESCAPES[c] ?? c);
  }
  return tags;
}

export function formatTags(tags: Record<string, string>): string {
  const escape = (v: string) => v.replace(/[;\s\\]/g, (c) => ({ ";": "\\:", " ": "\\s", "\\": "\\\\", "\r": "\\r", "\n": "\\n" })[c] ?? "");
  return Object.entries(tags).map(([key, value]) => `${key}=${escape(value)}`).join(";");
}

export function parseLine(raw: string): Line {
  let rest = raw;
  const take = () => {
    const end = rest.indexOf(" ");
    const word = end < 0 ? rest : rest.slice(0, end);
    rest = end < 0 ? "" : rest.slice(end + 1).trimStart();
    return word;
  };
  const tags = rest.startsWith("@") ? parseTags(take().slice(1)) : {};
  const from = rest.startsWith(":") ? take().slice(1).split("!")[0]! : "";
  const command = take().toUpperCase();
  const params: string[] = [];
  while (rest) {
    if (rest.startsWith(":")) {
      params.push(rest.slice(1));
      break;
    }
    params.push(take());
  }
  return { tags, from, command, params };
}

/** Removes colors and other control codes. */
export const plain = (text: string): string =>
  text.replace(/\x03(\d{1,2}(,\d{1,2})?)?|\x04([0-9a-f]{6})?/gi, "").replace(/[\x00-\x1f\x7f]/g, "");

/** Splits text so that each part fits in one IRC line. */
export function split(text: string, bytes = 380): string[] {
  const parts: string[] = [];
  let part = "";
  let size = 0;
  for (const c of text) {
    const n = Buffer.byteLength(c);
    if (size + n > bytes) {
      parts.push(part);
      part = "";
      size = 0;
    }
    part += c;
    size += n;
  }
  return part ? [...parts, part] : parts;
}

export interface Server {
  host: string;
  port: number;
  tls: boolean;
}

/** Connects, and connects again when the connection is lost. */
export class Connection {
  #socket: Bun.Socket | null = null;
  #out: Uint8Array = new Uint8Array();
  #heard = 0;
  #retry = 0;
  #closed = false;
  #timer: Timer;

  constructor(
    private server: Server,
    private on: { open: () => void; line: (line: Line) => void; close: () => void },
  ) {
    void this.#connect();
    this.#timer = setInterval(() => {
      if (!this.#socket) return;
      if (Date.now() - this.#heard > 75_000) this.#socket.terminate();
      else this.send("PING ircweb");
    }, 30_000);
  }

  /** The caller makes sure that text from a user has no line breaks. This is the last check. */
  send(line: string): void {
    if (/[\r\n\0]/.test(line)) throw new Error("Line break in an IRC line");
    this.#out = Buffer.concat([this.#out, Buffer.from(`${line}\r\n`)]);
    this.#flush();
  }

  /** The login worked, so the next retry can be fast. */
  ready(): void {
    this.#retry = 0;
  }

  close(): void {
    this.#closed = true;
    clearInterval(this.#timer);
    this.#socket?.end();
  }

  #flush(): void {
    if (!this.#socket || !this.#out.length) return;
    this.#out = this.#out.slice(Math.max(0, this.#socket.write(this.#out)));
  }

  async #connect(): Promise<void> {
    const decoder = new TextDecoder();
    let buffer = "";
    let lost = false;
    const close = () => {
      if (lost) return;
      lost = true;
      this.#socket = null;
      this.#out = new Uint8Array();
      this.on.close();
      if (!this.#closed) setTimeout(() => this.#closed || this.#connect(), Math.min(30_000, 500 * 2 ** this.#retry++));
    };
    try {
      await Bun.connect({
        hostname: this.server.host,
        port: this.server.port,
        tls: this.server.tls,
        socket: {
          open: (socket) => {
            this.#socket = socket;
            this.#heard = Date.now();
            this.on.open();
          },
          data: (_, chunk) => {
            this.#heard = Date.now();
            const lines = (buffer + decoder.decode(chunk, { stream: true })).split(/\r?\n/);
            buffer = lines.pop()!;
            for (const line of lines) if (line) this.on.line(parseLine(line));
          },
          drain: () => this.#flush(),
          close,
          error: close,
          connectError: close,
        },
      });
    } catch {
      close();
    }
  }
}
