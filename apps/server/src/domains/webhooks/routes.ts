import { Hono } from "hono";

import { onlyInCloud } from "../../platform/cloud";
import type { AccountEnv } from "../accounts/schema";

export function createWebhookRoutes() {
  const webhooks = new Hono<AccountEnv>()
    .get("/", (c) => c.json([]))
    .all("*", () => {
      throw onlyInCloud("Webhooks");
    });

  return new Hono<AccountEnv>().route("/webhooks", webhooks);
}
