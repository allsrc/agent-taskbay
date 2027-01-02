# Sign in and roles

> For operators who need people to sign in to Agent Taskbay. At the end you will have OIDC sign-in working, a first administrator provisioned, and teams and grants set up.

Agent Taskbay has two ways to identify a person: a local development administrator (no sign-in, loopback only), and OpenID Connect (OIDC) for everything else. This page covers both, the three roles,
and how access to agents is granted. How agents authenticate to Taskbay's outbound calls is a separate subject: see [Agent credentials](./agent-credentials.md).

The package is stable (version 1.0.0). It is on npm (`npx agent-taskbay`), and running from a source checkout also works. Stable sign-in and access-control functionality follows semantic versioning.

## Before you start

- A running console. From a source checkout: `npm ci`, then `npm run dev` (port 3002). For a production build see [Production deployment](./production-deployment.md).
- For OIDC: an HTTPS OIDC provider that issues RS256-signed ID tokens, can register a confidential client with a client secret, and a canonical
  HTTPS origin for the console. Plain HTTP is not accepted for the console origin in OIDC mode; the session cookie is `Secure` and `__Host-` prefixed.
- Node 22.19.0 or later (`engines` in `package.json`).

## Local development identity

| How you run it | Who you are |
|---|---|
| `npm run dev` | A development administrator named "Local operator" in the organization with slug `local`. No sign-in page. |
| `npx agent-taskbay` | The same identity. The launcher refuses to bind to a non-loopback address unless OIDC is configured. |
| Production build (`npm run build` then `npm start`) | Fails closed unless you set **both** `A2A_AUTH_MODE=development` and `A2A_ALLOW_DEVELOPMENT_AUTH=true`, or configure OIDC. |

Local mode means every request is an administrator. Use it only on a machine you alone control. Setting `A2A_AUTH_MODE=development` with `A2A_ALLOW_DEVELOPMENT_AUTH=true` on a network-reachable server
gives everyone who can reach it full administrative access.

A disabled development membership stays disabled; the console does not re-enable it.

## Set up OIDC

1. Pick the console's external origin, for example `https://taskbay.example.com`. It must be an HTTPS origin with no path, query, credentials or fragment.
2. At your provider, create a confidential client and register this redirect URI:

   ```text
   https://taskbay.example.com/api/auth/callback
   ```

3. Generate a flow key: 32 random bytes as 64 hexadecimal characters. This key encrypts the temporary login state. It is separate from the vault keys.

   ```bash
   openssl rand -hex 32
   ```

