import {
  type CANCEL_SYMBOL,
  cancel,
  confirm,
  intro,
  isCancel,
  log,
  note,
  outro,
  password,
  select,
  spinner,
  text,
} from "@clack/prompts";

import type { Channel } from "@artil/channels/contract";
import { errorMessage } from "@artil/errors";
import { shellQuoted } from "@artil/utils/shell";

import { createAccessCommands } from "../domains/access/commands";
import { signInGuide } from "../domains/accounts/commands";
import { tokenQuestions } from "../domains/addresses/commands";
import { hashPassword, validatePassword } from "../domains/sign-in/password";
import type { ArtilCli } from "../platform/artil-cli";
import { highlightCommands, type ReadSecret, validateFilled } from "../platform/commands";
import {
  type Config,
  newConfig,
  type Paths,
  type S3Settings,
  writeConfig,
} from "../platform/config";
import { checkStore, createS3Store } from "../platform/storage";
import type { Tailscale } from "../platform/tailscale";
import { type CommandContext, openCommandContext } from "./context";

export class SetupStopped extends Error {
  override name = "SetupStopped";
}

function stopSetup(): never {
  cancel(
    "Setup stopped. The accounts and channels you added are saved; continue with: artil-connect setup",
  );
  throw new SetupStopped("Setup stopped");
}

function requireAnswer<Value>(value: Value | typeof CANCEL_SYMBOL): Value {
  if (isCancel(value)) stopSetup();

  return value;
}

async function createAccounts(context: CommandContext) {
  const existingAccounts = context.accounts.list();

  if (existingAccounts.length > 0) {
    log.info(`Accounts: ${existingAccounts.map(({ name }) => name).join(", ")}`);
  }

  const namesInput = requireAnswer(
    await text({
      message:
        existingAccounts.length === 0
          ? "Accounts to create, separated by commas"
          : "More accounts to create, if any",
      placeholder: "claude, codex",
      defaultValue: existingAccounts.length === 0 ? "claude, codex" : "",
    }),
  );

  for (const name of namesInput
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)) {
    try {
      const account = context.accounts.create(name);

      log.success(`Created ${account.name}`);
    } catch (cause) {
      log.warn(errorMessage(cause, `Could not create ${name}`));
    }
  }
}

type SetUpChannelOptions = { context: CommandContext; channel: Channel; readSecret: ReadSecret };

async function setUpChannel({ context, channel, readSecret }: SetUpChannelOptions) {
  function accountsWithout() {
    return context.accounts
      .list()
      .filter(
        ({ id }) => !context.addresses.findByAccount({ accountId: id, channel: channel.kind }),
      );
  }

  let connected = false;
  let accounts = accountsWithout();

  while (accounts.length > 0) {
    const connectNow = requireAnswer(
      await confirm({
        message: `Connect ${channel.name} to ${connected ? "another" : "an"} account?`,
        initialValue: false,
      }),
    );

    if (!connectNow) return;

    const accountId = requireAnswer(
      await select({
        message: `Which account connects to ${channel.name}?`,
        options: accounts.map(({ id, name }) => ({ value: id, label: name })),
      }),
    );

    const account = accounts.find(({ id }) => id === accountId);

    if (!account) return;

    const token =
      (await readSecret(tokenQuestions({ channel, account: account.name }))) ?? stopSetup();

    const progressSpinner = spinner();

    progressSpinner.start(`Connecting ${channel.name}`);

    try {
      const { address } = await context.addresses.connect({
        accountId: account.id,
        kind: channel.kind,
        token: token.trim(),
      });

      progressSpinner.stop(`${address.value} now reaches ${account.name} on ${channel.name}`);
      connected = true;
    } catch (cause) {
      progressSpinner.error(errorMessage(cause, `Could not connect ${channel.name}`));

      continue;
    }

    accounts = accountsWithout();

    const sender = requireAnswer(
      await text({
        message: `Who can wake ${account.name} on ${channel.name}? Enter their ${channel.name} ${channel.labels.contact}, or leave it empty and choose after they write`,
        defaultValue: "",
      }),
    ).trim();

    if (sender) {
      try {
        const accessCommands = createAccessCommands({
          ...context,
          out: (line) => log.success(line),
        });

        await accessCommands
          .get("account allow")
          ?.run({ account: account.name, who: sender, channel: channel.kind });
      } catch (cause) {
        log.warn(errorMessage(cause, `Could not add ${sender}`));
      }
    } else {
      log.info(
        `Write to ${account.name} on ${channel.name}, then let yourself in with: artil-connect account allow ${shellQuoted(account.name)} --channel ${channel.kind}`,
      );
    }
  }
}

