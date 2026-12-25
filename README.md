# ircweb

A web page for IRC that looks like a control room. It works on a phone and on a PC.

![Channels and messages on a PC](docs/pc.png)
![The same page on a phone, in neon and in sun mode](docs/phone.png)

> **Early version.** It works with real IRC, but it is new.

- Many networks on one page, with unread messages, mentions and traffic per channel
- A clear alarm when a network or the server is not connected
- Member list, with operators first
- Find channels on a network by name or topic, and join them
- The welcome text, notices and errors from each server, in their own channel
- Channels in one text file, and messages as text logs
- Neon colors, and a **SUN** button for reading in direct sunlight
- Written in TypeScript for [Bun](https://bun.sh), with no runtime dependencies

## Try it

```bash
git clone https://github.com/Foorack/ircweb && cd ircweb
bun run demo
```

Open http://127.0.0.1:3000. The networks and people in the demo are made up.

## Use it with IRC

[soju](https://soju.im) stays connected to IRC and stores the messages. ircweb connects to
soju and shows them, so ircweb can restart without losing a message.

1. Run soju with `message-store fs <folder>`, to store messages as text: one file per
   channel per day. Create a user with `sojuctl user create`.
2. Copy `channels.example.json` to `channels.json`, and change it.
3. Start ircweb:

   ```bash
   SOJU_USER=me SOJU_PASSWORD=secret bun run start
   ```

`channels.json` decides which channels you are in. `/join` and `/part` change the file. You
can also edit it by hand while ircweb runs. A file with a mistake is ignored, and the old
list stays in use. Networks that are only in soju are left alone.

| Variable | Default | Description |
| --- | --- | --- |
| `SOJU_HOST` | `127.0.0.1` | Address of soju |
| `SOJU_PORT` | `6667` | Port of soju |
| `SOJU_TLS` | `false` | `true` to connect with TLS |
| `SOJU_USER`, `SOJU_PASSWORD` | | User in soju |
| `CHANNELS_FILE` | `channels.json` | The file with networks and channels |

## Commands

`/me` `/msg` `/query` `/notice` `/join` `/part` `/list` `/topic` `/whois` `/nick` `/away` `/help`

Text that starts with `/` is never sent to a channel, so a mistyped `/msg NickServ identify`
does not show your password. Use `//` to send text that starts with a slash.

## Find channels

**+ JOIN** next to a network, or `/list TEXT`, shows the biggest channels that match. Select
one to join it. The list is read from the network at most every 10 minutes. Secret channels
are not in it.

## Server messages

Each network starts with a channel that has its own name, for messages from the server. They
are not stored, so they are gone after ircweb restarts.

## Keyboard

| Keys | What they do |
| --- | --- |
| `Alt+Up`, `Alt+Down` | Previous or next channel |
| `Alt+Shift+Up`, `Alt+Shift+Down` | The same, only channels with new messages |
| `Alt+A` | Next mention, or else the next new message |
| `PageUp`, `PageDown` | Scroll the messages |
| `Alt+M` | Show or hide the members |
| `Escape` | Go to the newest message, and back to typing |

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
