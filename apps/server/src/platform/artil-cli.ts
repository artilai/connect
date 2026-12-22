import { $ } from "bun";

export type ArtilCli = {
  installed: boolean;
  install: () => Promise<void>;
};

// --base-url needs artil 0.42.0 or newer.
export function loginCommand(baseUrl: string) {
  return `artil auth login --base-url ${baseUrl}`;
}

export function findArtilCli(): ArtilCli {
  return {
    installed: Bun.which("artil") !== null,

    async install() {
      const installed = await $`bun add -g artil-ai`.nothrow().quiet();

      if (installed.exitCode !== 0) {
        throw new Error(
          installed.stderr.toString().trim() || `bun add exited with ${installed.exitCode}`,
        );
      }
    },
  };
}
