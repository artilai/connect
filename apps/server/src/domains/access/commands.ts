import type { Channel } from "@artil/channels/contract";
import { AppError } from "@artil/errors";
import { shellQuoted } from "@artil/utils/shell";

import { type Command, defineCommand } from "../../platform/commands";
import type { AccountsService } from "../accounts/service";
import type { AddressesService } from "../addresses/service";
import type { ChannelKind } from "../channels/schema";
import type { ChannelsService } from "../channels/service";
import { type Admit, groups } from "./schema";
import type { AccessService } from "./service";

type AccessCommandsOptions = {
  accounts: AccountsService;
  addresses: AddressesService;
  access: AccessService;
  channels: ChannelsService;
  out: (line: string) => void;
};

type Account = { id: string; name: string };

type WhoOptions = { name: string; who: string; kind?: ChannelKind };

type ReadChannelOptions = {
  account: Account;
  kind?: ChannelKind;
  addresses: AddressesService;
  channels: ChannelsService;
};

type SayWokenOptions = { account: Account; channel: Channel; admit: Admit; changed: boolean };

export function readChannel({ account, kind, addresses, channels }: ReadChannelOptions) {
  if (kind) return channels.get(kind);

  const connected = [
    ...new Set(addresses.listConnectedByAccount(account.id).map(({ channel }) => channel)),
  ];

  const [onlyKind] = connected;

  if (!onlyKind || connected.length > 1) {
    const named =
      connected.length === 0
        ? "not connected to a channel"
        : `connected to ${connected.join(" and ")}`;

    throw new AppError({
      code: "invalid_input",
      message: `${account.name} is ${named}; choose one with --channel`,
    });
  }

  return channels.get(onlyKind);
}

export function createAccessCommands({
  accounts,
  addresses,
  access,
  channels,
  out,
}: AccessCommandsOptions) {
  function readGroup(who: string) {
    return groups.find((group) => group === who.trim().toLowerCase());
  }

  function sayWoken({ account, channel, admit, changed }: SayWokenOptions) {
    const can = changed ? "can now" : "can";

    const woken = {
      anyone: `Anyone ${can} wake ${account.name} on ${channel.name}.`,
      team: `The server's accounts and the senders on ${account.name}'s list ${can} wake it on ${channel.name}.`,
      list: `Only the senders on ${account.name}'s list ${can} wake it on ${channel.name}.`,
    } satisfies Record<Admit, string>;

    const { senders } = access.read({ accountId: account.id, channel: channel.kind });

    const hint =
      admit === "list" && senders.length === 0
        ? `\nNo one is on it yet; add someone with:\n  artil-connect account allow ${shellQuoted(account.name)} <sender> --channel ${channel.kind}`
        : "";

    out(`${woken[admit]}${hint}`);
  }

  function allow({ name, who, kind }: WhoOptions) {
    const account = accounts.getByIdOrName(name);
    const channel = readChannel({ account, kind, addresses, channels });
    const group = readGroup(who);

    if (group) {
      const woken = access.addGroup({ accountId: account.id, channel: channel.kind, group });

      return sayWoken({ account, channel, ...woken });
    }

    const sender = addresses.readSender({ channel, input: who });
    const added = access.addSender({ accountId: account.id, channel: channel.kind, sender });
    const shown = accounts.toSenderName(sender);

    out(
      added
        ? `${shown} can now wake ${account.name} on ${channel.name}.`
        : `${shown} can already wake ${account.name} on ${channel.name}.`,
    );
  }

  function disallow({ name, who, kind }: WhoOptions) {
    const account = accounts.getByIdOrName(name);
    const channel = readChannel({ account, kind, addresses, channels });
    const group = readGroup(who);

    if (group) {
      const woken = access.removeGroup({ accountId: account.id, channel: channel.kind, group });

      return sayWoken({ account, channel, ...woken });
    }

    const sender = addresses.readSender({ channel, input: who });
    const removed = access.removeSender({ accountId: account.id, channel: channel.kind, sender });
    const shown = accounts.toSenderName(sender);

    out(
      removed
        ? `${shown} is no longer on ${account.name}'s list on ${channel.name}.`
        : `${shown} was not on ${account.name}'s list on ${channel.name}.`,
    );
  }

  return new Map<string, Command>([
    [
      "account allow",
      defineCommand({
        takes: ["account", "who"],
        flags: ["channel"],
        run: ({ account, who, channel }) => allow({ name: account, who, kind: channel }),
      }),
    ],
    [
      "account disallow",
      defineCommand({
        takes: ["account", "who"],
        flags: ["channel"],
        run: ({ account, who, channel }) => disallow({ name: account, who, kind: channel }),
      }),
    ],
  ]);
}
