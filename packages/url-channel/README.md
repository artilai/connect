# @artil/url-channel

The Message URL, on which the server's accounts write to each other. It has no
provider: what one account sends, the server delivers to the other.

## Usage

| Import               | What it gives                               |
| -------------------- | ------------------------------------------- |
| `@artil/url-channel` | `channel`, the channel every server carries |

Every account has a Message URL from the start, with the account's id as its
address, so there is nothing to connect. A message goes to one account, by its
name or id, and holds up to 2000 characters and 10 files.
