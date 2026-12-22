import { z } from "zod";

import type { InboundFile, OutboundFile } from "@artil/channels/contract";
import { AppError } from "@artil/errors";
import type { Quote } from "@artil/utils/text";
import { minute, second } from "@artil/utils/time";

import { channelAddress, isDirectMessage, isEmail, isPerson } from "./conversations";
import type {
  OutgoingSlack,
  SlackEvent,
  SlackPerson,
  SlackProvider,
  SlackReaction,
  SlackTokens,
  SlackUpdates,
} from "./provider";

const api = "https://slack.com/api";

const timeout = 10 * second;

const fileTimeout = minute;

const maxQuotes = 20;

const maxDownload = 20_000_000;

const answerSchema = z.object({
  ok: z.boolean(),
  error: z.string().optional(),
  needed: z.string().optional(),
});

const botSchema = z.object({ user_id: z.string(), user: z.string(), bot_id: z.string() });

const botInfoSchema = z.object({ bot: z.object({ app_id: z.string() }) });

const connectionSchema = z.object({ url: z.string() });

const helloSchema = z.object({
  type: z.literal("hello"),
  connection_info: z.object({ app_id: z.string() }),
});

const openedSchema = z.object({ channel: z.object({ id: z.string() }) });

const postedSchema = z.object({ ts: z.string() });

const uploadSchema = z.object({ upload_url: z.string(), file_id: z.string() });

const userSchema = z.object({
  user: z.object({
    name: z.string(),
    real_name: z.string().optional(),
    is_bot: z.boolean().optional(),
    profile: z.object({ email: z.string().optional() }).optional(),
  }),
});

const memberSchema = z.object({ user: z.object({ id: z.string() }) });

// Slack sends warnings in the same place, without a cursor.
const nextPageSchema = z.object({ next_cursor: z.string().optional() }).optional();

const channelsSchema = z.object({
  channels: z.array(z.object({ id: z.string(), name: z.string() })),
  response_metadata: nextPageSchema,
});

const conversationSchema = z.object({ channel: z.object({ name: z.string() }) });

// An app's message may have no member id.
const replySchema = z.object({
  user: z.string().optional(),
  bot_profile: z.object({ name: z.string() }).optional(),
  text: z.string(),
});

const repliesSchema = z.object({
  messages: z.array(replySchema),
  response_metadata: nextPageSchema,
});

const fileSchema = z.object({
  name: z.string().optional(),
  mimetype: z.string().optional(),
  size: z.number().optional(),
  // Slack gives none for a file it no longer shows.
  url_private_download: z.string().optional(),
});

const eventSchema = z.object({
  type: z.string(),
  subtype: z.string().optional(),
  channel: z.string().optional(),
  user: z.string().optional(),
  text: z.string().optional(),
  ts: z.string().optional(),
  thread_ts: z.string().optional(),
  files: z.array(fileSchema).optional(),
});

const envelopeSchema = z.object({
  type: z.string(),
  envelope_id: z.string().optional(),
  payload: z.unknown().optional(),
});

const payloadSchema = z.object({ event: eventSchema });

type Event = z.infer<typeof eventSchema>;

type Page = { response_metadata?: { next_cursor?: string } };

type File = z.infer<typeof fileSchema>;

// Slack marks edits, deletions and the like with other subtypes.
const writtenSubtypes: ReadonlySet<string | undefined> = new Set([
  undefined,
  "file_share",
  "thread_broadcast",
]);

// Slack refuses a reaction that is on or off already, or on a message that is gone.
const settledReactions: ReadonlySet<string> = new Set([
  "already_reacted",
  "no_reaction",
  "message_not_found",
]);

// Slack takes a method's arguments as a form, with a list as JSON.
type Params = Record<string, string | undefined>;

type CallOptions<T> = { token: string; method: string; schema: z.ZodType<T>; params?: Params };

type Options = {
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  heartbeat?: number;
};

class SlackError extends Error {}

function refused(token: string) {
  return (cause: unknown): never => {
    throw cause instanceof SlackError
      ? new AppError({
          code: "invalid_input",
          message: `Slack refused the ${token}: ${cause.message}`,
          cause,
        })
      : cause;
  };
}

