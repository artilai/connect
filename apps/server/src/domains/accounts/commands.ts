import { AppError } from "@artil/errors";
import { channel as urlChannel } from "@artil/url-channel";
import { shellQuoted } from "@artil/utils/shell";

import { loginCommand } from "../../platform/artil-cli";
import { type Command, type Confirm, defineCommand, toRows } from "../../platform/commands";
import { type Access, defaultAccess } from "../access/schema";
import type { AccessService } from "../access/service";
import type { AddressesService } from "../addresses/service";
import type { ChannelsService } from "../channels/service";
import type { ConnectionsService } from "../connections/service";
import type { TokensService } from "../tokens/service";
import { toMessageUrl } from "./schema";
import type { AccountsService } from "./service";

type AccountCommandsOptions = {
  accounts: AccountsService;
  tokens: TokensService;
  addresses: AddressesService;
  access: AccessService;
  connections: ConnectionsService;
  channels: ChannelsService;
  confirm: Confirm;
  out: (line: string) => void;
  baseUrl: () => Promise<string>;
};

type SignInGuideOptions = { baseUrl: string; names: readonly string[] };

type RenameAccountOptions = { name: string; newName: string };

type IssueTokenOptions = { name: string; tokenName: string };

type RevokeOptions = { name: string; client: string };

export const everyClient = "all";

type DescribeWakersOptions = Access;

const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium" });

export function signInGuide({ baseUrl, names }: SignInGuideOptions) {
  return [
    `Sign in as ${names.length === 1 ? "the account" : "each account"} from its client:`,
    ...names.map((name) => `  ${loginCommand(baseUrl)} --account ${shellQuoted(name)}`),
    "",
    `MCP clients connect to ${baseUrl}/mcp and sign in there.`,
    "",
    "On a computer without a browser, make a token with:",
    "  artil-connect account token <account> <name>",
  ].join("\n");
}

