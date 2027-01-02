import { spawn } from "node:child_process";
import { expect, it } from "vitest";

// Comparing `import.meta.url` with a hand-made file URL never matched on Windows, so the scripts ended without a word.
it.each(["fixture-form-agent", "fixture-content-agent", "fixture-scenario-agent"])("%s starts when it is run as a script", async (name) => {
  const child = spawn(process.execPath, [`scripts/${name}.mjs`, "0"], { stdio: ["ignore", "pipe", "inherit"] });
  const ended = new Promise((resolve) => child.once("exit", resolve));
  try {
    const url = await new Promise<string>((resolve, reject) => {
      child.stdout.once("data", (chunk: Buffer) => resolve(chunk.toString().split("\n")[0].trim()));
      child.once("exit", (code) => reject(new Error(`The script ended with code ${code} before it printed an address.`)));
    });
    expect((await fetch(url)).status).toBe(200);
  } finally { child.kill(); await ended; }
}, 20_000);
