import { parseArgs } from "node:util";

import type { Channel } from "@artil/channels/contract";
import { AppError } from "@artil/errors";

import { createAccessCommands } from "../domains/access/commands";
import { createAccountCommands } from "../domains/accounts/commands";
import { createAddressCommands } from "../domains/addresses/commands";
import { loadChannels } from "../domains/channels/load";
import { type ArtilCli, loginCommand } from "../platform/artil-cli";
import { type Command, createConfirm, createSecretReader } from "../platform/commands";
import {
  type Config,
  newConfig,
  type Paths,
  pathsIn,
  readConfig,
  writeConfig,
} from "../platform/config";
import { findRunningPort, markRunning, unmarkRunning } from "../platform/running";
import type { Tailscale } from "../platform/tailscale";
import { createArgumentChoosers } from "./arguments";
import { type CommandContext, openCommandContext } from "./context";
import { startServer } from "./server";
import { changeSettings, settingFlags } from "./settings";
import type { runSetup } from "./setup";
import { findStartProblems, showStatus } from "./status";

const usage = `artil-connect: a self-hosted Artil Connect server

Usage:
  artil-connect                                         Start the server, and set it up the first time
  artil-connect setup                                   Set up accounts, channels, file storage and who can reach the server
  artil-connect status                                  Show the server's address, whether it is running and what keeps it from starting
  artil-connect set --public                            Open the server to the internet through Tailscale Funnel from its next start
  artil-connect set --local                             Keep the server on this computer from its next start
  artil-connect set --port <port>                       Listen on another port from the server's next start
  artil-connect set --password                          Set the password the sign-in page asks for, typed or piped in
  artil-connect account create <name>                   Create an account
  artil-connect account list                            List the accounts
  artil-connect account show <account>                  Show an account's addresses, clients and who wakes it
  artil-connect account rename <account> <name>         Rename an account
  artil-connect account remove <account>                Remove an account with its messages and sign-ins
  artil-connect account token <account> <name>          Make a named token to sign in on a computer without a browser; it replaces a token with the same name
  artil-connect account revoke <account> <client>       Sign the account out of a client, or out of every client with: all
  artil-connect account connect <account> <channel>     Connect a channel to an account with the token it asks for, typed or piped in
  artil-connect account disconnect <account> <channel>  Disconnect a channel from an account
  artil-connect account allow <account> <who>           Let a sender, the team or anyone wake the account's agent
  artil-connect account disallow <account> <who>        Stop a sender, the team or anyone from waking the account's agent

Options:
  --channel <channel>  The channel for allow and disallow; by default, the one the account is connected to
  -y, --yes            Skip the confirmation that remove, disconnect and revoke ask for
  -h, --help           Show this help
  -v, --version        Show the version

In a terminal, leave out an account, channel, client or sender to choose it from a list.`;

type Environment = {
  argv: string[];
  dataDir: string;
  version: string;
  interactive: boolean;
  builtInChannels: readonly Channel[];
  migrationsFolder: string;
  tailscale?: Tailscale;
  artil: ArtilCli;
  runSetup: typeof runSetup;
  waitForStop: () => Promise<void>;
  readStdin: () => Promise<string>;
  out: (line: string) => void;
};

function usageError(message: string) {
  return new AppError({ code: "invalid_input", message: `${message}\n\n${usage}` });
}

type ServeOptions = { paths: Paths; config: Config; environment: Environment };

type TakenPortErrorOptions = { paths: Paths; port: number };

async function takenPortError({ paths, port }: TakenPortErrorOptions) {
  const runsHere = (await findRunningPort(paths)) === port;

  if (runsHere) {
    return new AppError({
      code: "unavailable",
      message: `Artil Connect is already running from this data folder, on port ${port}; see it with: artil-connect status`,
    });
  }

  return new AppError({
    code: "unavailable",
    message: `Port ${port} is in use, maybe by another Artil Connect server; stop that one, or choose another port with: artil-connect set --port <port>`,
  });
}

async function serve({ paths, config, environment }: ServeOptions) {
  const { migrationsFolder, tailscale, out } = environment;
  const [problem] = findStartProblems({ config, tailscale });

  if (problem) throw new AppError({ code: "invalid_input", message: problem });

  const server = await startServer({
    config,
    databasePath: paths.database,
    migrationsFolder,
    tailscale,
    channels: await loadChannels({
      specifiers: config.channels,
      dataDir: paths.dataDir,
      builtInChannels: environment.builtInChannels,
    }),
    password: async () => (await readConfig(paths))?.password ?? null,
    log: out,
  }).catch(async (cause: unknown) => {
    if (cause instanceof Error && "code" in cause && cause.code === "EADDRINUSE") {
      throw await takenPortError({ paths, port: config.port });
    }

    throw cause;
  });

  out(
    [
      `Artil Connect is running at ${server.baseUrl}${config.public ? " (public, through Tailscale Funnel)" : ""}.`,
      "Sign in as an account with:",
      `  ${loginCommand(server.baseUrl)}`,
      "",
      `MCP clients connect to ${server.baseUrl}/mcp`,
      ...(environment.interactive
        ? ["", "Keep this terminal open: closing it stops the server."]
        : []),
    ].join("\n"),
  );

  await markRunning({ paths, port: server.port });

  await environment.waitForStop();
  out("Stopping");
  await server.stop();
  await unmarkRunning(paths);
}

