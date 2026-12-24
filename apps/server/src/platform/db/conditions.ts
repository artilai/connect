import { type Column, eq, or, sql } from "drizzle-orm";

export function eqIfGiven(column: Column, value: string | null | undefined) {
  return value ? eq(column, value) : undefined;
}

export function eqInAnyCaseIfGiven(column: Column, value: string | null | undefined) {
  if (!value) return undefined;

  // SQLite's lower() changes only ASCII letters, so other capitals match only as given.
  return or(eq(column, value), eq(sql`lower(${column})`, value.toLowerCase()));
}
