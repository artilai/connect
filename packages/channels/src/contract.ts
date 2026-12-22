export const contractVersion = 2;

type Attachment = { name: string; type: string; size: number };

export type InboundFile = Attachment & { content: Uint8Array | null };

export type OutboundFile = Attachment & { content: Uint8Array };

export type Sender = {
  address: string;
  name: string | null;
  username: string | null;
  verified: boolean;
};

export type InboundMessage = {
  id: string;
  from: Sender;
  to: string[];
  group?: { address: string; name: string | null };
  subject?: string;
  text: string;
  files: InboundFile[];
  replyTo?: string;
  thread?: string;
};

export type OutboundMessage = {
  from: string;
  to: string[];
  subject?: string;
  text: string;
  files: OutboundFile[];
  replyTo?: string;
  thread?: string;
};

export type SentMessage = { id: string; thread?: string };

export type ChannelEvent = { type: "message.received"; message: InboundMessage };

export type ChannelLabels = { address: string; contact: string; token?: string };

export type TokenPart = { label: string; guide?: string };

export type ChannelLimits = { recipients: number; text: number; files: number; fileSize?: number };

type ReceiveEvents = (events: ChannelEvent[]) => Promise<void>;

export type StartOptions = {
  token: string;
  webhookUrl?: string;
  webhookSecret: string;
  signal: AbortSignal;
  receive: ReceiveEvents;
};

export type HandleWebhookOptions = {
  webhookSecret: string;
  findToken: (address: string) => Promise<string | null>;
  receive: ReceiveEvents;
};

// Reads and writes are synchronous, so nothing changes a value between the two without an await.
export type ChannelState = {
  read: (key: string) => string | null;
  write: (key: string, value: string) => void;
};

export type SendOptions = {
  message: OutboundMessage;
  token: string | null;
  state: ChannelState;
  findAddress: (account: string) => string | null;
  deliver: (message: InboundMessage) => Promise<void>;
};

export type ReceiptOptions = { id: string; token: string | null };

export abstract class Channel {
  readonly contractVersion = contractVersion;
  abstract readonly kind: string;
  abstract readonly name: string;
  abstract readonly labels: ChannelLabels;
  readonly limits: ChannelLimits = { recipients: 1, text: 32_000, files: 10 };

  readonly subjects: boolean = false;

  readonly shared: boolean = false;

  connect?(token: string): Promise<string>;

  tokenParts?(account: string): TokenPart[];

  async disconnect(_token: string): Promise<void> {}

  async start(_options: StartOptions): Promise<void> {}

  handleWebhook?(request: Request, options: HandleWebhookOptions): Promise<Response>;

  parseSender(input: string): string | null {
    return input.trim() || null;
  }

  parseRecipient(input: string): string | null {
    return input.trim() || null;
  }

  recipientWritesFirst(_recipient: string): boolean {
    return false;
  }

  abstract send(options: SendOptions): Promise<SentMessage>;

  markRead?(options: ReceiptOptions): Promise<void>;

  markAnswered?(options: ReceiptOptions): Promise<void>;
}
