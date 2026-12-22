import type { InboundMessage } from "@artil/channels/contract";
import { AppError } from "@artil/errors";
import { shellQuoted } from "@artil/utils/shell";

import type { Refusal } from "../access/schema";
import type { AccessService } from "../access/service";
import type { AccountsService } from "../accounts/service";
import type { AddressRecord } from "../addresses/schema";
import type { AddressesService } from "../addresses/service";
import type { ChannelKind } from "../channels/schema";
import type { ChannelsService } from "../channels/service";
import type { EventsService } from "../events/service";
import type { FilesService } from "../files/service";
import type { MessagesRepository } from "./repository";
import type { NewMessage } from "./schema";

export const keptOut: ReadonlySet<Refusal> = new Set(["sender", "outsider"]);

type CreateReceivingOptions = {
  messagesRepository: MessagesRepository;
  accounts: AccountsService;
  files: FilesService;
  addresses: AddressesService;
  access: AccessService;
  events: EventsService;
  channels: ChannelsService;
  log: (line: string) => void;
};

type ReceiveOptions = { channel: ChannelKind; message: InboundMessage };

type ToInboundRowOptions = {
  channel: ChannelKind;
  message: InboundMessage;
  address: AddressRecord;
  fromName: string | null;
};

function toInboundRow({ channel, message, address, fromName }: ToInboundRowOptions) {
  const { from, group } = message;

  return {
    accountId: address.accountId,
    addressId: address.id,
    channel,
    direction: "inbound",
    externalId: message.id,
    externalThread: message.thread,
    counterpart: group?.address ?? from.address,
    counterpartName: group ? group.name : fromName,
    author: group ? from.address : null,
    authorName: group ? fromName : null,
    to: message.to,
    subject: message.subject,
    text: message.text,
  } satisfies Omit<NewMessage, "id" | "status">;
}

