import { z } from "zod";

import type { InboundFile } from "@artil/channels/contract";

import type { InboundTelegram } from "./provider";

const fileSchema = z.object({
  file_id: z.string(),
  file_name: z.string().optional(),
  mime_type: z.string().optional(),
  file_size: z.number().optional(),
});

const userSchema = z.object({
  id: z.number(),
  is_bot: z.boolean(),
  first_name: z.string().optional(),
  last_name: z.string().optional(),
  username: z.string().optional(),
});

const entitySchema = z.object({ type: z.string(), offset: z.number(), length: z.number() });

export const messageSchema = z.object({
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

export type Message = z.infer<typeof messageSchema>;

type User = z.infer<typeof userSchema>;

// Telegram numbers a bot's messages in each chat on its own.
export function formatId(chat: number, messageId: number) {
  return `${chat}:${messageId}`;
}

export function readId(id: string) {
  const [, chat, messageId] = /^(-?\d+):(\d+)$/v.exec(id) ?? [];

  return chat && messageId ? { chat: Number(chat), messageId: Number(messageId) } : undefined;
}

export type IsForBotOptions = { bot: string; message: Message };

export function isForBot({ bot, message }: IsForBotOptions) {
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

export function toInbound({
  bot,
  message,
  from,
  inGroup,
  files,
}: ToInboundOptions): InboundTelegram {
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
export function describeFiles({ document, audio, video, voice, photo }: Message) {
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
