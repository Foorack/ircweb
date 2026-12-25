import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClientEvent, Listed, Message, ServerEvent } from "../src/protocol.ts";
import { SojuBackend } from "../src/soju.ts";

/** Just enough of soju, with a network that needs time to connect. */
function fakeSoju() {
  const joins: { line: string; up: boolean }[] = [];
  const lists: string[] = [];
  let control: { write(s: string): unknown } | undefined;
  let up = false;
  const server = Bun.listen<{ rest: string }>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open: (s) => void (s.data = { rest: "" }),
      data(s, bytes) {
        const lines = (s.data.rest + bytes.toString()).split("\r\n");
        s.data.rest = lines.pop()!;
        const say = (l: string) => s.write(`:soju ${l}\r\n`);
        for (const l of lines) {
          if (l.startsWith("CAP LS")) say("CAP * LS :sasl batch");
          else if (l.startsWith("CAP REQ")) say(`CAP * ACK ${l.slice(8)}`);
          else if (l === "AUTHENTICATE PLAIN") s.write("AUTHENTICATE +\r\n");
          else if (l.startsWith("AUTHENTICATE")) say("903 * :ok");
          else if (l === "CAP END") s.write(":soju 001 me :hi\r\n:soju 422 me :no motd\r\n");
          else if (l === "BOUNCER LISTNETWORKS") {
            control = s;
            s.write(":soju BATCH +1 soju.im/bouncer-networks\r\n:soju BATCH -1\r\n");
          } else if (l.startsWith("BOUNCER ADDNETWORK")) say("BOUNCER NETWORK 1 name=slow;host=irc.example;port=6697;state=connecting");
          else if (l === "MOTD") say("375 me :start\r\n:irc.example 372 me :- Be nice\r\n:irc.example 376 me :end\r\n:irc.example NOTICE me :Restart at noon");
          else if (l === "LIST") {
            lists.push(l);
            if (lists.length === 1) say("263 me LIST :Try again later");
            else say("322 me #small 2 :Tea and cake\r\n:soju 322 me * 9 :\r\n:soju 322 me #big 50 :All about tea\r\n:soju 322 me #other 70 :x\r\n:soju 323 me :End");
          } else if (l.startsWith("JOIN")) {
            joins.push({ line: l, up });
            if (up) s.write(`:me!u@h ${l}\r\n`);
          } else if (l.startsWith("NAMES")) say(`353 me = ${l.slice(6)} :@boss +helper me`);
        }
      },
    },
  });
  return {
    port: server.port,
    joins,
    lists,
    connect() {
      up = true;
      control!.write(":soju BOUNCER NETWORK 1 state=connected\r\n");
    },
    stop: () => server.stop(true),
  };
}

test("channels are joined when a slow network is connected", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ircweb-"));
  const file = join(dir, "channels.json");
  await Bun.write(file, JSON.stringify({ networks: [{ name: "slow", host: "irc.example", nick: "me", channels: ["#one", "#two"] }] }));
  const soju = fakeSoju();
  const backend = await SojuBackend.start({ host: "127.0.0.1", port: soju.port, tls: false, user: "u", password: "p" }, file);
  await Bun.sleep(1800);
  expect(soju.joins).toEqual([]);
  soju.connect();
  await Bun.sleep(1500);
  expect(soju.joins).toEqual([{ line: "JOIN #one", up: true }, { line: "JOIN #two", up: true }]);
  expect(backend.networks()[0]!.channels.map((c) => c.name)).toEqual(["*", "#one", "#two"]);
  const replies: unknown[] = [];
  backend.handle({ t: "members", net: "1", chan: "#one" }, (e) => replies.push(e));
  const members = [{ nick: "boss", rank: "@" }, { nick: "helper", rank: "+" }, { nick: "me", rank: "" }];
  expect(replies).toEqual([{ t: "members", net: "1", chan: "#one", members }]);

  const ask = async (event: ClientEvent): Promise<any> => {
    const got: ServerEvent[] = [];
    backend.handle(event, (e) => got.push(e));
    await Bun.sleep(100);
    return got[0];
  };
  const { msgs } = await ask({ t: "history", net: "1", chan: "*" });
  expect(msgs.map((m: Message) => m.text)).toEqual(["Connected", "Be nice", "Restart at noon"]);
  expect(backend.networks()[0]!.channels[0]!.unread).toBe(0);
  expect((await ask({ t: "send", net: "1", chan: "*", text: "hello" })).t).toBe("error");

  const list = { t: "list", net: "1", chan: "*", text: "TEA" } as const;
  expect((await ask(list)).error).toBe("Try again later");
  const found = await ask(list);
  expect(found.found.map((c: Listed) => c.name)).toEqual(["#big", "#small"]);
  expect((await ask({ ...list, text: "" })).matches).toBe(3);
  // The second answer is used again.
  expect(soju.lists.length).toBe(2);
  soju.stop();
  await rm(dir, { recursive: true });
});
