import { createHmac } from "node:crypto";

import type { Channel, ChannelState, OutboundFile } from "@artil/channels/contract";
import { AppError } from "@artil/errors";
import { formatBytes } from "@artil/utils/text";

import type { ChannelStateRepository } from "./repository";
import type { ChannelKind } from "./schema";

function invalid(message: string) {
  return new AppError({ code: "invalid_input", message });
}

type CheckLimitsOptions = {
  channel: Channel;
  text: string;
  files: readonly Pick<OutboundFile, "name" | "size">[];
};

export function checkLimits({ channel, text, files }: CheckLimitsOptions) {
  const { name, limits } = channel;
  const { fileSize } = limits;

  if (text.length > limits.text) {
    throw invalid(`A ${name} message holds at most ${limits.text} characters`);
  }

  if (files.length > limits.files) {
    throw invalid(`A ${name} message carries up to ${limits.files} files`);
  }

  const tooBig = fileSize && files.find(({ size }) => size > fileSize);

  if (tooBig) {
    throw invalid(
      `${tooBig.name} is ${formatBytes(tooBig.size)}; ${name} takes files of up to ${formatBytes(fileSize)}`,
    );
  }
}

type CreateChannelsServiceOptions = {
  channels: ReadonlyMap<ChannelKind, Channel>;
  stateRepository: ChannelStateRepository;
  publicUrl?: string;
  secret: string;
};

export function createChannelsService({
  channels,
  stateRepository,
  publicUrl,
  secret,
}: CreateChannelsServiceOptions) {
  return {
    list: () => [...channels.values()],

    openState: (kind: ChannelKind): ChannelState => ({
      read: (key) => stateRepository.findValue({ channel: kind, key }),
      write: (key, value) => {
        stateRepository.setValue({ channel: kind, key, value });
      },
    }),

    find: (kind: ChannelKind) => channels.get(kind),

    webhookUrl: (kind: ChannelKind) => publicUrl && `${publicUrl}/api/channels/${kind}`,

    webhookSecret: (kind: ChannelKind) =>
      createHmac("sha256", secret).update(`channel:${kind}`).digest("base64url"),

    get(kind: ChannelKind) {
      const channel = channels.get(kind);

      if (!channel) {
        throw new AppError({
          code: "invalid_input",
          message: `This server has no ${kind} channel; it has ${[...channels.keys()].join(", ")}`,
        });
      }

      return channel;
    },
  };
}

export type ChannelsService = ReturnType<typeof createChannelsService>;
