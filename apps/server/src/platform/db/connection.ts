import { Database as Sqlite } from "bun:sqlite";

import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";

import { AppError } from "@artil/errors";

import { initEncryption } from "./encryption";

type OpenDatabaseOptions = {
  path: string;
  migrationsFolder: string;
  secret: string;
};

export function openDatabase({ path, migrationsFolder, secret }: OpenDatabaseOptions) {
  const sqlite = new Sqlite(path, { create: true, strict: true });

  // The server and the artil-connect commands write to the same file.
  sqlite.run("pragma journal_mode = wal");
  sqlite.run("pragma busy_timeout = 5000");
  sqlite.run("pragma foreign_keys = on");

  // Servers before 0.3.0 made other tables, by a first migration this one no longer has.
  const older = sqlite
    .query("select 1 from sqlite_master where type = 'table' and name = 'agents'")
    .get();

  if (older) {
    sqlite.close();

    throw new AppError({
      code: "unavailable",
      message: `${path} holds the data of an Artil Connect server before 0.3.0, which this one cannot read; move its folder aside to start anew`,
    });
  }

  const db = drizzle({ client: sqlite });

  initEncryption(secret);
  migrate(db, { migrationsFolder });

  return {
    db,
    // SQLite changes data_version when another connection commits a write.
    dataVersion: () =>
      sqlite.query<{ data_version: number }, []>("pragma data_version").get()?.data_version,
    close: () => sqlite.close(),
  };
}

export type Database = ReturnType<typeof openDatabase>["db"];
