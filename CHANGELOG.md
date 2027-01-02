# Changelog

All notable changes to this project are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
the project follows [semantic versioning](https://semver.org/) from 1.0.0. Experimental features may change in any release.

## [Unreleased]

This release needs **schema version 14**; 1.0.0 has version 9. Apply the migrations as described in [Upgrading and backups](docs/guides/upgrading-and-backups.md).

### Before you upgrade

- **Real sign-in and only one person: set `A2A_APPROVAL_SELF_REVIEW=allow` for the web process and the worker first.** Outside development sign-in, nobody can approve work they caused any more, administrators included. Without the setting, a person who works alone can only reject and cancel. Local mode (`npx agent-taskbay`) works as before.
- **Let the queue run empty before you stop 1.0.0, and look at messages whose outcome is `uncertain`.** What they led to is not known after the upgrade ([how to check](docs/guides/upgrading-and-backups.md#before-you-upgrade-from-100)).
- **Microsoft Entra ID: check `A2A_OIDC_ISSUER`, or nobody can sign in.** It must be `https://login.microsoftonline.com/<tenant ID>/v2.0`, or the same on the US Government or China host. `common`, `organizations`, `consumers` and the older and name-based addresses are refused.
- **Microsoft Entra ID: people are now identified by their Object ID.** Those you added by `sub` keep working, and Taskbay adds their Object ID at their next sign-in. Add new people by Object ID. If one person ends up with two active entries, sign-in is refused until you deactivate one.
- **API clients get answers they did not get before:**
  - `409` with `error.kind` `approval_open`, `approval_unanswered` or `approval_unknown` for a message that could stand in for an approval, also through AG-UI. A message that was already accepted can end as `rejected` with `errorKind` `approval_open`, `approval_unknown` or `sender_not_permitted`. With `approval_unknown`, `error.details.readAgain` says whether trying again in a minute can help.
  - `400` for text that a database cannot hold (a NUL character, half of an emoji), data nested more than 100 levels deep, a `raw` file that is not valid base64, and a `contextId` of more than 512 characters. Before, the message was sent and its answer was lost.
  - `400` for message metadata named `approval` or `decision`, for message IDs that start with `decision-`, and for approval request keys that start with `agent:`.
  - `409` with `error.kind` `message_id_used` for a message ID that another message of the same conversation already has, the agent's own messages included. Leave the ID out, or use a new UUID for each message. An AG-UI run sends such a message under an ID of its own.
  - `500` with one fixed text for every unexpected server error; the server log names the cause. Before, the status varied and the text could quote the database.
  - For approval requests: `400` for a form that is not the one in the agent's newest question, `409` if yours would replace one the agent opened, `422` if you assign or delegate to someone who had a part in the work, and `403` for `separationOfDuties: false`, unless self-review is allowed.
  - `POST /api/admin/security` answers refusals with `400`, `404` or `409` and a `kind`, not always `400`. `PUT /api/escalation-policies` answers `404` for an unknown agent; before, it saved a rule without effect.
  - `/api/auth/login` and `/api/auth/callback` answer `303` to a page that explains the failure, where they answered `401`, `429` or `503` with JSON.
- **Some audit entries have a new name,** in the console, `GET /api/audit` and the CSV export, older entries included. Update scripts that match `team.addTeamMember` (now `team.member_added`), `team.removeTeamMember` (`team.member_removed`), `team.disableTeam` (`team.disabled`), `push.cleanup.<count>` (`push.cleanup`) or `task.discovery.mode_changed.<mode>` (`task.discovery.mode_changed`). The count and the mode are now in the entry's data.
- **The CSV export has four more columns** at the end: `agent`, `agent_id`, `task_title` and `surface`. The first six are unchanged.
- **PostgreSQL must store the database in `UTF8`,** which is the default almost everywhere (`show server_encoding`). Otherwise the migration stops and changes nothing.
- **Alerts on worker loops,** if you run a build from after 1.0.0: `reconciliation-1` and `reconciliation-2` are now one loop, `reconciliation`. `subscriptions` and `delivery` are new.

### Security

- **Nobody approves work they caused.** Whoever opened the request, wrote its current version, started the task or sent messages that led to it can only reject it. Someone else must decide. A message of somebody else in between frees nobody, answered messages from before the upgrade count as well, and whoever wrote a version of a text that was approved cannot approve the request that follows. `A2A_APPROVAL_SELF_REVIEW` (`allow` or `deny`) lifts this for people who work alone; it defaults to `allow` with development sign-in and `deny` otherwise. Each decision records whether the reviewer had a part in the work ([#16](https://github.com/allsrc/agent-taskbay/issues/16)).
- **An open approval holds its conversation.** Chat messages, forms and AG-UI answers are refused until someone decides or rejects the approval, or cancels the task. A message that was still queued is not sent, and the audit trail says so. You can always start a new conversation. An agent that uses one conversation ID for all its work is held everywhere by one approval.
- **An approval that was not given is not a yes.** If the agent's request ran out, was rejected, was sent back or was not delivered for certain, the people who caused the work cannot answer the agent themselves. Someone else can. This does not apply where self-review is allowed.
- **An answer that was lost is not a yes either.** If Taskbay did not get the agent's answer to your message (`uncertain`), the agent may have asked for an approval. You can go on in that conversation once Taskbay read the task again or found a newer one there, or somebody else got an answer there, or in a new conversation at once. Where you should not count on waiting, because your message named no task, Taskbay says what helps instead. This does not apply where self-review is allowed.
- **Nobody writes their own answer into somebody else's approval.** An edited text goes to the whole conversation. While the agent waits there for an approval of other work that you caused, or the answer to your last message there was lost, you can approve a text only as it is, reject it or request changes. If that begins after you edited a text and before it leaves, the text is not sent.
- **An approved text answers only the question it was written for.** If the agent asks for another approval before the text leaves, or its question is no longer the one that the text was written for, the text is not sent, and the reviewer gets a notification that says so. The approval shows what the agent asks now beside a person's proposal, and says when the question also has data, a file or a link. A text that the reviewer changes answers the question that they saw there (`question` in `GET /api/decisions/{id}` and in the decision), and is refused with `409` if the agent asks something else by then.
- **A proposed form is the agent's own.** An API client could propose values under a form that it made up, with names that said the opposite of what was sent. Now `POST /api/decisions` takes only the form in the agent's newest question (`400` otherwise), and a new version keeps it (`422`). If the agent waits for something else than that form later, the values cannot be changed into an answer to it (`409`): reject the proposal and propose again. Where the names in a form say something else than what the agent gets, the approval, its confirmation, its earlier versions and the chat show both: "Production, sent as prod-eu".
- **Hebrew and Arabic texts keep their own direction.** Approvals, forms and messages drew them in the direction of the English page, where a sentence with brackets or numbers could say the opposite.
- **A text that can be misread is shown a second time.** A Hebrew, Arabic or Syriac character, or an invisible control character, can turn the numbers, arrows and signs beside it around on screen, and marks piled on one letter can cover other words. The approval then shows the text once more in the order in which it is sent, with invisible characters and surplus marks named.
- **An approval cannot be imitated or pushed aside.** A client could send a message that carried a forged approval, and a person's own request could replace the one the agent had opened.
- **A message cannot hide what the agent asks.** Senders choose message IDs, and some agents number theirs. If a message has the ID of the agent's next question, the thread shows the question and its approval opens. The text that gave way is no longer shown. An operator can find it in the archived input of the command.
- **Lost access takes effect at once.** A changed role or grant, or a deactivation, now also applies to requests and live streams that are already running. A queued message is not sent if its sender has lost access.
- **The last administrator who can sign in cannot be removed or lose the role,** from the console or with `auth:provision`, also when several changes arrive at once. You also cannot give yourself another role by adding yourself again.
- Updated Next.js to 16.5.0, DOMPurify to 3.5.1 and Vitest to 4.1.12, and refreshed vulnerable transitive dependencies (including `cross-spawn`). `npm audit` reported no known vulnerabilities after the update.

### Changed

#### Approvals and Home

- Anyone who may operate the agent can reject an approval, also one assigned to someone else or one whose policy leaves rejecting out. Whoever opened a request can always withdraw it.
- **Approvals show only what you may do,** and say why someone else must decide. They also show who started the task, or who may have when nobody knows for certain.
- **When nobody is left who may approve, Taskbay says so** and what helps, on the approval, in the chat and on the task. That happens when everyone who may operate the agent had a part in the work. No proposal is offered then, because nobody could approve it. If only the assignment stands in the way, because the assignee can no longer decide, Taskbay names that person and says to ask again (`assignedTo` beside `nobodyLeft` in `GET /api/decisions`).
- **An approval has one address, `/approvals/<id>`,** and opens beside the Home list. The separate Approvals list is gone: on Home, set **Show** to Approvals. Old links lead there.
- **The Home badge counts only what you can decide or answer.** Everything else that waits for a person stays in the list and says why it is not yours, for example that you can only read it (`needsYou`, `blocked` and `readAgain` in `GET /api/inbox`). A request that was sent back for changes counts for everyone who may write the new version, also for whoever caused the work.
- Notices about an approval go only to people who may decide it, or to administrators if nobody is left. A task whose approval is open sends no second notice. Notices carry a **To do** tag until the matter is settled, then **Done**.
- **Approvals can be decided from the chat.** An open approval shows as a **Needs your approval** card under its task, with **Approve…** and **Review or reject**. The agent's raw approval payload is summarized in words and kept behind **Show the request as sent**.
- **One decision is one item.** Under **Needs you**, a task waiting on an open approval is listed once, as that approval (`GET /api/inbox?view=needs-input` without `kind=task`).
- **Navigation has four destinations, one per job: Home, Work, Agents and Admin.** Home is the queue of what needs you (the former Inbox, at `/inbox`; `/` opens it), with recent conversations and agents beside it. Work is the task list (`/tasks`) with **New chat**, **Find** (the former Find tasks) and a link to **How tasks connect** (the former Orchestration, still at `/flows`); chats belong to it. Notifications and Settings sit at the bottom of the sidebar, and on a phone under a **You** tab. Every URL still works.

#### Agents

- **An agent that does not answer no longer blocks the console.** The agent list comes from the last known Agent Cards and is renewed in the background, with 10 seconds for each agent. Agents show when they were last reached, and **Check now** asks again.
- The console says when it cannot use an agent, for example one that only offers gRPC, and offers a chat only with agents you may send to. Settings, **Add agent** and **Remove** are shown to administrators only.
- API: `GET /api/agents` no longer contacts agents before it answers. Entries have `checkedAt`, `reachedAt`, `reachable`, `checking` and `canOperate`. An unreachable agent keeps its `card`, and `error` appears only if it never gave one. `GET /api/agents/{id}` is the live check, and `POST /api/agents` returns the first one as `check`.
- If you may use only some skills of an agent, its chat offers exactly those. Before, the first message was refused (`operableSkills` in `GET /api/agents`).
- **Connecting an agent opens a chat with it**, and Home's first step opens the connect dialog directly (`/agents?connect=1`).

#### Chat and tasks

- **The chat says when you cannot send, and why,** and offers the ways on. What you had typed is kept. People who may only read are told so.
- **Messages show who sent them.** An approved text names the approver and links to the approval.
- The chat and the task page say what became of an approval, for example that the approved answer is on its way, so nobody answers twice unknowingly.
- **A task says at the top what it waits for:** your approval, your input, or someone else.
- A task has one name on every screen: its title, else the first thing a person wrote, else "Task" and the start of its ID. It is never named after the agent.
- Forms, form answers and approval requests are shown in words, with the exact data one click away. The **Wire** panel is closed until you open it.
- **Add file URL** sets the media type from the address and lets you correct it. Before, every URL was sent as `text/html`.
- **A failed message stays in the chat**, dashed and marked **Not sent**, with **Try again** only when the agent certainly never received it. A task page shows **Subscribe** and **Cancel task** only while the task is active, and states and tags read in plain words.

#### Administration and the audit trail

- Administration pages are grouped in a list on the left, or a menu on a phone. The notification webhook has its own page, **Channel**. Changing a person's role, revoking access and removing somebody from a team ask first, and **Grant access** starts without a recipient.
- Two enabled teams cannot have the same name. Existing duplicates stay.
- **The audit trail names the agent, person, team, role and permission** of each entry, whether it came through the console or AG-UI, and what became of each message. Everyone who can read a task can filter its trail by **Messages sent**. Older entries can lack some of this, because entries are never changed. Two actions that left no entry now do: changing how many days of finished tasks discovery includes, and sending a test notification.
- Confirmations (approve, remove an agent, deactivate a person, disable a team) are in-app dialogs that show what will happen, instead of the browser's own prompt.

#### Look and use

- Colors for risk, access and state follow their meaning, and small text is easier to read in the light theme. Dialogs that approve, remove or deactivate start on Cancel.
- When your session ends, the console says so and brings you back to the same screen after you sign in. A screen that fails offers **Try again** instead of going blank.
- Browser tabs carry the name of the open screen. You can go from the list to a decision with the keyboard alone, and lists and menus work better on a phone.
- After a server error, a screen says that it could not be loaded, not "not found" or "all caught up".
- Removed: the push notifications switch in Settings, which did nothing ([#47](https://github.com/allsrc/agent-taskbay/issues/47)).
- A branded "page not found" screen, fine-line illustrations for empty states, and copy fixes (the connect dialog points to Administration for grants; Settings no longer cites an old roadmap phase).

#### Speed and operation

- **An idle installation asks the database far less:** about 12 transactions a second instead of about 50 in our test. Sending is as fast as before.
- A slow or unreachable notification webhook no longer delays in-app notifications.
- Repeating a request with the same `Idempotency-Key` returns the original command even after the task has finished or the agent's card has changed. Before, it could answer `409`.
- Workers deliver up to `A2A_COMMAND_CONCURRENCY` commands (default 8) at once instead of one at a time; sends within one conversation stay in order, and at most `A2A_COMMAND_CONCURRENCY_PER_AGENT` sends (default 4) are in flight to one agent. Requires **schema version 12**. **Return immediately** is now on by default, and saved browser settings are reset to on once ([#100](https://github.com/allsrc/agent-taskbay/issues/100)).
- **Long tasks stay fast.** A new event is applied to saved state instead of replaying everything the task has stored. With 10,000 stored status messages, one more took about 11.7 s in our measurement and now takes about 25 ms. `npm run test:load` measures it. Requires **schema version 11**: apply the migration before deploying. No rebuild is needed ([#96](https://github.com/allsrc/agent-taskbay/issues/96)).

### Added

- **Sign-in:** you return to the page you opened, such as a link to an approval. A failed sign-in says what went wrong, and the server log has the cause, without secrets. **Use another account** makes the provider ask who you are.
- **`A2A_OIDC_CLIENT_AUTH=client_secret_basic`** for providers that expect the client secret in a header, such as Okta by default.
- **`A2A_STREAM_CONCURRENCY`** (1 to 512, default 8): the task streams one worker process keeps open. The metric `taskbay_streams_waiting` counts streams that wait for a slot.
- Disabled teams are listed and can be enabled again, with their people and grants as they were.
- API: `GET /api/decisions?conversationOf=<task ID>` says whether you could send a message now. Decisions have `viewer` (what you may do: `mayDecide`, `mayEdit`, `mayReject`, `barred`, `likely`, `nobodyLeft`), `origin` and `selfReview`, and `GET /api/reviewers` and `GET /api/inbox` have `barred`. `GET /api/reviewers?for=proposal` says who could approve a request that you would open. Messages and `steering` entries have `sender`. Notifications have `resolved`. `GET /api/audit` has `agentId`, `surface` and `agents`.
- **Unused files are deleted.** The database now records what uses each stored file. Workers delete files nothing uses, and delivery records that finished 7 days ago or failed 30 days ago, so webhook delivery counts cover that window. `npm run artifacts:clean` shows what would be deleted, and `A2A_ARTIFACT_CLEANUP=report` turns deletion off. Requires **schema version 13**: apply the migration before deploying. See [Unused files](docs/operations/running-and-workers.md#unused-files) ([#96](https://github.com/allsrc/agent-taskbay/issues/96)).
- **S3 and Azure Blob Storage.** `A2A_ARTIFACT_STORE` keeps artifacts and event archives in a bucket or container instead of a directory, so web and workers no longer need a shared disk. `npm run artifacts:copy` copies existing files and checks every one. Readiness now reports `artifacts` and fails when the store cannot be reached. See [Move to object storage](docs/guides/object-storage.md) ([#96](https://github.com/allsrc/agent-taskbay/issues/96)).
- **Web and worker container images and a Compose project.** One `Dockerfile` builds a web image (Next.js standalone output, about 460 MB) and a worker image (the worker and operator commands compiled to JavaScript with only the packages they load, about 360 MB, with `migrate`, `provision-identity`, `manage-credentials` and `rebuild-projections` commands). Neither carries development tools; both run as an unprivileged user. `deploy/compose/` runs them with PostgreSQL 18, a one-shot migration and health checks; `compose.demo.yaml` is a local trial without OIDC. See [Run Agent Taskbay in containers](docs/guides/container-deployment.md).
- **Helm chart** in `deploy/helm/agent-taskbay`: web and worker deployments, a migration job per install or upgrade, a `wait-for-schema` init container in every pod (new worker image command), probes on the health routes, a web disruption budget, optional ingress and network policies, and pods that run as non-root with a read-only root filesystem and no capabilities. See [Deploy on Kubernetes with Helm](docs/guides/kubernetes-deployment.md).
- **Worker health listener.** With `A2A_WORKER_HEALTH_PORT` (the worker image sets `3030`), the worker answers `GET /health/live`, which fails naming any loop that has stopped starting passes, and `GET /health/ready`.
- **Prometheus metrics.** `GET /api/metrics` on the web process (off until `A2A_METRICS_TOKEN` is set, then bearer-token protected) and `GET /metrics` on the worker's health listener report readiness, loop pass ages, stalls and retries, and work-queue gauges: commands, outbox messages, approval requests and executions by status, and the age of the oldest waiting send. No organization, task or person labels. See [Metrics](docs/operations/running-and-workers.md#metrics).
- **`npm run build:worker`** compiles the worker for the container image.
- **Health routes.** `GET /api/health/live` answers while the process serves HTTP. `GET /api/health/ready` answers `200` only when configuration loads, the database answers within 3 seconds and its schema is the one the release needs, and `503` otherwise, naming the failing check without error text.
- **`A2A_TENANCY`.** One organization per deployment (`single`) is the default and the only mode built; `multi` is reserved and refused at start. Features that a license may unlock later are listed in code and gated by one check, which is not enforced. See [Deployment model](docs/concepts/deployment-model.md).
- **Repository index for agents and search tools.** `llms.txt` and `llms-full.txt` describe the console, the real extension URIs, the approval data part, and the limits in the glossary and threat model.
- **Citation file.** `CITATION.cff` records the 1.0.0 release.
- **Experimental Python agent helper** (`sdk/python`, version 0.1.0). It serves an A2A agent that asks for an approval in the shape the console opens. It is not published on PyPI and it is not the client SDK ([#31](https://github.com/allsrc/agent-taskbay/issues/31)). Install it from a checkout or from git. `examples/python-requests-taskbay` is a small agent built with it.
- **Illustrative sketches** for LangGraph, CrewAI, and Google ADK under `examples/`. They do not contact Taskbay. An ADK adapter remains [#18](https://github.com/allsrc/agent-taskbay/issues/18).

### Fixed

- **The forms in Administration work again.** Adding a person, a team, a team member, a grant or an escalation rule did nothing when you pressed the button.
- Grants of a disabled team or a deactivated person are no longer counted as active.
- An approval request from an agent that nobody had listed or checked, for example one from `A2A_REGISTERED_AGENTS`, opened nothing.
- **An agent's answer was lost, with any approval it asked for,** when it carried a file of more than about 3 MB, text that a database cannot hold or an ID of more than 512 characters, when your first message had an emoji exactly at character 500, or when you wrote without a skill to a task that has one. Everything is stored now. A file that is damaged or larger than 16 MB is replaced by a line that says so.
- An agent's request for an approval was ignored when its title was longer than 300 characters or its summary longer than 4,000, for example because it quoted a long message. They are cut now.
- Tracking a task, or writing to its conversation, under a tenant that its agent does not know stored it a second time, with approvals of its own. An agent that has several tenants should name them on its card.
- Direct answers of an agent that numbers its messages in each conversation were taken for one another. The message ended as `uncertain` although it was answered, its answer was stored in another conversation, or the new chats of two people became one in which the second answer replaced the first.
- In a low window, such as on a laptop, the title and the buttons of a long dialog could be out of reach. Now they stay in the window, and the rest scrolls.
- A long path or address in an approval made its page wider than the window. Now it wraps, also in the heading.
- An approval said that a task was "started outside Taskbay" although someone in Taskbay had written in its conversation.
- After an agent was removed and connected again, its open tasks were no longer polled, and automatic discovery found nothing. If you have such an agent, remove it and connect it once more.
- An agent could be connected twice by spelling its address differently. Agents that exist twice stay until you remove one.
- The message about an agent address that is not allowed names the setting to change, `A2A_ALLOWED_AGENT_ORIGINS`.
- A status of the agent that arrived after a newer one could replace the approval request that was open.
- An agent that makes a new message ID whenever it is read replaced its own request every 15 seconds, so nobody could decide it. The same question is now the same request until the agent was sent a message, and the thread shows it once.
- **Approvals of agents that give no times, or whole seconds, could stay closed.** If such an agent asked for a second approval, or for one after an answer got lost or within the same second, nothing opened, and whoever started the work could answer it. Taskbay now goes by what a read of the task shows.
- An agent that uses its own message IDs again, for example one for every approval, could ask for another action without anybody seeing it. Asking for the same action under the same ID still opens nothing new.
- An earlier question of an agent that gives no times, delivered a second time or loaded with its history, could take the place of the present one until the next read. Loading the history now answers `409` with `task_changed` if the task changed meanwhile.
- A message to a running task could stay **Delivered** for good though the agent had answered it, if the answer arrived by stream first.
- An approval request could be closed when a reviewer who could not see its task tried to decide it. One from an agent with very long message IDs was never opened.
- Trying a decision again after a server error no longer makes a second decision. Text typed for one version of an approval is not carried over to a newer one.
- Quick replies and form answers go to the task that asked, not to the one chosen under **Send to**. **Try again** sends a message to the same task as the first time.
- A task started with a file or a form had a name on its own page but only an ID in lists. Run `npm run db:projections:rebuild` to rename older ones.
- **Stop and restart** no longer cancels a task when Taskbay already knows that the new one would be refused.
- Opening another screen right after starting a chat no longer gets lost.
- **New conversation** and the browser's Back button work after a new chat has become a conversation.
- A worker that had stood still for more than a minute could send a message that another worker had already given up as `uncertain`.
- A command that failed before anything was sent could end as `uncertain`. It is now tried up to three times and then ends as `failed`.
- A failed AG-UI run answers `503` when the fault is Taskbay's, and can be retried with the same `runId`.
- A misconfigured notification webhook no longer keeps the background loops from starting.
- Live updates reconnect by themselves after they were refused once.
- Lists on Home, in Notifications and in the audit trail no longer miss entries when something changes while older pages are open.
- The **Agent replays chunks on reconnect** switch always showed off.
- Sign-in providers whose address ends in a slash work, and two tabs that sign in at the same time no longer break each other.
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
