import { isCancel, select } from "@clack/prompts";

import { AppError } from "@artil/errors";
import { shellQuoted } from "@artil/utils/shell";

import { readChannel } from "../domains/access/commands";
import { everyClient } from "../domains/accounts/commands";
import type { CommandContext } from "./context";

type Choice = { value: string; label: string };

type ChooseOptions = {
  message: string;
  choices: readonly Choice[];
  none: string;
};

async function choose({ message, choices, none }: ChooseOptions) {
  if (choices.length === 0) throw new AppError({ code: "invalid_input", message: none });

  const choice = await select({ message, options: [...choices] });

  return isCancel(choice) ? undefined : choice;
}

function toChoice(value: string): Choice {
  return { value, label: value };
}

type ChooserOptions = {
  given: ReadonlyMap<string, string>;
  channel?: string;
};

type Chooser = (options: ChooserOptions) => Promise<string | undefined>;

export function createArgumentChoosers({
  accounts,
  channels,
  tokens,
  addresses,
  access,
  messages,
}: CommandContext) {
  return new Map<string, Chooser>([
    [
      "account",
      () =>
        choose({
          message: "Which account?",
          choices: accounts.list().map(({ name }) => toChoice(name)),
          none: "No accounts yet. Create one with: artil-connect account create <name>",
        }),
    ],
    [
      "channel",
      () =>
        choose({
          message: "Which channel?",
          choices: channels
            .list()
            .flatMap((channel) => (channel.connect ? [toChoice(channel.kind)] : [])),
          none: "This server has no channel to connect an account to",
        }),
    ],
    [
      "client",
      ({ given }) => {
        const account = accounts.getByIdOrName(given.get("account") ?? "");
        const clients = tokens.listByAccount(account.id).map(({ name }) => toChoice(name));

        return choose({
          message: `Sign ${account.name} out of which client?`,
          choices: clients.length > 0 ? [...clients, toChoice(everyClient)] : [],
          none: `${account.name} is not signed in to any client`,
        });
      },
    ],
    [
      "who",
      ({ given, channel: kind }) => {
        const account = accounts.getByIdOrName(given.get("account") ?? "");
        const channel = readChannel({ account, kind, addresses, channels });

        const listed = new Set(
          access.read({ accountId: account.id, channel: channel.kind }).senders,
        );

        const keptOut = messages
          .listKeptOut({ accountId: account.id, channel: channel.kind })
          .flatMap(({ sender, name }) =>
            listed.has(sender)
              ? []
              : [{ value: sender, label: name ? `${name} (${sender})` : sender }],
          );

        return choose({
          message: `Who can wake ${account.name} on ${channel.name}? These senders wrote to it but are not on its list`,
          choices: keptOut,
          none: `No one new has written to ${account.name} on ${channel.name}; add a sender yourself with: artil-connect account allow ${shellQuoted(account.name)} <${channel.labels.contact}>`,
        });
      },
    ],
    [
      "account disallow who",
      ({ given, channel: kind }) => {
        const account = accounts.getByIdOrName(given.get("account") ?? "");
        const channel = readChannel({ account, kind, addresses, channels });
        const { admit, senders } = access.read({ accountId: account.id, channel: channel.kind });
        const comingIn = { anyone: ["anyone", "team"], team: ["team"], list: [] }[admit];

        return choose({
          message: `Who should no longer wake ${account.name} on ${channel.name}?`,
          choices: [
            ...senders.map((sender) => ({
              value: sender,
              label: accounts.toSenderName(sender),
            })),
            ...comingIn.map(toChoice),
          ],
          none: `No one can wake ${account.name} on ${channel.name}, so there is no one to remove`,
        });
      },
    ],
  ]);
}