export function createReceiving({
  messagesRepository,
  accounts,
  files,
  addresses,
  access,
  events,
  channels,
  log,
}: CreateReceivingOptions) {
  type LogKeptOutOptions = {
    accountId: string;
    channel: ChannelKind;
    message: InboundMessage;
    fromName: string | null;
  };

  function logKeptOut({ accountId, channel, message, fromName }: LogKeptOutOptions) {
    const accountName = accounts.findById(accountId)?.name ?? accountId;
    const channelName = channels.find(channel)?.name ?? channel;
    const { from, group } = message;
    const goesBy = from.username ?? from.address;
    const named = fromName ? `${fromName} (${goesBy})` : goesBy;

    // A sender that starts with a dash, like a group's id, reads as a flag unless it follows --.
    function allowCommand(sender: string) {
      const allow = `artil-connect account allow ${shellQuoted(accountName)}`;

      return sender.startsWith("-")
        ? `${allow} --channel ${channel} -- ${shellQuoted(sender)}`
        : `${allow} ${shellQuoted(sender)} --channel ${channel}`;
    }

    log(
      group
        ? `${named} wrote to ${accountName} in ${group.name ?? group.address} on ${channelName} but neither is on its list; let them in with: ${allowCommand(from.address)}, or everyone in the group with: ${allowCommand(group.address)}`
        : `${named} wrote to ${accountName} on ${channelName} but is not on its list; let them in with: ${allowCommand(from.address)}`,
    );
  }

  type FindThreadToWakeOptions = {
    addressId: string;
    counterpart: string;
    replyTo?: string;
    externalThread?: string;
  };

  function findThreadToWake({
    addressId,
    counterpart,
    replyTo,
    externalThread,
  }: FindThreadToWakeOptions) {
    const answered = replyTo
      ? messagesRepository.findClientThreadByExternalId({ addressId, externalId: replyTo })
      : null;

    if (answered) return answered;

    const inExternalThread = externalThread
      ? messagesRepository.findLastClientThreadByExternalThread({ addressId, externalThread })
      : null;

    return (
      inExternalThread ??
      messagesRepository.findLastClientThreadByCounterpart({ addressId, counterpart })
    );
  }

  type WakeOptions = ReceiveOptions & {
    address: AddressRecord;
    messageId: string;
    counterpart: string;
  };

  function wake({ channel, message, address, messageId, counterpart }: WakeOptions) {
    const toThread = findThreadToWake({
      addressId: address.id,
      counterpart,
      replyTo: message.replyTo,
      externalThread: message.thread,
    });

    events.add({
      accountId: address.accountId,
      event: { type: "message.received", channel, messageId, toThread },
    });
  }

  type ReceiveAtOptions = ReceiveOptions & { address: AddressRecord; fromThread: boolean };

  async function receiveAt({ channel, message, address, fromThread }: ReceiveAtOptions) {
    if (messagesRepository.hasReceived({ addressId: address.id, externalId: message.id })) {
      return null;
    }

    const accountId = address.accountId;
    const { from, group } = message;
    const sender = addresses.findByValue({ channel, value: from.address });
    const fromSelf = sender?.accountId === accountId;
    const betweenThreads = fromSelf && fromThread;
    const fromName = (sender && accounts.findById(sender.accountId)?.name) ?? from.name;
    const row = toInboundRow({ channel, message, address, fromName });
    const { counterpart } = row;

    const { refusal, admission } = access.decide({
      accountId,
      channel,
      from: from.address,
      username: from.username,
      group: group?.address ?? null,
      fromSelf: fromSelf && !betweenThreads,
      fromTeam: Boolean(sender),
      fromVerified: from.verified,
      listed: betweenThreads,
    });

    if (
      refusal &&
      keptOut.has(refusal) &&
      !messagesRepository.hasReceivedFrom({ accountId, channel, counterpart })
    ) {
      logKeptOut({ accountId, channel, message, fromName });
    }

    const id = crypto.randomUUID();

    // Stored before anything waits, so a message delivered twice at once is taken once.
    messagesRepository.add({
      id,
      ...row,
      status: refusal ? "refused" : "received",
      refusal,
      admission,
    });

    await files.save({ accountId, messageId: id, uploads: message.files });

    if (!refusal) wake({ channel, message, address, messageId: id, counterpart });

    return refusal;
  }

  type DeliverOptions = ReceiveOptions & { fromThread: boolean };

  async function deliver({ channel, message, fromThread }: DeliverOptions) {
    const { name, labels } = channels.get(channel);

    for (const value of message.to) {
      const address = addresses.findByValue({ channel, value });

      if (!address) {
        throw new AppError({
          code: "not_found",
          message: `There is no ${name} ${labels.address} ${value} on this server`,
        });
      }

      const refusal = await receiveAt({ channel, message, address, fromThread });

      if (refusal === "self") {
        throw new AppError({
          code: "invalid_input",
          message: `An agent writes to itself on ${name} only from one thread of its client to another`,
        });
      }

      if (refusal) {
        const recipient = accounts.findById(address.accountId)?.name ?? address.accountId;

        throw new AppError({
          code: "forbidden",
          message: `${recipient} does not take ${name} messages from you`,
        });
      }
    }
  }

  type KeepSharedOptions = ReceiveOptions & {
    address: AddressRecord;
    clientThread?: string;
  };

  async function keepShared({ channel, message, address, clientThread }: KeepSharedOptions) {
    const { from, group } = message;

    // An account may be removed since the channel named it.
    const recipients = message.to.flatMap(
      (value) => addresses.findByValue({ channel, value }) ?? [],
    );

    const fromName = accounts.findById(address.accountId)?.name ?? from.name;
    const id = crypto.randomUUID();

    const row = toInboundRow({
      channel,
      message: { ...message, to: recipients.map(({ value }) => value) },
      address,
      fromName,
    });

    messagesRepository.add({ id, ...row, clientThread, status: "received", admission: "team" });

    await files.save({ accountId: address.accountId, messageId: id, uploads: message.files });

    for (const recipient of recipients) {
      const { refusal } = access.decide({
        accountId: recipient.accountId,
        channel,
        from: from.address,
        username: from.username,
        group: group?.address ?? null,
        fromSelf: recipient.accountId === address.accountId,
        fromTeam: true,
        fromVerified: from.verified,
      });

      if (!refusal) {
        wake({ channel, message, address: recipient, messageId: id, counterpart: row.counterpart });
      }
    }

    return id;
  }

  async function receive({ channel, message }: ReceiveOptions) {
    for (const value of message.to) {
      const address = addresses.findByValue({ channel, value });

      if (address) await receiveAt({ channel, message, address, fromThread: false });
    }
  }

  return { receive, deliver, keepShared };
}

export type Receiving = ReturnType<typeof createReceiving>;