export function createAccountCommands({
  accounts,
  tokens,
  addresses,
  access,
  connections,
  channels,
  confirm,
  out,
  baseUrl,
}: AccountCommandsOptions) {
  async function createAccount(name: string) {
    const account = accounts.create(name);

    const guide = signInGuide({ baseUrl: await baseUrl(), names: [account.name] });

    out(`Created ${account.name} (${account.id}).\n${guide}`);
  }

  function listAccounts() {
    const list = accounts.list();

    if (list.length === 0) {
      out("No accounts yet. Create one with: artil-connect account create <name>");

      return;
    }

    for (const account of list) {
      const listening = connections.isListening(account.id) ? "listening" : "not listening";

      const accountAddresses = addresses
        .listConnectedByAccount(account.id)
        .map(({ channel, value }) => `${channels.get(channel).name} ${value}`);

      const wakers = channels.list().flatMap(({ kind, name }) => {
        const { admit, senders } = access.read({ accountId: account.id, channel: kind });
        const listed = senders.map((sender) => accounts.toSenderName(sender)).join(", ");

        const woken = {
          anyone: "by anyone",
          team: listed && `by ${listed}`,
          list: listed ? `only by ${listed}` : "by no one",
        }[admit];

        return woken ? [`woken on ${name} ${woken}`] : [];
      });

      out(`${account.name}  ${[account.id, listening, ...accountAddresses, ...wakers].join("; ")}`);
    }
  }

  function describeWakers({ admit, senders }: DescribeWakersOptions) {
    const listed = senders.map((sender) => accounts.toSenderName(sender)).join(", ");

    return {
      anyone: "anyone",
      team: listed ? `the server's accounts and ${listed}` : "the server's accounts",
      list: listed ? `only ${listed}` : "no one",
    }[admit];
  }

  async function showAccount(name: string) {
    const account = accounts.getByIdOrName(name);
    const listening = connections.isListening(account.id);
    const connection = connections.findByAccount(account.id);
    const accountAddresses = addresses.listConnectedByAccount(account.id);
    const signIns = tokens.listByAccount(account.id);
    const serverUrl = await baseUrl();

    const listener = connection && {
      tokenId: connection.tokenId,
      note: `${connection.machine ? `${connection.client} on ${connection.machine}` : connection.client}, ${listening ? "listening" : "not listening now"}`,
    };

    const clientRows = signIns.map(({ id, name: clientName, createdAt }) => {
      const since = `signed in ${dateFormat.format(createdAt)}`;

      return [clientName, listener?.tokenId === id ? `${since}, ${listener.note}` : since] as const;
    });

    const connectedKinds = new Set(accountAddresses.map(({ channel }) => channel));

    const wakerRows = [
      urlChannel,
      ...channels.list().filter(({ kind }) => kind !== urlChannel.kind),
    ].flatMap(({ kind, name: channelName }) => {
      const wakers = access.read({ accountId: account.id, channel: kind });

      const shown =
        kind === urlChannel.kind ||
        connectedKinds.has(kind) ||
        wakers.admit !== defaultAccess.admit ||
        wakers.senders.length > 0;

      return shown ? [[channelName, describeWakers(wakers)] as const] : [];
    });

    out(
      [
        `${account.name}  ${account.id}, ${listening ? "listening" : "not listening"}`,
        "Addresses:",
        ...toRows([
          ["Message URL", toMessageUrl({ baseUrl: serverUrl, accountId: account.id })],
          ...accountAddresses.map(
            ({ channel, value }) => [channels.get(channel).name, value] as const,
          ),
        ]),
        "",
        "Clients:",
        ...(clientRows.length > 0
          ? toRows(clientRows)
          : [
              "  none yet; sign one in with:",
              `    ${loginCommand(serverUrl)} --account ${shellQuoted(account.name)}`,
            ]),
        "",
        "Who wakes it:",
        ...toRows(wakerRows),
      ].join("\n"),
    );
  }

  function renameAccount({ name, newName }: RenameAccountOptions) {
    const account = accounts.getByIdOrName(name);
    const renamed = accounts.rename({ id: account.id, name: newName });

    out(`Renamed ${account.name} to ${renamed}.`);
  }

  async function removeAccount(name: string) {
    const account = accounts.getByIdOrName(name);

    if (
      !(await confirm(
        `Remove ${account.name} with its messages and sign-ins? This cannot be undone.`,
      ))
    ) {
      return out("Nothing changed.");
    }

    await accounts.remove(account.id);
    out(`Removed ${account.name}, with its messages and sign-ins.`);
  }

  function readTokenName(given: string) {
    const tokenName = given.trim();

    if (!tokenName || tokenName.toLowerCase() === everyClient) {
      throw new AppError({
        code: "invalid_input",
        message: `Name the token after the computer it signs in on, like macbook; the name cannot be ${everyClient}`,
      });
    }

    return tokenName;
  }

  async function issueToken({ name, tokenName }: IssueTokenOptions) {
    const account = accounts.getByIdOrName(name);
    const named = readTokenName(tokenName);
    const token = tokens.issue({ accountId: account.id, name: named });

    out(
      [
        `A token for ${account.name}, named ${named}.`,
        "Keep it secret: anyone who has it can sign in as ${account.name} until you revoke it.",
        "",
        `  ${loginCommand(await baseUrl())} --token ${token}`,
      ].join("\n"),
    );
  }

  async function revoke({ name, client }: RevokeOptions) {
    const account = accounts.getByIdOrName(name);
    const clients = tokens.listByAccount(account.id).map((token) => token.name);
    const wanted = client.trim().toLowerCase();

    if (wanted === everyClient) {
      if (clients.length === 0) return out(`${account.name} is not signed in to any client.`);

      const each =
        clients.length === 1 ? "its only client" : `all ${clients.length} of its clients`;

      if (!(await confirm(`Sign ${account.name} out of ${each}?`))) return out("Nothing changed.");

      const revoked = tokens.revokeByAccount(account.id);

      return out(
        `Signed ${account.name} out of ${revoked} ${revoked === 1 ? "client" : "clients"}.`,
      );
    }

    const named = tokens.listByName({ accountId: account.id, name: client });

    if (named.length === 0) {
      throw new AppError({
        code: "not_found",
        message:
          clients.length === 0
            ? `${account.name} is not signed in to any client`
            : `${account.name} is not signed in to ${client}; it is signed in to ${clients.join(", ")}`,
      });
    }

    if (!(await confirm(`Sign ${account.name} out of ${client.trim()}?`))) {
      return out("Nothing changed.");
    }

    // Another command may have signed it out meanwhile.
    const revoked = tokens.revokeByIds(named.map(({ id }) => id));

    out(
      revoked > 0
        ? `Signed ${account.name} out of ${client.trim()}.`
        : `${account.name} was signed out of ${client.trim()} already.`,
    );
  }

  return new Map<string, Command>([
    ["account create", defineCommand({ takes: ["name"], run: ({ name }) => createAccount(name) })],
    ["account list", defineCommand({ takes: [], run: () => listAccounts() })],
    [
      "account show",
      defineCommand({ takes: ["account"], run: ({ account }) => showAccount(account) }),
    ],
    [
      "account rename",
      defineCommand({
        takes: ["account", "name"],
        run: ({ account, name }) => renameAccount({ name: account, newName: name }),
      }),
    ],
    [
      "account remove",
      defineCommand({ takes: ["account"], run: ({ account }) => removeAccount(account) }),
    ],
    [
      "account token",
      defineCommand({
        takes: ["account", "name"],
        run: ({ account, name }) => issueToken({ name: account, tokenName: name }),
      }),
    ],
    [
      "account revoke",
      defineCommand({
        takes: ["account", "client"],
        run: ({ account, client }) => revoke({ name: account, client }),
      }),
    ],
  ]);
}
