// Full sign-in against a real identity provider: Keycloak over HTTPS, its real login page and tokens, and the production Next server.
// Start the provider first: scripts/keycloak/start.sh <work dir>; then
//   NODE_EXTRA_CA_CERTS=<work dir>/ca.pem A2A_KEYCLOAK_ISSUER=https://localhost:8443/realms/taskbay node --import tsx scripts/verify-keycloak-http.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDatabaseOrm } from "../src/server/adapters/db/orm.ts";
import { createPersistenceRepositories } from "../src/server/adapters/db/repositories.ts";
import { provisionIdentity } from "../src/server/adapters/db/identity-repository.ts";
import { Browser, signInAt } from "./keycloak/login.mjs";

const issuer = process.env.A2A_KEYCLOAK_ISSUER;
assert.ok(issuer?.startsWith("https://"), "Set A2A_KEYCLOAK_ISSUER to the HTTPS realm URL.");
assert.ok(process.env.NODE_EXTRA_CA_CERTS, "Set NODE_EXTRA_CA_CERTS to the CI certificate authority before starting Node.");
const origin = "https://console.example.test", clientSecret = "ci-only-client-secret", password = "ci-only-password";
const people = { "ci-admin": ["10000000-0000-4000-8000-000000000001", "admin"], "ci-operator": ["10000000-0000-4000-8000-000000000002", "operator"] };
const directory = await mkdtemp(join(tmpdir(), "taskbay-keycloak-http-"));
const port = Number(process.env.A2A_KEYCLOAK_HTTP_TEST_PORT ?? 3124), base = `http://127.0.0.1:${port}`;
const database = { profile: "pglite", dataDir: join(directory, "db") };
const env = { ...process.env, NODE_ENV: "production", A2A_AUTH_MODE: "oidc", A2A_ALLOW_DEVELOPMENT_AUTH: "false", A2A_AUTH_ORIGIN: origin,
  A2A_OIDC_ISSUER: issuer, A2A_OIDC_CLIENT_ID: "taskbay-console", A2A_OIDC_CLIENT_SECRET: clientSecret, A2A_AUTH_FLOW_KEY: "cd".repeat(32),
  A2A_AUTH_ORGANIZATION_SLUG: "ci", A2A_DATABASE_PROFILE: "pglite", A2A_PGLITE_DATA_DIR: database.dataDir,
  A2A_ARTIFACT_DATA_DIR: join(directory, "artifacts"), A2A_DATA_DIR: directory, A2A_REGISTERED_AGENTS: "", A2A_COMMAND_WORKER_MODE: "embedded",
  A2A_ALLOWED_AGENT_ORIGINS: "https://agent.example.test", A2A_VAULT_KEYS: JSON.stringify({ current: "ab".repeat(32) }), A2A_VAULT_ACTIVE_KEY: "current" };
delete env.A2A_DATABASE_URL;
let app, log = "";

