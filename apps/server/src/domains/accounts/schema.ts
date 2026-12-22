import { z } from "zod";

import type { accounts } from "../../platform/db/schema";
import { runtimeSchema, type Runtime } from "../connections/schema";
import type { AuthEnv } from "../tokens/schema";

export type AccountRecord = typeof accounts.$inferSelect;

// The routes of one account hold it, once its own token signed in.
export type AccountEnv = { Variables: AuthEnv["Variables"] & { account: AccountRecord } };

export const avatarSchema = z
  .object({
    figure: z.string().describe("The figure's name, like circle"),
    color: z.string().describe("The color's name, like blue"),
  })
  .meta({ id: "Avatar" });

type Avatar = z.infer<typeof avatarSchema>;

// The server draws no pictures, so every account has the same avatar.
export const accountAvatar: Avatar = { figure: "circle", color: "blue" };

// The shape is Artil Cloud's. Whoever runs the server creates every account, and every account
// sees the others, so none is private.
export const accountSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    icon: z.enum(["bot"]),
    avatar: avatarSchema,
    private: z.boolean().describe("Always false: every account sees the others"),
    createdBy: z.string().describe("Whoever set the server up, who creates every account"),
    createdAt: z.date(),
    runtime: runtimeSchema
      .nullable()
      .describe("Where the agent runs: the client connected to it; null before any connects"),
  })
  .meta({ id: "Agent" });

type Account = z.infer<typeof accountSchema>;

type ToAccountOptions = { account: AccountRecord; ownerId: string; runtime: Runtime | null };

export function toAccount({
  account: { id, name, createdAt },
  ownerId,
  runtime,
}: ToAccountOptions): Account {
  return {
    id,
    name,
    icon: "bot",
    avatar: accountAvatar,
    private: false,
    createdBy: ownerId,
    createdAt,
    runtime,
  };
}

type ToMessageUrlOptions = { baseUrl: string; accountId: string };

// An account's Message URL as a person copies it, which the server answers at /a/<id>.
export function toMessageUrl({ baseUrl, accountId }: ToMessageUrlOptions) {
  return `${baseUrl}/a/${accountId}`;
}
