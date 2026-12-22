import { Channel, type SendOptions } from "@artil/channels/contract";

export class UrlChannel extends Channel {
  readonly kind = "url";

  readonly name = "Message URL";

  readonly labels = { address: "account id", contact: "account name or id" };

  override readonly limits = { recipients: 1, text: 2000, files: 10 };

  override parseSender(_input: string) {
    return null;
  }

  override parseRecipient(_input: string) {
    return null;
  }

  async send({ message: { from, to, text, files, replyTo }, deliver }: SendOptions) {
    const id = crypto.randomUUID();

    await deliver({
      id,
      from: { address: from, name: null, username: null, verified: true },
      to,
      text,
      files,
      replyTo,
    });

    return { id };
  }
}
