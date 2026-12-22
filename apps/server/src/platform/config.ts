import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

const defaultPort = 4747;

const s3Schema = z.object({
  endpoint: z.url(),
  bucket: z.string().min(1),
  region: z.string().min(1),
  accessKeyId: z.string().min(1),
  secretAccessKey: z.string().min(1),
});

export type S3Settings = z.infer<typeof s3Schema>;

const configSchema = z.object({
  version: z.literal(1),
  port: z.int().min(1).max(65_535),
  public: z.boolean(),
  password: z.string().nullable(),
  secret: z.string().min(32),
  workspaceId: z.uuid(),
  ownerId: z.uuid(),
  s3: s3Schema.nullable(),
  channels: z.array(z.string().min(1)),
});

export type Config = z.infer<typeof configSchema>;

type NewConfigOptions = { channels: readonly string[] };

export function newConfig({ channels }: NewConfigOptions): Config {
  return {
    version: 1,
    port: defaultPort,
    public: false,
    password: null,
    secret: randomBytes(32).toString("base64url"),
    workspaceId: crypto.randomUUID(),
    ownerId: crypto.randomUUID(),
    s3: null,
    channels: [...channels],
  };
}

export function pathsIn(dataDir: string) {
  return {
    dataDir,
    config: join(dataDir, "config.json"),
    database: join(dataDir, "artil.db"),
    running: join(dataDir, "running.json"),
  };
}

export type Paths = ReturnType<typeof pathsIn>;

export async function readConfig(paths: Paths) {
  let text: string;

  try {
    text = await readFile(paths.config, "utf8");
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return undefined;

    throw cause;
  }

  const parsed = configSchema.safeParse(JSON.parse(text));

  if (!parsed.success) {
    throw new Error(`${paths.config} is not a config this server reads: ${parsed.error.message}`);
  }

  return parsed.data;
}

export async function writeConfig(paths: Paths, config: Config) {
  await mkdir(paths.dataDir, { recursive: true, mode: 0o700 });
  await chmod(paths.dataDir, 0o700);

  const draft = `${paths.config}.${process.pid}.tmp`;

  await writeFile(draft, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await rename(draft, paths.config);
}
