import { expect, it } from "vitest";
import type { TaskRecord } from "../../domain/persistence-model";
import { findNamedTask, tenantToStoreUnder } from "./stored-task";

/** The rows of one agent: its card names `tenants`, and a message under each of `answered` got the task for an answer, or only the row that it says. */
function world(rows: Array<{ tenant: string; remoteTaskId: string; remoteContextId?: string }>, tenants: string[] = [], answered: string[] = []) {
  const stored = rows.map((row, index) => ({ remoteContextId: null, ...row, id: `${index}` }) as TaskRecord);
  const locked: string[] = [];
  const ports = {
    agents: { findLatestCardSnapshot: async () => ({ normalizedCardJson: { supportedInterfaces: tenants.map((tenant) => ({ url: "https://agent.test", protocolBinding: "JSONRPC", protocolVersion: "1.0", tenant })) } }) as never },
    tasks: {
      lockRemoteTask: async (_agent: string, id: string) => { locked.push(id); },
      findById: async (_organization: string, id: string) => stored.find((row) => row.id === id),
      findByRemoteIdentity: async (by: { tenant: string; remoteTaskId: string }) => stored.find((row) => row.tenant === by.tenant && row.remoteTaskId === by.remoteTaskId),
      findManyByRemoteIds: async (by: { tenant: string; remoteTaskIds: string[] }) => stored.filter((row) => row.tenant === by.tenant && by.remoteTaskIds.includes(row.remoteTaskId!)) as never,
      findUnderOtherTenants: async (by: { tenant: string; remoteTaskId: string }) => stored.filter((row) => row.remoteTaskId === by.remoteTaskId && row.tenant !== by.tenant),
    },
    commands: { answeredWith: async (_organization: string, tenant: string, id: string) => answered.includes(tenant) || answered.includes(`${tenant} in ${id}`) },
  };
  const identity = (tenant: string) => ({ organizationId: "o", agentId: "a", tenant, remoteTaskId: "1" });
  return { locked, store: (tenant: string, contextId = "") => tenantToStoreUnder(ports, identity(tenant), contextId), find: async (tenant: string) => (await findNamedTask(ports, identity(tenant)))?.tenant };
}

it("stores an answer with the task it is about, whichever of its tenants means nothing to the agent", async () => {
  const plain = world([{ tenant: "", remoteTaskId: "1", remoteContextId: "c" }]);
  expect([await plain.store("made-up", "C "), await plain.store("made-up"), await plain.store("")]).toEqual(["", "", ""]);
  expect(plain.locked).toEqual(["1", "1", "1"]);
  // The made-up one came first.
  const first = world([{ tenant: "made-up", remoteTaskId: "1" }]);
  expect([await first.store("", "c"), await first.store("another"), await first.store("made-up")]).toEqual(["made-up", "made-up", "made-up"]);
  // A task from before the agent's default tenant was known has none.
  expect(await world([{ tenant: "", remoteTaskId: "1" }], ["beta", "acme"]).store("acme")).toBe("");
});

it("does so also where the agent's card names a tenant, whichever came first", async () => {
  const main = world([{ tenant: "main", remoteTaskId: "1", remoteContextId: "c" }], ["main"]);
  expect([await main.store("made-up", "c"), await main.store("made-up"), await main.store("", "c")]).toEqual(["main", "main", "main"]);
  const madeUp = world([{ tenant: "made-up", remoteTaskId: "1", remoteContextId: "c" }], ["main"]);
  expect([await madeUp.store("main", "c"), await madeUp.store("", "c")]).toEqual(["made-up", "made-up"]);
  // Of several tasks with the number it is the one in the same conversation.
  const several = world([{ tenant: "main", remoteTaskId: "1", remoteContextId: "c" }, { tenant: "second", remoteTaskId: "1", remoteContextId: "d" }, { tenant: "third", remoteTaskId: "1" }], ["main", "second", "third"]);
  expect([await several.store("made-up", "D"), await several.store("made-up", "e")]).toEqual(["second", "third"]);
});

it("keeps the tasks of tenants apart that the agent tells apart", async () => {
  const named = world([{ tenant: "", remoteTaskId: "1" }, { tenant: "acme", remoteTaskId: "1" }], ["beta", "acme"]);
  expect([await named.store("beta"), await named.store("acme")]).toEqual(["beta", "acme"]);
  // Its card may not name them all. Then the same number in another conversation is another task.
  const numbered = world([{ tenant: "", remoteTaskId: "1", remoteContextId: "c" }]);
  expect(await numbered.store("blue", "d")).toBe("blue");
  const beside = world([{ tenant: "main", remoteTaskId: "1", remoteContextId: "c" }], ["main"]);
  expect(await beside.store("blue", "d")).toBe("blue");
});

it("finds a task under another tenant only for someone who got it as an answer there", async () => {
  const row = [{ tenant: "", remoteTaskId: "1" }];
  expect([await world(row, [], ["made-up"]).find("made-up"), await world(row).find("made-up"), await world(row).find("")]).toEqual(["", undefined, ""]);
  // An older task with the same number is not the one that they got.
  const numbered = world([{ tenant: "main", remoteTaskId: "1" }, { tenant: "second", remoteTaskId: "1" }], ["main", "second"], ["made-up in 1"]);
  expect(await numbered.find("made-up")).toBe("second");
});
