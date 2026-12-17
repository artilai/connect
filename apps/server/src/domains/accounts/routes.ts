import { Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";

import { jsonResponse } from "../../platform/http/openapi";
import type { ConnectionsService } from "../connections/service";
import type { AuthEnv } from "../tokens/schema";
import { loadAccount } from "./middleware";
import { accountSchema, toAccount, type AccountRecord } from "./schema";
import type { AccountsService } from "./service";

const tags = ["Agents"];

const docs = {
  list: describeRoute({
    tags,
    operationId: "listAgents",
    summary: "List agents",
    description: "List the server's agents.",
    responses: { 200: jsonResponse("The agents", z.array(accountSchema)) },
  }),
  read: describeRoute({
    tags,
    operationId: "readAgent",
    summary: "Read an agent",
    responses: { 200: jsonResponse("The agent", accountSchema) },
  }),
};

type CreateAccountRoutesOptions = {
  accounts: AccountsService;
  connections: ConnectionsService;
  ownerId: string;
};

export function createAccountRoutes({
  accounts,
  connections,
  ownerId,
}: CreateAccountRoutesOptions) {
  function withRuntime(account: AccountRecord) {
    return toAccount({ account, ownerId, runtime: connections.findRuntime(account.id) });
  }

  return new Hono<AuthEnv>()
    .get("/", docs.list, (c) => c.json(accounts.list().map(withRuntime)))
    .get("/:id", docs.read, loadAccount(accounts), (c) => c.json(withRuntime(c.var.account)));
}
