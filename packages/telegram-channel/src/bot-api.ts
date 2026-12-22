import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import type { InboundFile, OutboundFile } from "@artil/channels/contract";
import { AppError } from "@artil/errors";
import { minute, second } from "@artil/utils/time";

import type {
  InboundTelegram,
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

const fileSchema = z.object({
  file_id: z.string(),
  file_name: z.string().optional(),
  mime_type: z.string().optional(),
  file_size: z.number().optional(),
});

// Telegram gives no path for a file too big for bots.
const storedSchema = z.object({ file_path: z.string().optional() });

const userSchema = z.object({
  id: z.number(),
  is_bot: z.boolean(),
  first_name: z.string().optional(),
  last_name: z.string().optional(),
  username: z.string().optional(),
});

const entitySchema = z.object({ type: z.string(), offset: z.number(), length: z.number() });

const messageSchema = z.object({
  message_id: z.number(),
  from: userSchema.optional(),
  chat: z.object({ id: z.number(), type: z.string(), title: z.string().optional() }),
  text: z.string().optional(),
  caption: z.string().optional(),
  entities: z.array(entitySchema).optional(),
  caption_entities: z.array(entitySchema).optional(),
  media_group_id: z.string().optional(),
  reply_to_message: z
    .object({
      message_id: z.number(),
      from: userSchema.optional(),
      text: z.string().optional(),
      caption: z.string().optional(),
    })
    .optional(),
  quote: z.object({ text: z.string() }).optional(),
  document: fileSchema.optional(),
  audio: fileSchema.optional(),
  video: fileSchema.optional(),
  voice: fileSchema.optional(),
  photo: z.array(fileSchema).optional(),
});

const updateSchema = z.object({ message: messageSchema.optional() });

// Asking Telegram past an update's id confirms it.
const updatesSchema = z.array(updateSchema.extend({ update_id: z.number() }));

type Message = z.infer<typeof messageSchema>;

type User = z.infer<typeof userSchema>;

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

// Telegram numbers a bot's messages in each chat on its own.
function formatId(chat: number, messageId: number) {
  return `${chat}:${messageId}`;
}

function readId(id: string) {
  const [, chat, messageId] = /^(-?\d+):(\d+)$/v.exec(id) ?? [];

  return chat && messageId ? { chat: Number(chat), messageId: Number(messageId) } : undefined;
}

function replyParameters(replyTo: string | null): ReplyParameters | undefined {
  const messageId = replyTo && readId(replyTo)?.messageId;

  return messageId ? { message_id: messageId, allow_sending_without_reply: true } : undefined;
}

function invalidToken() {
  return new AppError({ code: "invalid_input", message: "Telegram does not know that bot token" });
}

function sameSecret(given: string, expected: string) {
  return timingSafeEqual(digest(given), digest(expected));
}

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

type IsForBotOptions = { bot: string; message: Message };

function isForBot({ bot, message }: IsForBotOptions) {
  const username = bot.toLowerCase();
  const answered = message.reply_to_message?.from;

  if (answered?.is_bot && answered.username?.toLowerCase() === username) return true;

  const text = message.text ?? message.caption ?? "";
  const entities = message.entities ?? message.caption_entities ?? [];

  // Telegram counts offsets in UTF-16 code units, as JavaScript strings do.
  return entities.some(({ type, offset, length }) => {
    const tag = text.slice(offset, offset + length).toLowerCase();

    return (
      (type === "mention" && tag === `@${username}`) ||
      (type === "bot_command" && tag.endsWith(`@${username}`))
    );
  });
}

type ToInboundOptions = {
  bot: string;
  message: Message;
  from: User;
  inGroup: boolean;
  files: InboundFile[];
};

function toInbound({ bot, message, from, inGroup, files }: ToInboundOptions): InboundTelegram {
  const { message_id, chat, text, caption } = message;

  return {
    id: formatId(chat.id, message_id),
    bot,
    chat: String(chat.id),
    group: inGroup ? { title: chat.title ?? null } : null,
    senderId: String(from.id),
    fromBot: from.is_bot ? (from.username ?? null) : null,
    username: from.is_bot ? null : (from.username ?? null),
    fromName: formatName(from),
    text: text ?? caption ?? "",
    files,
    quote: readQuote(message),
    replyTo: message.reply_to_message
      ? formatId(chat.id, message.reply_to_message.message_id)
      : null,
  };
}

function formatName(user: User | undefined) {
  return [user?.first_name, user?.last_name].filter(Boolean).join(" ") || null;
}

function readQuote({ reply_to_message: reply, quote }: Message) {
  const text = quote?.text ?? reply?.text ?? reply?.caption;

  return text ? { fromName: formatName(reply?.from), text } : null;
}

type File = z.infer<typeof fileSchema>;

// Telegram names few files.
function describeFiles({ document, audio, video, voice, photo }: Message) {
  const files: [File | undefined, string, string][] = [
    [document, "document", "application/octet-stream"],
    [audio, "audio", "audio/mpeg"],
    [video, "video.mp4", "video/mp4"],
    [voice, "voice.ogg", "audio/ogg"],
    // Telegram lists a photo's sizes with the largest last.
    [photo?.at(-1), "photo.jpg", "image/jpeg"],
  ];

  return files.flatMap(([file, name, type]) =>
    file
      ? [
          {
            fileId: file.file_id,
            name: file.file_name ?? name,
            type: file.mime_type ?? type,
            size: file.file_size ?? 0,
          },
        ]
      : [],
  );
}
