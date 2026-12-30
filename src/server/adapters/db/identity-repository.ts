import { randomUUID } from "node:crypto";
import { LockMode, type EntityManager } from "@mikro-orm/core";
import type { IdentityRepository, OrganizationRole, Principal, ProviderIdentity } from "../../application/ports/identity";
import { AuthenticationError } from "../../application/ports/identity";
import { writeAudit } from "./audit-log";
import { UserEntity, ExternalIdentityEntity, MembershipEntity, UserSessionEntity, LoginAttemptEntity,
  OrganizationEntity } from "./entities";

/** How long a sign-in attempt is kept after it has expired. */
const EXPIRED_LOGIN_KEPT_MS = 3_600_000;

/** One change at a time for an issuer and subject, across replicas, until the transaction ends. */
async function lockIdentity(em: EntityManager, identity: { issuer: string; subject: string }) {
  await em.getConnection().execute("select pg_advisory_xact_lock(hashtext(?))", [JSON.stringify([identity.issuer, identity.subject])], "all", em.getTransactionContext());
}

export class DatabaseIdentityRepository implements IdentityRepository {
  constructor(private readonly em: EntityManager) {}
  /** The person behind a membership as they are now, or undefined when the membership or the person is disabled. */
  async resolveMembership(membershipId: string): Promise<Principal | undefined> {
    const membership = await this.em.findOne(MembershipEntity, { id: membershipId, enabled: true }, { refresh: true });
    if (!membership || !["admin", "operator", "viewer"].includes(membership.role)) return;
    const user = await this.em.findOne(UserEntity, { id: membership.userId, enabled: true }, { refresh: true });
    if (!user) return;
    return { userId: user.id, displayName: user.displayName, membershipId: membership.id,
      organizationId: membership.organizationId, role: membership.role as OrganizationRole };
  }
  async resolveExternal(issuer: string, subject: string, organizationSlug: string) {
    const identity = await this.em.findOne(ExternalIdentityEntity, { issuer, subject });
    const org = await this.em.findOne(OrganizationEntity, { slug: organizationSlug });
    if (!identity || !org) return;
    const membership = await this.em.findOne(MembershipEntity, { organizationId: org.id, userId: identity.userId, enabled: true });
    return membership ? this.resolveMembership(membership.id) : undefined;
  }
  async resolveSignIn(identity: ProviderIdentity, organizationSlug: string) {
    // Someone may be adding the same person by their current name at this moment.
    if (identity.formerSubject) await lockIdentity(this.em, identity);
    const members = new Map<string, Principal>();
    for (const subject of [identity.subject, identity.formerSubject]) {
      const member = subject ? await this.resolveExternal(identity.issuer, subject, organizationSlug) : undefined;
      if (member) members.set(member.userId, member);
    }
    return [...members.values()];
  }
  async addSubject({ issuer, subject }: ProviderIdentity, userId: string) {
    if (await this.em.findOne(ExternalIdentityEntity, { issuer, subject })) return false;
    this.em.create(ExternalIdentityEntity, { id: randomUUID(), userId, issuer, subject });
    await this.em.flush();
    return true;
  }
  async resolveSession(hash: string, now: Date) {
    const session = await this.em.findOne(UserSessionEntity, { tokenHash: hash, expiresAt: { $gt: now } }, { refresh: true });
    return session ? this.resolveMembership(session.membershipId) : undefined;
  }
  async createSession(hash: string, principal: Principal, expiresAt: Date) {
    const current = await this.resolveMembership(principal.membershipId);
    if (!current || current.organizationId !== principal.organizationId || current.userId !== principal.userId) throw new AuthenticationError();
    this.em.create(UserSessionEntity, { tokenHash: hash, membershipId: principal.membershipId, expiresAt, createdAt: new Date() });
    await this.em.flush();
  }
  async revokeSession(hash: string) { await this.em.nativeDelete(UserSessionEntity, { tokenHash: hash }); }
  async saveLogin(hash: string, encryptedFlow: string, expiresAt: Date) {
    // Bounded retention without a separate maintenance service for this first adapter.
    await this.em.nativeDelete(LoginAttemptEntity, { expiresAt: { $lte: new Date(Date.now() - EXPIRED_LOGIN_KEPT_MS) } });
    await this.em.nativeDelete(UserSessionEntity, { expiresAt: { $lte: new Date() } });
    this.em.create(LoginAttemptEntity, { tokenHash: hash, encryptedFlow, expiresAt });
    await this.em.flush();
  }
  async consumeLogin(hash: string, now: Date) {
    return this.em.transactional(async (tx) => {
      const flow = await tx.findOne(LoginAttemptEntity, { tokenHash: hash }, { lockMode: LockMode.PESSIMISTIC_WRITE });
      if (!flow) return;
      await tx.nativeDelete(LoginAttemptEntity, { tokenHash: hash });
      return { encryptedFlow: flow.encryptedFlow, expired: flow.expiresAt <= now };
    });
  }
  async appendAudit(principal: Principal, action: string, targetId: string, eventKey?: string) {
    await writeAudit(this.em, { organizationId: principal.organizationId, actorType: "user", actorUserId: principal.userId, action, targetId, eventKey });
  }
  /** A fact caused by an agent (for example the request it opened); deterministic key so a replay writes it once. */
  async appendAgentAudit(organizationId: string, action: string, targetId: string, eventKey: string) {
    await writeAudit(this.em, { organizationId, actorType: "agent", action, targetId, eventKey });
  }
  async appendSystemAudit(organizationId: string, action: string, targetId: string) {
    await writeAudit(this.em, { organizationId, actorType: "system", action, targetId });
    await this.em.flush(); // Callers rely on it: their own pending changes are written here too.
  }
}

