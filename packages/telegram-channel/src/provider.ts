import type { InboundFile, OutboundFile } from "@artil/channels/contract";
import type { Quote } from "@artil/utils/text";

export type InboundTelegram = {
  id: string;
  bot: string;
  chat: string;
  group: { title: string | null } | null;
  senderId: string;
  fromBot: string | null;
  username: string | null;
  fromName: string | null;
  text: string;
  files: InboundFile[];
  quote: Quote | null;
  replyTo: string | null;
};

export type TelegramEvent = { type: "received"; message: InboundTelegram };

export type OutgoingTelegram = {
  token: string;
  chat: string;
  text: string;
  files: OutboundFile[];
  replyTo: string | null;
};

export type TelegramReaction = { token: string; id: string; emoji: string | null };

export type TelegramUpdates = {
  token: string;
  webhookUrl?: string;
  webhookSecret: string;
  signal: AbortSignal;
  // Telegram sends the batch again until this resolves.
  onEvents: (events: TelegramEvent[]) => Promise<void>;
};

type TelegramWebhook = {
  request: Request;
  webhookSecret: string;
  findToken: (bot: string) => Promise<string | null>;
};

export type TelegramProvider = {
  connect: (token: string) => Promise<string>;
  disconnect: (token: string) => Promise<void>;
  verifyEvents: (webhook: TelegramWebhook) => Promise<TelegramEvent[]>;
  start: (updates: TelegramUpdates) => Promise<void>;
  send: (message: OutgoingTelegram) => Promise<{ id: string }>;
  react: (reaction: TelegramReaction) => Promise<void>;
};
