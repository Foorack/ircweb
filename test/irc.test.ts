import { expect, test } from "bun:test";
import { parseChannels } from "../src/channels.ts";
import { parseInput } from "../src/commands.ts";
import { formatTags, parseLine, parseTags, plain, split } from "../src/irc.ts";

test("reads IRC lines", () => {
  expect(parseLine("@time=2026-01-01T00:00:00.000Z;a=b\\sc :ada!u@h PRIVMSG #x :hi : there")).toEqual({
    tags: { time: "2026-01-01T00:00:00.000Z", a: "b c" }, from: "ada", command: "PRIVMSG", params: ["#x", "hi : there"],
  });
  expect(parseLine("PING :x").params).toEqual(["x"]);
  expect(parseTags(formatTags({ realname: "a; b\\c" }))).toEqual({ realname: "a; b\\c" });
  expect(plain("\x02bold\x0f \x0304,01red\x03 12")).toBe("bold red 12");
});

test("long text is split at 380 bytes, and no character is lost", () => {
  const text = "å🎪".repeat(200);
  const parts = split(text);
  expect(parts.join("")).toBe(text);
  expect(Math.max(...parts.map((p) => Buffer.byteLength(p)))).toBeLessThanOrEqual(380);
});

test("text with a slash is never sent to the channel", () => {
  for (const text of ["/msgg NickServ identify secret", "/ msg NickServ identify secret", "/identify secret", "/", "/msg", "/JOIN x"]) {
    expect(parseInput(text, "#c").do).toBe("error");
  }
  expect(parseInput("//etc/hosts", "#c")).toEqual({ do: "say", target: "#c", text: "/etc/hosts" });
  expect(parseInput("/msg NickServ identify secret", "#c")).toEqual({ do: "say", target: "NickServ", text: "identify secret" });
  expect(parseInput("/ME waves", "#c")).toEqual({ do: "action", target: "#c", text: "waves" });
  expect(parseInput("/part bye", "#c")).toEqual({ do: "part", target: "#c", text: "bye" });
  expect(parseInput("/join #a,#b", "#c").do).toBe("error");
  expect(parseInput("/list tea", "#c")).toEqual({ do: "list", text: "tea" });
  // Nothing goes to the channel with server messages, because "*" is not a real channel.
  for (const text of ["hi", "//hi", "/me waves", "/part", "/part bye"]) expect(parseInput(text, "*").do).toBe("error");
  expect(parseInput("/join #a", "*").do).toBe("join");
});

test("the channel file is checked", () => {
  const net = { name: "x", host: "irc.example.org", nick: "you", channels: ["#a"] };
  expect(parseChannels(JSON.stringify({ networks: [net] }))[0]).toMatchObject({ port: 6697, tls: true });
  for (const bad of [{ ...net, channels: ["a b"] }, { ...net, port: 0 }, { ...net, nick: "a b" }, { name: "x" }]) {
    expect(() => parseChannels(JSON.stringify({ networks: [bad] }))).toThrow("Network x");
  }
  expect(() => parseChannels(JSON.stringify({ networks: [net, net] }))).toThrow("twice");
});
