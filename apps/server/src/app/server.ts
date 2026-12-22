import { hostname } from "node:os";

import type { Channel } from "@artil/channels/contract";
import { errorMessage } from "@artil/errors";
import { hour, second } from "@artil/utils/time";

import { createReceivers } from "../domains/channels/receivers";
import type { ChannelKind } from "../domains/channels/schema";
import { createPasswordCheck } from "../domains/sign-in/password";
import type { Config } from "../platform/config";
import { openDatabase } from "../platform/db/connection";
import { createHosts } from "../platform/http/hosts";
import { createS3Store, type FileStore } from "../platform/storage";
import type { Tailscale } from "../platform/tailscale";
import { createApp } from "./http";
import { createServices } from "./services";

function startingResponse() {
  return new Response("Starting", { status: 503 });
}

type StartServerOptions = {
  config: Config;
  databasePath: string;
  migrationsFolder: string;
  tailscale?: Tailscale;
  channels: ReadonlyMap<ChannelKind, Channel>;
  password: () => Promise<string | null>;
  log: (line: string) => void;
  store?: FileStore;
};

export async function startServer({
  config,
  databasePath,
  migrationsFolder,
  tailscale,
  channels,
  password,
  log,
  store = config.s3 ? createS3Store(config.s3) : undefined,
}: StartServerOptions) {
  await using startup = new AsyncDisposableStack();

  const database = openDatabase({ path: databasePath, migrationsFolder, secret: config.secret });

  startup.defer(() => database.close());

  // The port is taken first, so what else opens can name it; requests wait until the server is
  // ready.
  let handleRequest: (request: Request) => Response | Promise<Response> = startingResponse;

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: config.port,
    fetch: (request) => handleRequest(request),
    idleTimeout: 60,
  });

  startup.defer(() => server.stop(true));

  const port = server.port ?? config.port;

  const publicUrl = config.public && tailscale ? await tailscale.open(port) : undefined;

  if (publicUrl) startup.defer(() => tailscale?.close());

  const baseUrl = publicUrl ?? `http://localhost:${port}`;

  const services = createServices({
    db: database.db,
    secret: config.secret,
    baseUrl,
    publicUrl,
    store,
    channels,
    log,
  });

  const app = createApp({
    services,
    hosts: createHosts({ publicUrl }),
    password: createPasswordCheck({ hash: password }),
    workspace: { id: config.workspaceId, name: hostname(), ownerId: config.ownerId },
    log,
  });

  handleRequest = app.fetch;

  const receivers = channels
    .values()
    .map((channel) =>
      createReceivers({
        channel,
        webhookUrl: services.channels.webhookUrl(channel.kind),
        webhookSecret: services.channels.webhookSecret(channel.kind),
        addresses: services.addresses,
        receive: services.messages.receive,
        log,
      }),
    )
    .toArray();

  function syncReceivers() {
    for (const channelReceivers of receivers) channelReceivers.sync();
  }

  startup.defer(() => {
    for (const channelReceivers of receivers) channelReceivers.stop();
  });

  syncReceivers();

  let dataVersion = database.dataVersion();

  const databaseWatcher = setInterval(() => {
    const currentDataVersion = database.dataVersion();

    if (currentDataVersion !== dataVersion) {
      dataVersion = currentDataVersion;
      syncReceivers();
    }
  }, 2 * second);

  startup.defer(() => clearInterval(databaseWatcher));

  function removeExpiredFiles() {
    services.files
      .removeExpired()
      .catch((cause: unknown) =>
        log(`Could not remove expired files: ${errorMessage(cause, String(cause))}`),
      );
  }

  removeExpiredFiles();

  const expiredFilesTimer = setInterval(removeExpiredFiles, hour);

  startup.defer(() => clearInterval(expiredFilesTimer));

  const resources = startup.move();

  return {
    baseUrl,
    port,
    services,

    stop: () => resources.disposeAsync(),
  };
}