async function stop() {
  if (app && app.exitCode === null) { const exited = new Promise((resolve) => app.once("exit", resolve)); app.kill("SIGTERM"); await exited; }
}
async function start(overrides = {}) {
  await stop();
  app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(port)], { env: { ...env, ...overrides } });
  for (const stream of [app.stdout, app.stderr]) stream.on("data", (chunk) => { log += chunk; });
  for (let attempt = 0; attempt < 150; attempt++) {
    if (app.exitCode !== null) throw new Error(log);
    try { if ((await fetch(`${base}/api/auth/session`)).status < 500) return; } catch { /* Socket not ready. */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Console not ready.\n${log}`);
}
const cookie = (response, name) => response.headers.getSetCookie().find((value) => value.startsWith(`${name}=`))?.split(";")[0];
const console_ = (path, cookies, init = {}) => fetch(base + path, { ...init, redirect: "manual", headers: { ...(cookies ? { cookie: cookies } : {}), ...init.headers } });

/** One browser sign-in. `edit` may change the authorize URL; `tamper` may change the callback before the console sees it. */
async function signIn(username, { browser = new Browser(), edit, tamper, secret = password } = {}) {
  const begin = await console_("/api/auth/login?returnTo=%2Fapprovals");
  assert.ok(begin.headers.get("location").startsWith(`${issuer}/`), begin.headers.get("location"));
  const authorize = new URL(begin.headers.get("location")); edit?.(authorize);
  const provider = await signInAt(browser, authorize, origin, { username, password: secret });
  if (!provider.callback) return { provider };
  tamper?.(provider.callback);
  const flow = cookie(begin, "__Host-a2a-login"), path = provider.callback.pathname + provider.callback.search;
  const response = await console_(path, flow);
  return { provider, response, path, flow, session: cookie(response, "__Host-a2a-session"), browser };
}
/** Every failure ends on the console's sign-in page with a reason code and no session. */
function refused(response, reason, why, returnTo = "/approvals") {
  assert.equal(response.status, 303, why); assert.equal(cookie(response, "__Host-a2a-session"), undefined, why);
  assert.equal(response.headers.get("location"), `/sign-in?${new URLSearchParams({ reason, ...(returnTo ? { returnTo } : {}) })}`, why);
}

try {
  // 1. The real metadata has what the client relies on.
  const metadata = await (await fetch(`${issuer}/.well-known/openid-configuration`)).json();
  assert.equal(metadata.issuer, issuer);
  assert.ok(metadata.code_challenge_methods_supported.includes("S256") && metadata.id_token_signing_alg_values_supported.includes("RS256"));
  assert.equal(metadata.authorization_response_iss_parameter_supported, true);

  const orm = await createDatabaseOrm(database);
  try {
    await orm.migrator.up(); const now = new Date();
    const organization = await createPersistenceRepositories(orm.em.fork()).organizations.getOrCreate({ id: randomUUID(), slug: "ci", name: "CI", createdAt: now, updatedAt: now });
    for (const [name, [subject, role]] of Object.entries(people)) await provisionIdentity(orm.em.fork(), { issuer, subject, organizationId: organization.id, displayName: name, role });
  } finally { await orm.close(true); }
  await start();

  // 2. Password sign-in, through Keycloak's own page, ends at the page the person asked for with the provisioned role.
  const admin = await signIn("ci-admin");
  assert.equal(admin.provider.prompted, true); assert.equal(admin.response.status, 303);
  assert.equal(admin.response.headers.get("location"), `${origin}/approvals`);
  assert.equal((await (await console_("/api/auth/session", admin.session)).json()).user.role, "admin");
  assert.equal(admin.provider.callback.searchParams.get("iss"), issuer, "Keycloak names itself in the callback (RFC 9207)");
  // 3. Single use, and bound to the browser that started it.
  refused(await console_(admin.path, admin.flow), "expired", "Callback replay", "");
  refused((await signIn("ci-admin", { tamper: (url) => url.searchParams.set("state", "wrong") })).response, "expired", "Wrong state");
  refused((await signIn("ci-admin", { tamper: (url) => url.searchParams.set("iss", "https://evil.example.test") })).response, "provider", "Response from another issuer");
  // 4. Single sign-on: the provider's session answers without a prompt and still gets a separate console session.
  const again = await signIn("ci-admin", { browser: admin.browser });
  assert.equal(again.provider.prompted, false); assert.ok(again.session && again.session !== admin.session);
  // "Use another account" makes Keycloak ask, although its session knows who it is.
  const other = await console_("/api/auth/login?chooseAccount=1");
  const asked = await signInAt(admin.browser, new URL(other.headers.get("location")), origin);
  assert.ok(!asked.callback && asked.page.includes("kc-form-login"), "Keycloak asks again");
  // 5. Known to the provider, unknown to the console: no session, no account created.
  refused((await signIn("ci-stranger")).response, "not_a_member", "Unprovisioned person");
  // 6. The provider refuses: wrong password never reaches the callback; a missing PKCE challenge comes back as an error.
  assert.ok(!(await signIn("ci-operator", { secret: "wrong" })).provider.callback);
  refused((await signIn("ci-operator", { edit: (url) => { url.searchParams.delete("code_challenge"); url.searchParams.delete("code_challenge_method"); } })).response, "configuration", "PKCE required by the realm");
  // 7. Same subject, different role: claims in the token do not matter, the membership does.
  const operator = await signIn("ci-operator");
  assert.equal((await (await console_("/api/auth/session", operator.session)).json()).user.role, "operator");
  // 8. Sign-out ends the console session.
  assert.equal((await console_("/api/auth/logout", operator.session, { method: "POST", headers: { origin } })).status, 200);
  assert.equal((await console_("/api/auth/session", operator.session)).status, 401);
  // 9. The client secret in the Authorization header works too. Wrong client secret and an untrusted certificate fail closed.
  // The console session from step 2 survives all restarts.
  await start({ A2A_OIDC_CLIENT_AUTH: "client_secret_basic" });
  assert.ok((await signIn("ci-admin")).session, "client_secret_basic");
  await start({ A2A_OIDC_CLIENT_SECRET: "wrong-secret" });
  refused((await signIn("ci-admin")).response, "configuration", "Wrong client secret");
  assert.equal((await console_("/api/auth/session", admin.session)).status, 200);
  await start({ NODE_EXTRA_CA_CERTS: "" });
  refused(await console_("/api/auth/login?returnTo=%2Fapprovals"), "provider", "Untrusted provider certificate");
  // 10. A client that signs with ES256: refused today. Change this expectation when the algorithm becomes configurable.
  await start({ A2A_OIDC_CLIENT_ID: "taskbay-console-es256" });
  refused((await signIn("ci-admin")).response, "provider", "ES256 is not accepted");
  for (const reason of ["expired", "provider", "not_a_member", "configuration"]) assert.match(log, new RegExp(`sign-in failed: reason=${reason} attempt=`));
  for (const value of [clientSecret, password]) assert.ok(!log.includes(value), "A secret reached the server log");
  console.log(`Keycloak HTTPS sign-in checks passed against ${issuer}.`);
} finally {
  await stop(); await rm(directory, { recursive: true, force: true });
}
