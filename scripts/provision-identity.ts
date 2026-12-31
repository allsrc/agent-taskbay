import { parseArgs } from "node:util";
import { randomUUID } from "node:crypto";
import { createDatabaseOrm } from "../src/server/adapters/db/orm";
import { createPersistenceRepositories } from "../src/server/adapters/db/repositories";
import { loadDatabaseConfig } from "../src/server/adapters/db/config";
import { systemActor } from "../src/server/application/ports/actor";
import type { OrganizationRole } from "../src/server/application/ports/identity";
import { peopleService } from "../src/server/runtime/access-administration";

const { values } = parseArgs({ options: { issuer: { type: "string" }, subject: { type: "string" },
  organization: { type: "string" }, name: { type: "string" }, role: { type: "string" }, "offline-pglite": { type: "boolean" } } });
if (!values.issuer || !values.subject || !values.organization || !values.name || !["admin", "operator", "viewer"].includes(values.role ?? "")) {
  throw new Error("Usage: auth:provision --issuer HTTPS_ISSUER --subject EXACT_SUBJECT --organization SLUG --name NAME --role admin|operator|viewer [--offline-pglite]");
}
const issuer = new URL(values.issuer);
if (issuer.protocol !== "https:" || issuer.username || issuer.password || issuer.search || issuer.hash) throw new Error("An HTTPS issuer without credentials is required.");
if (loadDatabaseConfig().profile === "pglite" && !values["offline-pglite"]) throw new Error("Stop web first and explicitly use --offline-pglite for single-owner PGlite.");
const orm = await createDatabaseOrm();
try {
  const now = new Date();
  const org = await createPersistenceRepositories(orm.em.fork()).organizations.getOrCreate({ id: randomUUID(), slug: values.organization,
    name: values.organization, createdAt: now, updatedAt: now });
  await peopleService({ orm }).add(systemActor("provisioning"), org.id, { issuer: issuer.href.replace(/\/$/, ""), subject: values.subject,
    displayName: values.name, role: values.role as OrganizationRole });
  console.log("Identity membership provisioned.");
} finally { await orm.close(true); }
