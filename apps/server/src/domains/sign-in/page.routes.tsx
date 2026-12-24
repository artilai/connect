/** @jsxImportSource hono/jsx */
import { Hono } from "hono";
import { csrf } from "hono/csrf";
import { z } from "zod";

import type { Hosts } from "../../platform/http/hosts";
import type { AccountsService } from "../accounts/service";
import { ExpiredPage, SignInPage } from "./page";
import type { PasswordCheck } from "./password";
import type { SignInRecord } from "./schema";
import type { SignInsService } from "./service";

const decisionSchema = z.object({
  decision: z.enum(["allow", "deny"]),
  account: z.string().optional(),
  password: z.string().optional(),
});

type CreateSignInPageRoutesOptions = {
  signIns: SignInsService;
  accounts: AccountsService;
  password: PasswordCheck;
  hosts: Hosts;
};

function describeClient({ kind, clientName }: SignInRecord) {
  return kind === "cli" ? `The artil CLI on ${clientName}` : clientName;
}

export function createSignInPageRoutes({
  signIns,
  accounts,
  password,
  hosts,
}: CreateSignInPageRoutesOptions) {
  type RenderPageOptions = {
    signIn: SignInRecord;
    selectedAccountId?: string;
    error?: string;
  };

  async function renderPage({ signIn, selectedAccountId, error }: RenderPageOptions) {
    return (
      <SignInPage
        client={describeClient(signIn)}
        redirectHost={new URL(signIn.redirectUri).host || signIn.redirectUri}
        accounts={accounts.list()}
        selectedAccountId={selectedAccountId}
        askPassword={await password.required()}
        error={error}
      />
    );
  }

  type RedirectUrlOptions = {
    signIn: SignInRecord;
    origin: string;
    params: Record<string, string>;
  };

  function redirectUrl({ signIn, origin, params }: RedirectUrlOptions) {
    const redirect = new URL(signIn.redirectUri);

    if (signIn.state !== null) redirect.searchParams.set("state", signIn.state);

    if (signIn.kind === "oauth") redirect.searchParams.set("iss", origin);

    for (const [name, value] of Object.entries(params)) redirect.searchParams.set(name, value);

    return redirect.href;
  }

  return new Hono()
    .use(async (c, next) => {
      c.header("Cache-Control", "no-store");
      c.header("X-Frame-Options", "DENY");
      await next();
    })
    .get("/:id", async (c) => {
      const signIn = signIns.findPending(c.req.param("id"));

      if (!signIn) return c.html(<ExpiredPage />, 404);

      const account = c.req.query("account");

      const selectedAccountId = account ? accounts.findByIdOrName(account)?.id : undefined;

      return c.html(await renderPage({ signIn, selectedAccountId }));
    })
    .post(
      "/:id",
      csrf({ origin: (origin, c) => origin === hosts.requestOrigin(c.req.raw) }),
      async (c) => {
        const signIn = signIns.findPending(c.req.param("id"));

        if (!signIn) return c.html(<ExpiredPage />, 404);

        const form = decisionSchema.safeParse(await c.req.parseBody());
        const origin = hosts.requestOrigin(c.req.raw);

        if (!form.success || form.data.decision === "deny") {
          signIns.deny(signIn.id);

          return c.redirect(
            redirectUrl({ signIn, origin, params: { error: "access_denied" } }),
            303,
          );
        }

        const account = form.data.account ? accounts.findById(form.data.account) : undefined;

        if (!account)
          return c.html(
            await renderPage({ signIn, selectedAccountId: undefined, error: "Choose an account" }),
            400,
          );

        const passwordResult = await password.check(form.data.password ?? "");

        if (passwordResult !== "right") {
          const error =
            passwordResult === "wrong"
              ? "Wrong password. Try again."
              : "Too many wrong passwords. Wait a minute, then try again.";

          return c.html(
            await renderPage({ signIn, selectedAccountId: account.id, error }),
            passwordResult === "wrong" ? 401 : 429,
          );
        }

        const code = signIns.approve({ id: signIn.id, accountId: account.id });

        if (!code) return c.html(<ExpiredPage />, 404);

        return c.redirect(redirectUrl({ signIn, origin, params: { code } }), 303);
      },
    );
}
