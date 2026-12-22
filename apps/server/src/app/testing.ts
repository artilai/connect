import { fileURLToPath } from "node:url";

import { z } from "zod";

import {
  Channel,
  type ChannelEvent,
  contractVersion,
  type HandleWebhookOptions,
  type InboundFile,
  type ReceiptOptions,
  type SendOptions,
  type StartOptions,
} from "@artil/channels/contract";
import { AppError } from "@artil/errors";
import { channel as forumChannel } from "@artil/forum-channel";

import { createReceivers } from "../domains/channels/receivers";
import type { ChannelKind } from "../domains/channels/schema";
import type { Event } from "../domains/events/schema";
import { createPasswordCheck, hashPassword } from "../domains/sign-in/password";
import { pkceChallenge, randomSecret } from "../platform/crypto";
import { openDatabase } from "../platform/db/connection";
import { createHosts } from "../platform/http/hosts";
import { createMemoryStore } from "../platform/storage";
import { createApp } from "./http";
import { createServices } from "./services";

const migrationsFolder = fileURLToPath(new URL("../../migrations", import.meta.url));

export const origin = "http://localhost:4747";

type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };

const testInboundSchema = z.object({
  id: z.string(),
  to: z.array(z.string()),
  from: z.string(),
  text: z.string().default(""),
  username: z.string().nullable().default(null),
  group: z.object({ address: z.string(), name: z.string().nullable() }).optional(),
  replyTo: z.string().optional(),
  thread: z.string().optional(),
});

type TestInbound = z.input<typeof testInboundSchema> & { files?: InboundFile[] };

type TestReceipt = "read" | "answered";

export const testWebhookHeader = "x-test-secret";

class TestChannel extends Channel {
  readonly kind = "test";

  readonly name = "Test";

  readonly labels = {
    address: "word",
    contact: "name, @handle or -group",
    token: "word, which names the address @word",
  };

  override readonly limits = { recipients: 1, text: 100, files: 2, fileSize: 10 };

  readonly sent: SendOptions[] = [];

  readonly receipts: (ReceiptOptions & { receipt: TestReceipt })[] = [];

  down = false;

  readDelay: Promise<void> | undefined;

  readonly started: Promise<void>[] = [];

  readonly #queued = new Map<string, ChannelEvent[]>();

  queue(word: string, inbound: TestInbound) {
    this.#queued.set(word, [...(this.#queued.get(word) ?? []), toTestEvent(inbound)]);
  }

  override async connect(token: string) {
    return `@${token}`;
  }

  override parseSender(input: string) {
    return /^(?:@?\w+|-\d+)$/v.test(input.trim()) ? input.trim().toLowerCase() : null;
  }

  override parseRecipient(input: string) {
    return this.parseSender(input);
  }

  override recipientWritesFirst(recipient: string) {
    return !recipient.startsWith("@");
  }

  override start({ token, receive }: StartOptions) {
    const events = this.#queued.get(token) ?? [];

    this.#queued.delete(token);

    const handedOver = receive(events);

    this.started.push(handedOver);

    return handedOver;
  }

  override async handleWebhook(request: Request, { webhookSecret, receive }: HandleWebhookOptions) {
    if (request.headers.get(testWebhookHeader) !== webhookSecret) {
      throw new AppError({ code: "unauthorized", message: "Invalid webhook secret" });
    }

    await receive([toTestEvent(testInboundSchema.parse(await request.json()))]);

    return new Response(null, { status: 204 });
  }

  async send(options: SendOptions) {
    if (this.down) throw new Error("The provider is down");

    this.sent.push(options);

    const id = `out-${this.sent.length}`;

    return { id, thread: options.message.thread ?? id };
  }

  override async markRead(options: ReceiptOptions) {
    await this.readDelay;

    this.#show("read", options);
  }

  override async markAnswered(options: ReceiptOptions) {
    this.#show("answered", options);
  }

  #show(receipt: TestReceipt, options: ReceiptOptions) {
    if (this.down) throw new Error("The provider is down");

    this.receipts.push({ receipt, ...options });
  }
}

function toTestEvent({ files = [], ...inbound }: TestInbound): ChannelEvent {
  const { id, to, from, text, username, group, replyTo, thread } = testInboundSchema.parse(inbound);

  return {
    type: "message.received",
    message: {
      id,
      to,
      from: { address: from, name: null, username, verified: true },
      group,
      text,
      files,
      replyTo,
      thread,
    },
  };
}

const contractPath = fileURLToPath(
  new URL("../../../../packages/channels/src/contract.ts", import.meta.url),
);

export function channelModule(kind: string, builtFor = contractVersion) {
  return `import { Channel } from ${JSON.stringify(contractPath)};

class EchoChannel extends Channel {
  contractVersion = ${builtFor};
  kind = ${JSON.stringify(kind)};
  name = "Echo";
  labels = { address: "echo address", contact: "name" };

  async connect(token) {
    return "echo:" + token;
  }

  tokenParts(account) {
    return [
      { label: "first word", guide: "Think of two words for " + account + "." },
      { label: "second word" },
    ];
  }

  async send() {
    return { id: "1" };
  }
}

export const channel = new EchoChannel();
`;
}

