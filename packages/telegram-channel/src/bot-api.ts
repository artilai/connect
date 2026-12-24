import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import type { InboundFile, OutboundFile } from "@artil/channels/contract";
import { AppError } from "@artil/errors";
import { minute, second } from "@artil/utils/time";

import {
  describeFiles,
  formatId,
  isForBot,
  type IsForBotOptions,
  type Message,
  messageSchema,
  readId,
  toInbound,
} from "./message";
import type {
  OutgoingTelegram,
  TelegramEvent,
  TelegramProvider,
  TelegramReaction,
  TelegramUpdates,
} from "./provider";

const api = "https://api.telegram.org";

const timeout = 10 * second;

const fileTimeout = minute;

const pollSeconds = 50;

const pollTimeout = (pollSeconds + 10) * second;

const maxCaption = 1024;

// Telegram sends an album as one message per file, right after another.
const albumWindow = minute;

const tokenPattern = /^\d+:[\w\-]+$/v;

const secretHeader = "x-telegram-bot-api-secret-token";

const answerSchema = z.object({
  ok: z.boolean(),
  result: z.unknown().optional(),
  description: z.string().optional(),
});

const botSchema = z.object({ username: z.string().min(1) });

const sentSchema = z.object({ message_id: z.number(), chat: z.object({ id: z.number() }) });

// Telegram gives no path for a file too big for bots.
const storedSchema = z.object({ file_path: z.string().optional() });

const updateSchema = z.object({ message: messageSchema.optional() });

// Asking Telegram past an update's id confirms it.
const updatesSchema = z.array(updateSchema.extend({ update_id: z.number() }));

const groupTypes: ReadonlySet<string> = new Set(["group", "supergroup"]);

type Webhook = { url: string; secret_token: string; allowed_updates: string[] };

type UpdatesRequest = { offset: number; timeout: number; allowed_updates: string[] };

type ReplyParameters = { message_id: number; allow_sending_without_reply: true };

type MessageRequest = {
  chat_id: number | string;
  text: string;
  reply_parameters?: ReplyParameters;
};

// A Telegram bot reacts with one emoji at most, and an empty list takes it off.
type ReactionRequest = {
  chat_id: number;
  message_id: number;
  reaction: { type: "emoji"; emoji: string }[];
};

type FileRequest = { file_id: string };

type CallOptions<T> = {
  token: string;
  method: string;
  schema: z.ZodType<T>;
  body?: Webhook | UpdatesRequest | MessageRequest | ReactionRequest | FileRequest | FormData;
  signal?: AbortSignal;
};

type Options = {
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
};

