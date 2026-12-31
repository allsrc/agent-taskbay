# Compatibility and known limitations

> For anyone deciding whether Agent Taskbay fits their environment and agents: supported runtime versions, which A2A versions, transports and authentication schemes the gateway
> handles or refuses, what is experimental, and a table of known limitations with issue links.

Agent Taskbay is **stable** (package version `1.0.0`) and published to npm. Stable functionality follows semantic versioning; experimental features and internal console routes may change between minor versions. "Tested" in this page means what
the repository's own CI runs; nothing here is a claim about other versions or environments.

## On this page

- [Runtime versions](#runtime-versions)
- [A2A protocol support](#a2a-protocol-support)
- [Sign-in (people)](#sign-in-people)
- [Experimental and stable](#experimental-and-stable)
- [Steering a running task](#steering-a-running-task)
- [Known limitations](#known-limitations)

## Runtime versions

| Component | Version | Source |
| --- | --- | --- |
| Node.js | `>=22.19.0` (the only version CI runs: `22.19.0`) | `engines` in `package.json`; `.nvmrc`; `.github/workflows/ci.yml` and `release.yml` |
| PostgreSQL | CI runs `postgres:18-alpine` (the official image, pulled from its `public.ecr.aws/docker/library` mirror). No other version is tested. | `.github/workflows/ci.yml` |
| Embedded database | PGlite `0.5.8` (through `@mikro-orm/pglite` `7.2.5`), single process only | `package-lock.json` |
| A2A SDK | `@a2a-js/sdk` `^1.3.0` (locked at `1.3.0`) | `package.json`, `package-lock.json` |
| Web framework | Next.js `16.5.0`, React `19.3.0` | `package.json` |
| ORM | MikroORM `7.2.5` | `package.json` |
| Operating systems | The full suite runs on `ubuntu-latest`. An informational `platforms` job also runs lint, unit tests, the embedded-database lock and people tests and the build on macOS and Windows; it may fail without blocking a merge, so treat those systems as unverified until it has been green. The launcher has code to open a browser on macOS, Windows and Linux. | `ci.yml`, `bin/agent-taskbay.mjs` |
| Browsers | Not verified. The repository declares no browser support list and has no cross-browser test suite. | `package.json` |

`npm run check` is what CI runs: lint, unit tests, database tests (PGlite, plus PostgreSQL when `A2A_TEST_POSTGRES_URL` is set), migrations, schema-drift check, production build, and the HTTP
verification scripts. A second CI job packs the project, installs the tarball into an empty directory and drives the launcher (`npm run verify:package`).

The production build uses webpack (`next build --webpack`); development uses Turbopack. The Next.js version here has differences from earlier releases; contributors should read the guide
in `node_modules/next/dist/docs/` ([Development](../contributing/development.md)).

## A2A protocol support

The gateway uses the official `@a2a-js/sdk` for protocol handling.

| Area | Supported | Notes |
| --- | --- | --- |
| Agent Card v1.0 | Yes | Discovery reads `/.well-known/agent-card.json` (also tries the supplied URL, or the URL itself when it ends in `.json`) and sends `A2A-Version: 1.0`. A v1 card is detected by `supportedInterfaces`. |
| Agent Card v0.3 | Yes, through the SDK's legacy compatibility | Detected by a `url` or a `0.3` `protocolVersion`. Normalized to the v1 shape. The compliance report flags mixed or custom fields. **Not verified against real v0.3 agents** in this reference. |
| Compliance report | Yes | Each discovery produces a score and issue list (`error`, `warning`, `info`). It is advisory: a card with errors is still registered. |
| Transports | JSON-RPC and HTTP+JSON (REST) | The SDK's JSON-RPC and REST transports are registered, with legacy compatibility on. You can pin a binding, interface URL and version in the connection; by default the SDK picks. |
| gRPC | **Not supported.** | gRPC interfaces are removed from the card before a client is built, and an explicitly selected gRPC interface fails with `gRPC transport is unavailable under the hardened network policy; advertise an HTTP binding.` (the SDK's gRPC client cannot be bound to the connection-time address check). |
| Other transports | Not supported | Only the two above are registered. Behavior for an unknown binding was not tested. |
| Streaming observation (`SubscribeToTask`) | Yes, when `capabilities.streaming` is true | Commands use `SendMessage`; the durable dispatch path does not use `SendStreamingMessage`. Workers subscribe separately and own the stream. If the card does not advertise streaming the task is not streamed (`STREAMING_UNSUPPORTED` internally) and Agent Taskbay relies on polling. |
| Polling (`GetTask`, `ListTasks`) | Yes | `GetTask` refreshes known unfinished tasks about every 15 seconds; `ListTasks` sweeps per agent and tenant refresh known tasks. Automatic discovery can also store unknown tasks within limits. Without `ListTasks`, known tasks still use `GetTask`. |
| `SendMessage`, `CancelTask` | Yes | Each is a durable idempotent command. `SendMessage` defaults to `returnImmediately: true`, which request configuration can override; progress is observed separately. Finished tasks are refused locally with `task_terminal`. |
| Push notifications | Optional | Worker-managed registration. Only for agents whose card sets `capabilities.pushNotifications`. The worker calls get (to check for an existing config), create and delete of task push configs. It also lists a finished task's configs to delete leftovers that match its own ID or callback path, and never touches others; an agent without list support is skipped. Needs `A2A_PUSH_CALLBACK_ORIGIN` and a callback reachable by the agent. Off by default. See [Agent push callbacks](../guides/agent-push-callbacks.md). |
| Task browsing and tracking (`ListTasks`, `GetTask`) | Yes, with whole-agent operate access | Browsing stores nothing; **Track** re-reads and stores one task with `GetTask`. **Browse only** is the default. Without `ListTasks`, a known task ID can still be tracked. Viewers and skill-only grants cannot browse or track. |
| Automatic task discovery | Opt-in | Requires `A2A_TASK_DISCOVERY=auto` and **Automatic** on the agent. Stores at most 500 new tasks on the first sweep, 200 on later sweeps and 5,000 discovered tasks per agent before pausing; finished history defaults to 7 days (0–90). **Off** disables discovery; already stored tasks continue to be followed. |
| Incoming push verification | Per-registration bearer token | Timing-safe comparison, task/agent/tenant checks, durable rate budgets and duplicate-safe ingestion. No JWT/JWKS verification; the bundled SDK sender does not sign JWTs. The signed outgoing notification webhook is separate. |
| Extended Agent Card | Fetch, validate and display | Administrator-triggered fetch with the stored agent credential; separate durable snapshots. Whole-agent readers see extra skills marked **Authenticated**. Extended skills and capabilities never change public routing, grants or extension negotiation. A failed refresh keeps the last valid card. |
| Related tasks (`referenceTaskIds`) | Yes, within the same agent and tenant | Known references on user or agent messages become durable links, shown as **References** and **Referenced by** on task pages. Unknown IDs are ignored; each linked task needs read access. No hierarchy or cross-agent resolution. **Cancel this and related** offers explicit selection and sequential ordinary cancels; nothing cascades automatically. |
| Agent history (`GetTask` with `historyLength`) | On demand | **Load agent history** in chat requests 1–200 messages (default 50); newly found messages are labelled separately and do not replace Taskbay’s record. The agent decides what history it retains. |
| Multi-tenancy | Yes | The `tenant` field is part of task identity. A card with one tenant is used silently; with several, you choose the tenant for a new conversation in the chat options, and Taskbay selects that tenant’s matching interface URL and stores the effective tenant. Automatic discovery uses one identity per tenant; legacy empty-tenant cursors only refresh existing tasks when the SDK resolves them to a named default. A conversation cannot change tenant. New conversation choices come from the card's interfaces; existing tasks and conversations retain their stored tenant. |
| Parts | `text`, `raw`, `url`, `data` | Binary parts are stored in the artifact store; remote URLs are shown as provenance and are not loaded by the console. |
| Command refusals | Classified | Definite A2A refusals settle as `rejected` with `errorKind`; unknown failures after dispatch stay `uncertain` and are not resent automatically. Console notices use the kind to explain what to do. |
| Task states | The A2A set | `AUTH_REQUIRED` is displayed with instructions to authorize elsewhere and reply to resume; no guided authorization handoff is implemented ([#1](https://github.com/allsrc/agent-taskbay/issues/1)). |

Network limits that apply to every outbound call: redirects are never followed; responses over 25 MiB and Agent Cards over 2 MiB are rejected; the default timeout is 60 seconds, or 10 seconds when Taskbay only reads the Agent Card for the console; private,
loopback and reserved addresses are blocked unless allowed; the destination must be on the origin allowlist when one is configured or in production ([Configuration](configuration.md#outbound-network-policy)).

### Authentication Agent Taskbay can present to an agent

One credential binding per agent, stored encrypted ([Agent credentials](../guides/agent-credentials.md)). The operator chooses the credential; the card's `securitySchemes` are checked
for shape but are **not** used to pick or negotiate a scheme.

| Scheme | Supported | Notes |
| --- | --- | --- |
| Bearer token | Yes | `Authorization: Bearer <token>`. |
| API key in a header | Yes | Any header name matching `[a-zA-Z0-9-]+` except `Host`, `Cookie`, `Set-Cookie`, `Connection`, `Content-Length`, `Content-Type`, `Transfer-Encoding` and `Proxy-Authorization`. |
| OAuth 2.0 client credentials | Yes | `client_secret_post` against a configured token endpoint (HTTPS, and on the allowlist when one is set). The token is fetched per connection and not stored. Only `Bearer` token types are accepted. |
| Mutual TLS | Yes | Client certificate and key, optional CA, with certificate validation always on. |
| HTTP Basic | **No** | Not accepted by the credential schema, so it cannot be stored. |
| API key in a query string or cookie | **No** | URLs may not contain query strings or fragments, and cookies are stripped. |
| OAuth authorization code, OpenID Connect or per-user delegated credentials | **No** | One shared service credential per agent; no per-user tokens ([#1](https://github.com/allsrc/agent-taskbay/issues/1)). |
| Unauthenticated | Yes | If the card declares `securityRequirements` and no credential (or mTLS) is configured, the call is refused with `Agent credentials are required.` |

Credentials are bound to origins: a credential is sent only to the origins listed in its binding (up to 20, HTTPS), and never to another host. Secrets are redacted from responses and diagnostics.

### Agent Card signatures

| Item | Behavior |
| --- | --- |
| Algorithms | `RS256`, `ES256`, `EdDSA` |
| Keys | Only keys you pin in `A2A_TRUSTED_CARD_KEYS` (per origin, with `kid` and an expiry). A key URL in a card is never fetched. |
| Rejected | Signatures with `crit` headers or `b64: false`, unknown `kid`, expired pins, algorithm mismatch, private key material in a pin |
| Result | `unsigned`, `verified`, `untrusted` (signed, but no matching pin) or `invalid` (signed, a pin matched, verification failed) |
| Policy | Unsigned cards are allowed unless `A2A_REQUIRE_SIGNED_CARDS=true`. `untrusted` and `invalid` cards are always refused for sending. |

## Sign-in (people)

| Item | Supported |
| --- | --- |
| OpenID Connect authorization code with PKCE (`S256`), `client_secret_post` or `client_secret_basic`, ID tokens signed `RS256` | Yes. Tested against Keycloak in CI; Entra ID, Okta and Google with fixtures only. Scope `openid profile`. HTTPS issuer and origin only. |
| One organization per deployment configuration | Yes (`A2A_AUTH_ORGANIZATION_SLUG`) |
| Roles `admin`, `operator`, `viewer`, plus per-agent and per-skill grants for organizations, people and teams | Yes |
| Development identity (everyone is an administrator) | Yes, for local use only |
| SAML, password login, other ID token algorithms, SCIM, group claims as roles, API tokens | No |

## Experimental and stable

"Stable" here means implemented and covered by the repository's automated tests, **not** that the interface is frozen. From 1.0, stable functionality follows semantic versioning. Experimental features and internal console routes are excluded from that compatibility promise.

| Feature | Status | Evidence in the repository |
| --- | --- | --- |
| Local content-view overrides, sanitized inline HTML and isolated styled HTML preview | Implemented; no cross-browser verification | `content-view.test.ts`, `html-preview.test.ts`, `content-viewer.test.tsx`; [Rich content](../concepts/rich-content.md) |
| Agent catalog, discovery, compliance report | Implemented | `src/server/adapters/a2a/compliance.ts`, `verify-task-http` |
| Durable commands, dispatch, idempotency, uncertain outcomes | Implemented | `commands.db.test.ts`, `verify-task-http` |
| Streaming observation, push, polling reconciliation, projections, rebuild | Implemented | `*.db.test.ts`, `verify-task-http` |
| OIDC sign-in, roles, grants, credential vault, card trust | Implemented | `verify-identity-http`, `verify-service-security` |
| Approvals as decisions on an exact revision, ownership, escalation, audit, notifications, unified inbox | Implemented | `verify-decisions-http`, `verify-workflow-http`, `verify-notifications-http` |
| Task discovery, extended-card display, context filters, related tasks, assisted cancellation, steering outcomes and remote history | Implemented | `discovery.db.test.ts`, `extended-card.db.test.ts`, `task-list.db.test.ts`, `task-links.db.test.ts`, `steering.db.test.ts`, `task-history.db.test.ts`, `verify-discovery-http.mjs`, `verify-steering-http.mjs` |
| Saved views, search, arbitrary filters, bulk triage | Not implemented | [#5](https://github.com/allsrc/agent-taskbay/issues/5) |
| Structured form extension | Experimental | `verify-forms-http`; no automated browser suite ([#14](https://github.com/allsrc/agent-taskbay/issues/14)) |
| Agent approval-request extension | Experimental | `verify-agent-approvals-http` |
| Skill routing extension | Experimental | `scoped-security` tests |
| Required extensions (`required: true` on the card) | Implemented: an unsupported required extension blocks sends until an administrator allows it | `required-extensions.db.test.ts`, `verify-task-http` |
| A2UI renderer (v0.9 subset) | Experimental | `verify-a2ui-http`; no third-party agent test ([#25](https://github.com/allsrc/agent-taskbay/issues/25)) |
| AG-UI adapter | Experimental, off by default | `verify-agui-http`; no real client test ([#13](https://github.com/allsrc/agent-taskbay/issues/13)) |
| Local launcher (`npx agent-taskbay`) | Implemented, single user | `verify:package` |
| Extension plugin contract | Not implemented | [#26](https://github.com/allsrc/agent-taskbay/issues/26) |
| Python agent helper (`sdk/python`) | Experimental. Not on PyPI. Serves an A2A agent that can ask for an approval. It is not a client of the console. | `sdk/python/tests`; `verify-python-sdk-http` |
| Client SDK and stable `/api/v1` | Not implemented | [#31](https://github.com/allsrc/agent-taskbay/issues/31) |
| Container images | Built from the repository's `Dockerfile` (web and worker); not published | See [Run in containers](../guides/container-deployment.md) |
| Helm chart | In the repository (`deploy/helm/agent-taskbay`); not published | See [Deploy on Kubernetes with Helm](../guides/kubernetes-deployment.md) |

## Steering a running task

A2A defines no way to steer a task that is already working: a `SendMessage` with the task's ID to a `WORKING` task is accepted or refused at the agent's discretion. Agent Taskbay reports only what it can observe (the agent accepted or refused the message, and whether anything arrived afterwards), never that the agent used it. "Stop and restart with this" is a cancel followed by a new task that references the old one; the cancel is a request, and the agent decides whether it stops. See [Sending more input to a running task](../guides/use-the-console.md#sending-more-input-to-a-running-task).

## Known limitations

| Limitation | Consequence | Issue |
| --- | --- | --- |
| No user-delegated OAuth for agents | The agent authenticates Taskbay with a shared service credential; it does not receive the signed-in person’s delegated credential | [#1](https://github.com/allsrc/agent-taskbay/issues/1) |
| No saved views, search, arbitrary filter builder or bulk triage | Context, agent, update-time and origin filters exist; large queues still lack saved searches and bulk ownership or approval actions | [#5](https://github.com/allsrc/agent-taskbay/issues/5) |
| No guided `AUTH_REQUIRED` handoff | A person authorizes outside Taskbay and replies manually; there is no dedicated resume action or faster authorization recheck | [#1](https://github.com/allsrc/agent-taskbay/issues/1) |
| Related links resolve only within one organization, agent and tenant | Unknown IDs are ignored until a later projection or rebuild can resolve them; no cross-agent task graph or automatic cascade | [Related tasks](../guides/use-the-console.md#related-tasks) |
| Automatic discovery has history, sweep and lifetime caps | Older finished tasks and tasks beyond the cap need manual browsing and tracking; disabling discovery does not remove stored tasks or stop their refreshes | [Task discovery](../guides/connect-an-agent.md#task-discovery) |
| Incoming push supports bearer verification only | An agent requiring JWT/JWKS verification is unsupported; outgoing HMAC-signed notifications are unaffected | [Push callbacks](../guides/agent-push-callbacks.md) |
| AG-UI `threadId` used as the A2A `contextId` verbatim | Thread IDs are not isolated per agent | [#8](https://github.com/allsrc/agent-taskbay/issues/8) |
| AG-UI refuses skill-scoped principals | Skill-scoped people cannot use the adapter | [#9](https://github.com/allsrc/agent-taskbay/issues/9) |
| AG-UI ignores tools, context, state and non-text content | Only plain text prompts work | [#10](https://github.com/allsrc/agent-taskbay/issues/10) |
| AG-UI refuses cross-origin browsers | Same-origin clients only | [#11](https://github.com/allsrc/agent-taskbay/issues/11) |
| AG-UI runs end after 50 seconds | Long tasks continue but the stream stops with `run_timeout` | [#12](https://github.com/allsrc/agent-taskbay/issues/12) |
| AG-UI not verified against a real client or schema | Compatibility with real AG-UI clients is unknown | [#13](https://github.com/allsrc/agent-taskbay/issues/13) |
| No automated browser tests for structured forms | Regressions rely on unit tests and manual checks | [#14](https://github.com/allsrc/agent-taskbay/issues/14) |
| Replies can bypass an open approval request | An approval is a record and trigger, not a lock; there is no "approval required" policy | [#16](https://github.com/allsrc/agent-taskbay/issues/16) |
| No agent-side verification contract for the approval digest | "Executed as approved" cannot be proven | [#17](https://github.com/allsrc/agent-taskbay/issues/17) |
| No adapter for framework-specific approval pauses (ADK) | Agents must use the approval-request extension | [#18](https://github.com/allsrc/agent-taskbay/issues/18) |
| The project's extensions are not proposed to the A2A project | They are specific to Agent Taskbay | [#19](https://github.com/allsrc/agent-taskbay/issues/19) |
| Approval requests are not AG-UI interrupts | AG-UI clients cannot approve | [#20](https://github.com/allsrc/agent-taskbay/issues/20) |
| A2UI lacks media, lists, tabs, modals, date and slider components | Those components render as placeholders | [#22](https://github.com/allsrc/agent-taskbay/issues/22) |
| A2UI lacks catalog functions, validation checks, `openUrl`, `sendDataModel` | Not evaluated | [#23](https://github.com/allsrc/agent-taskbay/issues/23) |
| A2UI renders in Chat only, with no merge rule for edits | Task and approval pages show raw data | [#24](https://github.com/allsrc/agent-taskbay/issues/24) |
| A2UI not verified against real agents or official schemas | Wire-shape variants are unconfirmed | [#25](https://github.com/allsrc/agent-taskbay/issues/25) |
| No extension plugin contract | Adding an extension means changing the code | [#26](https://github.com/allsrc/agent-taskbay/issues/26) |
| Wire and persisted identifiers still use `a2a`/`a2a-ops` naming | Environment variables, cookie names and extension URIs will change in one breaking release | [#27](https://github.com/allsrc/agent-taskbay/issues/27) |
| No client SDK, service-token auth or stable `/api/v1` | Scripts need a browser session cookie and a matching `Origin` | [#31](https://github.com/allsrc/agent-taskbay/issues/31) |

Not tracked as issues, but true of this version:

- gRPC, HTTP Basic and query-string API keys for agents are unsupported (above).
- PGlite supports one process: embedded dispatch only, no separate worker and no replicas. Use PostgreSQL for anything shared.
- No built-in data retention, redaction or purge for stored raw events.
- No horizontal-scale or load figures are published; none were measured for this reference.

## Further reading

- [Decision record: service credentials and scoped security](../archive/adr/0014-service-credentials-and-scoped-security.md)

## Related

- [Configuration](configuration.md)
- [HTTP API](http-api.md)
- [Extensions](extensions/README.md)
- [Project status and roadmap](../project/status-and-roadmap.md)
