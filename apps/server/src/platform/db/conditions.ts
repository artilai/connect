import { type Column, eq } from "drizzle-orm";

export function eqIfGiven(column: Column, value: string | null | undefined) {
  return value ? eq(column, value) : undefined;
}
