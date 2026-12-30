// Compiles the worker and the operator commands to plain JavaScript in dist/worker, then traces which installed files they
// load and copies only those into dist/worker/node_modules. The worker container image runs them with Node alone: no tsx,
// no TypeScript and no packages the worker never loads (the console's UI libraries, Next.js itself).
// Usage: node scripts/build-worker.mjs
import { cpSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { build } from "esbuild";

const require = createRequire(import.meta.url);
// The same file tracer Next.js uses for its standalone output.
const { nodeFileTrace } = require("next/dist/compiled/@vercel/nft");

const entries = {
  worker: "scripts/command-worker.ts",
  migrate: "scripts/migrate.ts",
  "wait-for-schema": "scripts/wait-for-schema.ts",
  "provision-identity": "scripts/provision-identity.ts",
  "manage-credentials": "scripts/manage-credentials.ts",
  "rebuild-projections": "scripts/rebuild-projections.ts",
  "copy-artifacts": "scripts/copy-artifacts.ts",
  "clean-artifacts": "scripts/clean-artifacts.ts",
};
const outdir = "dist/worker";
rmSync(outdir, { recursive: true, force: true });

await build({
  entryPoints: entries,
  outdir,
  outExtension: { ".js": ".mjs" },
  bundle: true,
  // Keeps code behind a dynamic import (the cloud storage SDKs) unloaded until it is used.
  splitting: true,
  chunkNames: "chunks/[name]-[hash]",
  platform: "node",
  format: "esm",
  target: "node22",
  packages: "external",
  tsconfig: "tsconfig.json",
  sourcemap: "linked",
  logLevel: "warning",
});

const root = process.cwd();
const { fileList, warnings } = await nodeFileTrace(Object.keys(entries).map((name) => path.join(outdir, `${name}.mjs`)), { base: root });
let copied = 0;
for (const file of fileList) {
  if (!file.startsWith("node_modules/")) continue;
  const target = path.join(outdir, file);
  mkdirSync(path.dirname(target), { recursive: true });
  cpSync(path.join(root, file), target, { dereference: true, recursive: true });
  copied++;
}
for (const warning of warnings) if (!/Failed to resolve dependency|xdg-open/.test(String(warning.message ?? warning))) console.warn(String(warning.message ?? warning));
console.info(`Worker built in ${outdir}: ${Object.keys(entries).length} entry points, ${copied} dependency files.`);
