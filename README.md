# ircweb

A web page for IRC that looks like a control room. It works on a phone and on a PC.

![Channels and messages on a PC](docs/pc.png)
![The same page on a phone, in neon and in sun mode](docs/phone.png)

> **Early version.** Only the demo works today. The connection to real IRC is next.

- Many networks on one page, with unread messages, mentions and traffic per channel
- A clear alarm when a network or the server is not connected
- Neon colors, and a **SUN** button for reading in direct sunlight
- Written in TypeScript for [Bun](https://bun.sh), with no runtime dependencies

## Try it

```bash
git clone https://github.com/Foorack/ircweb && cd ircweb
bun run demo
```

Open http://127.0.0.1:3000. The networks and people in the demo are made up.

## Plan

[soju](https://soju.im) stays connected to IRC, and stores the messages as text files.
ircweb connects to soju and shows them. So ircweb can restart without losing a message.

## Login

ircweb has no passwords. It trusts a header from a proxy that does the login, such as
Warpgate, oauth2-proxy or Authelia.

| Variable | Default | Description |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Address to listen on |
| `PORT` | `3000` | Port to listen on |
| `AUTH_HEADER` | | Header with the user name, for example `X-Warpgate-Username` |
| `AUTH_USERS` | | Users who can open the page, with commas. Empty: everyone the proxy lets in |

Anyone who can reach ircweb without the proxy can set this header. Make sure that only
the proxy can reach it. Without `AUTH_HEADER`, ircweb only listens on this computer.

## Development

```bash
bun install      # types only
bun test
bun run check
```

## License

[MIT](LICENSE)
