import { AppError } from "@artil/errors";

import { missingChannel } from "../../platform/cloud";
import type { AccessService } from "../access/service";
import type { AccountsService } from "../accounts/service";
import type { AddressesService } from "../addresses/service";
import type { ChannelKind } from "../channels/schema";
import type { ChannelsService } from "../channels/service";
import type { EventsService } from "../events/service";
import type { FilesService } from "../files/service";
import { createReceipts } from "./receipts";
import { createReceiving, keptOut } from "./receiving";
import type { MessagesRepository } from "./repository";
import {
  type MessageFilter,
  messageListLimit,
  type MessageRecord,
  type MessageRow,
} from "./schema";
import { readSearchWords } from "./search";
import { createSending, type FindOptions, type SendDraftOptions } from "./sending";

type CreateMessagesServiceOptions = {
  messagesRepository: MessagesRepository;
  accounts: AccountsService;
  files: FilesService;
  addresses: AddressesService;
  access: AccessService;
  events: EventsService;
  channels: ChannelsService;
  log: (line: string) => void;
};

type ListKeptOutOptions = { accountId: string; channel: ChannelKind };

type ListOptions = {
  accountId: string;
  filter: Omit<MessageFilter, "accountId"> & { search?: string };
};

export function createMessagesService({
  messagesRepository,
  accounts,
  files,
  addresses,
  access,
  events,
  channels,
  log,
}: CreateMessagesServiceOptions) {
  const receipts = createReceipts({ addresses, channels, log });

  const receiving = createReceiving({
    messagesRepository,
    accounts,
    files,
    addresses,
    access,
    events,
    channels,
    log,
  });

  const sending = createSending({
    messagesRepository,
    files,
    addresses,
    channels,
    receiving,
    receipts,
    findReadable,
  });

  type FindRecipientNamesOptions = {
    message: Pick<MessageRow, "channel" | "to">;
    accountNames: ReadonlyMap<string, string>;
  };

  function findRecipientNames({
    message: { channel, to },
    accountNames,
  }: FindRecipientNamesOptions) {
    const kept = channels.find(channel);

    if (!kept || kept.connect) return {};

    return Object.fromEntries(
      to.flatMap((value) => {
        const name = accountNames.get(value);

        return name ? [[value, name]] : [];
      }),
    );
  }

  function toRecords(rows: MessageRow[]): MessageRecord[] {
    const attachmentsByMessage = files.describeByMessages(rows.map(({ id }) => id));
    const accountNames = new Map(accounts.list().map(({ id, name }) => [id, name]));

    return rows.map(
      ({
        accountId: _accountId,
        externalId: _externalId,
        externalThread: _externalThread,
        clientThread: _clientThread,
        answeredAt: _answeredAt,
        ...message
      }) => ({
        ...message,
        toNames: findRecipientNames({ message, accountNames }),
        attachments: attachmentsByMessage.get(message.id) ?? [],
      }),
    );
  }

  function isShared(kind: ChannelKind | undefined) {
    return Boolean(kind && channels.find(kind)?.shared);
  }

  function findReadable({ accountId, id }: FindOptions) {
    const row = messagesRepository.findById(id);

    return row && (row.accountId === accountId || isShared(row.channel)) ? row : undefined;
  }

  function find(options: FindOptions) {
    const row = findReadable(options);

    return row && toRecords([row])[0];
  }

  return {
    read(options: FindOptions) {
      const row = findReadable(options);

      if (row && !row.answeredAt) receipts.send({ receipt: "read", message: row });

      return row && toRecords([row])[0];
    },

    listKeptOut: ({ accountId, channel }: ListKeptOutOptions) =>
      messagesRepository.listRefusedSenders({ accountId, channel, refusals: [...keptOut] }),

    list({ accountId, filter: { search, before, limit, ...narrowing } }: ListOptions) {
      const { channel } = narrowing;

      if (channel && !channels.find(channel)) throw missingChannel(channel);

      const filter = {
        ...narrowing,
        accountId: isShared(channel) ? null : accountId,
      };

      if (!search) return toRecords(messagesRepository.list({ ...filter, before, limit }));

      if (before) {
        throw new AppError({
          code: "invalid_input",
          message: "A search lists its best matches, so it pages back from no message",
        });
      }

      return toRecords(
        messagesRepository.listByWords({
          ...filter,
          words: readSearchWords(search),
          limit: limit ?? messageListLimit,
        }),
      );
    },

    receive: receiving.receive,

    async sendDraft(options: SendDraftOptions) {
      const id = await sending.sendDraft(options);
      const sent = find({ accountId: options.accountId, id });

      if (!sent) throw new Error(`Message ${id} went missing`);

      return sent;
    },
  };
}

export type MessagesService = ReturnType<typeof createMessagesService>;

export type Receive = MessagesService["receive"];
