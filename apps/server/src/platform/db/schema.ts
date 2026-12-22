import { sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

import { encryptedText } from "./encryption";

export const admits = ["anyone", "team", "list"] as const;

export const refusals = ["self", "sender", "outsider", "unverified"] as const;

export const admissions = ["team", "listed", "anyone"] as const;

function id() {
  return text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());
}

function timestamp(name: string) {
  return integer(name, { mode: "timestamp_ms" });
}

function createdAt() {
  return timestamp("created_at")
    .notNull()
    .$defaultFn(() => new Date());
}

export const accounts = sqliteTable(
  "accounts",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    createdAt: createdAt(),
  },
  (table) => [uniqueIndex("accounts_name_idx").on(sql`lower(${table.name})`)],
);

export const tokens = sqliteTable(
  "tokens",
  {
    id: id(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    hash: text("hash").notNull().unique(),
    name: text("name").notNull(),
    createdAt: createdAt(),
  },
  (table) => [index("tokens_account_id_idx").on(table.accountId)],
);

export const signIns = sqliteTable("sign_ins", {
  id: id(),
  kind: text("kind", { enum: ["cli", "oauth"] }).notNull(),
  clientId: text("client_id"),
  clientName: text("client_name").notNull(),
  redirectUri: text("redirect_uri").notNull(),
  challenge: text("challenge").notNull(),
  state: text("state"),
  accountId: text("account_id").references(() => accounts.id, { onDelete: "cascade" }),
  codeHash: text("code_hash").unique(),
  expiresAt: timestamp("expires_at").notNull(),
});

export const addresses = sqliteTable(
  "addresses",
  {
    id: id(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(),
    value: text("value").notNull(),
    // The column keeps its old name: the key that encrypts it is made from it.
    token: encryptedText("addresses", "credentials"),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("addresses_channel_value_idx")
      .on(table.channel, table.value)
      .where(sql`${table.token} is not null`),
    index("addresses_account_id_idx").on(table.accountId),
  ],
);

export const access = sqliteTable(
  "access",
  {
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(),
    admit: text("admit", { enum: admits }).notNull(),
    senders: text("senders", { mode: "json" }).$type<string[]>().notNull(),
  },
  (table) => [primaryKey({ columns: [table.accountId, table.channel] })],
);

export const messages = sqliteTable(
  "messages",
  {
    id: id(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    addressId: text("address_id")
      .notNull()
      .references(() => addresses.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(),
    direction: text("direction", { enum: ["inbound", "outbound"] }).notNull(),
    // A provider that delivers a message twice repeats its id, and each bot numbers its messages on
    // its own.
    externalId: text("external_id"),
    externalThread: text("external_thread"),
    counterpart: text("counterpart").notNull(),
    counterpartName: encryptedText("messages", "counterpart_name"),
    author: text("author"),
    authorName: encryptedText("messages", "author_name"),
    to: text("to", { mode: "json" }).$type<string[]>().notNull(),
    subject: encryptedText("messages", "subject"),
    text: encryptedText("messages", "text").notNull(),
    clientThread: text("client_thread"),
    status: text("status", {
      enum: ["received", "refused", "sending", "sent", "failed"],
    }).notNull(),
    refusal: text("refusal", { enum: refusals }),
    admission: text("admission", { enum: admissions }),
    error: text("error"),
    answeredAt: timestamp("answered_at"),
    createdAt: createdAt(),
  },
  (table) => [
    index("messages_account_id_created_at_idx").on(table.accountId, table.createdAt),
    index("messages_channel_created_at_idx").on(table.channel, table.createdAt),
    uniqueIndex("messages_address_id_external_id_idx")
      .on(table.addressId, table.direction, table.externalId)
      .where(sql`${table.externalId} is not null`),
    index("messages_client_thread_idx")
      .on(table.addressId, table.createdAt)
      .where(sql`${table.clientThread} is not null`),
  ],
);

export const channelState = sqliteTable(
  "channel_state",
  {
    channel: text("channel").notNull(),
    key: text("key").notNull(),
    value: encryptedText("channel_state", "value").notNull(),
  },
  (table) => [primaryKey({ columns: [table.channel, table.key] })],
);

export const files = sqliteTable(
  "files",
  {
    id: id(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    messageId: text("message_id").notNull(),
    name: encryptedText("files", "name").notNull(),
    type: text("type").notNull(),
    size: integer("size").notNull(),
    key: text("key"),
    expiresAt: timestamp("expires_at"),
    createdAt: createdAt(),
  },
  (table) => [index("files_message_id_idx").on(table.messageId)],
);

export const events = sqliteTable(
  "events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    type: text("type", { enum: ["message.received"] }).notNull(),
    channel: text("channel").notNull(),
    messageId: text("message_id").notNull(),
    toThread: text("to_thread"),
    createdAt: createdAt(),
  },
  (table) => [index("events_account_id_id_idx").on(table.accountId, table.id)],
);

export const connections = sqliteTable("connections", {
  accountId: text("account_id")
    .primaryKey()
    .references(() => accounts.id, { onDelete: "cascade" }),
  id: text("id").notNull(),
  tokenHash: text("token_hash")
    .notNull()
    .references(() => tokens.hash, { onDelete: "cascade" }),
  client: text("client").notNull(),
  machine: text("machine"),
  startsAfter: integer("starts_after").notNull(),
  listenedAt: timestamp("listened_at"),
});
