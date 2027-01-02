import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { JsonValue } from "../../domain/persistence-model";
import type { DatabaseConfig } from "./config";
import { createDatabaseOrm } from "./orm";
import { createPersistenceRepositories } from "./repositories";
import { provisionIdentity } from "./identity-repository";
import { DatabaseAgentRegistry } from "../../runtime/agent-registry";
import { personActor, systemActor } from "../../application/ports/actor";
import { FilesystemArtifactStore } from "../blob/filesystem-artifact-store";
import { acceptCommand, createCommandDispatcher } from "../../runtime/commands";
import { SafeDispatchRetry, type A2ACommandGateway } from "../../application/ports/command-dispatch";

async function contract(config: DatabaseConfig, directory: string) {
  const orm = await createDatabaseOrm(config);
  const store = new FilesystemArtifactStore(join(directory, "objects"));
  try {
    if ((await orm.migrator.getExecuted()).length) await orm.migrator.down({ to: 0 });
    await orm.migrator.up();
    const registry = new DatabaseAgentRegistry({ orm, legacyFilePath: join(directory, "absent"), environmentUrls: () => [] }).as(systemActor("provisioning"));
    const agent = await registry.add("https://ordering.example.test/card");
    const org = (await createPersistenceRepositories(orm.em.fork()).organizations.findBySlug("local"))!;
    const admin = personActor(await provisionIdentity(orm.em.fork(), { issuer: "https://idp.test", subject: "admin", organizationId: org.id, displayName: "Admin", role: "admin" }), "web");
    let key = 0;
    const send = async (text: string, contextId?: string) => {
      await acceptCommand(admin, agent.id, { text, ...(contextId ? { contextId } : {}) }, String(key++), { orm, store });
      await new Promise((resolve) => setTimeout(resolve, 5));
    };
    const delivered: string[] = [];
    const held = new Map<string, () => void>();
    let failOnce = true;
    const gateway: A2ACommandGateway = { dispatch: async (_agent, command, params): Promise<JsonValue> => {
      if (command.action === "cancelTask") return { task: { id: "open-task", status: { state: "TASK_STATE_CANCELED" } } };
      if (params.text === "open") return { task: { id: "open-task", status: { state: "TASK_STATE_WORKING" } } };
      const text = params.text as string;
      if (text === "retry" && failOnce) { failOnce = false; throw new SafeDispatchRetry("discovery"); }
      delivered.push(text);
      if (text.startsWith("slow")) await new Promise<void>((resolve) => held.set(text, resolve));
      return { message: { messageId: `reply-${text}`, role: "ROLE_AGENT", parts: [{ text }] } };
    } };
    const run = () => createCommandDispatcher({ orm, store, gateway }).runOne();
    /** A stored, unfinished task that a cancel can name. */
    const taskId = async () => {
      await send("open");
      await run();
      return "open-task";
    };
    const until = async (text: string) => { while (!held.has(text)) await new Promise((resolve) => setTimeout(resolve, 10)); };

    await send("slow-a", "a");
    await send("second-a", "a");
    await send("other-b", "b");
    await send("new-conversation");
    const slow = run();
    await until("slow-a");
    // Another conversation and a new one go ahead; the same conversation waits.
    expect(await run()).toBe(true);
    expect(await run()).toBe(true);
    expect(await run()).toBe(false);
    expect([...delivered].sort()).toEqual(["new-conversation", "other-b", "slow-a"]);
    held.get("slow-a")!();
    await slow;
    expect(await run()).toBe(true);
    expect(delivered.at(-1)).toBe("second-a");

    // A command backing off still holds its place in the conversation.
    await send("retry", "c");
    await send("after-retry", "c");
    expect(await run()).toBe(true);
    expect(await run()).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await run();
    await run();
    expect(delivered.slice(-2)).toEqual(["retry", "after-retry"]);

    // Competing workers never take two commands of one conversation.
    await send("slow-d", "d");
    await send("next-d", "d");
    const racers = [run(), run(), run()];
    await until("slow-d");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(delivered).not.toContain("next-d");
    held.get("slow-d")!();
    await Promise.all(racers);
    while (await run());

    // One agent cannot take more than its share; another agent and a cancel still get through.
    const second = await registry.add("https://ordering-two.example.test/card");
    const limited = () => createCommandDispatcher({ orm, store, gateway, perAgent: 1 }).runOne();
    const open = await taskId();
    await send("slow-e");
    await send("queued-e");
    const occupying = limited();
    await until("slow-e");
    expect(await limited()).toBe(false);
    await acceptCommand(admin, second.id, { text: "elsewhere" }, String(key++), { orm, store });
    expect(await limited()).toBe(true);
    expect(delivered.at(-1)).toBe("elsewhere");
    await acceptCommand(admin, agent.id, { action: "cancelTask", taskId: open }, String(key++), { orm, store });
    expect(await limited()).toBe(true);
    expect(delivered).not.toContain("queued-e");
    held.get("slow-e")!();
    await occupying;
    expect(await limited()).toBe(true);
    expect(delivered.at(-1)).toBe("queued-e");
  } finally { await orm.close(true); }
}

async function temporary(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "taskbay-ordering-"));
  try { await run(directory); } finally { await rm(directory, { recursive: true, force: true }); }
}

describe("command ordering", () => {
  it("delivers conversations side by side and each one in order", async () => {
    await temporary((directory) => contract({ profile: "pglite", dataDir: join(directory, "pglite") }, directory));
  });
});

const postgresUrl = process.env.A2A_TEST_POSTGRES_URL;
if (process.env.CI === "true" && !postgresUrl) throw new Error("CI must set A2A_TEST_POSTGRES_URL");
if (postgresUrl && !decodeURIComponent(new URL(postgresUrl).pathname).includes("test")) throw new Error("A2A_TEST_POSTGRES_URL must target a test database");
(postgresUrl ? describe : describe.skip)("PostgreSQL command ordering", () => {
  it("passes the same contract", async () => {
    await temporary((directory) => contract({ profile: "postgresql", url: postgresUrl! }, directory));
  });
});