/** Operator-controlled provisioning, never driven by a browser or IdP role/tenant claim. */
export async function provisionIdentity(em: EntityManager, input: {
  issuer: string; subject: string; organizationId: string; displayName: string; role: OrganizationRole;
}) {
  if (!input.issuer || input.issuer.length > 1024 || !input.subject || input.subject.length > 255 ||
    !input.displayName || input.displayName.length > 200 || !["admin", "operator", "viewer"].includes(input.role)) throw new Error("Invalid identity provisioning input.");
  return em.transactional(async (tx) => {
    const identity = await tx.upsert(ExternalIdentityEntity,
      { id: randomUUID(), userId: await userForIdentity(tx, input), issuer: input.issuer, subject: input.subject },
      { onConflictFields: ["issuer", "subject"], onConflictAction: "ignore" });
    await tx.upsert(MembershipEntity, { id: randomUUID(), organizationId: input.organizationId,
      userId: identity.userId, role: input.role, enabled: true },
    { onConflictFields: ["organizationId", "userId"], onConflictMergeFields: ["role", "enabled"] });
    const membership = await tx.findOneOrFail(MembershipEntity, { organizationId: input.organizationId, userId: identity.userId });
    const org = await tx.findOneOrFail(OrganizationEntity, { id: input.organizationId });
    const principal = (await new DatabaseIdentityRepository(tx).resolveExternal(input.issuer, input.subject, org.slug))!;
    await new DatabaseIdentityRepository(tx).appendSystemAudit(input.organizationId, "identity.provisioned", membership.id);
    return principal;
  });
}

async function userForIdentity(em: EntityManager, input: { issuer: string; subject: string; displayName: string }) {
  await lockIdentity(em, input);
  const existing = await em.findOne(ExternalIdentityEntity, { issuer: input.issuer, subject: input.subject });
  if (existing) return existing.userId;
  const user = em.create(UserEntity, { id: randomUUID(), displayName: input.displayName, enabled: true, createdAt: new Date() });
  await em.flush();
  return user.id;
}
