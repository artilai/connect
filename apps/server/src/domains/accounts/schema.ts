import { z } from "zod";

import type { accounts } from "../../platform/db/schema";
import { runtimeSchema, type Runtime } from "../connections/schema";
import type { AuthEnv } from "../tokens/schema";

export type AccountRecord = typeof accounts.$inferSelect;

export type AccountEnv = { Variables: AuthEnv["Variables"] & { account: AccountRecord } };

export const avatarSchema = z
  .object({
    figure: z.string().describe("The figure's name, like circle"),
    color: z.string().describe("The color's name, like blue"),
  })
  .meta({ id: "Avatar" });

type Avatar = z.infer<typeof avatarSchema>;

export const accountAvatar: Avatar = { figure: "circle", color: "blue" };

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

export function toMessageUrl({ baseUrl, accountId }: ToMessageUrlOptions) {
  return `${baseUrl}/a/${accountId}`;
}
