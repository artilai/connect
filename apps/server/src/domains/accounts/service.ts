import { AppError } from "@artil/errors";

import type { AccessService } from "../access/service";
import type { ChannelsService } from "../channels/service";
import type { FilesService } from "../files/service";
import type { AccountsRepository } from "./repository";

const alphabet = "0123456789abcdefghjkmnpqrstvwxyz";

const namePattern = /^[^\p{Cc}\p{Cf}]{1,80}$/v;

function newAccountId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => alphabet[byte % 32]).join(
    "",
  );
}

type CreateAccountsServiceOptions = {
  accountsRepository: AccountsRepository;
  access: AccessService;
  files: FilesService;
  channels: ChannelsService;
};

type ReadNameOptions = { name: string; accountId?: string };

type RenameOptions = { id: string; name: string };

export function createAccountsService({
  accountsRepository,
  access,
  files,
  channels,
}: CreateAccountsServiceOptions) {
  function readName({ name, accountId }: ReadNameOptions) {
    const trimmed = name.trim();

    if (!namePattern.test(trimmed)) {
      throw new AppError({
        code: "invalid_input",
        message: "An account's name is 1 to 80 characters, with no control characters",
      });
    }

    const holder = accountsRepository.findByIdOrName(trimmed);

    if (holder && holder.id !== accountId) {
      throw new AppError({ code: "conflict", message: `There is already an account ${trimmed}` });
    }

    return trimmed;
  }

  return {
    findById: accountsRepository.findById,
    findByIdOrName: accountsRepository.findByIdOrName,

    toSenderName: (sender: string) => accountsRepository.findById(sender)?.name ?? sender,

    list: accountsRepository.list,

    getByIdOrName(idOrName: string) {
      const account = accountsRepository.findByIdOrName(idOrName);

      if (!account) {
        throw new AppError({
          code: "not_found",
          message: `There is no account ${idOrName}; see artil-connect account list`,
        });
      }

      return account;
    },

    create: (name: string) =>
      accountsRepository.create({ id: newAccountId(), name: readName({ name }) }),

    rename({ id, name }: RenameOptions) {
      const newName = readName({ name, accountId: id });

      accountsRepository.rename({ id, name: newName });

      return newName;
    },

    async remove(id: string) {
      await files.removeByAccount(id);

      for (const channel of channels.list()) {
        if (!channel.connect) access.removeSenderEverywhere({ channel: channel.kind, sender: id });
      }

      return accountsRepository.remove(id);
    },
  };
}

export type AccountsService = ReturnType<typeof createAccountsService>;
