import nextEnvironment from "@next/env";
nextEnvironment.loadEnvConfig(process.cwd());
const { ARTIFACT_STORES, loadArtifactStoreConfig, openArtifactStore } = await import("../src/server/runtime/artifact-store");
const { copyArtifacts } = await import("../src/server/application/services/copy-artifacts");
const args = process.argv.slice(2);
const usage = `Usage: artifacts:copy -- --from STORE --to STORE [--verify]\nSTORE is one of: ${ARTIFACT_STORES.join(", ")}.`;
const option = (name: string) => { const index = args.indexOf(name); return index < 0 ? undefined : args.splice(index, 2)[1]; };
const from = option("--from");
const to = option("--to");
const verify = args.includes("--verify");
const known = (name: string | undefined): name is string => (ARTIFACT_STORES as readonly string[]).includes(name ?? "");
if (args.some((arg) => arg !== "--verify") || !known(from) || !known(to) || from === to) throw new Error(usage);
const [source, target] = await Promise.all([from, to].map(async (kind) => {
  const store = await openArtifactStore(loadArtifactStoreConfig(process.env, kind));
  try { await store.check(); } catch (error) { throw new Error(`The ${kind} store cannot be used: ${error instanceof Error ? error.message : String(error)}`, { cause: error }); }
  return store;
}));
let next = 1000;
const report = await copyArtifacts(source, target, { verify, onProgress: ({ copied, present, failed }) => {
  const done = copied + present + failed.length;
  if (done >= next) { console.log(`${done} files checked, ${copied} copied.`); next += 1000; }
} });
for (const { objectKey, reason } of report.failed) console.error(`Not copied: ${objectKey}. ${reason}`);
console.log(`Copied ${report.copied} files from ${from} to ${to}. ${report.present} were already there, ${report.failed.length} failed.`);
if (report.failed.length) process.exitCode = 1;
