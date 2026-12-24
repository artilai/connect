import { Database as Sqlite } from "bun:sqlite";

import { and, asc, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";

import { AppError } from "@artil/errors";

import { eqIfGiven, eqOrLowercaseIfGiven } from "../../platform/db/conditions";
import type { Database } from "../../platform/db/connection";
import { messages } from "../../platform/db/schema";
import type { MessageFilter, MessageRow } from "./schema";

export type SearchQuery = Omit<MessageFilter, "before" | "limit"> & {
  words: readonly string[];
  limit: number;
};

const shortestWord = 2;

const mostWords = 10;

const indexedColumns = {
  id: messages.id,
  accountId: messages.accountId,
  channel: messages.channel,
  direction: messages.direction,
  counterpart: messages.counterpart,
  subject: messages.subject,
  text: messages.text,
};

type IndexedMessage = Pick<MessageRow, keyof typeof indexedColumns>;

const entries = sqliteTable("entries", {
  id: text("id").notNull(),
  accountId: text("account_id").notNull(),
  channel: text("channel").notNull(),
  direction: text("direction").notNull(),
  counterpart: text("counterpart").notNull(),
  words: text("words").notNull(),
});

// SQLite limits how many values one insert takes.
const entriesPerInsert = 1000;

function folded(value: string) {
  return value.normalize("NFD").replaceAll(/\p{M}/gv, "").toLowerCase();
}

export function readSearchWords(search: string) {
  const words = new Set(
    folded(search)
      .split(/[^\p{L}\p{N}]+/v)
      .filter((word) => word.length >= shortestWord),
  );

  if (words.size === 0) {
    throw new AppError({
      code: "invalid_input",
      message: `Search for words of ${shortestWord} letters or more`,
    });
  }

  if (words.size > mostWords) {
    throw new AppError({
      code: "invalid_input",
      message: `Search for at most ${mostWords} words`,
    });
  }

  return [...words];
}

function toEntry(message: IndexedMessage) {
  const { id, accountId, channel, direction, counterpart, subject } = message;

  return {
    id,
    accountId,
    channel,
    direction,
    counterpart,
    words: folded(`${subject ?? ""}\n${message.text}`),
  };
}

// FTS5 takes words of only letters and digits without escaping.
function matchesAny(words: readonly string[]) {
  return sql`${entries} match ${words.map((word) => `"${word}"*`).join(" OR ")}`;
}

function createIndex() {
  const client = new Sqlite(":memory:");

  client.run(`create virtual table entries using fts5(
    id unindexed, account_id unindexed, channel unindexed, direction unindexed,
    counterpart unindexed, words
  )`);

  return drizzle({ client });
}

export class MessageSearch {
  readonly #db: Database;

  readonly #index = createIndex();

  #filled = false;

  constructor(db: Database) {
    this.#db = db;
  }

  add(message: MessageRow) {
    if (this.#filled) this.#index.insert(entries).values(toEntry(message)).run();
  }

  find(query: SearchQuery) {
    if (!this.#filled) this.#fill();

    const found = this.#search(query);

    if (!found.stale) return found.rows;

    this.#fill();

    return this.#search(query).rows;
  }

  // Oldest first, so the newer of two messages has the greater rowid.
  #fill() {
    const stored = this.#db
      .select(indexedColumns)
      .from(messages)
      .orderBy(asc(messages.createdAt), asc(messages.id))
      .all();

    this.#index.transaction((tx) => {
      tx.delete(entries).run();

      for (let start = 0; start < stored.length; start += entriesPerInsert) {
        tx.insert(entries)
          .values(stored.slice(start, start + entriesPerInsert).map(toEntry))
          .run();
      }
    });

    this.#filled = true;
  }

  #search({ words, limit, accountId, channel, direction, counterpart }: SearchQuery) {
    const ids = this.#index
      .select({ id: entries.id })
      .from(entries)
      .where(
        and(
          matchesAny(words),
          eqIfGiven(entries.accountId, accountId),
          eqIfGiven(entries.channel, channel),
          eqIfGiven(entries.direction, direction),
          eqOrLowercaseIfGiven(entries.counterpart, counterpart),
        ),
      )
      .orderBy(sql`rank`, sql`rowid desc`)
      .limit(limit)
      .all()
      .map(({ id }) => id);

    const rows = this.#db.select().from(messages).where(inArray(messages.id, ids)).all();
    const byId = new Map(rows.map((row) => [row.id, row]));

    return { rows: ids.flatMap((id) => byId.get(id) ?? []), stale: rows.length < ids.length };
  }
}
