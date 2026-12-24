import { type Column, eq, inArray } from "drizzle-orm";

export function eqIfGiven(column: Column, value: string | null | undefined) {
  return value ? eq(column, value) : undefined;
}

export function eqOrLowercaseIfGiven(column: Column, value: string | null | undefined) {
  return value ? inArray(column, [value, value.toLowerCase()]) : undefined;
}
