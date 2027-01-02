# Status and roadmap

> Who this is for: someone deciding whether Agent Taskbay is mature enough for their use. You will have what works today and how to verify it, what is partial, what is planned, and what is parked.

Agent Taskbay is **stable and out of beta**. The package version is `1.0.0` and it is published to npm (see [CHANGELOG.md](../../CHANGELOG.md)). Stable functionality follows semantic versioning from 1.0.0. Experimental features and internal console HTTP routes are excluded from the public compatibility promise. There is no stable `/api/v1` yet. It has not been independently security-reviewed, and the only operating system the launcher package has been exercised on is Linux.

This page describes the current checkout. Features listed under **Unreleased** in the [changelog](../../CHANGELOG.md#unreleased) require a source checkout until they are included in a published release.

## How to read "works"

"Works" here means an automated test in this repository exercises it. Each row names the npm script that runs that test. `npm run check` runs lint, unit and database tests, migrations, the schema check, the build and HTTP suites. Package-install verification is separate: `npm run verify:package`. Tests are not proof of production fitness: they use fixture agents written for this repository, not a range of real agents.

## Works today

| Capability | Proved by |
| --- | --- |
| Frontend-only content-view overrides and opt-in sanitized/styled HTML previews; no script execution or remote assets | `npm test` (`content-view.test.ts`, `html-preview.test.ts`, `content-viewer.test.tsx`); cross-browser verification remains open |
| Register agents from an Agent Card; A2A 1.0 over JSON-RPC and HTTP+JSON through the official SDK | `npm test`, `npm run test:http` (`verify-task-http.mjs`) |
| Find tasks another system started: browse an agent's tasks live (nothing stored), track one, answer, steer or cancel it; opt-in automatic discovery with limits; per-agent mode and deployment cap | `npm run test:db` (`discovery.db.test.ts`, `auto-discovery.db.test.ts`) and `npm run test:http` (`verify-discovery-http.mjs`) |
| Definite refusals by an agent are recorded as rejected with a kind; finished tasks are not continued; an unsupported required extension blocks sending until an administrator allows it | `npm run test:db` (`commands.db.test.ts`, `terminal-guard.db.test.ts`, `required-extensions.db.test.ts`) and `npm run test:http` (`verify-task-http.mjs`) |
| Send a task, stream it, cancel it, and see it again after the browser closes and the server restarts | `npm run test:db` and `npm run test:http` (`verify-task-http.mjs`) |
| Webhook (push) and polling reconciliation feeding the same idempotent ingestion path | `npm run test:db` (`push.db.test.ts`, `reconciliation.db.test.ts`) |
| Fetch and refresh an extended Agent Card as an administrator; display extra skills to whole-agent readers without changing routing or grants | `npm run test:db` (`extended-card.db.test.ts`) and `npm run test:http` (`verify-extended-card-http.mjs`) |
| Show the selected binding, interface, protocol version, tenant and extension negotiation; choose a tenant for a new conversation | `npm test` (`connection-interface.test.ts`, `connection-card.test.tsx`, `gateway-tenant.test.ts`) and `npm run test:http` (`verify-discovery-http.mjs`) |
| Task filters by context, agent, update time and origin; cursor paging and other tasks in the same context | `npm run test:db` (`task-list.db.test.ts`) and `npm run test:http` (`verify-task-http.mjs`) |
| Show whether extra input was delivered, followed by agent activity, refused or remains unknown; stop and restart with a new instruction as two separate commands | `npm test` (`steering-chip.test.tsx`, `restart-task.test.ts`, `restart-dialog.test.tsx`), `npm run test:db` (`steering.db.test.ts`) and `npm run test:http` (`verify-steering-http.mjs`) |
| Related tasks in both directions from message references, filtered by read grants; same agent and tenant only | `npm run test:db` (`task-links.db.test.ts`), `npm test` (`related-tasks.test.tsx`) and `npm run test:http` (`verify-steering-http.mjs`) |
| Select related tasks to cancel sequentially, with per-task permission checks and results, and a counts-only audit summary | `npm test` (`cancel-tasks-dialog.test.tsx`), `npm run test:db` (`task-links.db.test.ts`) and `npm run test:http` (`verify-steering-http.mjs`) |
| Load the agent's retained history on demand, label newly found messages and preserve that provenance across projection rebuilds | `npm run test:db` (`task-history.db.test.ts`) and `npm run test:http` (`verify-history-http.mjs`) |
| Remove Taskbay's leftover push configurations for finished tasks, leaving other callbacks alone | `npm test` (`push-lifecycle.test.ts`) and `npm run test:db` (`push-cleanup.db.test.ts`) |
| One event costs about the same however many the task already holds; live processing and a full replay give the same projection | `npm test` (`projection.test.ts`), `npm run test:db` (`incremental-projection.db.test.ts`); `npm run test:load` measures it and is not part of CI |
| Rebuilding task projections from retained events | `npm run test:db` (`projection-rebuild.db.test.ts`); CLI `npm run db:projections:rebuild` |
| OIDC sign-in, roles, teams, per-agent and per-skill grants | `npm run test:http` (`verify-identity-http.mjs`), `npm run test:db` (`identity.db.test.ts`, `scoped-security.db.test.ts`). CI also signs in through a real Keycloak (`npm run test:keycloak`). Entra ID, Okta and Google are covered with test data only (`oidc-providers.test.ts`), not with a real tenant |
| Every read and change names who is acting; a changed role or grant, or a deactivation, also applies to requests and live streams that are already running | `npm run test:db` (`actor-access.db.test.ts`) |
| The last administrator who can sign in cannot be removed or lose the role, from the console or the command line | `npm run test:db` (`people.db.test.ts`); several changes at once run on PostgreSQL only |
| The agent list answers from stored Agent Cards, so an agent that does not answer holds nobody up | `npm run test:db` (`agent-discovery.db.test.ts`), `npm run test:http` (`verify-discovery-http.mjs`) |
| Encrypted agent credentials (API key, bearer, OAuth client credentials, mTLS), origin allowlist, SSRF controls, signed-card trust | `npm run test:http` (`verify-service-security.mjs`) |
| Approvals as decisions bound to an exact revision, with expiry | `npm run test:http` (`verify-decisions-http.mjs`), `npm run test:db` (`decisions.db.test.ts`) |
| An open approval holds its conversation, also for messages that are still queued; an approval that was not given is not a yes | `npm run test:db` (`approval-gate.db.test.ts`), `npm run test:http` (`verify-agent-approvals-http.mjs`, `verify-agui-http.mjs`) |
| With real sign-in, nobody approves work they caused; one setting allows it for people who work alone | `npm run test:db` (`review-bar.db.test.ts`), `npm run test:http` (`verify-identity-http.mjs`, `verify-agent-approvals-http.mjs`) |
| Task ownership, assignment, due times and escalation | `npm run test:http` (`verify-workflow-http.mjs`), `npm run test:db` (`workflow.db.test.ts`) |
| An append-only audit trail that names the person, the agent, the task and the way in, with CSV export; messages name who sent them | `npm run test:db` (`audit.db.test.ts`, `audit-entries.db.test.ts`, `message-senders.db.test.ts`) |
| In-app notifications and a signed webhook channel | `npm run test:http` (`verify-notifications-http.mjs`), `npm run test:db` (`notifications.db.test.ts`) |
| One Home list of tasks and approvals across agents and teams | `npm run test:db` (`inbox.db.test.ts`) |
| Structured forms through an advertised extension | `npm run test:http` (`verify-forms-http.mjs`) |
| Agent-originated approval requests through an advertised extension | `npm run test:http` (`verify-agent-approvals-http.mjs`) |
| A2UI rendering from an allowlisted component set; unknown parts shown as inert data | `npm run test:http` (`verify-a2ui-http.mjs`, `verify-phase6-exit-http.mjs`), `npm test` |
| Optional AG-UI adapter (off by default) | `npm run test:http` (`verify-agui-http.mjs`) |
| `npx agent-taskbay` launcher: install, launch, register an agent, restart | `npm run verify:package` |
| Liveness and readiness routes: configuration, database and artifact store reachability, and schema version, with no error text exposed | `npm test` (`health.test.ts`, `health-server.test.ts`), `npm run test:db` (`health.db.test.ts`) |
| Binary artifacts and event archives on the filesystem, S3 or Azure Blob Storage, and a command that copies them between stores | `npm test` (`artifact-store.test.ts`), run in CI against S3 and Azure emulators; not yet run against the real services |
| Files that nothing uses are deleted, also while others are being written; finished delivery records are removed after 7 or 30 days | `npm run test:db` (`object-catalog.db.test.ts`) |
| One organization per deployment, chosen at deploy time; `A2A_TENANCY=multi` refused at start; a catalog of features a license may later unlock, not enforced | `npm test` (`deployment.test.ts`) |

Databases: embedded PGlite for local use and PostgreSQL for real deployments. CI runs the database contract tests against PostgreSQL 18 (`.github/workflows/ci.yml`); local `npm run test:db` uses PGlite unless `A2A_TEST_POSTGRES_URL` is set.

## Partial

| Area | What exists | What is missing |
| --- | --- | --- |
| Operator workflow at scale | One Home list with six views, ownership, due times, escalation | Saved views, full-text search, advanced filters, bulk triage, SLA indicators, agent health administration, notification preferences ([#5](https://github.com/allsrc/agent-taskbay/issues/5)) |
| Agent-originated approvals | Works for agents that advertise the approval extension | A policy that makes an approval mandatory for an agent or a skill ([#16](https://github.com/allsrc/agent-taskbay/issues/16)), agent-side digest echo ([#17](https://github.com/allsrc/agent-taskbay/issues/17)), ADK adapter ([#18](https://github.com/allsrc/agent-taskbay/issues/18)), upstream extension proposals ([#19](https://github.com/allsrc/agent-taskbay/issues/19)); the broader item is [#15](https://github.com/allsrc/agent-taskbay/issues/15) |
| Python agent helper | Experimental package in `sdk/python`. It serves an A2A agent, advertises the approval extension, and opens a decision the console can approve or reject. `examples/python-requests-taskbay` is that agent. Proved by `python -m unittest discover -s sdk/python/tests` and `npm run test:http` (`verify-python-sdk-http.mjs`). Not on PyPI; install from a checkout or from git. | It is not a client of the console HTTP API. LangGraph, CrewAI, and ADK sketches under `examples/` do not connect. An ADK adapter is [#18](https://github.com/allsrc/agent-taskbay/issues/18). The client SDK remains parked ([#31](https://github.com/allsrc/agent-taskbay/issues/31)). |
| A2UI | A subset of components | More components ([#22](https://github.com/allsrc/agent-taskbay/issues/22)), functions and `openUrl` ([#23](https://github.com/allsrc/agent-taskbay/issues/23)), other surfaces ([#24](https://github.com/allsrc/agent-taskbay/issues/24)), verification against a real A2UI agent ([#25](https://github.com/allsrc/agent-taskbay/issues/25)) |
| AG-UI adapter | Basic runs, interrupts and resume | Thread-to-context mapping ([#8](https://github.com/allsrc/agent-taskbay/issues/8)), skill-scoped principals ([#9](https://github.com/allsrc/agent-taskbay/issues/9)), tools, context and state ([#10](https://github.com/allsrc/agent-taskbay/issues/10)), cross-origin browsers ([#11](https://github.com/allsrc/agent-taskbay/issues/11)), runs over 50 seconds ([#12](https://github.com/allsrc/agent-taskbay/issues/12)), real-client verification ([#13](https://github.com/allsrc/agent-taskbay/issues/13)), approval interrupts ([#20](https://github.com/allsrc/agent-taskbay/issues/20)) |
| Browser tests | HTTP-level suites and fixture agents | A committed browser end-to-end suite ([#14](https://github.com/allsrc/agent-taskbay/issues/14)); UI behavior was checked by hand, not in CI |
| Distribution | Published to npm from GitHub Actions with trusted publishing and provenance; the package installs and launches on Linux | Verification on macOS and Windows |
| Agent authentication | Service credentials and visible `AUTH_REQUIRED` tasks; a person can authorize elsewhere and reply to resume | A guided authorization handoff and dedicated resume action; user-delegated OAuth ([#1](https://github.com/allsrc/agent-taskbay/issues/1)) |
| Kubernetes deployment | A Helm chart in `deploy/helm/agent-taskbay`: web and worker deployments, a migration job per revision, a schema wait in every pod, probes, a disruption budget, optional ingress and network policies, restricted pod security. CI's `helm` job lints it and installs and upgrades it on kind. See [Deploy on Kubernetes with Helm](../guides/kubernetes-deployment.md). | A published chart repository; PostgreSQL and backups are the operator's; an autoscaler; tests on more than one node |
| Container deployment | A `Dockerfile` with separate web and worker images, and a Compose project with PostgreSQL in `deploy/compose/`. Both export Prometheus metrics ([Metrics](../operations/running-and-workers.md#metrics)). CI's `container` job builds both, starts the stack, checks both health listeners and the worker commands, and stops PostgreSQL to see readiness fail and recover. See [Run Agent Taskbay in containers](../guides/container-deployment.md). | Published, signed images; an end-to-end task through the containers in CI |
| Identifier naming | Some persisted and wire identifiers use the older `a2a-ops` slug in places | Rename ([#27](https://github.com/allsrc/agent-taskbay/issues/27)) |

## Planned

Not started. Order and scope may change.

- Hosting artifacts beyond the Dockerfile, Compose project and Helm chart: published images and chart.
- Multi-replica web and worker deployment with shared leases, tested for replica loss.
- Serving several organizations from one deployment (`A2A_TENANCY=multi`, reserved): sign-in by organization, and per-organization allowlist, webhook, keys and rate limits. See [Deployment model](../concepts/deployment-model.md).
- License-key verification for the features listed in the [deployment model](../concepts/deployment-model.md#licensed-features).
- KMS or external-secret key management, task retention and purge.
- Backup, restore and upgrade-rollback runbooks that have been exercised, plus load and failure testing.
- Extension plugin contract and compatibility fixtures ([#26](https://github.com/allsrc/agent-taskbay/issues/26)).
- gRPC transport, which needs a connection-bound resolver adapter.
- **Authorization handoff for `AUTH_REQUIRED` tasks** ([#1](https://github.com/allsrc/agent-taskbay/issues/1)): today Taskbay shows the state and asks the person to authorize elsewhere, then reply to resume. There is no dedicated authorization link or completion action. The intended approach is to show an agent-supplied HTTPS authorization address as text with an explicit open action, send an explicit resume message on the same task, and recheck promptly after authorization. Taskbay would never receive or forward the user's credential through this handoff.
- **Signed incoming push notifications:** Taskbay currently verifies a per-registration bearer token. The bundled A2A SDK's default sender sends the configured authentication header or legacy token; it does not sign JWTs or provide JWKS. Signed-JWT verification is deferred until there is evidence that agents outside that SDK need it. This is separate from Taskbay's existing signed outgoing notification webhook.

## Parked

- Taskbay client SDK and a stable `/api/v1` with service-token authentication ([#31](https://github.com/allsrc/agent-taskbay/issues/31)). Deliberately deferred.

## Not goals

Taskbay is not an agent builder, a generic workflow engine or a trace explorer. It does not see inside an agent's own delegation to other agents.

## Related

- [Compatibility and known limitations](../reference/compatibility.md)
- [Threat model](../security/threat-model.md)
- [Contributing](../contributing/development.md)