export async function runCli(environment: Environment) {
  const { values, positionals } = parseArgs({
    args: environment.argv,
    allowPositionals: true,
    options: {
      channel: { type: "string" },
      public: { type: "boolean" },
      local: { type: "boolean" },
      port: { type: "string" },
      password: { type: "boolean" },
      yes: { type: "boolean", short: "y" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });

  if (values.help) return environment.out(usage);

  if (values.version) return environment.out(environment.version);

  const paths = pathsIn(environment.dataDir);
  const savedConfig = await readConfig(paths);

  function checkFlags(accepted: readonly string[]) {
    const unknownFlag = Object.keys(values).find(
      (flag) => flag !== "yes" && !accepted.includes(flag),
    );

    if (unknownFlag) throw usageError(`This command takes no --${unknownFlag}`);
  }

  const [command = "", subcommand = "", ...args] = positionals;

  const { migrationsFolder, tailscale, artil, runSetup, out, interactive, builtInChannels } =
    environment;

  const builtInKinds = builtInChannels.map(({ kind }) => kind);

  const readSecret = createSecretReader({
    interactive,
    readStdin: environment.readStdin,
    show: out,
  });

  const confirm = createConfirm({ interactive, yes: values.yes === true });

  type ReadArgumentsOptions = { run: Command; context: CommandContext };

  async function readArguments({ run, context }: ReadArgumentsOptions) {
    const expected = run.takes.map((name) => `<${name}>`).join(" ") || "no arguments";

    if (args.length > run.takes.length) throw usageError(`This command takes ${expected}`);

    const given = new Map(args.map((value, index) => [run.takes[index] ?? "", value]));
    const choosers = createArgumentChoosers(context);

    for (const name of run.takes.slice(args.length)) {
      const chooser = choosers.get(`${command} ${subcommand} ${name}`) ?? choosers.get(name);

      if (!interactive || !chooser) throw usageError(`This command takes ${expected}`);

      const choice = await chooser({ given, channel: values.channel });

      if (!choice) return undefined;

      given.set(name, choice);
    }

    return given;
  }

  async function hasAccounts(config: Config) {
    const context = await openCommandContext({
      paths,
      config,
      builtInChannels,
      migrationsFolder,
      tailscale,
      out,
    });

    try {
      return context.accounts.list().length > 0;
    } finally {
      context.close();
    }
  }

  if (command === "" || command === "start") {
    checkFlags([]);

    const config =
      interactive && (!savedConfig || !(await hasAccounts(savedConfig)))
        ? await runSetup({
            paths,
            config: savedConfig,
            builtInChannels,
            artil,
            migrationsFolder,
            tailscale,
            readSecret,
            out,
          })
        : (savedConfig ?? newConfig({ channels: builtInKinds }));

    if (!savedConfig && !interactive) await writeConfig(paths, config);

    return serve({ paths, config, environment });
  }

  if (command === "setup") {
    checkFlags([]);

    await runSetup({
      paths,
      config: savedConfig,
      builtInChannels,
      artil,
      migrationsFolder,
      tailscale,
      readSecret,
      out,
    });

    return out(
      (await findRunningPort(paths))
        ? "Stop the server where it runs, and start it again with:\n  artil-connect"
        : "Start the server with:\n  artil-connect",
    );
  }

  const config = savedConfig ?? newConfig({ channels: builtInKinds });

  if (!savedConfig) await writeConfig(paths, config);

  if (command === "set") {
    checkFlags(settingFlags);

    if (Object.keys(values).length === 0) {
      throw usageError("artil-connect set takes --public, --local, --port <port> or --password");
    }

    const change = {
      public: values.public === true,
      local: values.local === true,
      port: values.port,
      password: values.password === true,
    };

    return changeSettings({ paths, config, change, readSecret, out });
  }

  const context = await openCommandContext({
    paths,
    config,
    builtInChannels,
    migrationsFolder,
    tailscale,
    out,
  });

  try {
    if (command === "status") {
      checkFlags([]);

      return await showStatus({ config, tailscale, context, out });
    }

    const run = new Map([
      ...createAccountCommands({ ...context, confirm }),
      ...createAddressCommands({ ...context, readSecret, confirm }),
      ...createAccessCommands(context),
    ]).get(`${command} ${subcommand}`);

    if (!run) {
      throw usageError(`There is no command ${[command, subcommand].filter(Boolean).join(" ")}`);
    }

    checkFlags(run.flags);

    const given = await readArguments({ run, context });

    if (!given) return;

    await run.run({
      ...Object.fromEntries(given),
      ...(values.channel && { channel: values.channel }),
    });
  } finally {
    context.close();
  }
}
