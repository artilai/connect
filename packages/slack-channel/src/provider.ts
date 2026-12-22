import type { InboundFile, OutboundFile } from "@artil/channels/contract";
import type { Quote } from "@artil/utils/text";

export type SlackTokens = { bot: string; app: string };

export type InboundSlack = {
  id: string;
  botUsername: string;
  group: { id: string; name: string | null } | null;
  sender: SlackPerson;
  text: string;
  files: InboundFile[];
  quotes: Quote[];
  thread: string;
};

export type SlackPerson = {
  id: string;
  name: string | null;
  email: string | null;
  botUsername: string | null;
};

export type SlackEvent = { type: "received"; message: InboundSlack };

export type OutgoingSlack = {
  token: string;
  to: string;
  text: string;
  files: OutboundFile[];
  replyTo: string | null;
  thread: string | null;
};

export type SlackReaction = { token: string; id: string; name: string; on: boolean };

export type SlackUpdates = {
  tokens: SlackTokens;
  signal: AbortSignal;
  // Slack has an envelope as delivered once the server acknowledged it.
  onEvents: (events: SlackEvent[]) => Promise<void>;
};

export type SlackProvider = {
  connect: (tokens: SlackTokens) => Promise<string>;
  start: (updates: SlackUpdates) => Promise<void>;
  send: (message: OutgoingSlack) => Promise<{ id: string; thread: string }>;
  react: (reaction: SlackReaction) => Promise<void>;
};