export function createTestChannel() {
  return new TestChannel();
}

export async function findFreePort() {
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = probe.port ?? 0;

  await probe.stop(true);

  return port;
}

type CreateTestServerOptions = {
  password?: string;
  publicUrl?: string;
  files?: boolean;
};

type CallOptions = RequestInit & { token?: string };

const secret = "secret-of-the-test-server-of-at-least-32-chars";

export async function createTestServer({
  password,
  publicUrl,
  files = true,
}: CreateTestServerOptions = {}) {
  const database = openDatabase({ path: ":memory:", migrationsFolder, secret });
  const testChannel = new TestChannel();
  const memory = createMemoryStore();
  const baseUrl = publicUrl ?? origin;
  const hashed = password ? await hashPassword(password) : null;

  const channels = new Map<ChannelKind, Channel>([
    ["test", testChannel],
    [forumChannel.kind, forumChannel],
  ]);

  const logs: string[] = [];

  const services = createServices({
    db: database.db,
    secret,
    baseUrl,
    publicUrl,
    store: files ? memory.store : undefined,
    channels,
    log: (line) => logs.push(line),
  });

  const app = createApp({
    services,
    hosts: createHosts({ publicUrl }),
    password: createPasswordCheck({ hash: async () => hashed }),
    workspace: { id: crypto.randomUUID(), name: "test", ownerId: crypto.randomUUID() },
    log: () => {},
  });

  const host = new URL(baseUrl).host;

  function call(path: string, { token, headers, ...init }: CallOptions = {}) {
    const merged = new Headers(headers);

    merged.set("host", host);

    if (token) merged.set("authorization", `Bearer ${token}`);

    return app.request(path, { ...init, headers: merged });
  }

  function account(name: string) {
    const created = services.accounts.create(name);
    const token = services.tokens.issue({ accountId: created.id, name: `${name}'s client` });

    return {
      ...created,
      token,
      call: (path: string, init: CallOptions = {}) => call(path, { ...init, token }),
      json: (path: string, body: Json) =>
        call(path, {
          method: "POST",
          token,
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
    };
  }

  type ConnectAddressOptions = { account: TestAccountRecord; word: string };

  async function connectAddress({ account: owner, word }: ConnectAddressOptions) {
    const { address } = await services.addresses.connect({
      accountId: owner.id,
      kind: "test",
      token: word,
    });

    return address.value;
  }

  async function deliverQueued() {
    const receivers = createReceivers({
      channel: testChannel,
      webhookUrl: services.channels.webhookUrl("test"),
      webhookSecret: services.channels.webhookSecret("test"),
      addresses: services.addresses,
      receive: services.messages.receive,
      log: () => {},
    });

    receivers.sync();
    await Promise.all(testChannel.started.splice(0));
    receivers.stop();
  }

  return {
    services,
    logs,
    app,
    call,
    account,
    testChannel,
    connectAddress,
    deliverQueued,
    memory,
    database,
  };
}

type TestAccountRecord = { id: string };

export type TestServer = Awaited<ReturnType<typeof createTestServer>>;

export type TestAccount = ReturnType<TestServer["account"]>;

export function pkce() {
  const verifier = randomSecret();

  return { verifier, challenge: pkceChallenge(verifier) };
}

type StreamedEvent = Omit<Event, "createdAt"> & { createdAt: string };

export async function connectClient(account: TestAccount, client = "test client") {
  const response = await account.call(`/api/agents/${account.id}/connection`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client, machine: "test machine" }),
  });

  return z.object({ id: z.uuid() }).parse(await response.json()).id;
}

export async function openStream(account: TestAccount, query = "") {
  const controller = new AbortController();

  const response = await account.call(`/api/agents/${account.id}/events/stream${query}`, {
    signal: controller.signal,
  });

  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
  let buffered = "";

  async function next(): Promise<StreamedEvent> {
    while (!buffered.includes("\n\n")) {
      const chunk = await reader?.read();

      if (!chunk || chunk.done) throw new Error("The stream ended");

      buffered += chunk.value;
    }

    const end = buffered.indexOf("\n\n");
    const block = buffered.slice(0, end);

    buffered = buffered.slice(end + 2);

    const data = block
      .split("\n")
      .find((line) => line.startsWith("data: "))
      ?.slice("data: ".length);

    // SAFETY: the server writes each event's data as an Event in JSON, with its date as a string.
    return data ? (JSON.parse(data) as StreamedEvent) : next();
  }

  return {
    response,
    next,

    close() {
      controller.abort();
    },
  };
}

export async function listen(account: TestAccount, client = "test client") {
  const connectionId = await connectClient(account, client);

  return { ...(await openStream(account, `?connection=${connectionId}`)), connectionId };
}
