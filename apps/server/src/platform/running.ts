import { readFile, rename, rm, writeFile } from "node:fs/promises";

import { z } from "zod";

import type { Paths } from "./config";

const runningSchema = z.object({ pid: z.int(), port: z.int() });

type MarkRunningOptions = { paths: Paths; port: number };

export async function markRunning({ paths, port }: MarkRunningOptions) {
  const draft = `${paths.running}.${process.pid}.tmp`;

  await writeFile(draft, `${JSON.stringify({ pid: process.pid, port })}\n`, { mode: 0o600 });
  await rename(draft, paths.running);
}

export async function unmarkRunning(paths: Paths) {
  await rm(paths.running, { force: true });
}

function isAlive(pid: number) {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
}

function readNote(text: string) {
  try {
    return runningSchema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

// A killed server leaves its note behind.
export async function findRunningPort(paths: Paths) {
  const text = await readFile(paths.running, "utf8").catch(() => "");
  const running = readNote(text);

  return running && isAlive(running.pid) ? running.port : undefined;
}
