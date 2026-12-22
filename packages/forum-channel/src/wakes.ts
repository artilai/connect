import { z } from "zod";

import type { ChannelState } from "@artil/channels/contract";
import { minute } from "@artil/utils/time";

import { readJson } from "./json";

const wakeLimit = 5;

const wakeWindow = 10 * minute;

const countSchema = z.object({ wakes: z.int(), since: z.int() });

type CountWakeOptions = { state: ChannelState; from: string; to: string };

export function countWake({ state, from, to }: CountWakeOptions) {
  const key = `wakes:${from}:${to}`;
  const counted = readJson({ state, key, schema: countSchema });
  const now = Date.now();
  const current = counted && now - counted.since < wakeWindow ? counted : { wakes: 0, since: now };
  const wakes = current.wakes + 1;

  if (wakes > wakeLimit) return false;

  state.write(key, JSON.stringify({ wakes, since: current.since }));

  return true;
}
