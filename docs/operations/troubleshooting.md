# Troubleshooting

> For anyone staring at an error from Agent Taskbay. Find the message or symptom, learn the cause, apply the fix.

The messages below are quoted from the code. Some are shown in the browser or an API response, some only in a process log or terminal. Many are intentionally vague, because they must not leak
secrets, tokens or provider responses; for those the table lists the causes to check in order.

API errors have the shape `{"error":{"message":"..."}}`, sometimes with a `name` field, and an HTTP status. The agent push webhook (`/api/webhooks/a2a/...`) is the exception: it answers `{"error":"..."}`. The address for buttons in Slack and Teams (`/api/webhooks/channels/...`) answers with a [status only](../reference/http-api.md#buttons-in-slack-and-teams). If a message is not here, search the source for the exact text.

## Before you start

- Know which process printed the message: the web server, the worker (`npm run worker:tasks`), or a CLI you ran.
- Check configuration against the [configuration reference](../reference/configuration.md) first. Most startup and sign-in failures are one wrong variable. Known-good variable sets are in [Configuration recipes](../guides/configuration-recipes.md).

## Starting the server

| Message or symptom | Where | Cause | Fix |
|---|---|---|---|
| ``agent-taskbay: There is no production build. In a git checkout run `npm run build` first; the published package ships one.`` | Launcher | Running the launcher from a checkout that was never built. | `npm run build`. |
| `agent-taskbay: Agent Taskbay is already running for <dir> (pid N, <url>). Stop it first or use --data-dir.` | Launcher | The data directory holds a PGlite database with a single owner and another launcher is using it. | Stop the other process, or use a different `--data-dir`. |
| `agent-taskbay: Local mode signs everyone in as an administrator, so it cannot listen on <host>. Use 127.0.0.1, or configure OIDC (A2A_AUTH_MODE=oidc and the A2A_OIDC_* settings).` | Launcher | `--host` is not loopback and OIDC is not configured. | Bind loopback or configure [OIDC](../guides/sign-in-and-roles.md). |
| `agent-taskbay: <path>/secrets.json is not valid. Fix or remove it. Removing it makes stored agent credentials unreadable.` | Launcher | Corrupt generated key file. The launcher never overwrites it. | Restore it from backup. Remove it only if you accept re-entering every credential. |
| `agent-taskbay: --port needs a value.`, `"x" is not a valid port.`, `Unknown option --x.`, `Unexpected argument x.` | Launcher | Bad flags. | See `agent-taskbay --help`. |
| `The embedded database in <dir> is already open in another process (pid N).` | Web, launcher, scripts | PGlite allows one owner and a live process holds the lock file `<dir>.lock`. | Stop that process (the dev server, the launcher, a migration), then retry. A lock left by a process that died is taken over automatically. If nothing of yours is running, the number was reused by another process (more likely on Windows and in containers): delete the `<dir>.lock` file the message names. |
| `The embedded database in <dir> could not be opened (PGlite aborted).` | Web, launcher, scripts | The PGlite folder is damaged, usually by a process killed mid-write or two processes opening it. | Stop everything that uses it, move the folder aside, start again for a fresh one, and keep the old folder if you need to recover data. See [Development setup](../contributing/development.md#where-the-database-is). |
| `… could not access durable state; will retry. <reason>` | Web, workers | A background worker cannot reach the database. The reason is printed once, and again only if it changes. | Fix the reason shown (for example the two rows above). |
| `External command workers require PostgreSQL.` | Web, at start | `A2A_COMMAND_WORKER_MODE=external` with PGlite. | Use PostgreSQL, or leave the mode `embedded`. |
| `Invalid A2A_COMMAND_WORKER_MODE.` | Web, at start | Value is neither `embedded` nor `external`. | Fix it. |
| `The separate worker requires PostgreSQL; PGlite uses embedded dispatch.` | Worker | Worker started with `A2A_DATABASE_PROFILE` not `postgresql`. | Set the profile and URL for the worker's environment. |
| `Invalid database configuration: A2A_DATABASE_URL: A2A_DATABASE_URL is required for the postgresql profile` | Any | Profile is `postgresql`, URL missing. | Set `A2A_DATABASE_URL`. |
| `... A2A_DATABASE_URL must use the postgres or postgresql protocol` / `... must be a valid PostgreSQL URL` | Any | Malformed URL. | Use `postgresql://user:password@host:5432/db`. |
| `A2A_PUSH_SIGNING_KEY must contain 64 hexadecimal characters.` | Web or worker, at start | Push origin set, key missing or wrong length. | Generate with `openssl rand -hex 32`. |
| `Invalid A2A_PUSH_CALLBACK_ORIGIN.` / `A2A_PUSH_CALLBACK_ORIGIN requires an HTTPS origin (or explicitly enabled loopback HTTP).` | Web or worker, at start | Not a URL, not HTTPS, or has a path, query or credentials. | Use `https://host` only. For local tests set `A2A_PUSH_ALLOW_LOOPBACK_HTTP=true` with a loopback host. See [Receive push callbacks from agents](../guides/agent-push-callbacks.md). |
| `A2A_NOTIFY_WEBHOOK_SECRET must be at least 32 characters when A2A_NOTIFY_WEBHOOK_URL is set.` | Worker log | Short secret. The notification loop keeps running without external delivery. | Use a secret of 32 or more characters. |
| `Agent allowlist entries must be exact origins.` | Any outbound call | An `A2A_ALLOWED_AGENT_ORIGINS` entry has a path. | Use `https://host[:port]` only. |
| 404 from `/api/agents/<id>/ag-ui` | Web | The AG-UI adapter is off. | Set `A2A_AGUI_ENABLED=true` exactly. See [Try the AG-UI adapter](../guides/enable-ag-ui.md#when-it-fails). |
| Page loads, then every call returns 503 | Web | See next section. | |

## Unexpected failures

| Message or symptom | Cause | Fix |
|---|---|---|
| `500` `Something went wrong on the server. Try again.` | A failure nobody planned for, such as a lost database connection. The answer never says more, because the text of such an error can quote stored data. | Find `[agent-taskbay] request failed:` in the server log at that time. It has the kind of error, its code (for the database an SQLSTATE such as `57P01`) and where it happened, without stored text. |

## Signing in

| Message or symptom | Cause | Fix |
|---|---|---|
| `503` `Identity service unavailable.` on any API call | Authentication configuration invalid, or the database is down. Pages say **Agent Taskbay is not available**. | The server log names the setting after `[agent-taskbay] identity service unavailable: Authentication is not configured correctly.` or `[agent-taskbay] readiness: configuration:`. The settings are `A2A_AUTH_MODE`, `A2A_OIDC_CLIENT_ID`, `A2A_OIDC_CLIENT_SECRET`, `A2A_AUTH_ORGANIZATION_SLUG`, `A2A_AUTH_FLOW_KEY` (exactly 64 hex), `A2A_OIDC_ISSUER` and `A2A_AUTH_ORIGIN` (HTTPS, issuer without query or fragment, origin without a path, and for Entra ID exactly `https://<host>/<tenant ID>/v2.0`), `A2A_OIDC_CLIENT_AUTH`, `A2A_AUTH_SESSION_SECONDS` (integer 60 to 86400). In a production build without OIDC, `A2A_ALLOW_DEVELOPMENT_AUTH=true` is also required. |
| The sign-in page says "Sign-in was refused", "This account has no access yet", "That sign-in is no longer valid", "Your organization's sign-in service did not answer correctly", "Sign-in has a problem on this server" or "Too many sign-ins at once" | Each stands for one reason code, which is also in the page's address. | Find the line `[agent-taskbay] sign-in failed: reason=…` in the server log, then see [Reasons on the sign-in page](../guides/sign-in-and-roles.md#reasons-on-the-sign-in-page). |
| Log: `Two members are the same person: memberships … and ….` | With Entra ID, someone was added by Object ID who already had an entry by `sub`. Taskbay does not pick one. | Deactivate one of the two under **Administration → People**. |
| `401` `Sign in to continue.` | No valid session. | Sign in. |
| `403` `This action is not permitted.` | Role too low, no grant for that agent, or a mutating request whose `Origin` header differs from `A2A_AUTH_ORIGIN` (same message). | Check role and grants ([Teams and grants](../guides/teams-and-grants.md)); send the right `Origin` when scripting. |
| `429` `Too many requests. Try again shortly.` | 900 reads, 120 operations or 60 administrative calls per minute per membership. | Slow down. |
| Sign-in appears to work but you are signed out immediately | Session cookie is `Secure` and `__Host-` prefixed; plain HTTP drops it. | Use the HTTPS origin. |

Fixing identities and roles: [Sign in and roles](../guides/sign-in-and-roles.md).

## Connecting agents

| Message | Cause | Fix |
|---|---|---|
| `Agent Card URL must be http(s).` / `Agent Card URL must not contain credentials, query strings or fragments.` / `Agent Card URL exceeds 1024 characters.` / `cardUrl is required.` | Bad URL when registering. | Use the plain card URL, for example `https://host/.well-known/agent-card.json`. |
| `Enter a valid absolute agent URL.` / `Agent URLs must use HTTP(S) without credentials, query strings or fragments.` | Same checks in the outbound layer. | Same. |
| `No address was found for <host>.` | The host name in the URL does not resolve from the server. | Check the spelling, and the DNS of the server or container. |
| `Agent target is not in the configured origin allowlist (A2A_ALLOWED_AGENT_ORIGINS).` | In a production build the card origin, an advertised interface origin, an OAuth token endpoint or the notification webhook is missing from `A2A_ALLOWED_AGENT_ORIGINS`. | Add each exact origin and restart web and worker. |
| `Production agent targets require HTTPS.` | A production build reaching an `http:` agent. | Use HTTPS, or run the local launcher in demo mode. |
| `Agent network address is blocked.` | The name resolves to a loopback, private, link-local or reserved address. Link-local and metadata addresses are never allowed. | For internal agents set `A2A_ALLOW_PRIVATE_NETWORKS=true`. |
| `The agent did not answer within 10 seconds.` | The agent, or the token server of its OAuth credential, accepts connections and does not answer. Its last card stays visible. | Look at the agent's log; choose **Check now** on its page when it is back. |
| `Agent Card discovery failed. Tried: ...` | None of the card locations answered with a card. The attempts are listed. | Open each URL from the server host; check DNS, TLS and credentials. |
| `Agent Card exceeds the N MB safety limit.` / `Agent response exceeds the safety limit.` | Cards are capped at 2 MB; responses and streams at 25 MiB. | Reduce the card; split large responses. |
| `The card could not be normalized by the official A2A SDK: ...` | The card is not valid for the SDK. | Fix the card; the message carries the SDK's detail. |
| `Agent Card trust policy rejected this connection.` | The card is signed but no pinned key matches (or verification failed), or `A2A_REQUIRE_SIGNED_CARDS=true` and the card is unsigned. | Add a pin to `A2A_TRUSTED_CARD_KEYS`, or sign the card; see [Agent credentials](../guides/agent-credentials.md#agent-card-trust-pins). |
| `Agent credentials are required.` | The card declares security requirements and no binding exists. | Store a binding. |
| `Agent credential destination is not permitted.` | A request target's origin is not in the binding's `origins`. | Add the card and interface origins to the binding. |
| `Agent credentials are disabled.` | The binding was revoked. | Store a new one. |
| `Credential vault unavailable.` | Missing or wrong vault key, invalid ring, or a modified row. | Restore the key ring that encrypted the binding. |
| `Agent OAuth credentials unavailable.` | The client-credentials request failed. | Check token endpoint allowlisting, client ID and secret, and that the response is a bearer token. |
| `Agent redirects are not permitted.` | The agent answered with an HTTP redirect. | Register the final URL. |
| `gRPC transport is unavailable under the hardened network policy; advertise an HTTP binding.` | The only interface is gRPC. | Agent must advertise JSON-RPC or HTTP+JSON. |
| `The selected interface is no longer advertised by the Agent Card.` | The card changed since you chose an interface. | Rediscover and reselect. |
| `Agent network request failed.` / `Protected agent operation failed.` / `Protected agent stream failed.` / `Protected agent subscription failed.` | Generic wrappers; the cause is deliberately hidden. | Test the agent URL from the server host; check the allowlist, DNS, TLS certificate validity, credentials and that the agent is up. |

More on these: [Agent credentials](../guides/agent-credentials.md), [Connect an agent](../guides/connect-an-agent.md).

## Sending and tracking work

Send responses use HTTP 202 and a local command ID; poll `GET /api/commands/<id>` for the outcome.

| Message or status | Cause | Fix |
|---|---|---|
| `An idempotency key of 1–255 characters is required.` (400) | `Idempotency-Key` header missing or too long. | Send one per logical action. |
| `This idempotency key already belongs to different command content.` (409) | Same key, different body. | Reuse a key only to retry the same request. |
| `Unknown or disabled agent.` (404) / `Unknown agent.` | Wrong ID, or the agent was removed or disabled. | Check `GET /api/agents`. |
| `Command accepted; waiting stopped. Query /api/commands/<id> for its outcome before submitting again.` | A compatibility route stopped waiting for the worker. The command is still queued. | Query it; do not resend. Is a worker running? |
| Command stuck in `pending` | No worker running (external mode), or the worker cannot reach the database. | Start or fix the worker: [Running and workers](./running-and-workers.md). |
| Command `failed`: `Agent discovery failed before dispatch after three attempts.` | The agent card could not be fetched three times. | Fix connectivity; send again with a new key. |
| Command `failed`: `Taskbay could not prepare the command for dispatch after three attempts.` | The worker could not read the database or the saved input three times. Nothing was sent. | Fix the database or artifact store; send again with a new key. |
| Command `failed`: `Command could not dispatch: unavailable agent or input archive.` | The agent is gone or the saved command input is missing from the artifact directory. | Check the agent and that the artifact directory is the same one the web process wrote to. |
| Command `rejected`: `Agent rejected the request: <kind>.` | The agent returned a definite A2A error and did not carry the request out. `errorKind` says why: `task_not_found`, `task_not_cancelable`, `push_not_supported`, `unsupported_operation`, `content_type_not_supported`, `extended_card_not_configured`, `extension_required`, `version_not_supported` or `invalid_request` ([HTTP API](../reference/http-api.md)). | Fix what the kind names (for example, the task already finished, or the agent needs a different content type) and send again. A resend is safe because the agent did nothing. |
| Command `uncertain`: `Remote outcome is uncertain. Automatic resend is disabled; check the task before submitting new work.` or `A previous dispatch lease expired. Remote outcome requires reconciliation.` | The request may have reached the agent, but the result was not recorded (crash, timeout). Taskbay will not guess. | Look at the agent's side or the task list. Send again only if the work did not happen. |
| `Task not found.` / `Referenced task not found.` / `Task context mismatch.` | The task ID is not one this organization has seen for that agent. | Use the task ID Taskbay returned. |
| `A skill-scoped send must start a new context.` / `Task skill cannot be changed.` / `This agent does not support bounded skill routing.` / `Agent response crossed a task skill boundary.` | Skill grants and the skill-routing extension. | See [Teams and grants](../guides/teams-and-grants.md#when-it-fails) and [Agent credentials: skill grants](../guides/agent-credentials.md#skill-grants). |
| `Request body exceeds the 16 MB limit.` / `Invalid request JSON.` / `Request body is required.` | Request body problems. | Fix the body. |
| A task shows stale state | Stream or push is not reaching Taskbay. Reconciliation corrects it within about a minute. | Check the worker; for push, see below and [Receive push callbacks from agents](../guides/agent-push-callbacks.md#check-that-it-works). |

## Push and webhooks

Agents call `POST /api/webhooks/a2a/<registration id>` with a bearer credential Taskbay generated. Setup and the full list of push errors are in [Receive push callbacks from agents](../guides/agent-push-callbacks.md#when-it-fails).

| Status and message | Cause | Fix |
|---|---|---|
| 503 `Push delivery is not configured.` | The web process has no `A2A_PUSH_CALLBACK_ORIGIN` and signing key. | Set both, identically, for web and worker. |
| 401 `Invalid push authentication.` | Unknown registration, wrong or missing bearer token, disabled agent, or the signing key changed. | Confirm both processes use the same key. If you changed it, existing registrations stop working. |
| 415 `Push requires a JSON content type.` | Content type is not `application/json` or `application/a2a+json`. | Fix the agent. |
| 400 `Invalid push event envelope.` / `Invalid push event payload.` / `Invalid push delivery ID.` | Payload is not a valid A2A stream response or task. | Fix the agent. |
| 409 `Unexpected push task identity.` / `Unexpected push scope.` | The event names a different task, tenant or context than the registration. | Fix the agent. |
| 429 `Push rate limit exceeded.` | More than 120 callbacks a minute for one registration. | Batch events; honour `Retry-After`. |

An agent that keeps sending callbacks to a finished task: the worker removes Taskbay's own leftover configurations within a day (checks run per agent every 5 minutes, up to 50 tasks, for tasks finished in the last 30 days). Look for `Push cleanup removed N leftover configurations.` in the worker log or a `push.cleanup` entry in the security audit, with the number in `removed`. If neither appears, check that the agent is enabled, supports `ListTaskPushNotificationConfigs`, and that the registration row is `deleted`. Configurations Taskbay did not create are never removed; delete those on the agent. See [Leftover configurations](../guides/agent-push-callbacks.md#leftover-configurations).

Changing `A2A_PUSH_SIGNING_KEY`, or unsetting the origin, does not clean up callbacks that agents already hold. The previous guidance was: stop workers, delete the old remote configurations and local
registrations, configure every process with the new values, then resume. No command in this repository does that cleanup, so avoid rotating the key unless you have to. Unsetting `A2A_PUSH_CALLBACK_ORIGIN` turns
push off; streaming and reconciliation continue.

## Notifications

| Message | Cause | Fix |
|---|---|---|
| `Webhook responded with <status>.` | Your receiver returned an error. Retries up to 8 times. | Fix the receiver. |
| `Webhook request failed.` | Could not connect. | Check the URL, the allowlist (the webhook origin must be in `A2A_ALLOWED_AGENT_ORIGINS`) and TLS. |
| `Delivery failed; retry scheduled.` then `Delivery failed after repeated attempts.` | Persistent failure. The in-app notification still exists. | Fix the receiver; failed deliveries are not replayed. |

See [Notifications](../guides/notifications.md).

## Commands you run

| Message | Command | Fix |
|---|---|---|
| `Credential update failed. Check the organization/agent, vault key configuration and stdin binding format. No secret values are printed.` | `security:credentials` | Work through [the checklist](../guides/agent-credentials.md#the-credential-cli). |
| `Stop the local web server and pass --offline-pglite before opening its PGlite directory.` | `security:credentials` | Stop web, add the flag. |
| `Stop web first and explicitly use --offline-pglite for single-owner PGlite.` | `auth:provision` | Same. |
| `An HTTPS issuer without credentials is required.` / `Usage: auth:provision --issuer HTTPS_ISSUER ...` | `auth:provision` | Check flags. |
| `Apply pending database migrations before rebuilding.` / `No local organization; specify --organization UUID.` / `Unknown task in organization.` | `db:projections:rebuild` | See [Upgrading and backups](../guides/upgrading-and-backups.md#rebuild-failures). |
| `Protocol archive missing or corrupt.` / `Protocol archive event digest mismatch.` | Rebuild | Restore the artifact directory from backup. |
| `Artifact exceeds the 16 MB persistence limit.` | An agent produced a binary part over 16 MiB. | The limit is fixed in the filesystem store. |
| `Invalid artifact identity.` | A malformed organization or digest reached the store. | Not an operator action; open an issue with the context. |

## Database and migrations

| Symptom | Cause | Fix |
|---|---|---|
| Requests fail with database errors right after an upgrade | Pending migrations. | `npm run db:migration:pending`, `npm run db:migrate`. |
| `This database is at schema vA, but this version of Agent Taskbay only knows schema vB.` | The data was written by a newer release (a downgrade). | Start the newer release, or restore a backup taken before the upgrade. |
| `Could not back up … before upgrading, so nothing was changed` | The launcher copies an existing PGlite directory before upgrading it and the copy failed (disk space or permissions). | Free space or fix permissions and start again, or back it up yourself and set `A2A_AUTO_MIGRATE=false`. |
| `This database was created by an older Agent Taskbay release…` | The database has only some of the migrations that preceded the baseline. | Start it once with `agent-taskbay@0.2.0`, then the new version. |
| `audit records are append-only` / `decision request core is immutable` | A manual UPDATE or DELETE hit a protected table. | Do not modify those rows. |
| A second process cannot open the PGlite directory | PGlite allows one owner. | Stop the other process; use PostgreSQL for a separate worker. |
| `Active task content projection missing.` / `Projection ledger scope mismatch.` and similar | Stored projection and ledger disagree. | Run a [projection rebuild](../guides/upgrading-and-backups.md#rebuild-projections) for the task. |

## Still stuck

Collect: the message, which process printed it, the Taskbay version (`agent-taskbay --version` or `package.json`) and the relevant variable names (never values). Open an issue at
<https://github.com/allsrc/agent-taskbay/issues>. Report security problems privately, following [`SECURITY.md`](../../SECURITY.md).

## Limits

- Several messages are generic by design. This page lists causes rather than a single answer for those.
- No log aggregation, tracing or metrics ship with the project.
- Diagnostic wording can change between minor versions.

## Related

- [Running and workers](./running-and-workers.md)
- [Sign in and roles](../guides/sign-in-and-roles.md)
- [Agent credentials](../guides/agent-credentials.md)
- [Production deployment](../guides/production-deployment.md)
- [Glossary](../reference/glossary.md)
