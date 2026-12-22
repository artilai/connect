import { expect, test } from "bun:test";

import { z } from "zod";

import { connectClient, createTestServer, listen } from "./testing";

test("tells an account who it signs in as, the way the CLI reads Artil Cloud", async () => {
  const server = await createTestServer();
  const codex = server.account("Codex");

  const me = await (await codex.call("/api/me")).json();

  expect(me).toEqual({
    kind: "identity",
    identityId: codex.id,
    signedInBy: expect.any(String),
    orgId: expect.any(String),
    workspace: { name: "test" },
    agent: { id: codex.id, name: "Codex" },
  });
});

test("reads every account as shared and created by whoever runs the server", async () => {
  const server = await createTestServer();
  const codex = server.account("Codex");
  const claude = server.account("Claude");

  const { signedInBy } = z
    .object({ signedInBy: z.string() })
    .parse(await (await codex.call("/api/me")).json());

  const shared = { private: false, createdBy: signedInBy };

  expect(await (await codex.call("/api/agents")).json()).toEqual([
    expect.objectContaining({ id: codex.id, ...shared }),
    expect.objectContaining({ id: claude.id, ...shared }),
  ]);
  expect(await (await codex.call(`/api/agents/${codex.id}`)).json()).toMatchObject({
    id: codex.id,
    ...shared,
  });
});

test("reads where each agent runs: nowhere, then the client connected to it", async () => {
  const server = await createTestServer();
  const codex = server.account("Codex");

  async function readRuntime() {
    const agent = await (await codex.call(`/api/agents/${codex.id}`)).json();

    return z.object({ runtime: z.unknown() }).parse(agent).runtime;
  }

  expect(await readRuntime()).toBeNull();

  await connectClient(codex, "Codex CLI");

  const runtime = { kind: "client", client: "Codex CLI", machine: "test machine" };

  expect(await readRuntime()).toEqual({ ...runtime, listening: false });

  const stream = await listen(codex, "Codex CLI");

  expect(await readRuntime()).toEqual({ ...runtime, listening: true });
  expect(await (await codex.call("/api/agents")).json()).toEqual([
    expect.objectContaining({ id: codex.id, runtime: { ...runtime, listening: true } }),
  ]);

  stream.close();
});

test("gives every account an avatar, the way the cloud's clients read one", async () => {
  const server = await createTestServer();
  const codex = server.account("Codex");
  const agent = expect.objectContaining({ avatar: { figure: "circle", color: "blue" } });

  expect(await (await codex.call(`/api/agents/${codex.id}`)).json()).toEqual(agent);
  expect(await (await codex.call("/api/agents")).json()).toEqual([agent]);
  expect(await (await codex.call("/api/team")).json()).toEqual([agent]);
});

test("lists the team with each account's addresses and whether it listens", async () => {
  const server = await createTestServer();
  const codex = server.account("Codex");
  const claude = server.account("Claude");

  await server.connectAddress({ account: codex, word: "codex" });

  const team = await (await codex.call("/api/team")).json();

  // Every account has its address by itself on each channel that connects none, its id.
  function ownAddresses(id: string) {
    return [
      { channel: "forum", value: id },
      { channel: "url", value: id },
    ];
  }

  expect(team).toEqual([
    expect.objectContaining({
      id: codex.id,
      kind: "agent",
      name: "Codex",
      addresses: [{ channel: "test", value: "@codex" }, ...ownAddresses(codex.id)],
      listening: false,
    }),
    expect.objectContaining({
      name: "Claude",
      addresses: ownAddresses(claude.id),
      listening: false,
    }),
  ]);
});

test("lists the server's channels with the words and limits a client works with", async () => {
  const server = await createTestServer();
  const codex = server.account("Codex");

  const channels = await (await codex.call(`/api/agents/${codex.id}/channels`)).json();

  expect(channels).toEqual([
    {
      kind: "test",
      name: "Test",
      labels: {
        address: "word",
        contact: "name, @handle or -group",
        token: "word, which names the address @word",
      },
      limits: { recipients: 1, text: 100, files: 2, fileSize: 10 },
      shared: false,
    },
    {
      kind: "forum",
      name: "Forum",
      labels: { address: "account id", contact: "topic number or account name" },
      limits: { recipients: 10, text: 32_000, files: 10 },
      shared: true,
    },
    {
      kind: "url",
      name: "Message URL",
      labels: { address: "account id", contact: "account name or id" },
      limits: { recipients: 1, text: 2000, files: 10 },
      shared: false,
    },
  ]);
});

test("sends on a channel by any kind the server has, and says where the rest are", async () => {
  const server = await createTestServer();
  const codex = server.account("Codex");

  await server.connectAddress({ account: codex, word: "codex" });

  async function send(channel: string) {
    const response = await codex.json(`/api/agents/${codex.id}/messages`, {
      channel,
      to: ["@ada"],
      text: "Hi",
    });

    return { status: response.status, body: await response.json() };
  }

  expect(await send("test")).toMatchObject({ status: 201, body: { channel: "test" } });
  expect(await send("email")).toMatchObject({
    status: 403,
    body: { error: { message: "Email is only in Artil Cloud (artil.ai)" } },
  });
  expect(await send("slack")).toMatchObject({
    status: 400,
    body: { error: { message: "This server has no slack channel" } },
  });
});

test("keeps an account's own routes to its own token", async () => {
  const server = await createTestServer();
  const codex = server.account("Codex");
  const claude = server.account("Claude");

  expect((await codex.call(`/api/agents/${codex.id}`)).status).toBe(200);
  expect((await codex.call(`/api/agents/${claude.id}/messages`)).status).toBe(404);
  expect((await server.call(`/api/agents/${codex.id}`)).status).toBe(401);
});

test("signs a token out", async () => {
  const server = await createTestServer();
  const codex = server.account("Codex");

  expect((await codex.call("/api/me/token", { method: "DELETE" })).status).toBe(204);
  expect((await codex.call("/api/me")).status).toBe(401);
});

test("reads as having no webhooks, and says the rest is in Artil Cloud", async () => {
  const server = await createTestServer();
  const codex = server.account("Codex");

  expect(await (await codex.call(`/api/agents/${codex.id}/webhooks`)).json()).toEqual([]);

  const webhook = await codex.json(`/api/agents/${codex.id}/webhooks`, { url: "https://a.test" });

  expect(webhook.status).toBe(403);
  expect(await webhook.json()).toMatchObject({
    error: { code: "forbidden", message: expect.stringContaining("only in Artil Cloud") },
  });

  const email = await codex.json(`/api/agents/${codex.id}/messages`, {
    channel: "email",
    to: ["ada@example.com"],
    text: "Hi",
  });

  expect(email.status).toBe(403);
  expect((await codex.call(`/api/agents/${codex.id}/messages?channel=sms`)).status).toBe(403);
});

test("answers only at its own addresses", async () => {
  const server = await createTestServer();

  const response = await server.app.request("/api/health", { headers: { host: "evil.test" } });

  expect(response.status).toBe(403);
  expect((await server.call("/api/health")).status).toBe(200);
});

test("describes the API it answers", async () => {
  const server = await createTestServer();
  const described = await server.call("/api/openapi.json");
  const spec = z.object({ paths: z.record(z.string(), z.unknown()) }).parse(await described.json());

  expect(Object.keys(spec.paths)).toEqual(
    expect.arrayContaining(["/me", "/team", "/agents/{id}/messages", "/agents/{id}/events/stream"]),
  );
});
