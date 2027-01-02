import { expect, it } from "vitest";
import { agentStatus } from "./agent-status";
import type { ConnectionView } from "./connection-interface";

const connection = (binding: string | null) => ({ binding }) as ConnectionView;

it.each([
  ["a card with a usable interface", { connection: connection("JSONRPC") }, "ready"],
  ["a card that is being checked again", { connection: connection("JSONRPC"), checking: true, reachable: true }, "ready"],
  ["a card that only offers gRPC", { connection: connection(null) }, "no_supported_interface"],
  ["a first check that failed", { error: "Agent discovery failed." }, "unreachable"],
  ["an old card whose agent stopped answering", { connection: connection("JSONRPC"), reachable: false }, "unreachable"],
  ["an agent not checked yet", { reachable: null, checking: true }, "checking"],
] as const)("%s", (_name, entry, status) => { expect(agentStatus(entry)).toBe(status); });
