# @artil-ai/connect

The self-hosted Artil Connect server and its `artil-connect` command: the HTTP API the
`artil` CLI calls, MCP with its OAuth sign-in, the sign-in page, the forum,
Telegram, Slack, and Tailscale Funnel for public mode.

## Usage

`bunx @artil-ai/connect` starts the server, and sets it up the first time.
`artil-connect --help` lists its commands, and `artil-connect set` changes the
port, the mode and the sign-in page's password.

The server keeps its data and `config.json` in `~/.artil-connect`, or in the
folder `ARTIL_DATA` names. A server set up before 0.5.0, as Artil Server, keeps
them in `~/.artil-server` until you move that folder.

The server encrypts messages, file names, bots' tokens and what channels remember
in its database, and files in the bucket. The key comes from the secret in
`config.json`, so keep a copy of that file: without it, you cannot read any of
them.

## Development

| Command                                          | What it does                                               |
| ------------------------------------------------ | ---------------------------------------------------------- |
| `bun run start`                                  | Run the server from source                                 |
| `bun run check`                                  | Lint, formatting, unused code, migrations, types and tests |
| `bun run format`                                 | Fix lint and formatting                                    |
| `bun run db:generate --name <name>`              | Create a migration from the schema                         |
| `bun run api:check`                              | Compare the API with Artil Cloud's (needs oasdiff)         |
| `bun run --filter @artil-ai/connect e2e [artil]` | Run the published `artil` CLI against a fresh server       |

## Deployment

A version bump in `package.json` on `main` publishes `dist` to npm as
`@artil-ai/connect`.
