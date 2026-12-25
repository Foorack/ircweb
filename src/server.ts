import { join } from "node:path";
import type { Backend } from "./backend.ts";
import { DemoBackend } from "./demo.ts";
import { SojuBackend } from "./soju.ts";
import { type ServerEvent, parseClientEvent } from "./protocol.ts";

const web = join(import.meta.dir, "..", "web");

export interface Options {
  backend: Backend;
  host: string;
  port: number;
  /** The header in which a proxy puts the user, or empty for no login */
  authHeader: string;
  /** Users who may open the page. Empty: everyone the proxy lets through */
  users: string[];
}

const LOCAL = new Set(["127.0.0.1", "::1", "localhost"]);

const HEADERS = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-cache",
};

export async function serve(options: Options) {
  const { backend, host, port, authHeader, users } = options;
  if (!authHeader && !LOCAL.has(host)) {
    throw new Error("Set AUTH_HEADER, or listen on 127.0.0.1. Without a login, everyone could read and write as you.");
  }

  const built = await Bun.build({ entrypoints: [join(web, "app.ts")], minify: true });
  const script = await built.outputs[0]!.text();
  const files: Record<string, [body: string, type: string]> = {
    "/": [await Bun.file(join(web, "index.html")).text(), "text/html; charset=utf-8"],
    "/app.js": [script, "text/javascript; charset=utf-8"],
    "/style.css": [await Bun.file(join(web, "style.css")).text(), "text/css; charset=utf-8"],
    "/icon.svg": [await Bun.file(join(web, "icon.svg")).text(), "image/svg+xml"],
    "/manifest.json": [await Bun.file(join(web, "manifest.json")).text(), "application/manifest+json"],
  };

  /** The user, or null if this request may not see anything. */
  const login = (req: Request): string | null => {
    if (!authHeader) return "local";
    const user = req.headers.get(authHeader);
    return user && (users.length === 0 || users.includes(user)) ? user : null;
  };

  const server = Bun.serve<{ user: string }>({
    hostname: host,
    port,
    fetch(req, server) {
      const url = new URL(req.url);
      if (url.pathname === "/healthz") return new Response("ok");
      const user = login(req);
      if (!user) return new Response("Forbidden", { status: 403, headers: HEADERS });

      if (url.pathname === "/ws") {
        // Browsers send cookies with a WebSocket from any site, so check where it comes from.
        const origin = req.headers.get("origin");
        const from = origin && URL.canParse(origin) ? new URL(origin).host : null;
        const own = [req.headers.get("host"), req.headers.get("x-forwarded-host")];
        if (!from || !own.includes(from)) return new Response("Forbidden", { status: 403 });
        return server.upgrade(req, { data: { user } }) ? undefined : new Response("Expected a WebSocket", { status: 426 });
      }
      const file = req.method === "GET" ? files[url.pathname] : undefined;
      if (!file) return new Response("Not found", { status: 404, headers: HEADERS });
      return new Response(file[0], { headers: { ...HEADERS, "Content-Type": file[1] } });
    },
    websocket: {
      maxPayloadLength: 4096,
      idleTimeout: 60,
      open(ws) {
        ws.subscribe("all");
        ws.send(JSON.stringify({ t: "state", user: ws.data.user, networks: backend.networks() } satisfies ServerEvent));
      },
      message(ws, raw) {
        const event = parseClientEvent(String(raw));
        const reply = (e: ServerEvent) => void ws.send(JSON.stringify(e));
        if (event) backend.handle(event, reply);
        else reply({ t: "error", text: "The server did not understand that" });
      },
    },
  });
  backend.onEvent((event) => void server.publish("all", JSON.stringify(event)));
  return server;
}

if (import.meta.main) {
  const env = process.env;
  if (!env.DEMO && !(env.SOJU_USER && env.SOJU_PASSWORD)) {
    console.error("Set SOJU_USER and SOJU_PASSWORD, or try the demo: bun run demo");
    process.exit(1);
  }
  const soju = {
    host: env.SOJU_HOST ?? "127.0.0.1",
    port: Number(env.SOJU_PORT ?? 6667),
    tls: env.SOJU_TLS === "true",
    user: env.SOJU_USER ?? "",
    password: env.SOJU_PASSWORD ?? "",
  };
  const server = await serve({
    backend: env.DEMO ? new DemoBackend() : await SojuBackend.start(soju, env.CHANNELS_FILE ?? "channels.json"),
    host: env.HOST ?? "127.0.0.1",
    port: Number(env.PORT ?? 3000),
    authHeader: env.AUTH_HEADER ?? "",
    users: (env.AUTH_USERS ?? "").split(",").filter(Boolean),
  });
  console.log(`ircweb is on ${server.url}`);
}
