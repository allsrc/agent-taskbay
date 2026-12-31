import { describe, expect, it } from "vitest";
import { agentStatus } from "../../../shared/agent-status";
import { personActor } from "../ports/actor";
import type { StoredCard } from "../ports/agent-registry";
import { AccessPolicy } from "./access-policy";
import { catalogEntry, connectionOf, legacyAgentIdFromCardUrl, validateCardUrl } from "./agent-catalog";

describe("agent registration identity and validation", () => {
  it("retains the legacy URL hash as a compatibility alias", () => {
    const url = "https://agents.example.com/.well-known/agent-card.json";
    expect(legacyAgentIdFromCardUrl(url)).toMatch(/^[a-f0-9]{16}$/);
    expect(legacyAgentIdFromCardUrl(url)).toBe(legacyAgentIdFromCardUrl(url));
  });

  it("accepts trimmed HTTP(S) card locations", () => {
    expect(validateCardUrl(" https://a.example.test/card.json ")).toBe("https://a.example.test/card.json");
    expect(validateCardUrl("http://localhost:3000")).toBe("http://localhost:3000/");
    expect(validateCardUrl("HTTPS://Agent.test:443/a/../card.json")).toBe("https://agent.test/card.json");
  });

  it("rejects invalid, non-HTTP, credential-bearing, and oversized locations", () => {
    for (const url of ["not-a-url", "file:///tmp/card.json", "https://user:secret@a.example.test", `https://a.example.test/${"x".repeat(1024)}`]) {
      expect(() => validateCardUrl(url)).toThrow();
    }
  });
});

describe("an agent in the list", () => {
  const access = new AccessPolicy(personActor({ userId: "u", organizationId: "o", membershipId: "m", displayName: "Admin", role: "admin" }, "web"), []);
  const agent = { id: "a", cardUrl: "https://agent.test/card", source: "managed" as const };
  const earlier = new Date("2026-01-01T10:00:00Z"), later = new Date("2026-01-01T11:00:00Z");
  const jsonRpc = { url: "https://agent.test/a2a", protocolBinding: "JSONRPC", protocolVersion: "1.0" };
  const stored = (supportedInterfaces: Array<Record<string, string>>): { card: StoredCard } =>
    ({ card: { agentId: "a", kind: "public", fetchedAt: earlier, signatureStatus: "unsigned", normalizedCardJson: { name: "Agent", supportedInterfaces } } });
  const status = (...input: [Date | null, Date | null, { card?: StoredCard }]) => {
    const entry = catalogEntry(agent, { lastDiscoveryAt: input[0], lastHealthyAt: input[1] }, input[2], access, []);
    return [entry.reachable, agentStatus(entry)];
  };

  it("is reachable when the last check brought a card", () => {
    expect(status(null, null, {})).toEqual([null, "checking"]);
    expect(status(earlier, earlier, stored([jsonRpc]))).toEqual([true, "ready"]);
    expect(status(later, earlier, stored([jsonRpc]))).toEqual([false, "unreachable"]);
    expect(status(later, null, {})).toEqual([false, "unreachable"]);
  });

  it("cannot be used when it only offers gRPC", () => {
    expect(status(later, later, stored([{ ...jsonRpc, protocolBinding: "GRPC" }]))).toEqual([true, "no_supported_interface"]);
    expect(status(later, later, stored([]))).toEqual([true, "no_supported_interface"]);
  });

  it("uses an interface that names no protocol version, as sending does", () => {
    expect(connectionOf({ supportedInterfaces: [{ url: jsonRpc.url, protocolBinding: "JSONRPC" }] }, [])).toMatchObject({ binding: "JSONRPC", interfaceUrl: jsonRpc.url });
    expect(connectionOf(undefined, [])).toMatchObject({ binding: null, required: [] });
  });
});