async function askS3Settings(current: S3Settings | null): Promise<S3Settings> {
  const endpoint = requireAnswer(
    await text({
      message: "Endpoint",
      placeholder: "https://<account>.r2.cloudflarestorage.com",
      initialValue: current?.endpoint ?? "",
      validate: (value) =>
        URL.canParse(value?.trim() ?? "") ? undefined : "Enter a full URL, starting with https://",
    }),
  );

  const bucket = requireAnswer(
    await text({
      message: "Bucket",
      initialValue: current?.bucket ?? "",
      validate: validateFilled,
    }),
  );

  const region = requireAnswer(
    await text({
      message: "Region",
      initialValue: current?.region ?? "auto",
      validate: validateFilled,
    }),
  );

  const accessKeyId = requireAnswer(
    await text({
      message: "Access key id",
      initialValue: current?.accessKeyId ?? "",
      validate: validateFilled,
    }),
  );

  const secretAccessKey = requireAnswer(
    await password({ message: "Secret access key", validate: validateFilled }),
  );

  return {
    endpoint: endpoint.trim(),
    bucket: bucket.trim(),
    region: region.trim(),
    accessKeyId: accessKeyId.trim(),
    secretAccessKey: secretAccessKey.trim(),
  };
}

async function setUpFiles(config: Config): Promise<S3Settings | null> {
  const useBucket = requireAnswer(
    await confirm({
      message: "Store the files in messages in an S3-compatible bucket? Without one, files are off",
      initialValue: config.s3 !== null,
    }),
  );

  if (!useBucket) return null;

  const settings = await askS3Settings(config.s3);
  const progressSpinner = spinner();

  progressSpinner.start("Checking the bucket");

  try {
    await checkStore(createS3Store(settings));
    progressSpinner.stop("The bucket works, and files are on");

    return settings;
  } catch (cause) {
    progressSpinner.error(
      `Could not save a file to the bucket: ${errorMessage(cause, String(cause))}. Files stay off; try again with: artil-connect setup`,
    );

    return null;
  }
}

type SetUpModeOptions = { config: Config; tailscale?: Tailscale };

async function setUpMode({ config, tailscale }: SetUpModeOptions) {
  const mode = requireAnswer(
    await select({
      message: "Who can reach this server?",
      initialValue: config.public ? "public" : "local",
      options: [
        { value: "local", label: "Only this computer" },
        {
          value: "public",
          label: "Anyone, through Tailscale Funnel",
          hint: "for ChatGPT and agents on other computers",
        },
      ],
    }),
  );

  if (mode === "local") return { public: false, password: config.password };

  if (!tailscale) {
    log.warn(
      "Tailscale is not installed, so the server stays on this computer. Install it from https://tailscale.com/download, then run: artil-connect setup",
    );

    return { public: false, password: config.password };
  }

  try {
    log.info(`The server will be at ${await tailscale.publicUrl()}`);
  } catch (cause) {
    log.warn(`${errorMessage(cause, String(cause))}. The server stays on this computer.`);

    return { public: false, password: config.password };
  }

  const keepPassword =
    config.password !== null &&
    requireAnswer(
      await confirm({
        message: "Keep the current password for the sign-in page?",
        initialValue: true,
      }),
    );

  if (keepPassword) return { public: true, password: config.password };

  const newPassword = requireAnswer(
    await password({
      message: "Choose a password for the sign-in page; everyone who signs in has to enter it",
      validate: validatePassword,
    }),
  );

  return { public: true, password: await hashPassword(newPassword) };
}

async function installArtilCli(artil: ArtilCli) {
  if (artil.installed) return;

  const installNow = requireAnswer(
    await confirm({
      message: "Install the artil CLI? Agents send and receive messages with it",
      initialValue: true,
    }),
  );

  if (!installNow) {
    log.info("Install it later with: bun add -g artil-ai");

    return;
  }

  const progressSpinner = spinner();

  progressSpinner.start("Installing the artil CLI");

  try {
    await artil.install();
    progressSpinner.stop("The artil CLI is installed");
  } catch (cause) {
    progressSpinner.error(errorMessage(cause, "Could not install the artil CLI"));
    log.info("Install it with: bun add -g artil-ai");
  }
}

type RunSetupOptions = {
  paths: Paths;
  config?: Config;
  builtInChannels: readonly Channel[];
  artil: ArtilCli;
  migrationsFolder: string;
  tailscale?: Tailscale;
  readSecret: ReadSecret;
  out: (line: string) => void;
};

export async function runSetup({
  paths,
  config: savedConfig,
  builtInChannels,
  artil,
  migrationsFolder,
  tailscale,
  readSecret,
  out,
}: RunSetupOptions) {
  intro("Artil Connect setup");

  await installArtilCli(artil);

  const config = savedConfig ?? newConfig({ channels: builtInChannels.map(({ kind }) => kind) });

  await writeConfig(paths, config);

  const context = await openCommandContext({
    paths,
    config,
    builtInChannels,
    migrationsFolder,
    tailscale,
    out,
  });

  try {
    await createAccounts(context);

    for (const channel of context.channels.list()) {
      if (channel.connect) await setUpChannel({ context, channel, readSecret });
    }

    const s3 = await setUpFiles(config);
    const mode = await setUpMode({ config, tailscale });
    const updatedConfig = { ...config, ...mode, s3 };

    await writeConfig(paths, updatedConfig);

    const names = context.accounts.list().map(({ name }) => name);

    const baseUrl =
      updatedConfig.public && tailscale
        ? await tailscale.publicUrl()
        : `http://localhost:${updatedConfig.port}`;

    if (names.length > 0) note(highlightCommands(signInGuide({ baseUrl, names })), "Sign in");

    outro(`Saved to ${paths.config}`);

    return updatedConfig;
  } finally {
    context.close();
  }
}
