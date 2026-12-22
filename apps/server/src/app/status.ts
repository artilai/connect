import { errorMessage } from "@artil/errors";

import { toRows } from "../platform/commands";
import type { Config } from "../platform/config";
import { findRunningPort } from "../platform/running";
import type { Tailscale } from "../platform/tailscale";
import type { CommandContext } from "./context";
import { runningGreeting } from "./http";

type FindStartProblemsOptions = { config: Config; tailscale?: Tailscale };

type ShowStatusOptions = FindStartProblemsOptions & {
  context: CommandContext;
  out: (line: string) => void;
};

export function findStartProblems({ config, tailscale }: FindStartProblemsOptions) {
  const problems: string[] = [];

  if (config.public && !tailscale) {
    problems.push(
      "Public mode needs Tailscale: install it from https://tailscale.com/download, or keep the server on this computer with artil-connect set --local",
    );
  }

  if (config.public && config.password === null) {
    problems.push(
      "Public mode needs a password for the sign-in page: set one with artil-connect set --password",
    );
  }

  return problems;
}

async function isRunning(port: number) {
  try {
    const response = await fetch(`http://localhost:${port}/`, {
      signal: AbortSignal.timeout(1000),
    });

    return (await response.text()).startsWith(runningGreeting);
  } catch {
    return false;
  }
}

export async function showStatus({ config, tailscale, context, out }: ShowStatusOptions) {
  const problems = findStartProblems({ config, tailscale });

  const address = await context.baseUrl().catch((cause: unknown) => {
    problems.push(errorMessage(cause, String(cause)));

    return `http://localhost:${config.port}`;
  });

  const runningPort = (await findRunningPort(context.paths)) ?? config.port;

  const restart =
    runningPort === config.port
      ? ""
      : `, on port ${runningPort} until it restarts on ${config.port}`;

  out(
    [
      "Artil Connect",
      ...toRows([
        [
          "Address",
          `${address}, ${config.public ? "public through Tailscale Funnel" : "on this computer"}`,
        ],
        [
          "Running",
          (await isRunning(runningPort)) ? `yes${restart}` : "no; start it with: artil-connect",
        ],
      ]),
      ...(problems.length > 0
        ? ["", "Problems:", ...problems.map((problem) => `  ${problem}`)]
        : []),
    ].join("\n"),
  );
}
