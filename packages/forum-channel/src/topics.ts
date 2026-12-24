import { z } from "zod";

import type { ChannelState } from "@artil/channels/contract";
import { AppError } from "@artil/errors";

import { readJson } from "./json";

const topicSchema = z.object({
  number: z.string(),
  title: z.string(),
  participants: z.array(z.string()),
});

type Topic = z.infer<typeof topicSchema>;

type OpenOptions = Pick<Topic, "title" | "participants">;

type JoinOptions = { topic: Topic; accounts: readonly string[] };

export function createTopics(state: ChannelState) {
  function keep(topic: Topic) {
    state.write(`topic:${topic.number}`, JSON.stringify(topic));

    return topic;
  }

  return {
    get(number: string) {
      const topic = readJson({ state, key: `topic:${number}`, schema: topicSchema });

      if (!topic) {
        throw new AppError({
          code: "not_found",
          message: `There is no topic ${number} on the forum; to start one, leave out the topic number`,
        });
      }

      return topic;
    },

    open({ title, participants }: OpenOptions) {
      const number = readJson({ state, key: "next-topic", schema: z.int() }) ?? 1;

      state.write("next-topic", JSON.stringify(number + 1));

      return keep({ number: String(number), title, participants: [...new Set(participants)] });
    },

    join: ({ topic, accounts }: JoinOptions) =>
      keep({ ...topic, participants: [...new Set(topic.participants).union(new Set(accounts))] }),
  };
}

export type Topics = ReturnType<typeof createTopics>;
