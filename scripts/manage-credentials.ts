import nextEnvironment from "@next/env";
nextEnvironment.loadEnvConfig(process.cwd());
import { parseArgs } from "node:util";
import { createDatabaseOrm } from "../src/server/adapters/db/orm";
import { loadDatabaseConfig } from "../src/server/adapters/db/config";
import { createPersistenceRepositories } from "../src/server/adapters/db/repositories";
import { EncryptedDatabaseCredentialVault } from "../src/server/adapters/db/credential-vault";
import { resealEverything } from "../src/server/adapters/db/reseal";
import { systemActor } from "../src/server/application/ports/actor";
import { credentialBindingSchema } from "../src/server/adapters/db/credential-schema";

const {values} = parseArgs({options: {organization: {type: "string"}, agent: {type: "string"},
  action: {type: "string", default: "store"}, "offline-pglite": {type: "boolean"}}});
/** Every other action is about one agent. This one is about every secret in the database. */
const everything = values.action === "reencrypt-all";
async function manage() {
  if (everything ? values.organization || values.agent : !values.organization || !values.agent || !["store", "revoke", "reencrypt"].includes(values.action ?? "")) throw new Error();
  if (loadDatabaseConfig().profile === "pglite" && !values["offline-pglite"]) {
    console.error("Stop the local web server and pass --offline-pglite before opening its PGlite directory."); process.exitCode = 1; return;
  }
  const orm = await createDatabaseOrm();
  try {
    if ((await orm.migrator.getPending()).length) throw new Error();
    const em = orm.em.fork();
    if (everything) {
      const { sealed, unreadable } = await resealEverything(em);
      console.log(`${sealed} ${sealed === 1 ? "secret was" : "secrets were"} sealed again with the active key.`);
      if (!unreadable.length) { console.log("No secret needs an older key any more."); return; }
      console.error(`Could not open ${unreadable.join(", ")}. Add the key it was sealed with to A2A_VAULT_KEYS and run this again, or enter the secret again.`);
      process.exitCode = 1; return;
    }
    const org = await createPersistenceRepositories(em).organizations.findBySlug(values.organization!);
    if (!org) throw new Error();
    const actor = systemActor("provisioning");
    const vault = new EncryptedDatabaseCredentialVault(em);
    if (values.action === "revoke") await vault.revoke(actor, org.id, values.agent!);
    else if (values.action === "reencrypt") {
      const binding = await vault.resolve(org.id, values.agent!);
      if (!binding) throw new Error();
      await vault.store(actor, org.id, values.agent!, binding);
    } else {
      let input = "";
      for await (const chunk of process.stdin) {
        input += chunk; if (Buffer.byteLength(input) > 256_000) throw new Error();
      }
      await vault.store(actor, org.id, values.agent!, credentialBindingSchema.parse(JSON.parse(input)));
    }
    console.log("Agent credential binding updated.");
  } finally { await orm.close(true); }
}
await manage().catch(() => { console.error("Credential update failed. Check the organization/agent, vault key configuration and stdin binding format. No secret values are printed."); process.exitCode = 1; });
