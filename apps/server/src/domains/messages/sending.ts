import type { Channel, OutboundMessage, SendOptions } from "@artil/channels/contract";
import { AppError, errorMessage } from "@artil/errors";
import { shellQuoted } from "@artil/utils/shell";

import { missingChannel, onlyInCloud } from "../../platform/cloud";
import type { Upload } from "../../platform/storage";
import type { AddressRecord } from "../addresses/schema";
import type { AddressesService } from "../addresses/service";
import type { ChannelKind } from "../channels/schema";
import { checkLimits, type ChannelsService } from "../channels/service";
import type { FilesService } from "../files/service";
import type { Receipts } from "./receipts";
import type { Receiving } from "./receiving";
import type { MessagesRepository } from "./repository";
import type { Draft, MessageRow } from "./schema";

const recipientSeparator = ", ";

export type FindOptions = { accountId: string; id: string };

type CreateSendingOptions = {
  messagesRepository: MessagesRepository;
  files: FilesService;
  addresses: AddressesService;
  channels: ChannelsService;
  receiving: Receiving;
  receipts: Receipts;
  findReadable: (options: FindOptions) => MessageRow | undefined;
};

type Recipients = {
  channel: ChannelKind;
  to: string[];
  answered?: MessageRow;
};

export type SendDraftOptions = {
  accountId: string;
  accountName: string;
  draft: Draft;
  uploads: Upload[];
};

function replyRecipients(message: MessageRow): string[] {
  return message.direction === "inbound" ? [message.counterpart] : message.to;
}

function checkCarried(draft: Draft, { kind, subjects }: Channel) {
  if (draft.forward) throw onlyInCloud("Forwarding a message");

  if ((draft.cc ?? []).length > 0) {
    throw new AppError({ code: "invalid_input", message: `A message on ${kind} copies no one` });
  }

  if (draft.subject && !subjects) {
    throw new AppError({ code: "invalid_input", message: `A message on ${kind} has no subject` });
  }
}

type NotTakenOptions = { channel: Channel; cause: unknown };

function notTaken({ channel, cause }: NotTakenOptions) {
  if (cause instanceof AppError) return cause;

  return new AppError({
    code: "unavailable",
    message: `${channel.name} did not take the message: ${errorMessage(cause, "the provider gave no reason")}`,
    cause,
  });
}

export function createSending({
  messagesRepository,
  files,
  addresses,
  channels,
  receiving,
  receipts,
  findReadable,
}: CreateSendingOptions) {
  function resolveRecipients(accountId: string, draft: Draft): Recipients {
    if (!draft.replyTo) {
      const { channel, to = [] } = draft;

      if (!channel || (to.length === 0 && !channels.find(channel)?.shared)) {
        throw new AppError({
          code: "invalid_input",
          message: "Give replyTo to answer a message, or a channel and recipients in to",
        });
      }

      return { channel, to };
    }

    const repliedMessage = findReadable({ accountId, id: draft.replyTo });

    if (!repliedMessage) throw new AppError({ code: "not_found", message: "Message not found" });

    return {
      channel: repliedMessage.channel,
      to: draft.to?.length ? draft.to : replyRecipients(repliedMessage),
      answered: repliedMessage,
    };
  }

  type SendOnChannelOptions = {
    accountId: string;
    channel: Channel;
    address: AddressRecord;
    message: OutboundMessage;
    clientThread: string | undefined;
  };

  type HandOverOptions = Pick<SendOnChannelOptions, "channel" | "address" | "message"> &
    Pick<SendOptions, "deliver">;

  function handOver({ channel, address, message, deliver }: HandOverOptions) {
    return channel.send({
      message,
      token: address.token,
      state: channels.openState(channel.kind),
      findAddress: (account) =>
        addresses.findByAccountIdOrName({ channel: channel.kind, account })?.value ?? null,
      deliver,
    });
  }

  async function sendOutbound({
    accountId,
    channel,
    address,
    message,
    clientThread,
  }: SendOnChannelOptions) {
    const id = crypto.randomUUID();

    messagesRepository.add({
      id,
      accountId,
      addressId: address.id,
      channel: channel.kind,
      direction: "outbound",
      counterpart: message.to.join(recipientSeparator),
      to: message.to,
      subject: message.subject,
      text: message.text,
      clientThread,
      status: "sending",
    });

    try {
      await files.save({ accountId, messageId: id, uploads: message.files });

      const { id: externalId, thread: externalThread } = await handOver({
        channel,
        address,
        message,
        deliver: (delivered) =>
          receiving.deliver({
            channel: channel.kind,
            message: delivered,
            fromThread: Boolean(clientThread),
          }),
      });

      messagesRepository.markSent({ id, externalId, externalThread });
    } catch (cause) {
      messagesRepository.markFailed(id, errorMessage(cause, "the provider gave no reason"));

      throw notTaken({ channel, cause });
    }

    return id;
  }

  async function sendShared({ channel, address, message, clientThread }: SendOnChannelOptions) {
    let keptId: string | undefined;

    try {
      await handOver({
        channel,
        address,
        message,
        deliver: async (delivered) => {
          keptId = await receiving.keepShared({
            channel: channel.kind,
            message: delivered,
            address,
            clientThread,
          });
        },
      });
    } catch (cause) {
      throw notTaken({ channel, cause });
    }

    if (!keptId) throw new Error(`${channel.name} handed back no message to keep`);

    return keptId;
  }

  async function sendDraft({ accountId, accountName, draft, uploads }: SendDraftOptions) {
    const { channel: kind, to, answered } = resolveRecipients(accountId, draft);
    const channel = channels.find(kind);

    if (!channel) throw missingChannel(kind);

    checkCarried(draft, channel);

    const address = addresses.findByAccount({ accountId, channel: kind });

    if (!address) {
      throw new AppError({
        code: "invalid_input",
        message: `${accountName} has no ${channel.name} address; connect one with: artil-connect account connect ${shellQuoted(accountName)} ${kind}`,
      });
    }

    const attachments = await files.readAttachments({
      attachments: draft.attachments ?? [],
      readsMessage: (id) => Boolean(findReadable({ accountId, id })),
    });

    const outgoingFiles = [...attachments, ...uploads];

    if (outgoingFiles.length > 0 && !files.enabled) throw files.unavailableError();

    checkLimits({ channel, text: draft.text, files: outgoingFiles });

    const message: OutboundMessage = {
      from: address.value,
      to: addresses.readRecipients({ channel, to }),
      subject: draft.subject,
      replyTo: answered?.externalId ?? undefined,
      thread: answered?.externalThread ?? undefined,
      text: draft.text,
      files: outgoingFiles,
    };

    for (const recipient of message.to) {
      const mustWriteFirst =
        channel.recipientWritesFirst(recipient) &&
        !messagesRepository.hasReceivedFrom({ accountId, channel: kind, counterpart: recipient });

      if (mustWriteFirst) {
        throw new AppError({
          code: "invalid_input",
          message: `${recipient} has to write to ${address.value} before ${accountName} can write to them`,
        });
      }
    }

    const outgoing = { accountId, channel, address, message, clientThread: draft.thread };
    const id = channel.shared ? await sendShared(outgoing) : await sendOutbound(outgoing);

    if (answered) {
      messagesRepository.markAnswered(answered.id);
      receipts.send({ receipt: "answered", message: answered });
    }

    return id;
  }

  return { sendDraft };
}
