# Changelog

All notable changes to this project are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
the project follows [semantic versioning](https://semver.org/) from 1.0.0. Experimental features may change in any release.

## [Unreleased]

### Added

- **Unused files are deleted.** The database now records what uses each stored file. Workers delete files nothing uses, and delivery records that finished 7 days ago or failed 30 days ago, so webhook delivery counts cover that window. `npm run artifacts:clean` shows what would be deleted, and `A2A_ARTIFACT_CLEANUP=report` turns deletion off. Requires **schema version 13**: apply the migration before deploying. See [Unused files](docs/operations/running-and-workers.md#unused-files) ([#96](https://github.com/allsrc/agent-taskbay/issues/96)).
- **Helm chart** in `deploy/helm/agent-taskbay`: web and worker deployments, a migration job per install or upgrade, a `wait-for-schema` init container in every pod (new worker image command), probes on the health routes, a web disruption budget, optional ingress and network policies, and pods that run as non-root with a read-only root filesystem and no capabilities. See [Deploy on Kubernetes with Helm](docs/guides/kubernetes-deployment.md).
- **Prometheus metrics.** `GET /api/metrics` on the web process (off until `A2A_METRICS_TOKEN` is set, then bearer-token protected) and `GET /metrics` on the worker's health listener report readiness, loop pass ages, stalls and retries, and work-queue gauges: commands, outbox messages, approval requests and executions by status, and the age of the oldest waiting send. No organization, task or person labels. See [Metrics](docs/operations/running-and-workers.md#metrics).

## [1.1.0] - 2026-12-31

**Long tasks stay fast, commands run side by side, and Taskbay can run in containers with files in S3 or Azure.** This release also fixes artifact text that could go missing after a reconnect, and known dependency vulnerabilities.

### Upgrading from 1.0.0

- Back up the database, artifact directory and vault keys, then stop web and workers. This release requires **schema version 12**. The local launcher migrates by itself and backs up an existing PGlite directory; for PostgreSQL run `npm run db:migrate` before you deploy.
- No projection rebuild is needed. The next event of each existing task reads its stored history once and is then fast.
- If you ran `main` between 1.0.0 and this release, your database may record `Migration0011_CommandOrdering`, which is now `Migration0012_CommandOrdering`. Rename that row in `agent_taskbay_migrations` before you migrate, or the migration stops because the column already exists.
- See [Upgrading and backups](docs/guides/upgrading-and-backups.md) for the full procedure.

### Security

- Updated Next.js to 16.5.0, DOMPurify to 3.5.1 and Vitest to 4.1.12, and refreshed vulnerable transitive dependencies (including `cross-spawn`). `npm audit` reported no known vulnerabilities after the update.

### Changed

- Workers deliver up to `A2A_COMMAND_CONCURRENCY` commands (default 8) at once instead of one at a time; sends within one conversation stay in order, and at most `A2A_COMMAND_CONCURRENCY_PER_AGENT` sends (default 4) are in flight to one agent. Requires **schema version 12**. **Return immediately** is now on by default, and saved browser settings are reset to on once ([#100](https://github.com/allsrc/agent-taskbay/issues/100)).
- **Long tasks stay fast.** A new event is applied to saved state instead of replaying everything the task has stored. With 10,000 stored status messages, one more took about 11.7 s in our measurement and now takes about 25 ms. `npm run test:load` measures it. Requires **schema version 11**: apply the migration before deploying. No rebuild is needed ([#96](https://github.com/allsrc/agent-taskbay/issues/96)).
- **Navigation has four destinations, one per job: Home, Work, Agents and Admin.** Home is the queue of what needs you (the former Inbox, at `/inbox`; `/` opens it), with recent conversations and agents beside it. Work is the task list (`/tasks`) with **New chat**, **Find** (the former Find tasks) and a link to Orchestration; chats belong to it. Notifications and Settings sit at the bottom of the sidebar, and on a phone under a **You** tab. Every URL still works.
- **Approvals can be decided from the chat.** An open approval shows as a **Needs your approval** card under its task, with **Approve…** and **Review or reject**. The agent's raw approval payload is summarized in words and kept behind **Show the request as sent**.
- **One decision is one item.** Under **Needs you**, a task waiting on an open approval is listed once, as that approval (`GET /api/inbox?view=needs-input` without `kind=task`).
- **Connecting an agent opens a chat with it**, and Home's first step opens the connect dialog directly (`/agents?connect=1`).
- Confirmations (approve, remove an agent, deactivate a person, disable a team) are in-app dialogs that show what will happen, instead of the browser's own prompt.
- A branded "page not found" screen, fine-line illustrations for empty states, and copy fixes (the connect dialog points to Administration for grants; Settings no longer cites an old roadmap phase).
- **A failed message stays in the chat**, dashed and marked **Not sent**, with **Try again** only when the agent certainly never received it. A task page shows **Subscribe** and **Cancel task** only while the task is active, and states and tags read in plain words.

### Added

- **S3 and Azure Blob Storage.** `A2A_ARTIFACT_STORE` keeps artifacts and event archives in a bucket or container instead of a directory, so web and workers no longer need a shared disk. `npm run artifacts:copy` copies existing files and checks every one. Readiness now reports `artifacts` and fails when the store cannot be reached. See [Move to object storage](docs/guides/object-storage.md) ([#96](https://github.com/allsrc/agent-taskbay/issues/96)).
- **Web and worker container images and a Compose project.** One `Dockerfile` builds a web image (Next.js standalone output, about 460 MB) and a worker image (the worker and operator commands compiled to JavaScript with only the packages they load, about 360 MB, with `migrate`, `provision-identity`, `manage-credentials` and `rebuild-projections` commands). Neither carries development tools; both run as an unprivileged user. `deploy/compose/` runs them with PostgreSQL 18, a one-shot migration and health checks; `compose.demo.yaml` is a local trial without OIDC. See [Run Agent Taskbay in containers](docs/guides/container-deployment.md).
- **Worker health listener.** With `A2A_WORKER_HEALTH_PORT` (the worker image sets `3030`), the worker answers `GET /health/live`, which fails naming any loop that has stopped starting passes, and `GET /health/ready`.
- **`npm run build:worker`** compiles the worker for the container image.
- **Health routes.** `GET /api/health/live` answers while the process serves HTTP. `GET /api/health/ready` answers `200` only when configuration loads, the database answers within 3 seconds and its schema is the one the release needs, and `503` otherwise, naming the failing check without error text.
- **`A2A_TENANCY`.** One organization per deployment (`single`) is the default and the only mode built; `multi` is reserved and refused at start. Features that a license may unlock later are listed in code and gated by one check, which is not enforced. See [Deployment model](docs/concepts/deployment-model.md).
- **Repository index for agents and search tools.** `llms.txt` and `llms-full.txt` describe the console, the real extension URIs, the approval data part, and the limits in the glossary and threat model.
- **Citation file.** `CITATION.cff` records the current release.
- **Experimental Python agent helper** (`sdk/python`, version 0.1.0). It serves an A2A agent that asks for an approval in the shape the console opens. It is not published on PyPI and it is not the client SDK ([#31](https://github.com/allsrc/agent-taskbay/issues/31)). Install it from a checkout or from git. `examples/python-requests-taskbay` is a small agent built with it.
- **Illustrative sketches** for LangGraph, CrewAI, and Google ADK under `examples/`. They do not contact Taskbay. An ADK adapter remains [#18](https://github.com/allsrc/agent-taskbay/issues/18).

### Fixed

- Parts of an artifact assembled from chunks have unique IDs.
- The Python helper and the plain-Python example were sending the approval as a text part, with field names the console does not read, so no decision opened. They now send a data part (`title`, `summary`, `risk`, `action.kind` of `send_message` or `send_data`) and advertise the extension as an object. A follow-up completes the task only when `metadata.approval` carries a revision whose digest matches the content that arrived. A chat reply leaves the task in `input-required`. Rejecting in the console still sends nothing.
- Docs that named the wrong extension URIs, the wrong Agent Card path, `auth-required` as the approval state, signed decisions, a tamper-evident audit trail, an official Python SDK, and framework integrations that are not in this repository.
- Security policy and guide wording that still described the project as pre-1.0.
- Artifact chunks with the same bytes as earlier ones are no longer lost after a stream reconnects. A finished task that received appended chunks is read once more, and the artifacts the agent returns replace the assembled ones. A task snapshot with an empty artifact no longer erases received content. Requires **schema version 10**: apply the migration before deploying. Taskbay now assumes agents do not resend chunks on a reopened stream; for one that does, turn on **Agent replays chunks on reconnect** ([#93](https://github.com/allsrc/agent-taskbay/issues/93)).

## [1.0.0] - 2026-11-03

**Agent Taskbay 1.0 is the first stable release, bringing the console out of beta.** It gives people one place to start and follow durable A2A tasks, answer agents, review approvals and keep an audit trail, even after closing the browser.

This release includes all changes since 0.2.0: task discovery and tracking, steering and restart, related tasks, richer chat content, agent nicknames, an Administration area and stream-driven live updates.

### Upgrading from 0.2.0

- Back up the database, artifact directory and vault keys, then stop web and workers before upgrading. This release requires **schema version 9**. The local launcher migrates automatically and backs up an existing PGlite directory; PostgreSQL deployments must apply migrations explicitly.
- Databases with all sixteen legacy migrations are adopted into the numbered baseline without replacing their tables. If a database has only some legacy migrations, start it once with `agent-taskbay@0.2.0` before upgrading.
- Upgrade all web and worker instances before fetching an extended Agent Card. Mixed versions can interpret card snapshots differently.
- Rebuild projections with `npm run db:projections:rebuild` to refresh existing status-message metadata and populate related-task links immediately. Stop the web process and add `-- --offline-pglite` when using PGlite.
- See [Upgrading and backups](docs/guides/upgrading-and-backups.md) for the complete procedure.

### Release scope

The console leaves beta with 1.0.0. Structured-form, approval-request and skill-routing extensions, A2UI and the optional AG-UI adapter remain experimental. The console's HTTP routes are internal and are not a stable public API. A stable client SDK and `/api/v1`, user-delegated OAuth, gRPC and packaged container deployment remain future work. There has been no independent security audit; platform and browser coverage remains limited as documented in [Compatibility](docs/reference/compatibility.md).

### Added

- **Agent nicknames.** Give an agent your own name to tell apart registrations whose cards advertise the same name, for example the same agent built with LangGraph and with ADK. Set it in the connect dialog or later on the agent page (administrators). The nickname replaces the card name in the console, inbox, approvals, notifications and audit trail, and the agents list now shows each agent's host and port. Nicknames are unique among enabled agents, ignoring case; clearing one restores the card name. Schema version 9.

- **IDs are labeled and copyable.** Every ID in chat, task pages, approvals and the task browser now says what it is (Task ID, Context ID, Message ID, Artifact ID, Call ID, Taskbay ID, Approval ID, Command ID, Digest), with a copy icon that copies the whole value. Selecting a label explains the ID: its protocol field, whether A2A defines it or only Taskbay keeps it, its full value and who creates it. The task page's **Identifiers** panel is rebuilt around this, shows each message's ID in **History**, lists artifact and referenced-task IDs, wraps very long values and folds those over 100 characters behind **Show all**. Copying works over plain HTTP, and the chat header's context ID moves to its own row on a phone.


- **Browse and track tasks started elsewhere.** **Browse tasks** on an agent page reads live `ListTasks` pages without storing them; **Track** and **Track by task ID** re-read and store one task to answer, steer, cancel or claim. Requires an administrator or whole-agent `operate` grant. Stored tasks carry **Discovered** labels, an origin filter and tracking details; tracking never claims a task or notifies people about its first stored state. The **Task discovery** card defaults to **Browse only**, with **Off** and a deployment-wide `A2A_TASK_DISCOVERY` cap. Schema version 2.
- **Automatic discovery is opt-in.** With `A2A_TASK_DISCOVERY=auto`, an administrator can set an agent to **Automatic**. Workers then store eligible unknown tasks: finished history defaults to 7 days (0–90), with at most 500 new tasks on the first sweep, 200 on later sweeps and 5,000 discovered tasks per agent before pausing. First sight notifies only for input or authorization requests updated within 24 hours; later changes notify normally. Schema version 5.
- **Demo work started elsewhere.** `npx agent-taskbay demo-agent` includes an `automation` card with existing tasks, and the quickstart walks through browsing, tracking and answering one.
- **Extended Agent Cards.** Administrators can **Fetch** and **Refresh** a validated extended card with the stored agent credential; whole-agent readers see extra skills marked **Authenticated**. Extended cards are stored separately and do not change routing, grants or extension negotiation. Schema version 7; upgrade all web and worker instances before the first extended-card fetch.
- **Connection details and tenant selection.** The agent page shows the binding, interface, protocol version, tenant and extension negotiation. New conversations can select a tenant from the card; existing conversations retain their stored tenant.
- **Task filters and context views.** `GET /api/tasks` filters by context, agent, update time and origin, and pages with an opaque `after` cursor. Task pages link to **Other tasks in this context**, with a removable context filter in the list. Schema version 6.
- **Related tasks.** User and agent messages’ `referenceTaskIds` become durable **References** and **Referenced by** links within one organization, agent and tenant, limited to tasks the reader may access. Links survive restarts and projection rebuilds; unknown references are not fetched. Schema version 8.
- **Assisted cancellation.** **Cancel this task and related tasks** in task pages and chat lets a person choose eligible tasks and request cancels sequentially. **Cancel this and related** preselects all eligible tasks; other entry points select only the current task. Each result appears separately, failures do not stop other selections, and completed runs record `task.cancel.related` with browser-reported counts only.
- **Steering outcomes.** Extra input sent to a running task shows **Delivered**, **Agent responded**, **Agent refused: …**, **Waiting for a response** (then **No response yet** after 60 seconds), or **Not sure it arrived**. Detail responses derive `steering` from commands and the ledger; no outcome proves that the agent used the input.
- **Stop and restart with this.** Chat requests cancellation, confirms the old task is finished, then starts a new task in the same context referencing it. Progress shows both results; retries use ordinary idempotent commands and never automatically resend an uncertain outcome.
- **Load agent history.** Chat requests 1–200 retained messages (default 50; 6 requests per minute per task). Newly found messages appear under **History the agent returned** with `origin: "agent-history"`, separate from **What Taskbay received**; repeated loads do not duplicate messages or replace the ledger.
- **Push cleanup.** The worker removes Taskbay’s leftover push configurations from finished tasks when their IDs or callback paths identify them as its own. Other callbacks are left alone, each task is checked at most daily, and removals record `push.cleanup.<count>`.
- **Development fixtures.** `scripts/fixture-scenario-agent.mjs` provides controllable protocol scenarios. `scripts/fixture-content-agent.mjs` streams mislabeled text, common tool-call and result shapes, and long content. These development fixtures are not shipped in the npm package.

### Changed

- **Live updates no longer poll every 5 seconds.** The console refreshes from the live-update stream and on focus, and polls (with jitter) only while the stream is down. Web processes share one freshness read per organization (at most about one per 400 ms), and stream lifetimes are randomized (40 to 55 seconds) so browsers do not reconnect together. `task-views`, `decisions` and `notifications` reads send `ETag` and answer `304` when unchanged; responses stay `no-store`.
- **Console navigation is reorganised by job.** The sidebar groups daily work (**Home**, **Inbox**, **Tasks**, **Chat**), **Agents** (**Agents**, **Find tasks**, **Orchestration**) and **You** (**Notifications**, **Settings**, **Administration** for administrators).
- **Administration is its own area** (`/admin`) with **Overview**, **People**, **Teams**, **Agent access** and **Policies & alerts**, plus a link to the audit trail. It replaces the organization cards that sat under **Settings**, which now holds only your browser-stored request defaults and extensions. **Teams** gains **Disable team**. No API changed.
- **People management in the console.** With OIDC sign-in, **Administration → People** can add a person, change a role, deactivate and reactivate, all audited (`member.*`) and with the same guards as the API: you cannot change or deactivate yourself. In local development mode the page shows the built-in administrator and explains that people need OIDC. `POST /api/admin/security` gains `provisionMember`, `changeRole`, `deactivateMember` and `reactivateMember`; `GET` adds `identity` and `inactiveMemberships`.
- **Dev server serves `127.0.0.1`.** `next dev` now allows the `127.0.0.1` origin, which the launcher and docs print; before, the page loaded there but never became interactive.
- **Browsing an agent's tasks is a page, not a dialog.** **Find tasks** (`/discover`) works across agents and is linked from the sidebar, the **Tasks** list and each agent's **Task discovery** card.

- **Clear errors when the embedded database cannot be opened.** PGlite has no lock of its own, so a second process (for example `npm run db:migrate` while `npm run dev` runs) could open the same folder silently and damage it. Taskbay now takes a `<folder>.lock` file and refuses with "already open in another process"; a stale lock from a dead process is taken over. A damaged folder, which made PGlite end the whole process with `RuntimeError: Aborted()`, now fails the open with an error that says what to do. Background workers print the reason once instead of a bare "will retry" in a loop. Nothing is deleted or moved automatically.


- Definite A2A refusals settle commands as `rejected` with an `errorKind`, while unknown failures after dispatch stay `uncertain`. Chat and task pages explain failures by kind, including whether to check the task or start a new one; remote refusal text is not stored or returned. Schema version 3.
- Sending to or canceling a finished task is refused locally with `409` and `task_terminal`. Continue as a new task in the same context.
- Unsupported extensions marked `required: true` block sends until an administrator explicitly overrides the block on the agent page or through its settings route. Cancels remain available and overrides are audited. Schema version 4.
- Migrations use numbered names and the release declares its required schema version (now 9). The sixteen development migrations are consolidated into a baseline; older databases that applied all sixteen are adopted unchanged. Incomplete legacy databases must first start `agent-taskbay@0.2.0` to finish those migrations.
- Startup reports database creation and upgrades. Before upgrading an existing PGlite directory, it keeps a `<dir>.backup-v<schema version>-<timestamp>` copy (newest three retained); a database newer than the release is refused.
- Sent chat messages use a soft brand surface, and sender labels distinguish **You** from the agent’s name and avatar.
- Long content folds behind **Show all N lines**: messages and results after about 20 lines, compact steps and JSON values after 6. Multi-line JSON strings retain line breaks; trees and tables page at 100 entries, and expanded cards have bounded scrolling.
- Text viewers offer useful alternate formats without changing stored or outgoing content. Mislabeled agent JSON and Markdown use a fitting view; prose is not offered as CSV. HTML stays source until **Preview HTML** opens a sanitized, isolated document, with scripts and remote assets blocked.
- Intermediate messages and structured activity fold into **Progress** and **Activity**. Tool calls, results, code, reasoning and other data show summaries with names, IDs and previews, including common framework shapes and `adk_author`; final replies and results stay visible without duplication.
- Streaming-capable agents default chat’s `returnImmediately` option on; the per-chat **Options** switch can override it. New chats select their conversation on the first committed task snapshot.
- Documentation consolidates the implemented capabilities, discovery limits, failure handling and verification, and records guided authorization and signed incoming push as future work.

### Fixed

- **Release dependency hardening.** Next.js and its ESLint configuration move to 16.4.4, Undici to 8.12.3, and the MikroORM packages together to 7.2.5. Compatible dependency patches include Zod 4.6.7 and gRPC 1.14.7 advisory fixes. The shadcn generator is now a development dependency; its stylesheet is compiled into the shipped console, so the generator and its tooling dependencies are no longer installed by the published package. Motion stays on its existing major version.
- **Windows verification.** Launcher data-directory tests use native absolute paths, and authentication-coverage tests normalize directory separators before checking route exceptions.

- **Link-styled outline buttons had no border.** `buttonVariants()` returned a raw class string, so an outline button built from a link kept both `border-transparent` and the variant's border colour, and the transparent one won. "Back to tasks", **Export CSV**, **Add agent** and similar looked like plain text. They now render as buttons.
- **Audit trail no longer drops you out of Administration.** It opens inside Administration at `/admin/audit` with the tabs still visible; `/audit` sends administrators there. **Find tasks** no longer shows a redundant "Back to tasks" button, and **Disable** on a team looks like a button.


- Tenant selection uses the matching interface URL within connection pins. New tasks store the effective default tenant, and automatic discovery avoids empty-tenant alias copies while preserving legacy records.
- Supported required extensions are declared in A2A request headers, and empty SDK task lists show a normal empty state.
- Restart retries create a fresh command after a definite refusal and recheck the same command for uncertain outcomes. Stored inline attachments are restored through current artifact permissions before cancellation, preserving the original file bytes.
- Markdown in chat links only explicitly authored links and autolinks; bare addresses, emails and paths stay plain text. Links open in a new tab with `noopener noreferrer nofollow`.
- Chat follows new content after layout, preserving bottom padding and keeping the latest reply, quick replies and forms above the composer on desktop and phone. Scrolling up pauses following; sending resumes it.
- Questions that require input or authorization and the agent’s final reply stay visible instead of folding into **Progress**.
- Status-message metadata and the state that carried it survive stored task projections. Run `npm run db:projections:rebuild` to refresh earlier records; they also refresh on their next event.

## [0.2.0] - 2026-10-14

A redesign of the console, with a new Home screen. No HTTP API, database schema or configuration changed, so there is nothing to migrate when upgrading from 0.1.x.

### Added

- **Home.** The console now opens on a Home screen: counts of agents reachable, items that need you, active tasks and unread notifications; the approvals and input requests waiting on you; recent conversations; and the connected agents. Before any agent is connected it shows a three-step get-started panel.
- **Phone navigation.** A bottom tab bar (Home, Chat, Inbox, Tasks and a More sheet for the rest) with a back button on detail screens. The Inbox tab shows the pending-approval count, and More shows a dot when there are unread notifications.
- **Version in the sidebar.** The running package version (for example `v0.2.0`) is shown under the tenant, whether you start from source or with `npx agent-taskbay`.
- **Progress log in chat.** The agent's in-between status updates fold into a Progress log that is open while the task runs and folded when it finishes. The agent's last message, any question it asks you and its artifacts stay in the main conversation, and an artifact shows as a highlighted Result card.
- New screenshots for the README and the console guide, including Home.

### Changed

- **New design system.** The whole console moved to the http2xx design system: new tokens, light and dark themes, Base UI components, and Geist and Space Grotesk type. Status colors are now tone-based pills ("Input required", "Completed") instead of upper-case codes.
- **Every screen rebuilt on shared layouts.** Tasks, Inbox, Approvals and Agents are list-and-detail screens; Chat, Orchestration, Notifications, Audit and Settings are full pages. The layout is responsive: a sidebar on large screens, an icon rail on medium screens, and the tab bar on phones. Filter chips wrap on wide screens, and outline buttons have a clearer border.
- **Add agent dialog.** Redesigned as a three-step flow (Agent Card, Review, Connect) with a review card, and it opens as a bottom sheet on a phone.
- Forms an agent sends in chat use the design system's controls. Text-only actions across the console (for example "View the full trail", "Add an agent") are now real buttons.
- New logo mark, favicon and app icons from the http2xx brand suite.
- Dependencies: the Radix UI packages and `next-themes` are replaced by `@base-ui/react`, `cmdk` and `shadcn`.

### Fixed

- A long unbroken string in an agent message (for example an approval hash) made the chat page scroll sideways on a phone.

## [0.1.1] - 2026-10-07

Documentation and release-process release. No runtime behavior changed.

### Changed

- The README and documentation are rewritten around the questions a reader brings: a quickstart, concepts, task guides, reference pages
  (configuration, CLI, HTTP API, extensions, compatibility and known limitations), operations and troubleshooting, a threat model and an
  honest status page. The earlier planning documents are kept in `docs/archive/`.
- The README now leads with `npx agent-taskbay`, and states plainly what the project does not do.
- Releases are published from GitHub Actions with npm trusted publishing (OIDC) and provenance; no npm token is stored. The GitHub release
  notes are taken from this changelog.

## [0.1.0] - 2026-10-07

First release, published to npm. For what works today and what does not, see [`docs/project/status-and-roadmap.md`](docs/project/status-and-roadmap.md).

### Added

- `npx agent-taskbay`: a local launcher that starts the console with an embedded database, generated vault keys and a development
  administrator, bound to loopback only. `agent-taskbay demo-agent` serves sample A2A agents to connect ([decision record](docs/archive/adr/0025-npm-distribution-and-local-launcher.md)).
- `A2A_AUTO_MIGRATE`: apply pending migrations when the server starts. On by default for `next dev` with PGlite and for the launcher.
- Community files: contributing guide, code of conduct, security policy, issue and pull request templates, Dependabot, and a release
  workflow that publishes to npm with provenance.
- [`docs/archive/deployment/PRODUCTION_TOPOLOGY.md`](docs/archive/deployment/PRODUCTION_TOPOLOGY.md): the intended production topology and artifact-storage options.
- [ADR 0026](docs/archive/adr/0026-taskbay-client-sdk.md) records the parked proposal for a Taskbay client SDK ([#31](https://github.com/allsrc/agent-taskbay/issues/31)).

### Changed

- Production builds use webpack (`next build --webpack`) so the build can be shipped through npm. Development still uses Turbopack.
- In explicit demo mode (development identity on a production build) the outbound origin allowlist is no longer mandatory; a configured
  allowlist is still enforced and every other production profile still requires one (amends [ADR 0014](docs/archive/adr/0014-service-credentials-and-scoped-security.md)).
- `package.json` is publishable: `private` removed, `bin`, `files` and `publishConfig` added, duplicate `keywords` merged.
