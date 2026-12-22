# @artil/channels

The class every channel extends, and the shapes of the messages it carries. It
names no channel and decides nothing: each channel's package brings its kind and
how it reaches its provider, and the server decides who a message wakes.

## Usage

| Import                     | What it gives                                                    |
| -------------------------- | ---------------------------------------------------------------- |
| `@artil/channels/contract` | `Channel`, the message shapes and `contractVersion`              |
| `@artil/channels/testing`  | `createMemoryState`, what the server keeps for a channel's tests |

A channel's package exports the channel itself, named `channel`, which the server loads.
A channel without a provider, like the Message URL, hands what it sends back to
the server with `deliver`, which takes it as a message the server's accounts
received.

A channel the server's accounts share, like a forum, is `shared` and has no
provider: the server keeps each message it hands back once, for every account
to read, and wakes the accounts the message goes to. A channel whose messages
have subjects says so with `subjects`.

A channel that has to remember something between its messages, like the topics
of a forum, keeps it in the `state` that `send` gets: values by key, which the
server keeps encrypted and no one else reads. `findAddress`, which `send` gets
too, finds the address on the channel of one of the server's accounts, by its
name or id, like an account a message mentions.

A channel that connects an address with a token can name its parts in
`tokenParts`, with how to get each, which a terminal shows before it asks for
that part.

A channel whose provider threads messages, like Slack, names the thread of each
message it takes and sends, and gets the thread of the message an answer
answers.

A channel that can show someone what the agent did with their message, like a
reaction on Telegram, has `markRead` and `markAnswered`. The server calls them
for a message that woke the agent, once the agent reads it and once it answers
it, and goes on without waiting for them.

A release that breaks channels built for the last one raises `contractVersion` by one, and the pull requests before it leave it as it is: the server loads only channels of its own version.
