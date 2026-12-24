import type { Channel } from "@artil/channels/contract";
import { AppError } from "@artil/errors";

import type { AccountsService } from "../accounts/service";
import type { ChannelKind } from "../channels/schema";
import type { ChannelsService } from "../channels/service";
import type { AddressesRepository } from "./repository";

type CreateAddressesServiceOptions = {
  addressesRepository: AddressesRepository;
  accounts: AccountsService;
  channels: ChannelsService;
};

type FindByAccountOptions = { accountId: string; channel: ChannelKind };

type FindByValueOptions = { channel: ChannelKind; value: string };

type ReadAddressOptions = {
  channel: Channel;
  input: string;
  parse: (input: string) => string | null;
};

type FindByAccountIdOrNameOptions = { channel: ChannelKind; account: string };

type ReadRecipientsOptions = { channel: Channel; to: readonly string[] };

type ReadSenderOptions = { channel: Channel; input: string };

type ConnectOptions = { accountId: string; kind: ChannelKind; token: string };

type DisconnectOptions = { accountId: string; kind: ChannelKind };

function invalid(message: string) {
  return new AppError({ code: "invalid_input", message });
}

function nothingToConnect(channel: Channel) {
  return invalid(
    `Every account has its ${channel.name} already; there is nothing to connect or disconnect`,
  );
}

export function createAddressesService({
  addressesRepository,
  accounts,
  channels,
}: CreateAddressesServiceOptions) {
  function findByAccount({ accountId, channel }: FindByAccountOptions) {
    return channels.get(channel).connect
      ? addressesRepository.findByAccount({ accountId, channel })
      : addressesRepository.findOrAdd({ accountId, channel, value: accountId });
  }

  function findByValue({ channel, value }: FindByValueOptions) {
    if (channels.get(channel).connect) return addressesRepository.findByValue({ channel, value });

    const account = accounts.findById(value);

    return account ? findByAccount({ accountId: account.id, channel }) : undefined;
  }

  function readAddress({ channel, input, parse }: ReadAddressOptions) {
    const account = accounts.findByIdOrName(input);

    if (!account) return parse(input);

    const address = findByAccount({ accountId: account.id, channel: channel.kind });

    if (!address) throw invalid(`${account.name} has no ${channel.name} ${channel.labels.address}`);

    return address.value;
  }

  return {
    findById: addressesRepository.findById,
    findByAccount,
    findByValue,

    findByAccountIdOrName({ channel, account }: FindByAccountIdOrNameOptions) {
      const found = accounts.findByIdOrName(account);

      return found && findByAccount({ accountId: found.id, channel });
    },

    listConnectedByAccount: addressesRepository.listConnectedByAccount,
    listConnected: addressesRepository.listConnected,

    listByAccount: (accountId: string) => [
      ...addressesRepository.listConnectedByAccount(accountId),
      ...channels
        .list()
        .flatMap((channel) =>
          channel.connect ? [] : (findByAccount({ accountId, channel: channel.kind }) ?? []),
        ),
    ],

    readRecipients({ channel, to }: ReadRecipientsOptions) {
      const { name, labels, limits } = channel;

      if (to.length > limits.recipients) {
        throw invalid(
          limits.recipients === 1
            ? `A ${name} message goes to one recipient`
            : `A ${name} message goes to at most ${limits.recipients} recipients`,
        );
      }

      return to.map((input) => {
        const recipient = readAddress({
          channel,
          input,
          parse: (written) => channel.parseRecipient(written),
        });

        if (!recipient) throw invalid(`${input} is not a ${name} ${labels.contact}`);

        return recipient;
      });
    },

    readSender({ channel, input }: ReadSenderOptions) {
      const sender = readAddress({
        channel,
        input,
        parse: (written) => channel.parseSender(written),
      });

      if (!sender) throw invalid(`${input} is not a ${channel.name} ${channel.labels.contact}`);

      return sender;
    },

    getConnectable(kind: ChannelKind) {
      const channel = channels.get(kind);

      if (!channel.connect) throw nothingToConnect(channel);

      return channel;
    },

    async connect({ accountId, kind, token }: ConnectOptions) {
      const channel = channels.get(kind);

      if (!channel.connect) throw nothingToConnect(channel);

      const value = await channel.connect(token);
      const holder = addressesRepository.findHolder({ channel: kind, value });

      if (holder && holder.accountId !== accountId) {
        throw new AppError({
          code: "conflict",
          message: `${value} is already connected to ${holder.name}; disconnect it there first`,
        });
      }

      const connected = addressesRepository.connect({
        accountId,
        channel: kind,
        value,
        token,
      });

      for (const old of connected.replaced) await channel.disconnect(old.token);

      return { ...connected, channel };
    },

    async disconnect({ accountId, kind }: DisconnectOptions) {
      const channel = channels.get(kind);
      const address = addressesRepository.disconnect({ accountId, channel: kind });

      if (address) await channel.disconnect(address.token);

      return { address, channel };
    },
  };
}

export type AddressesService = ReturnType<typeof createAddressesService>;