4. Set the server environment (web process; never a `NEXT_PUBLIC_*` variable):

   | Variable | Value |
   |---|---|
   | `A2A_AUTH_MODE` | `oidc` (this is also the default when `NODE_ENV=production`) |
   | `A2A_AUTH_ORIGIN` | `https://taskbay.example.com` |
   | `A2A_OIDC_ISSUER` | The HTTPS issuer URL, written the way the provider writes it. Provider discovery runs against it. See [Your provider](#your-provider). |
   | `A2A_OIDC_CLIENT_ID`, `A2A_OIDC_CLIENT_SECRET` | From step 2 |
   | `A2A_OIDC_CLIENT_AUTH` | Optional. How the client secret is sent: `client_secret_post` (default) or `client_secret_basic`. |
   | `A2A_AUTH_ORGANIZATION_SLUG` | The organization slug people sign in to, for example `acme` |
   | `A2A_AUTH_FLOW_KEY` | The 64 hex characters from step 3. Share the same value across web replicas. |
   | `A2A_AUTH_SESSION_SECONDS` | Optional. Absolute session lifetime, 60 to 86400. Default 28800 (eight hours). |

   The full list, with defaults, is in the [configuration reference](../reference/configuration.md).

5. Provision your first administrator **before** anyone signs in (see below). Nobody is admitted just because the provider authenticated them.
6. Terminate public HTTPS at a reverse proxy you trust and forward to the Node server. The redirect URI comes from `A2A_AUTH_ORIGIN`, never from `Host` or `Forwarded` headers.

### Your provider

Taskbay recognizes Entra ID and Google by their address. There is no setting for the kind of provider.

| Provider | `A2A_OIDC_ISSUER` | What identifies a person | Notes |
|---|---|---|---|
| Microsoft Entra ID | `https://login.microsoftonline.com/<tenant ID>/v2.0`, with the Directory (tenant) ID. US Government: `login.microsoftonline.us`. China: `login.partner.microsoftonline.cn`. | **Object ID** (the `oid` claim) | Only this form is accepted. `common`, `organizations` and `consumers` would let in any tenant, and the older and name-based forms are refused too. |
| Okta | `https://<org>.okta.com`, or `https://<org>.okta.com/oauth2/<server>` for a custom authorization server | Subject (`sub`), the Okta user ID | An Okta application expects `client_secret_basic` unless you change its client authentication. Set `A2A_OIDC_CLIENT_AUTH=client_secret_basic`, or choose `client_secret_post` in Okta. |
| Google | `https://accounts.google.com` | Subject (`sub`), a number | |
| Keycloak | `https://<host>/realms/<realm>` | Subject (`sub`), the user's ID | |
| Others | The `issuer` value in `<issuer>/.well-known/openid-configuration` | Subject (`sub`) | |

A final slash matters to some providers. Taskbay tries the address as you wrote it, then the form the provider uses for itself, and stores people without the slash.

**People already registered in Entra ID by `sub` keep working.** Before this rule, people had to be added with the `sub` claim, which Entra makes different for every application and shows nowhere. At their next sign-in Taskbay adds their Object ID and records
`identity.relinked` in the audit trail. The old entry stays. Add new people by Object ID.

If you add someone by Object ID who already has an entry by `sub`, Taskbay now knows two people where there is one. It refuses that sign-in instead of picking one. The server log names both memberships; deactivate one of them.

### What the sign-in flow does

Authorization code flow with S256 PKCE, `openid profile` scopes, a nonce, and ID-token validation against the provider's keys (RS256). The login attempt lives for 10 minutes and can be used once.
Provider tokens are discarded after validation. Only the issuer and the `sub` claim are kept, and for Entra ID the `oid` claim. Provider email, role, group and organization claims do not grant anything.

A page opened without a session shows the sign-in card at the same address, and signing in returns to that page and its query. **Use another account** makes the provider ask who is signing in, even if it still has a session (`prompt=select_account` for Entra ID and Google, `prompt=login` for others).

A sign-in that fails ends on `/sign-in` with a reason, and the server log gets one line about it. See [When it fails](#when-it-fails).

Sessions are server-side. The browser holds an opaque cookie (`__Host-a2a-session`, HttpOnly, Secure, SameSite=Lax). Signing out (`POST /api/auth/logout`) deletes the session. Every request re-checks that the
membership and user are still enabled, so disabling someone takes effect on their next request. Work the console already accepted continues in the worker after sign-out.

Mutating requests (`POST`, `PUT`, `DELETE`) must carry an `Origin` header equal to `A2A_AUTH_ORIGIN` in OIDC mode.

## Provision people

Identities are created by an operator on the server, not by a sign-up page:

```bash
npm run auth:provision -- --issuer https://idp.example.com --subject EXACT_SUBJECT --organization acme --name "Ada Lovelace" --role admin
```

| Flag | Meaning |
|---|---|
| `--issuer` | HTTPS issuer URL, no credentials, query or fragment. A trailing slash is removed. It must match `A2A_OIDC_ISSUER` (also without a trailing slash). |
| `--subject` | What identifies the person at your provider, exactly: the Object ID for Entra ID, the `sub` claim for all others. Up to 255 characters. |
| `--organization` | Organization slug. Created if it does not exist. Must equal `A2A_AUTH_ORGANIZATION_SLUG` for the person to be able to sign in. |
| `--name` | Display name, up to 200 characters. |
| `--role` | `admin`, `operator` or `viewer`. |
| `--offline-pglite` | Required with the PGlite database. Stop the web process first. |

Things to know:

- **The script reads the process environment, not `.env.local`.** Unlike `db:projections:rebuild`, `security:credentials` and `worker:tasks`, `auth:provision` does not load `.env` files. Export
  `A2A_DATABASE_PROFILE` and `A2A_DATABASE_URL` (or `A2A_PGLITE_DATA_DIR`) in the shell.
- With PostgreSQL the command can run while the web process is up. With PGlite only one process may open the data directory, so stop the web process and add `--offline-pglite`.
- Running it again for the same issuer and subject changes the role and sets the membership to enabled. It does not change the display name. It refuses a person whose account was disabled globally, and it refuses to give the last administrator who can sign in another role.
- The console can do the same without the CLI: **Administration → People** adds a person (name, subject, role), changes a role, deactivates and reactivates. It is available only with OIDC sign-in; in local development mode the page explains why. You cannot add, change or deactivate yourself, and no change, from here or from the command line, can take away the last administrator who can sign in. Deactivating ends the person's sessions and their [links to Slack and email](teams-and-grants.md#when-somebody-leaves) at once and keeps their history. To block a person across organizations, a trusted database operator sets `enabled` to false on the row in `users`.
- Output on success is the single line `Identity membership provisioned.`

For Entra ID, copy the **Object ID** from the person's page in the Entra admin center. For other providers, read `sub` from the user record or from an ID token. Some providers use opaque identifiers rather than email addresses.

## Roles

This page is the procedure. For how roles, teams and grants work and why, see [Identity and access](../concepts/identity-and-access.md).

| Role | Can do | Cannot do |
|---|---|---|
| `admin` | Everything in the organization: register and remove agents, manage teams and grants, see and operate every agent, view the audit log. | |
| `operator` | Send messages, cancel, claim and assign tasks, decide approvals, only for agents and skills it has been granted `operate` on. | Register agents, manage teams and grants. |
| `viewer` | Read tasks for agents and skills it has been granted. | Any action that changes something, even if a grant says `operate`. |

Roles are baseline. Operators and viewers also need a grant for each agent they should see; with no grant they see nothing. Administrators implicitly have access to everything in their organization.

Request budgets apply per membership per minute: 900 reads, 120 operations, 60 administrative calls. Going over returns HTTP 429.

## Teams and grants

A new operator or viewer sees nothing until an administrator grants access. Administrators give grants in **Administration**, under **Agent access**, or through `POST /api/admin/security`. There is no CLI for teams or grants.

A grant names a recipient (everyone in the organization, one person, or a team), an agent, optionally one skill, and `Read` or `Read and operate`. Revoking a grant applies to the person's next request. Accepted work already in the worker continues. A skill-only grant works only for agents that advertise the skill-routing extension.

The full how-to, with an example, the API bodies, revocation and a failure table, is in [Give people access to agents and skills](teams-and-grants.md).

## When it fails

| Symptom | Likely cause | Fix |
|---|---|---|
| Every API call returns 503 `Identity service unavailable.` | Incomplete or invalid auth configuration, or the database is unreachable. Pages say **Agent Taskbay is not available**. | The server log names the setting: look for `[agent-taskbay] identity service unavailable:`. A cause that lasts is written once a minute. For a database problem the line has the error's name and code, such as `ECONNREFUSED`. |
| The sign-in page shows a message | See [the reasons below](#reasons-on-the-sign-in-page). | |
| 401 `Sign in to continue.` | No valid session: expired, signed out, or the membership or user was disabled. | Sign in again. |
| 403 `This action is not permitted.` | Role too low, a missing grant, or a mutating request whose `Origin` does not match `A2A_AUTH_ORIGIN` (the origin failure is reported with the same message). | Check your role and grants. When scripting, send `Origin: <A2A_AUTH_ORIGIN>`. |
| 429 `Too many requests. Try again shortly.` | Per-membership budget exceeded. | Slow down; see budgets above. |
| `Stop web first and explicitly use --offline-pglite for single-owner PGlite.` | You ran `auth:provision` against PGlite without the flag. | Stop the web process and add `--offline-pglite`. |
| `An HTTPS issuer without credentials is required.` | `--issuer` is not HTTPS, or has a user, query or fragment. | Pass the plain issuer URL. |
| `Usage: auth:provision --issuer HTTPS_ISSUER ...` | A required flag is missing or `--role` is not one of the three values. | Re-run with every flag. |
| Provisioned, but no sign-in. The browser never keeps the session. | The cookie is `Secure` and `__Host-` prefixed, so it is dropped over plain HTTP. | Use the HTTPS origin in `A2A_AUTH_ORIGIN` and reach the console only through it. |

### Reasons on the sign-in page

The address of the page has the reason code. The server log has one line for each failure, for example:

```text
[agent-taskbay] sign-in failed: reason=configuration attempt=fc86c81ab2a7 provider_code=invalid_client error=ResponseBodyError/OAUTH_RESPONSE_BODY_ERROR
```

`attempt` is the same for the start and the end of one sign-in. `provider_code` is the provider's own error code. The line never holds tokens, codes, secrets or the provider's description; look those up in the provider's sign-in log.

| `reason` | Meaning | What to do |
|---|---|---|
| `denied` | The provider answered `access_denied`: the person cancelled, or is not assigned to the application. | Assign the person at the provider, or use another account. |
| `not_a_member` | The person is known to the provider, but no enabled member has this identity. | Add them ([Provision people](#provision-people)). If they were added, check that the issuer is the one in `A2A_OIDC_ISSUER`, the Object ID or subject is exact, the organization is `A2A_AUTH_ORGANIZATION_SLUG`, and the member is active. |
| `expired` | The attempt was older than 10 minutes, already used, replaced by one in another tab, or started before `A2A_AUTH_FLOW_KEY` changed. Of two tabs that sign in at the same time, the later one works. | Sign in again. |
| `provider` | The provider could not be reached, or its answer failed validation. | Read `error`: `ENOTFOUND`, `ECONNREFUSED` and certificate codes are network problems, and `OAUTH_JWT_TIMESTAMP_CHECK_FAILED` is a wrong clock. `OAUTH_INVALID_RESPONSE` is often an ID token that is not signed with RS256. Fetch `<issuer>/.well-known/openid-configuration` from the server host. |
| `configuration` | A setting is wrong here or at the provider, the database failed, or one person has two members. | Read `error` and `provider_code`. `invalid_client` or `unauthorized_client`: the client ID, the secret, or `A2A_OIDC_CLIENT_AUTH`. `OAUTH_JSON_ATTRIBUTE_COMPARISON_FAILED`: `A2A_OIDC_ISSUER` is not what the provider calls itself. |
| `too_many` | More than 240 sign-ins started, or 240 finished, within a minute across the whole deployment. | Wait a minute. |

## Limits

- One organization per running deployment. `A2A_AUTH_ORGANIZATION_SLUG` selects it; the browser cannot choose.
- Only the OIDC authorization-code profile described above. No SAML, no password login, no API tokens for people, no group or role claim mapping, no SCIM.
- No bulk import, no invitation email and no SCIM. **Administration → People** adds people one at a time by their exact subject. A person disabled across organizations is a database edit.
- Signing in does not give the console credentials to call agents on your behalf. Agent calls use the credentials in the vault. User-delegated OAuth is tracked in
  [#1](https://github.com/allsrc/agent-taskbay/issues/1).
- Signing out ends the Taskbay session, not the one at your provider. The next sign-in may not ask for a password.
- CI signs in through a real Keycloak. Entra ID, Okta and Google are covered by fixtures shaped after their documentation, not by real tenants.

## Further reading

[Decision record: sessions and membership](../archive/adr/0013-plane-a-sessions-and-membership.md).

## Related

- [Give people access to agents and skills](teams-and-grants.md)
- [Identity and access concepts](../concepts/identity-and-access.md)
- [Agent credentials](./agent-credentials.md)
- [Production deployment](./production-deployment.md)
- [Configuration reference](../reference/configuration.md)
