import { CompactEncrypt } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { channelSecretPlace } from "../../application/ports/secret-box";
import { openSealed, sealValue, VaultSecretBox } from "./secret-box";

const [first, second] = ["ab".repeat(32), "cd".repeat(32)];
const ring = (keys: Record<string, string>, active: string) => { vi.stubEnv("A2A_VAULT_KEYS", JSON.stringify(keys)); vi.stubEnv("A2A_VAULT_ACTIVE_KEY", active); };

describe("the secret box", () => {
  const box = new VaultSecretBox(), place = channelSecretPlace({ organizationId: "o1", id: "c1" });
  beforeEach(() => ring({ k1: first }, "k1"));
  afterEach(() => vi.unstubAllEnvs());

  it("opens a value only where it was sealed", async () => {
    const sealed = await box.seal(place, { botToken: "xoxb-1" });
    expect(sealed).toEqual({ keyId: "k1", ciphertext: expect.not.stringContaining("xoxb") });
    expect(await box.open(place, sealed)).toEqual({ botToken: "xoxb-1" });
    for (const other of ["channels/o1/c2", "channels/o2/c1"]) await expect(box.open(other, sealed), other).rejects.toThrow("Credential vault unavailable.");
    await expect(box.open(place, { ...sealed, ciphertext: `${sealed.ciphertext.slice(0, -2)}xx` })).rejects.toThrow("Credential vault unavailable.");
  });
  it("does not open an agent credential, or as one", async () => {
    const credential = await sealValue("a2a-agent-credential", { place, value: { botToken: "x" } });
    await expect(box.open(place, credential)).rejects.toThrow();
    await expect(openSealed("a2a-agent-credential", await box.seal(place, {}))).rejects.toThrow();
  });
  it("opens an agent credential that an earlier release stored", async () => {
    const payload = { organizationId: "o1", agentId: "a1", binding: { origins: ["https://a.test"] } };
    const ciphertext = await new CompactEncrypt(new TextEncoder().encode(JSON.stringify(payload))).setProtectedHeader({ alg: "dir", enc: "A256GCM", kid: "k1", typ: "a2a-agent-credential" }).encrypt(Buffer.from(first, "hex"));
    expect(await openSealed("a2a-agent-credential", { ciphertext, keyId: "k1" })).toEqual(payload);
  });
  it("opens old values after the active key changed, until their key is gone", async () => {
    const sealed = await box.seal(place, "old");
    ring({ k1: first, k2: second }, "k2");
    expect([await box.open(place, sealed), (await box.seal(place, "new")).keyId]).toEqual(["old", "k2"]);
    ring({ k2: second }, "k2");
    await expect(box.open(place, sealed)).rejects.toThrow("Credential vault unavailable.");
  });
  it("computes a code of eight digits for one place, which nobody can compute without the key", () => {
    const code = box.code("links/a/U1/1", "digits");
    expect(code).toMatch(/^\d{8}$/);
    expect([box.code("links/a/U1/1", "digits"), box.code("links/a/U2/1", "digits") === code]).toEqual([code, false]);
    ring({ k1: second }, "k1");
    expect(box.code("links/a/U1/1", "digits")).not.toBe(code);
  });
});
