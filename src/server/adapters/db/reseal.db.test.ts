import { randomUUID } from "node:crypto";
import { CompactEncrypt } from "jose";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { systemActor } from "../../application/ports/actor";
import { channelSecretPlace } from "../../application/ports/secret-box";
import type { CredentialBinding } from "../../application/ports/security";
import { onEachDatabase, type ApprovalWorld } from "./approvals.test.support";
import { channelStore } from "./channels.test.support";
import { EncryptedDatabaseCredentialVault } from "./credential-vault";
import { AgentCredentialEntity } from "./entities";
import { resealEverything } from "./reseal";
import { VaultSecretBox } from "./secret-box";

const [OLD, NEW] = ["ab".repeat(32), "cd".repeat(32)];
const ring = (keys: Record<string, string>, active: string) => { vi.stubEnv("A2A_VAULT_KEYS", JSON.stringify(keys)); vi.stubEnv("A2A_VAULT_ACTIVE_KEY", active); };

onEachDatabase("sealing every secret with another key", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>, store: ReturnType<typeof channelStore>, other: string;
  const box = new VaultSecretBox(), binding = (token: string): CredentialBinding => ({ origins: ["https://agent.test"], credential: { type: "bearer", token } });
  const vault = () => new EncryptedDatabaseCredentialVault(w.orm.em.fork()), credential = (agentId: string) => w.orm.em.fork().findOneOrFail(AgentCredentialEntity, { agentId });
  const channel = async () => (await store.run((channels) => channels.find(w.org, "slack")))!;
  const reseal = (batch?: number) => resealEverything(w.orm.em.fork(), batch);

  beforeAll(async () => { ({ world: w, close } = await open()); store = channelStore(w.orm, w.org); other = (await w.another()).agentId; }, 120_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(async () => {
    await store.sql("delete from channels"); await store.sql("delete from agent_credentials");
    ring({ old: OLD }, "old");
    await vault().store(systemActor("provisioning"), w.org, w.agentId, binding("the-first-token")); await vault().store(systemActor("provisioning"), w.org, other, binding("the-second-token"));
    await vault().revoke(systemActor("provisioning"), w.org, other);
    const id = randomUUID();
    await store.channel("slack", { id, secret: await box.seal(channelSecretPlace({ organizationId: w.org, id }), { botToken: "xoxb-1" }) });
    await store.channel("webhook");
  });

  it("opens all of them with the new key alone, and changes nothing else", async () => {
    const before = await channel(), revoked = await credential(other);
    ring({ old: OLD, new: NEW }, "new");
    expect(await reseal(1)).toEqual({ sealed: 3, unreadable: [] });
    expect(await reseal()).toEqual({ sealed: 0, unreadable: [] });
    ring({ new: NEW }, "new");
    expect(await vault().resolve(w.org, w.agentId)).toEqual(binding("the-first-token"));
    await expect(vault().resolve(w.org, other)).rejects.toThrow("Agent credentials are disabled.");
    expect(await credential(other)).toMatchObject({ keyId: "new", enabled: false, updatedAt: revoked.updatedAt });
    const after = await channel();
    expect(await box.open(channelSecretPlace(after), after.secret!)).toEqual({ botToken: "xoxb-1" });
    expect(after).toEqual({ ...before, secret: after.secret });
  });
  it("names what it cannot open, does the rest, and can be repeated", async () => {
    ring({ new: NEW }, "new");
    await vault().store(systemActor("provisioning"), w.org, w.agentId, binding("a-newer-token"));
    expect((await reseal()).unreadable.sort()).toEqual([`the credential of agent ${other}`, `the secret of slack in organization ${w.org}`]);
    ring({ old: OLD, new: NEW }, "new");
    expect(await reseal()).toEqual({ sealed: 2, unreadable: [] });
  });
  it("does not bring back a secret that somebody replaced in the meantime", async () => {
    ring({ old: OLD, new: NEW }, "new");
    const encrypt = CompactEncrypt.prototype.encrypt, spy = vi.spyOn(CompactEncrypt.prototype, "encrypt");
    // After the stored values were read and opened, and before the first one is written again.
    spy.mockImplementationOnce(async function (this: CompactEncrypt, ...input) {
      await vault().store(systemActor("provisioning"), w.org, w.agentId, binding("typed-meanwhile")); await vault().store(systemActor("provisioning"), w.org, other, binding("typed-too"));
      await store.run(async (channels) => { const now = (await channels.lockChannel(w.org, "slack"))!; await channels.save({ ...now, secret: await box.seal(channelSecretPlace(now), { botToken: "xoxb-2" }) }); });
      return encrypt.apply(this, input);
    });
    expect(await reseal()).toEqual({ sealed: 0, unreadable: [] }); spy.mockRestore();
    expect([await vault().resolve(w.org, w.agentId), await vault().resolve(w.org, other)]).toEqual([binding("typed-meanwhile"), binding("typed-too")]);
    const now = await channel();
    expect(await box.open(channelSecretPlace(now), now.secret!)).toEqual({ botToken: "xoxb-2" });
  });
});
