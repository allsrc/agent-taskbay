export type OrganizationRole = "admin" | "operator" | "viewer";

/** Plane A identity. No provider tokens, client headers or remote tenant claims. */
export interface Principal {
  userId: string;
  organizationId: string;
  membershipId: string;
  displayName: string;
  role: OrganizationRole;
}

/** A person as the sign-in provider names them. `formerSubject` is the name that earlier releases stored for the same person. */
export interface ProviderIdentity { issuer: string; subject: string; formerSubject?: string }

export interface IdentityRepository {
  /** The members this provider identity stands for. More than one means that somebody was added twice; never pick one of them. */
  resolveSignIn(identity: ProviderIdentity, organizationSlug: string): Promise<Principal[]>;
  /** Stores the current name for a person known only by their former one. False when it is already taken. */
  addSubject(identity: ProviderIdentity, userId: string): Promise<boolean>;
  resolveExternal(issuer: string, subject: string, organizationSlug: string): Promise<Principal | undefined>;
  resolveSession(tokenHash: string, now: Date): Promise<Principal | undefined>;
  createSession(tokenHash: string, principal: Principal, expiresAt: Date): Promise<void>;
  revokeSession(tokenHash: string): Promise<void>;
  saveLogin(tokenHash: string, encryptedFlow: string, expiresAt: Date): Promise<void>;
  /** One that is too old is still returned for a while: it knows where the person wanted to go. */
  readLogin(tokenHash: string, now: Date): Promise<{ encryptedFlow: string; expired: boolean } | undefined>;
  /** Uses the attempt up. True for one caller only. */
  consumeLogin(tokenHash: string): Promise<boolean>;
  appendAudit(principal: Principal, action: string, targetId: string, eventKey?: string): Promise<void>;
}

export class AuthenticationError extends Error {
  readonly status = 401;
  constructor() { super("Sign in to continue."); }
}
export class AuthorizationError extends Error {
  readonly status = 403;
  constructor() { super("This action is not permitted."); }
}