export function createWebApi({
  fetch = (url, init) => globalThis.fetch(url, init),
  heartbeat = 30 * second,
}: Options = {}): SlackProvider {
  function post(url: string, init: RequestInit) {
    return fetch(url, { method: "POST", ...init }).catch((cause: unknown) => {
      throw new Error("Slack could not be reached", { cause });
    });
  }

  async function call<T>({ token, method, schema, params = {} }: CallOptions<T>) {
    const form = new URLSearchParams();

    for (const [name, value] of Object.entries(params)) if (value) form.set(name, value);

    const response = await post(`${api}/${method}`, {
      headers: { authorization: `Bearer ${token}` },
      body: form,
      signal: AbortSignal.timeout(timeout),
    });

    const body: unknown = await response.json().catch(() => null);
    const answer = answerSchema.safeParse(body).data;

    if (!answer?.ok) {
      const reason = answer?.error ?? `Slack returned HTTP ${response.status}`;

      throw new SlackError(
        answer?.needed ? `${reason}: the Slack app needs the ${answer.needed} scope` : reason,
      );
    }

    return schema.parse(body);
  }

  async function* pages<T extends Page>({ params, ...options }: CallOptions<T>) {
    let cursor = "";

    do {
      const page = await call({ ...options, params: { ...params, cursor } });

      yield page;
      cursor = page.response_metadata?.next_cursor ?? "";
    } while (cursor);
  }

  async function appOfConnection(url: string) {
    const { promise, resolve, reject } = Promise.withResolvers<string>();
    const socket = new WebSocket(url);

    const timer = setTimeout(
      () => reject(new Error("Slack did not greet the connection")),
      timeout,
    );

    socket.addEventListener("message", ({ data }) => {
      try {
        const hello = helloSchema.safeParse(JSON.parse(String(data))).data;

        if (hello) resolve(hello.connection_info.app_id);
      } catch (cause) {
        reject(cause);
      }
    });

    socket.addEventListener("close", () => reject(new Error("Slack closed the connection")));
    socket.addEventListener("error", () => reject(new Error("Slack could not be reached")));

    try {
      return await promise;
    } finally {
      clearTimeout(timer);
      socket.close();
    }
  }

  async function connect({ bot, app }: SlackTokens) {
    const { user: username, bot_id: botId } = await call({
      token: bot,
      method: "auth.test",
      schema: botSchema,
    }).catch(refused("bot token"));

    // Opening a connection checks the app-level token and that the app has Socket Mode on.
    const { url } = await call({
      token: app,
      method: "apps.connections.open",
      schema: connectionSchema,
    }).catch(refused("app-level token"));

    const [{ bot: found }, connectionApp] = await Promise.all([
      call({ token: bot, method: "bots.info", schema: botInfoSchema, params: { bot: botId } }),
      appOfConnection(url),
    ]);

    if (connectionApp !== found.app_id) {
      throw new AppError({
        code: "invalid_input",
        message:
          "The bot token and the app-level token belong to different Slack apps; give both of one app",
      });
    }

    return username;
  }

  type FindPersonOptions = { token: string; user: string };

  async function findPerson({ token, user }: FindPersonOptions): Promise<SlackPerson> {
    const found = await call({
      token,
      method: "users.info",
      schema: userSchema,
      params: { user },
    }).catch(() => null);

    return {
      id: user,
      name: found ? found.user.real_name || found.user.name : null,
      email: found?.user.profile?.email ?? null,
      botUsername: found?.user.is_bot ? found.user.name : null,
    };
  }

  type FindGroupOptions = { token: string; channel: string };

  async function findGroup({ token, channel }: FindGroupOptions) {
    const found = await call({
      token,
      method: "conversations.info",
      schema: conversationSchema,
      params: { channel },
    }).catch(() => null);

    return { id: channel, name: found?.channel.name ?? null };
  }

  type DownloadOptions = { token: string; url: string; type: string };

  // Slack has the message as delivered by now, so a file it refuses must not hold the message back.
  async function download({ token, url, type }: DownloadOptions) {
    try {
      const response = await fetch(url, {
        method: "GET",
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(fileTimeout),
      });

      // Slack answers a bot without the files:read scope with its sign-in page.
      const signInPage =
        response.headers.get("content-type")?.startsWith("text/html") &&
        !type.startsWith("text/html");

      if (!response.ok || signInPage) return null;

      return new Uint8Array(await response.arrayBuffer());
    } catch {
      return null;
    }
  }

  type DownloadFilesOptions = { token: string; files: File[] };

  function downloadFiles({ token, files }: DownloadFilesOptions) {
    return Promise.all(
      files.map(async (file): Promise<InboundFile> => {
        const type = file.mimetype ?? "application/octet-stream";
        const size = file.size ?? 0;
        const url = file.url_private_download;
        const content = url && size <= maxDownload ? await download({ token, url, type }) : null;

        return { name: file.name ?? "file", type, size: content?.byteLength ?? size, content };
      }),
    );
  }

  type FindQuotesOptions = {
    token: string;
    botId: string;
    channel: string;
    thread: string;
    ts: string;
  };

  async function findQuotes({ token, botId, channel, thread, ts }: FindQuotesOptions) {
    const replies = pages({
      token,
      method: "conversations.replies",
      schema: repliesSchema,
      params: { channel, ts: thread, latest: ts, limit: "999" },
    });

    const threadPages = await Array.fromAsync(replies).catch(() => []);
    const messages = threadPages.flatMap((page) => page.messages);

    const unheard = messages.slice(messages.findLastIndex(({ user }) => user === botId) + 1);

    return Promise.all(
      unheard
        .filter(({ text }) => text)
        .slice(-maxQuotes)
        .map(async ({ user, bot_profile: app, text }): Promise<Quote> => ({
          fromName: user ? (await findPerson({ token, user })).name : (app?.name ?? null),
          text: unescaped(text),
        })),
    );
  }

  type Bot = { id: string; username: string };

  type ReadOptions = { bot: Bot; token: string; event: Event };

  // Slack sends a mention in a direct message as a message too, so only the message counts there.
  async function read({ bot, token, event }: ReadOptions): Promise<SlackEvent[]> {
    const { type, subtype, channel, user, ts, thread_ts: threadTs } = event;

    if (!channel || !user || !ts || user === bot.id || !writtenSubtypes.has(subtype)) return [];

    const direct = isDirectMessage(channel);

    if (type !== (direct ? "message" : "app_mention")) return [];

    const inChannelThread = !direct && threadTs && threadTs !== ts;

    const [sender, group, files, quotes] = await Promise.all([
      findPerson({ token, user }),
      direct ? null : findGroup({ token, channel }),
      downloadFiles({ token, files: event.files ?? [] }),
      inChannelThread ? findQuotes({ token, botId: bot.id, channel, thread: threadTs, ts }) : [],
    ]);

    return [
      {
        type: "received",
        message: {
          id: formatId({ conversation: channel, ts }),
          botUsername: bot.username,
          group,
          sender,
          text: unescaped(event.text ?? ""),
          files,
          quotes,
          thread: formatId({ conversation: channel, ts: threadTs ?? ts }),
        },
      },
    ];
  }

  type ListenOptions = {
    url: string;
    signal: AbortSignal;
    onEvent: (event: Event) => Promise<void>;
  };

  // Slack waits three seconds, so each envelope is acknowledged before its event is taken.
  function listen({ url, signal, onEvent }: ListenOptions) {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const socket = new WebSocket(url);
    let open = true;
    let heard = true;
    let taking = Promise.resolve();

    // Slack answers each ping, so a connection silent for a whole beat is dead.
    const beat = setInterval(() => {
      if (!heard) return end(new Error("Slack stopped answering"));

      heard = false;

      if (socket.readyState === WebSocket.OPEN) socket.ping();
    }, heartbeat);

    // Closing the socket ends it again, so only the first end counts.
    function end(cause?: unknown) {
      if (!open) return;

      open = false;
      clearInterval(beat);
      signal.removeEventListener("abort", stop);
      socket.close();
      void taking.then(() => (cause ? reject(cause) : resolve()));
    }

    function stop() {
      end();
    }

    function take(data: string) {
      const { type, envelope_id: envelopeId, payload } = envelopeSchema.parse(JSON.parse(data));

      if (type === "disconnect") return end();

      if (!envelopeId) return;

      socket.send(JSON.stringify({ envelope_id: envelopeId }));

      const event = type === "events_api" ? payloadSchema.safeParse(payload).data?.event : null;

      if (event) taking = taking.then(() => onEvent(event)).catch(end);
    }

    signal.addEventListener("abort", stop, { once: true });

    socket.addEventListener("pong", () => {
      heard = true;
    });

    socket.addEventListener("message", ({ data }) => {
      heard = true;

      if (!open) return;

      try {
        take(String(data));
      } catch (cause) {
        end(cause);
      }
    });

    socket.addEventListener("close", () => end(new Error("Slack closed the connection")));
    socket.addEventListener("error", () => end(new Error("Slack could not be reached")));

    if (signal.aborted) end();

    return promise;
  }

  async function start({ tokens, signal, onEvents }: SlackUpdates) {
    const { user_id: id, user: username } = await call({
      token: tokens.bot,
      method: "auth.test",
      schema: botSchema,
    });

    const bot = { id, username };

    while (!signal.aborted) {
      const { url } = await call({
        token: tokens.app,
        method: "apps.connections.open",
        schema: connectionSchema,
      });

      await listen({
        url,
        signal,
        onEvent: async (event) => onEvents(await read({ bot, token: tokens.bot, event })),
      });
    }
  }

  type ChannelNamedOptions = { token: string; name: string };

  async function channelNamed({ token, name }: ChannelNamedOptions) {
    const botChannels = pages({
      token,
      method: "users.conversations",
      schema: channelsSchema,
      params: { types: "public_channel,private_channel", exclude_archived: "true", limit: "999" },
    });

    for await (const { channels } of botChannels) {
      const named = channels.find((channel) => channelAddress(channel.name) === name);

      if (named) return named.id;
    }

    throw new Error(`The bot is not in ${name}; invite it there with /invite`);
  }

  type MemberByEmailOptions = { token: string; email: string };

  async function memberByEmail({ token, email }: MemberByEmailOptions) {
    const { user } = await call({
      token,
      method: "users.lookupByEmail",
      schema: memberSchema,
      params: { email },
    });

    return user.id;
  }

  type OpenConversationOptions = { token: string; to: string };

  async function openConversation({ token, to }: OpenConversationOptions) {
    if (to.startsWith("#")) return channelNamed({ token, name: to });

    const person = isEmail(to) ? await memberByEmail({ token, email: to }) : to;

    if (!isPerson(person)) return to;

    const { channel } = await call({
      token,
      method: "conversations.open",
      schema: openedSchema,
      params: { users: person },
    });

    return channel.id;
  }

  type UploadOptions = {
    token: string;
    conversation: string;
    thread: string | undefined;
    files: OutboundFile[];
  };

  async function upload({ token, conversation, thread, files }: UploadOptions) {
    const uploaded = await Promise.all(
      files.map(async ({ name, type, content }) => {
        const { upload_url: uploadUrl, file_id: id } = await call({
          token,
          method: "files.getUploadURLExternal",
          schema: uploadSchema,
          params: { filename: name, length: String(content.byteLength) },
        });

        const response = await post(uploadUrl, {
          body: new Blob([content], { type }),
          signal: AbortSignal.timeout(fileTimeout),
        });

        if (!response.ok) throw new Error(`Slack returned HTTP ${response.status} for ${name}`);

        return { id, title: name };
      }),
    );

    await call({
      token,
      method: "files.completeUploadExternal",
      schema: z.object({}),
      params: { files: JSON.stringify(uploaded), channel_id: conversation, thread_ts: thread },
    });
  }

  async function send({ token, to, text, files, replyTo, thread }: OutgoingSlack) {
    const conversation = await openConversation({ token, to });
    const threadTs = findThread({ conversation, replyTo, thread });

    const { ts } = await call({
      token,
      method: "chat.postMessage",
      schema: postedSchema,
      params: { channel: conversation, markdown_text: text, thread_ts: threadTs },
    });

    if (files.length > 0) await upload({ token, conversation, thread: threadTs, files });

    return {
      id: formatId({ conversation, ts }),
      thread: formatId({ conversation, ts: threadTs ?? ts }),
    };
  }

  async function react({ token, id, name, on }: SlackReaction) {
    const message = readId(id);

    if (!message) return;

    await call({
      token,
      method: on ? "reactions.add" : "reactions.remove",
      schema: z.object({}),
      params: { channel: message.conversation, timestamp: message.ts, name },
    }).catch((cause: unknown) => {
      if (cause instanceof SlackError && settledReactions.has(cause.message)) return;

      throw cause;
    });
  }

  return { connect, start, send, react };
}

type FormatIdOptions = { conversation: string; ts: string };

// Slack tells a conversation's messages apart by their timestamps.
function formatId({ conversation, ts }: FormatIdOptions) {
  return `${conversation}:${ts}`;
}

function readId(id: string) {
  const [conversation, ts] = id.split(":");

  return conversation && ts ? { conversation, ts } : undefined;
}

type FindThreadOptions = { conversation: string; replyTo: string | null; thread: string | null };

function findThread({ conversation, replyTo, thread }: FindThreadOptions) {
  const answered = thread ? readId(thread) : undefined;

  if (answered?.conversation !== conversation) return undefined;

  return isDirectMessage(conversation) && replyTo === thread ? undefined : answered.ts;
}

// Slack escapes &, < and > in what people write.
function unescaped(text: string) {
  return text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
}
