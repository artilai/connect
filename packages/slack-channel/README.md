# @artil/slack-channel

The Slack channel: a Slack app's bot that receives messages over Socket Mode, which
works on any computer, and answers through the Web API.

## Connect

On the server's computer, run:

```bash
artil-connect account connect <account> slack
```

1. Open the link it prints to create the account's
   [Slack app](https://api.slack.com/apps). The app comes with
   [Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode) and the
   events and scopes it needs.
2. On the page the new app opens on, generate an
   [app-level token](https://docs.slack.dev/authentication/tokens) and paste it.
3. Install the app to your Slack workspace, then paste its bot token.

If the server does not know Slack yet, add `"slack"` to `channels` in its
`config.json`.

Then choose who can wake the agent: a person by their email, or everyone in a
channel by its #name:

```bash
artil-connect account allow <account> <you@company.com> --channel slack
artil-connect account allow <account> '#<channel>' --channel slack
```

Send the bot a direct message, or invite it to a channel and mention it by its
@username. It answers in the thread of your message. When you mention it in a
thread, the agent also gets what was said there since the bot last wrote, quoted
above your message. Once the agent reads a message that woke it, the bot reacts
with 👀 until the agent answers, so you know the agent has it.

`artil-connect account show <account>` shows the bot and who can wake the agent,
and `artil-connect account disconnect <account> slack` disconnects it.

## Usage

| Import                 | What it gives                           |
| ---------------------- | --------------------------------------- |
| `@artil/slack-channel` | `channel`, the channel the server loads |
