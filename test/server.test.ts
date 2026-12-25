import { afterAll, expect, test } from "bun:test";
import { DemoBackend } from "../src/demo.ts";
import { parseClientEvent } from "../src/protocol.ts";
import { serve } from "../src/server.ts";

const base = { backend: new DemoBackend(), host: "127.0.0.1", port: 0, users: ["alice"] };
const server = await serve({ ...base, authHeader: "X-User" });
afterAll(() => server.stop(true));
const get = (path: string, headers: Record<string, string> = {}) => fetch(new URL(path, server.url), { headers });

test("refuses to listen on a public address without a login", () => {
  expect(serve({ ...base, host: "0.0.0.0", authHeader: "" })).rejects.toThrow("AUTH_HEADER");
});

test("only a known user gets the page", async () => {
  expect((await get("/")).status).toBe(403);
  expect((await get("/", { "X-User": "mallory" })).status).toBe(403);
  const page = await get("/", { "X-User": "alice" });
  expect(page.status).toBe(200);
  expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
});

test("a WebSocket from another site is refused", async () => {
  const headers = { "X-User": "alice", Upgrade: "websocket" };
  expect((await get("/ws", { ...headers, Origin: "https://evil.example" })).status).toBe(403);
  expect((await get("/ws", headers)).status).toBe(403);
});

test("a message reaches the page, and a bad one does not", async () => {
  const ws = new WebSocket(new URL("/ws", server.url).href.replace("http", "ws"), {
    headers: { "X-User": "alice", Origin: server.url.origin },
  } as never);
  const events: any[] = [];
  ws.onmessage = (e) => events.push(JSON.parse(e.data));
  await new Promise((done) => (ws.onopen = done));
  ws.send(JSON.stringify({ t: "send", net: "campnet", chan: "#lobby", text: "hello" }));
  ws.send(JSON.stringify({ t: "send", net: "campnet", chan: "#lobby", text: "x\r\nQUIT" }));
  await Bun.sleep(100);
  ws.close();
  expect(events[0].t).toBe("state");
  expect(events.find((e) => e.m?.own).m.text).toBe("hello");
  expect(events.at(-1).t).toBe("error");
});

test("line breaks cannot add an IRC command", () => {
  for (const text of ["a\nb", "a\rb", "a\0b", "   ", "", "x".repeat(401)]) {
    expect(parseClientEvent(JSON.stringify({ t: "send", net: "n", chan: "#c", text }))).toBeNull();
  }
  expect(parseClientEvent("not json")).toBeNull();
  expect(parseClientEvent("null")).toBeNull();
});
