import type { InboundFile } from "@artil/channels/contract";
import { AppError, errorMessage } from "@artil/errors";

import {
  decryptContent,
  encryptContent,
  type FileStore,
  type Upload,
} from "../../platform/storage";
import type { FilesRepository } from "./repository";
import { type AttachmentInput, type FileRecord, toMessageAttachment } from "./schema";

type CreateFilesServiceOptions = {
  filesRepository: FilesRepository;
  store?: FileStore;
  log: (line: string) => void;
};

type SaveOptions = {
  accountId: string;
  messageId: string;
  uploads: readonly InboundFile[];
};

type ReadForSendingOptions = {
  fileId: string;
  readsMessage: (messageId: string) => boolean;
};

type ReadAttachmentsOptions = Omit<ReadForSendingOptions, "fileId"> & {
  attachments: readonly AttachmentInput[];
};

const encoder = new TextEncoder();

type PutInStoreOptions = { key: string; bytes: Uint8Array; type: string };

export function createFilesService({ filesRepository, store, log }: CreateFilesServiceOptions) {
  function unavailableError() {
    return new AppError({
      code: "unavailable",
      message:
        "Files are off on this server; turn them on with an S3 bucket in artil-connect setup",
    });
  }

  async function readContent(file: FileRecord) {
    if (!store || file.key === null || (file.expiresAt && file.expiresAt <= new Date())) {
      return undefined;
    }

    return decryptContent(await store.read(file.key));
  }

  async function putInStore({ bytes, ...object }: PutInStoreOptions) {
    if (!store) return false;

    try {
      await store.put({ ...object, bytes: encryptContent(bytes) });

      return true;
    } catch (cause) {
      log(`Could not put a file in the bucket: ${errorMessage(cause, String(cause))}`);

      return false;
    }
  }

  async function removeFiles(files: readonly FileRecord[]) {
    for (const file of files) {
      try {
        if (store && file.key !== null) await store.remove(file.key);

        filesRepository.remove(file.id);
      } catch (cause) {
        log(`Could not remove a file from the bucket: ${errorMessage(cause, String(cause))}`);
      }
    }
  }

  async function readForSending({ fileId, readsMessage }: ReadForSendingOptions): Promise<Upload> {
    if (!store) throw unavailableError();

    const file = filesRepository.findById(fileId);
    const content = file && readsMessage(file.messageId) ? await readContent(file) : undefined;

    if (!file || !content) {
      throw new AppError({
        code: "not_found",
        message: `There is no file with the id ${fileId}; use an id from a message's attachments`,
      });
    }

    return { name: file.name, type: file.type, size: file.size, content };
  }

  return {
    enabled: Boolean(store),

    readForSending,

    readAttachments: ({ attachments, ...reader }: ReadAttachmentsOptions): Promise<Upload[]> =>
      Promise.all(
        attachments.map(async (file) => {
          if ("id" in file) return readForSending({ ...reader, fileId: file.id });

          const content = encoder.encode(file.text);

          return { name: file.name, type: file.type, size: content.byteLength, content };
        }),
      ),

    describeByMessages: (messageIds: readonly string[]) =>
      new Map(
        filesRepository
          .listByMessages(messageIds)
          .entries()
          .map(([messageId, records]) => [messageId, records.map(toMessageAttachment)]),
      ),

    save: ({ accountId, messageId, uploads }: SaveOptions) =>
      Promise.all(
        uploads.map(async ({ name, type, size, content }) => {
          const id = crypto.randomUUID();
          const key = `${accountId}/${id}`;
          const stored = content !== null && (await putInStore({ key, bytes: content, type }));

          return filesRepository.add({
            id,
            accountId,
            messageId,
            name,
            type,
            size,
            key: stored ? key : null,
          });
        }),
      ),

    async read(fileId: string) {
      const file = filesRepository.findById(fileId);
      const content = file ? await readContent(file) : undefined;

      return file && content ? { file, content } : undefined;
    },

    removeExpired: (now = new Date()) => removeFiles(filesRepository.listExpired(now)),

    // Runs before the account's rows go: they hold the files' keys in the bucket.
    removeByAccount: (accountId: string) => removeFiles(filesRepository.listByAccount(accountId)),

    unavailableError,
  };
}

export type FilesService = ReturnType<typeof createFilesService>;
