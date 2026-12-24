import { styleText } from "node:util";

import { confirm, isCancel, log, note, password } from "@clack/prompts";
import terminalLink from "terminal-link";

import { AppError } from "@artil/errors";

export type Command = {
  takes: readonly string[];
  flags: readonly string[];
  run: (values: Record<string, string>) => Promise<void> | void;
};

type DefineCommandOptions<Names extends readonly string[], Flags extends readonly string[]> = {
  takes: Names;
  flags?: Flags;
  run: (
    values: Record<Names[number], string> & Record<Flags[number], string | undefined>,
  ) => Promise<void> | void;
};

export function defineCommand<
  const Names extends readonly string[],
  const Flags extends readonly string[] = [],
>({ takes, flags, run }: DefineCommandOptions<Names, Flags>): Command {
  return { takes, flags: flags ?? [], run };
}

export function toRows(pairs: readonly (readonly [string, string])[]) {
  const width = Math.max(...pairs.map(([label]) => label.length)) + 2;

  return pairs.map(([label, value]) => `  ${label.padEnd(width)}${value}`);
}

const commandLine = /^( +)(artil(?:-connect)? .+)$/gmv;

const boxEdges = 6;

export function highlightCommands(text: string) {
  return text.replaceAll(
    commandLine,
    (_, indent: string, command: string) => `${indent}${styleText("cyan", command)}`,
  );
}

const markdownLink = /\[([^\]]+)\]\(([^\)\s]+)\)/gv;

function linkStyle(shown: string) {
  return styleText(["cyan", "underline"], shown);
}

export function withLinks(text: string) {
  return text.replaceAll(markdownLink, (_, label: string, url: string) =>
    terminalLink(linkStyle(`${label} ↗`), url, {
      fallback: () => `${label}: ${linkStyle(url)}`,
    }),
  );
}

type CreateOutOptions = {
  terminal: boolean;
  columns: () => number;
  write: (text: string) => void;
};

export function createOut({ terminal, columns, write }: CreateOutOptions) {
  if (!terminal) return write;

  return (text: string) => {
    const widest = Math.max(...text.split("\n").map((line) => line.length));
    const [title = "", ...body] = highlightCommands(withLinks(text)).split("\n");

    if (body.length > 0 && widest + boxEdges <= columns()) {
      note(body.join("\n"), title, { withGuide: false });
    } else {
      log.step([title, ...body].join("\n"), { spacing: 0 });
    }
  };
}

type SecretPart = { message: string; guide?: string };

type ReadSecretOptions = {
  message: string;
  parts?: readonly SecretPart[];
  validate?: (value: string | undefined) => string | undefined;
};

export type ReadSecret = (options: ReadSecretOptions) => Promise<string | undefined>;

type CreateSecretReaderOptions = {
  interactive: boolean;
  readStdin: () => Promise<string>;
  show: (text: string) => void;
};

export function validateFilled(value: string | undefined) {
  return value?.trim() ? undefined : "Enter a value";
}

export function createSecretReader({
  interactive,
  readStdin,
  show,
}: CreateSecretReaderOptions): ReadSecret {
  return async ({ message, parts = [{ message }], validate = validateFilled }) => {
    if (interactive) {
      const answers: string[] = [];

      for (const { message: question, guide } of parts) {
        if (guide) show(guide);

        const answer = await password({ message: question, validate });

        if (isCancel(answer)) return undefined;

        answers.push(answer);
      }

      return answers.join(" ");
    }

    // echo ends what it pipes in with a newline.
    const secret = (await readStdin()).replace(/\r?\n$/v, "");

    if (!secret.trim()) {
      throw new AppError({
        code: "invalid_input",
        message: `Pipe this in, or run the command in a terminal: ${message}`,
      });
    }

    const problem = validate(secret);

    if (problem) throw new AppError({ code: "invalid_input", message: `${message}: ${problem}` });

    return secret;
  };
}

export type Confirm = (question: string) => Promise<boolean>;

type CreateConfirmOptions = { interactive: boolean; yes: boolean };

export function createConfirm({ interactive, yes }: CreateConfirmOptions): Confirm {
  return async (question) => {
    if (yes) return true;

    if (!interactive) {
      throw new AppError({
        code: "invalid_input",
        message: `${question} Add --yes to confirm outside a terminal`,
      });
    }

    const answer = await confirm({ message: question, initialValue: false });

    return answer === true;
  };
}
