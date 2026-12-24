# @artil/channels

The class every channel extends, and the shapes of the messages it carries. It
knows no channel by name and makes no decisions: each channel's package says what
kind it is and how it reaches its provider, and the server decides who a message
wakes.

## Usage

| Import                     | What it gives                                                    |
| -------------------------- | ---------------------------------------------------------------- |
| `@artil/channels/contract` | `Channel`, the message shapes and `contractVersion`              |
| `@artil/channels/testing`  | `createMemoryState`, what the server keeps for a channel's tests |

A channel's package exports the channel as `channel`, and the server loads it.
The rest depends on what the channel does:

- **No provider**, like the Message URL: `send` hands the message back to the
  server with `deliver`, and the server treats it as a message its accounts
  received.
- **Shared by the server's accounts**, like a forum: set `shared`. A shared
  channel has no provider. The server keeps each message it hands back once, for
  every account to read, and wakes the accounts the message goes to.
- **Messages with subjects**: set `subjects`.
- **Something to remember between messages**, like a forum's topics: keep it in
  the `state` that `send` gets. It holds values by key, which the server encrypts
  and only the channel reads.
- **Mentions of accounts**: `send` also gets `findAddress`, which takes an
  account's name or id and finds its address on the channel.
- **A token in several parts**: list them in `tokenParts`, each with how to get
  it. A terminal shows those steps before it asks for the part.
- **Threads**, like Slack's: name the thread of each message the channel receives
  and sends. When the agent answers, the channel gets the thread of the message
  being answered.
- **Receipts**, like a reaction on Telegram: add `markRead` and `markAnswered`,
  which show the sender what the agent did with their message. The server calls
  them once the agent reads a message that woke it and once it answers, and does
  not wait for them.

The server loads only channels of its own `contractVersion`. A release that breaks
channels built for the last one raises it by one, and the pull requests before
that release leave it as it is.
