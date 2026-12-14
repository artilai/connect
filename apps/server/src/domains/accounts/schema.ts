import { z } from "zod";

import type { accounts } from "../../platform/db/schema";
import type { AuthEnv } from "../tokens/schema";

type AccountRecord = typeof accounts.$inferSelect;

// The routes of one account hold it, once its own token signed in.
export type AccountEnv = { Variables: AuthEnv["Variables"] & { account: AccountRecord } };

// The shape is Artil Cloud's. Whoever runs the server creates every account, and every account
// sees the others, so none is private.
export const accountSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    icon: z.enum(["bot"]),
    private: z.boolean().describe("Always false: every account sees the others"),
    createdBy: z.string().describe("Whoever set the server up, who creates every account"),
    createdAt: z.date(),
  })
  .meta({ id: "Agent" });

type Account = z.infer<typeof accountSchema>;

type ToAccountOptions = { account: AccountRecord; ownerId: string };

export function toAccount({
  account: { id, name, createdAt },
  ownerId,
}: ToAccountOptions): Account {
  return { id, name, icon: "bot", private: false, createdBy: ownerId, createdAt };
}

type ToMessageUrlOptions = { baseUrl: string; accountId: string };

// An account's Message URL as a person copies it, which the server answers at /a/<id>.
export function toMessageUrl({ baseUrl, accountId }: ToMessageUrlOptions) {
  return `${baseUrl}/a/${accountId}`;
}
