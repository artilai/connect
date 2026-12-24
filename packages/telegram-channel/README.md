# @artil/telegram-channel

The Telegram channel: a bot that receives messages through the Bot API, by webhook
or by asking for updates, and answers through it.

## Connect

To get a bot's token, open [@BotFather](https://t.me/BotFather) in Telegram. Send
`/newbot` to create a bot, or `/mybots` to choose one you have and tap
**API Token**. Copy the token.

On the server's computer, connect the bot to an account and paste the token when
asked. Then let your Telegram account wake the agent:

```bash
artil-connect account connect <account> telegram
artil-connect account allow <account> <@telegram_username> --channel telegram
```

Open the bot in Telegram, tap **Start** and send a task. A bot cannot write to
people first: they message it in a private chat, or tag it in a group it is in,
and the agent answers in the same chat. Once the agent reads a message that woke
it, the bot reacts with 👀 until the agent answers, so you know the agent has it.

`artil-connect account show <account>` shows the bot and who can wake the agent,
and `artil-connect account disconnect <account> telegram` disconnects it.

## Usage

| Import                    | What it gives                           |
| ------------------------- | --------------------------------------- |
| `@artil/telegram-channel` | `channel`, the channel the server loads |
