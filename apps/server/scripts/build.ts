import { cp, rm } from "node:fs/promises";

import manifest from "../package.json";

const root = new URL("..", import.meta.url).pathname;

const dist = `${root}dist`;

await rm(dist, { recursive: true, force: true });

const built = await Bun.build({
  entrypoints: [`${root}src/main.ts`],
  target: "bun",
  outdir: `${dist}/bin`,
  sourcemap: "linked",
  // hono-openapi tries zod-to-json-schema, which only zod 3 needs, and goes on without it.
  external: ["zod-to-json-schema"],
});

if (!built.success) {
  for (const log of built.logs) console.error(log);

  process.exit(1);
}

await cp(`${root}migrations`, `${dist}/migrations`, { recursive: true });

await cp(`${root}../../README.md`, `${dist}/README.md`);

await cp(`${root}../../LICENSE`, `${dist}/LICENSE`);

const published = {
  name: manifest.name,
  version: manifest.version,
  description: manifest.description,
  license: manifest.license,
  homepage: manifest.homepage,
  repository: manifest.repository,
  type: "module",
  bin: { "artil-connect": "bin/main.js" },
  files: ["bin", "migrations"],
  engines: { bun: ">=1.3.14" },
  // npm signs provenance only for public repositories.
  publishConfig: { access: "public" },
};

await Bun.write(`${dist}/package.json`, `${JSON.stringify(published, null, 2)}\n`);