class TelegramError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function createBotApi({
  fetch = (url, init) => globalThis.fetch(url, init),
}: Options = {}): TelegramProvider {
  const taggedAlbums = new Map<string, number>();

  // Telegram puts an album's caption, and so the tag, on one of its files.
  function isForBotInGroup({ bot, message }: IsForBotOptions) {
    const now = Date.now();

    for (const [album, until] of taggedAlbums) if (until <= now) taggedAlbums.delete(album);

    const album =
      message.media_group_id && `${bot.toLowerCase()}:${message.chat.id}:${message.media_group_id}`;

    if (isForBot({ bot, message })) {
      if (album) taggedAlbums.set(album, now + albumWindow);

      return true;
    }

    return album ? taggedAlbums.has(album) : false;
  }

  function secretFor(secret: string, bot: string) {
    return createHmac("sha256", secret).update(bot).digest("base64url");
  }

  async function call<T>({ token, method, schema, body, signal }: CallOptions<T>) {
    const timeoutSignal = AbortSignal.timeout(
      method === "getUpdates" ? pollTimeout : body instanceof FormData ? fileTimeout : timeout,
    );

    const init: RequestInit = {
      method: "POST",
      signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal,
      ...(body instanceof FormData
        ? { body }
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }),
    };

    // The token sits in the URL, so an error must not carry the URL along.
    const response = await fetch(`${api}/bot${token}/${method}`, init).catch(() => {
      throw new Error("Telegram could not be reached");
    });

    const answer = answerSchema.safeParse(await response.json().catch(() => null)).data;

    if (!answer?.ok) {
      throw new TelegramError(
        response.status,
        answer?.description ?? `Telegram returned HTTP ${response.status}`,
      );
    }

    return schema.parse(answer.result);
  }

  async function findBot(token: string) {
    if (!tokenPattern.test(token)) throw invalidToken();

    try {
      return await call({ token, method: "getMe", schema: botSchema });
    } catch (cause) {
      if (cause instanceof TelegramError && (cause.status === 401 || cause.status === 404)) {
        throw invalidToken();
      }

      throw cause;
    }
  }

  type PointOptions = {
    token: string;
    username: string;
    webhookUrl: string;
    webhookSecret: string;
  };

  async function pointAtServer({ token, username, webhookUrl, webhookSecret }: PointOptions) {
    const url = new URL(webhookUrl);
    url.searchParams.set("bot", username);

    await call({
      token,
      method: "setWebhook",
      schema: z.literal(true),
      body: {
        url: url.href,
        secret_token: secretFor(webhookSecret, username),
        allowed_updates: ["message"],
      },
    });
  }

  function stopWebhook(token: string) {
    return call({ token, method: "deleteWebhook", schema: z.literal(true) });
  }

  type SendOptions = {
    token: string;
    chat: string;
    text: string;
    reply?: ReplyParameters;
  };

  function sendMessage({ token, chat, text, reply }: SendOptions) {
    return call({
      token,
      method: "sendMessage",
      schema: sentSchema,
      body: {
        chat_id: /^-?\d+$/v.test(chat) ? Number(chat) : chat,
        text,
        reply_parameters: reply,
      },
    });
  }

  type SendDocumentsOptions = {
    token: string;
    chat: string;
    files: OutboundFile[];
    caption: string | null;
    reply?: ReplyParameters;
  };

  // Telegram keeps the names and bytes of files sent as documents.
  async function sendDocuments({ token, chat, files, caption, reply }: SendDocumentsOptions) {
    const form = new FormData();
    form.set("chat_id", chat);

    if (reply) form.set("reply_parameters", JSON.stringify(reply));

    const [only] = files;

    if (only && files.length === 1) {
      form.set("document", new Blob([only.content], { type: only.type }), only.name);

      if (caption) form.set("caption", caption);

      return call({ token, method: "sendDocument", schema: sentSchema, body: form });
    }

    const media = files.map((file, index) => {
      form.set(`file${index}`, new Blob([file.content], { type: file.type }), file.name);

      const last = index === files.length - 1;

      return {
        type: "document",
        media: `attach://file${index}`,
        ...(last && caption && { caption }),
      };
    });

    form.set("media", JSON.stringify(media));

    const [first] = await call({
      token,
      method: "sendMediaGroup",
      schema: z.tuple([sentSchema], sentSchema),
      body: form,
    });

    return first;
  }

  async function deliver({ token, chat, text, files, replyTo }: OutgoingTelegram) {
    const reply = replyParameters(replyTo);

    if (files.length === 0) return sendMessage({ token, chat, text, reply });

    const fits = text.length <= maxCaption;

    if (!fits) await sendMessage({ token, chat, text, reply });

    return sendDocuments({
      token,
      chat,
      files,
      caption: fits ? text : null,
      reply: fits ? reply : undefined,
    });
  }

  async function react({ token, id, emoji }: TelegramReaction) {
    const message = readId(id);

    if (!message) return;

    await call({
      token,
      method: "setMessageReaction",
      schema: z.literal(true),
      body: {
        chat_id: message.chat,
        message_id: message.messageId,
        reaction: emoji ? [{ type: "emoji", emoji }] : [],
      },
    }).catch((cause: unknown) => {
      // Telegram refuses a reaction in a group that allows none, on a deleted message or from a
      // blocked bot.
      if (cause instanceof TelegramError && (cause.status === 400 || cause.status === 403)) return;

      throw cause;
    });
  }

  type DownloadOptions = { token: string; fileId: string };

  async function download({ token, fileId }: DownloadOptions) {
    const stored = await call({
      token,
      method: "getFile",
      schema: storedSchema,
      body: { file_id: fileId },
    }).catch((cause: unknown) => {
      // Telegram answers 400 for a file a bot may not download.
      if (cause instanceof TelegramError && cause.status === 400) return null;

      throw cause;
    });

    if (!stored?.file_path) return null;

    // The token sits in the URL, so an error must not carry the URL along.
    const response = await fetch(`${api}/file/bot${token}/${stored.file_path}`, {
      signal: AbortSignal.timeout(fileTimeout),
    }).catch(() => {
      throw new Error("Telegram could not be reached");
    });

    if (!response.ok) throw new Error(`Telegram returned HTTP ${response.status} for a file`);

    return new Uint8Array(await response.arrayBuffer());
  }

  type DownloadFilesOptions = { message: Message; token: string | null };

  function downloadFiles({ message, token }: DownloadFilesOptions) {
    return Promise.all(
      describeFiles(message).map(async ({ fileId, ...file }): Promise<InboundFile> => {
        const content = token ? await download({ token, fileId }) : null;

        return { ...file, size: content?.byteLength ?? file.size, content };
      }),
    );
  }

  type ReadOptions = { bot: string; message?: Message; token: string | null };

  async function read({ bot, message, token }: ReadOptions): Promise<TelegramEvent[]> {
    const from = message?.from;

    if (!message || !from) return [];

    const inGroup = groupTypes.has(message.chat.type);
    const forBot = inGroup ? isForBotInGroup({ bot, message }) : message.chat.type === "private";

    if (!forBot) return [];

    const files = await downloadFiles({ message, token });

    return [{ type: "received", message: toInbound({ bot, message, from, inGroup, files }) }];
  }

  type VerifyOptions = { request: Request; webhookSecret: string };

  function verify({ request, webhookSecret }: VerifyOptions) {
    const bot = new URL(request.url).searchParams.get("bot");
    const secret = request.headers.get(secretHeader);

    if (!bot || !secret || !sameSecret(secret, secretFor(webhookSecret, bot))) {
      throw new AppError({ code: "unauthorized", message: "Invalid webhook secret" });
    }

    return bot;
  }

  async function start({ token, webhookUrl, webhookSecret, signal, onEvents }: TelegramUpdates) {
    const { username } = await findBot(token);

    if (webhookUrl) return pointAtServer({ token, username, webhookUrl, webhookSecret });

    // A bot hands its updates out only while no webhook takes them.
    await stopWebhook(token);

    let offset = 0;

    while (!signal.aborted) {
      const updates = await call({
        token,
        method: "getUpdates",
        schema: updatesSchema,
        body: { offset, timeout: pollSeconds, allowed_updates: ["message"] },
        signal,
      });

      const events = await Promise.all(
        updates.map(({ message }) => read({ bot: username, message, token })),
      );

      await onEvents(events.flat());

      const last = updates.at(-1);

      if (last) offset = last.update_id + 1;
    }
  }

  return {
    connect: async (token) => (await findBot(token)).username,

    disconnect: async (token) => {
      await stopWebhook(token);
    },

    verifyEvents: async ({ request, webhookSecret, findToken }) => {
      const bot = verify({ request, webhookSecret });
      const update = updateSchema.safeParse(await request.json().catch(() => null));

      if (!update.success) {
        throw new AppError({ code: "invalid_input", message: "Invalid Telegram update" });
      }

      const { message } = update.data;
      const token = message && describeFiles(message).length > 0 ? await findToken(bot) : null;

      return read({ bot, message, token });
    },

    start,

    send: async (message) => {
      const sent = await deliver(message).catch((cause: unknown) => {
        throw isBotToBotDisabled(cause) ? new Error(botToBotDisabled) : cause;
      });

      return { id: formatId(sent.chat.id, sent.message_id) };
    },

    react,
  };
}

const botToBotDisabled =
  "Telegram passes messages between bots only when both turn on Bot-to-Bot Communication Mode in @BotFather";

function isBotToBotDisabled(cause: unknown) {
  return cause instanceof TelegramError && cause.message.includes("BOT_TO_BOT_DISABLED");
}

function replyParameters(replyTo: string | null): ReplyParameters | undefined {
  const messageId = replyTo && readId(replyTo)?.messageId;

  return messageId ? { message_id: messageId, allow_sending_without_reply: true } : undefined;
}

function invalidToken() {
  return new AppError({
    code: "invalid_input",
    message: "Telegram does not recognize that bot token; copy it again from @BotFather",
  });
}

function sameSecret(given: string, expected: string) {
  return timingSafeEqual(digest(given), digest(expected));
}

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}
