import type { MikroORM } from "@mikro-orm/core";
import type { CredentialVault } from "../application/ports/security";
import { EncryptedDatabaseCredentialVault } from "../adapters/db/credential-vault";
import { withJobEntityManager } from "../adapters/db/orm";

/** Resolves an agent's stored credential for the A2A gateways, each time in its own short unit of work. */
export const agentCredentials = (orm?: MikroORM): Pick<CredentialVault, "resolve"> => ({
  resolve: (organizationId, agentId) => withJobEntityManager((em) => new EncryptedDatabaseCredentialVault(em).resolve(organizationId, agentId), orm),
});
