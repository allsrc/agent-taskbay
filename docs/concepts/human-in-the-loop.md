# Human in the loop

> For readers who want to understand how work reaches a person, how an approval is made safe, and how ownership, escalation, audit and notifications fit together.

Agents stop and ask. Some questions are routine ("which region?"). Some are risky ("send this email to 4,000 customers"). Taskbay treats these differently and records both.

This page explains the model. To do the work in the console (find items in the inbox, decide an approval, claim a task, set up escalation), follow [Approvals and ownership](../guides/approvals-and-ownership.md). For a map of every screen, see [Use the console](../guides/use-the-console.md). "Reviewer" on this page means an operator or admin who decides an approval. It is not a separate role ([Identity and access](identity-and-access.md)).

## Three kinds of "an agent needs a person"

| Situation | What it is | How a person resolves it |
| --- | --- | --- |
| Input required | The agent's task is in `INPUT_REQUIRED` and asks a question. | Reply in the task chat, or fill in a structured form if the agent offers one. Anyone with `operate` access can answer, unless [an approval](#an-open-approval-holds-the-conversation) stands in the way. |
| Auth required | The task is in `AUTH_REQUIRED`. | Authorize outside Taskbay, then reply to resume. There is no dedicated authorization handoff or completion action; credentials never travel in messages. |
| Approval | A reviewer must authorize a specific proposed action. | A decision on an exact revision of that action, recorded with the reason if one was given. |

Input and auth requests land in the inbox. An approval is a separate object with a stricter lifecycle. `AUTH_REQUIRED` is never treated as an approval.

## The inbox

The inbox is one authorized list across agents, combining tasks and approval requests, newest first, paged by cursor. It is a read-only query over indexed columns, with no separate table to keep in sync. Grants, views and filters are applied in SQL before paging, so a user sees only agents and skills they can read. An administrator sees the whole organization, and a member with no grants sees nothing.

Under **Needs you**, a task that is waiting on an open approval is listed once, as that approval; with **Show: Tasks** the task itself is listed. The console shows six views: **Needs you** (the default), **Mine**, **Overdue**, **Active**, **Done** and **All**. In `GET /api/inbox` they are `needs-input`, `assigned`, `overdue`, `active`, `done` and `all`. The console offers two filters, **Show** (Everything, Tasks, Approvals) and **Risk** (Any, High, Medium, Low), and loads 30 rows at a time. The API also filters by `agentId`, `skillId`, `status` and `updatedAfter`, and returns at most 100 rows per page. Saved views, free-text search, arbitrary-assignee filters and bulk actions do not exist yet ([#5](https://github.com/allsrc/agent-taskbay/issues/5)).

### Tasks started elsewhere

A task that another system started reaches the inbox the same way as any other once it is stored: a person **tracks** it from the agent's task list, or an administrator turns on automatic discovery for the agent.
Until then it is not in Taskbay and appears nowhere, so browsing an agent's tasks never fills the inbox. Once stored, a task that waits on a person is under **Needs you** for people with access to the
whole agent, and ownership, due times, escalation and notes work on it unchanged.

## Steering a running task

A person can also send more input to a task that is already working. Agent Taskbay delivers the message and shows whether the agent accepted it, answered afterwards or refused it. It does not claim the agent used the input: A2A defines no live steering, so the agent decides. To change direction for certain, cancel the task and start a new one in the same context that references the old one (`referenceTaskIds`). The console offers this as **Stop and restart with this**, two ordinary commands shown as two steps; it cannot promise that the agent stops or keeps partial work. See [Sending more input to a running task](../guides/use-the-console.md#sending-more-input-to-a-running-task).

## Related work

An agent can describe work that builds on another task by putting its ID in a message's `referenceTaskIds`. A person can also send references, including when restarting a task with a new instruction. The task page shows the known links in both directions under **Related tasks**, so someone following delegated work can move between it and the work that referenced it.

A2A defines no parent-child hierarchy here. Taskbay resolves references only for tasks it already knows in the same organization, agent and tenant; it does not discover tasks or follow cross-agent URLs from a reference. Each linked task needs its own read permission. Canceling one does not cancel another. **Cancel this task and related tasks** lets a person choose several tasks they may operate and request each cancel separately. Only the current task starts selected, unless opened with **Cancel this and related**. Each task shows its own result, and the agent may refuse a cancel without stopping the remaining requests. See [Related tasks](../guides/use-the-console.md#related-tasks).

## Approvals

An approval is a `DecisionRequest` scoped to one A2A task. The agent, tenant and skill come from the task's own row, never from the proposed content. The design goal: the record alone can show who approved exactly what, and what happened next.

```mermaid
flowchart LR
  Open[Request opened] --> R1[Revision 1 + SHA-256 digest]
  R1 --> Rev{Reviewer sees revision N}
  Rev -- approve --> Tx[One transaction: Decision + Execution + command + outbox]
  Rev -- edit --> R2[New revision N+1, approved]
  R2 --> Tx
  Rev -- reject --> Closed[Rejected]
  Rev -- request changes --> Wait[Awaiting new revision]
  Rev -- delegate --> Reassigned[Reassigned, still open]
  Tx --> Agent[Agent receives exactly the approved content]
```

Rules that make this safe:

- **The action is typed and immutable.** A request carries a proposed action: `send_message` (a text reply, optionally with data) or `send_data` (values for a pinned form). Its digest is the SHA-256 of the canonical action. A new proposal or a reviewer's edit makes a new revision. Old revisions never change.
- **The reviewer states the revision they read** (`expectedRevision`). If a newer one exists, the decision fails with `409`, so approval cannot apply to content the reviewer did not see.
- **Outcomes** are `approve`, `reject`, `edit` (a new revision, approved in the same step), `request_changes` (sends it back to the proposer), and `delegate` (reassigns without closing). `edit`, `request_changes` and `delegate` need a rationale, because they leave somebody else with work. `approve` and `reject` can have one: saying no should never be hard, and it authorizes nothing. A rationale has up to 4000 characters.
- **Nobody brings their own form.** The form gives the values their names, and a reviewer reads those. So a person can only propose values for the form in the agent's newest question, and a new version keeps the form of the version before. If the agent waits for something else than that form later, the values are no answer to it, whatever is changed in them. Then no edit and no new version is taken (`409`): reject the proposal and propose again.
- **Edits are bounded.** An edit cannot change the kind of action, and for a form action it can change the values but not the form. An edit that changes nothing is refused. Not everyone who may decide may also [edit](#nobody-approves-work-they-caused).
- **Authority is the console's, not the card's.** Deciding needs the `operator` or `admin` role, an `operate` grant for the agent and skill, and, if the request is assigned, being the assignee (admins excepted). Nobody approves work they caused ([below](#nobody-approves-work-they-caused)). A reviewer without read access gets a 404.
- **Approval and execution happen together.** The decision, the execution record and an ordinary command with its outbox row commit in one transaction. The command key is `decision:<decisionId>`, so a replay cannot dispatch twice. The command goes through the same grant and skill checks as any operator send. Uncertain-outcome handling is inherited, so nothing resends it automatically.
- **Approved messages carry identity.** Each approved message has `metadata.approval` with the request ID, decision ID, revision and revision digest. A cooperating agent can verify it and echo it back. The console proves what was approved and sent. It cannot prove what the agent then executed.
- **Structured approvals send structure.** A `send_data` action goes to the agent as one `application/json` data part with the approved values, not flattened into text.
- **Records cannot be rewritten.** Database triggers reject updates and deletes on decisions and revisions, and on the identity and proposal of a request. Only the observed-outcome fields of an execution can change.

### An open approval holds the conversation

While an approval is pending and has not expired, Taskbay refuses messages to its conversation from everyone, administrators included: `409` with `error.kind` `approval_open`. It makes no difference whether a message names the waiting task, another task in the same conversation, only the conversation, or the task as a reference, because an agent with one session per conversation could take any of them as the answer. Conversation IDs are compared without regard to capital letters, and without the braces, spaces and invisible characters around them that programming languages trim, because an agent may do the same. Forms, quick replies and AG-UI answers are messages too.

The ways on are to decide the request, reject it, cancel the task, or start a new conversation. Canceling is never held. Anyone who may operate the agent can reject a request, whoever it is assigned to and whatever outcomes it allows: a rejection sends nothing and authorizes nothing, and it means that no request can lock a conversation.

The check runs when a message is accepted, again before a worker starts sending it, and once more right before the request leaves. A message that was accepted earlier is held if an approval in its conversation is open or changed in any way since, even if it was already decided. It ends `rejected` with the same kind, is recorded in the audit trail, and is never sent again. An approved text looks only at its own task, so two waiting tasks in one conversation do not block each other. The exception is a text that the reviewer changed: it is held where [a message of theirs](#nobody-approves-work-they-caused) would be. The reviewer of a text that is held is told, and the approval's page says what to do next.

**An approved text answers only the question it was written for.** It is held when the agent asked for another approval after it was approved, even if that newer request is closed by now. It is also held when the agent waits for the answer to another question than the one that the text was written for:

- a request of the agent: what it asked when the request opened;
- a person's proposal: what it asked when the approved version was written. If it asked nothing then and asks something before the text leaves, the text is held too;
- a text that the reviewer edited: what the approval's page showed them. Beside a person's proposal the page shows the text of the agent's question and the title of its form. If the question has more, such as data, a file or a link, the page says so and leads to the task, because the edit answers the whole question. The edit says which question that was (`question` in the API). If the agent asks something else by then, also if only the data, a file or a link changed, the decision is refused (`409`) and nothing is stored. An edit that does not say it counts like the version that it changes.

A card in a chat follows the same rule. Beside a person's proposal it shows what the agent asks now, and it has no buttons while that is another question than the one that the text was written for, or while the question holds more than words: a form, data, a file or a link. A press is checked against the question once more.

So nobody can send a "Yes, delete it" as the answer to a question that neither its author nor the reviewer who changed it saw. The same words in a new message are the same question. An approval request that the agent repeats word for word is still the same request, unless a message was sent to the task in between, or to its conversation and was answered directly or not at all. If the agent is not waiting for an answer when the text leaves, the text is sent. Taskbay reads the question from the message of the task's status. A question that the agent asks somewhere else, for example in an artifact, can change without being noticed.

**An approval that was not given is not permission.** When the agent's request expired, was rejected, sent back for changes or replaced, or its delivery failed, the people who caused the work still cannot answer the agent themselves (`409`, `approval_unanswered`). Someone else can, and the trail shows who did. The people who caused the work can propose a reply as an approval request (after "sent back", as a revised proposal on that request), cancel the task, or start a new conversation. An approved text that is still queued or on its way counts as not given, because its delivery may still fail. So does one whose outcome is `uncertain`: it may never have arrived. The question counts as answered once a message that was sent to the task after the request opened was delivered.

**Sometimes nobody is left.** If everyone who may operate the agent had a part in the work, nobody can approve the request, answer the agent or approve a proposal. The approval, the conversation and the task's page then say so, and no proposal is offered (`nobodyLeft` in the API). Reject the request or cancel the task and start a new conversation, or have an administrator give somebody else access to the agent.

A request can also be stuck because it is assigned to somebody who may not decide it any more, for example after they lost access. If somebody else could approve it without that, the same places name the person it is assigned to (`assignedTo` in the API). Then withdraw or reject the request, and open it again. Whoever asks again cannot approve it, so leave that to somebody who had a part in the work.

**An answer that was lost is not a yes either.** When the outcome of a message is `uncertain`, the agent may have answered with a request that Taskbay never saw. The person who sent it cannot go on in that conversation until Taskbay knows more (`409`, `approval_unknown`):

- The message named a task: that task was read again, which takes about 15 seconds while the agent answers, or it is finished. A read counts only if it began after the answer was lost. Taskbay does not store every read, for example if the task changed meanwhile. Such a read counts as well, unless it contradicts what is stored.
- The message named only the conversation: a newer task was stored there, a task there shows the message, or somebody else wrote there later and got an answer. A task is not newer if the agent says that it last changed before the message was sent, or if the agent gives no time and the sender tracked it. A task that was finished before the message was sent does not count, whatever it shows.

In the first case it is enough to wait. In the second Taskbay does not look for the answer, so do not count on waiting: it helps only if automatic discovery finds the task, or if the agent shows the message in a task that Taskbay follows. Start a new conversation, or ask someone else who can work with the agent to write there. The refusal, the conversation, the task's page and the inbox say which case it is (`readAgain` in the API). Only the sender is held, and a new conversation is always possible.

This does not apply where people may review their own work.

"Request changes" does not hold the conversation: nobody can decide the request until someone writes a new version, so people who had no part in the work may reply meanwhile.

### Nobody approves work they caused

Approve, edit, request changes and delegate are refused (`403`) for:

- the person who opened the request;
- the person who wrote the version under review;
- the person who started the task;
- everyone whose message reached the agent since the last approval of the task that was delivered, and everyone who wrote a version of the request that was approved then, except the person who decided it.

This holds for administrators too. They can all still **reject** it, and the person who opened a request can always withdraw it that way. A rejection clears nobody, and neither does an approval whose delivery is `uncertain`. A reviewer who used **Edit** is not barred from the next request: the edit was itself a decision.

**Edit** takes more than the right to decide, because nobody else reads the new text, and it goes to the whole conversation as a chat message does. Nobody may edit (`403`) while the agent waits in that conversation for an approval of other work that they caused, whether the approval is still open or was not given, or while the answer to their own last message there is lost. They can approve the text as it is, reject it, or ask for changes. If one of these begins after the edit and before the text leaves, the text is not sent.

A message belongs to what answered it:

| The message | It counts for |
| --- | --- |
| named a task, or was answered by one | that task alone, or both if another task answered than the one it named |
| named only the conversation and got a direct answer, or none yet, or the answer was lost | every task of the conversation, those that appear later included |
| was refused by the agent | what it would have counted for otherwise, because the agent may have kept it. It is never the start of a task |
| was held back by Taskbay, or never left | nothing |

So a colleague's "How is it going?" frees nobody. If the agent answers it with a task, the colleague started that task, and everyone who got a direct answer in the conversation before is barred too, until an approval of the task was delivered. In a conversation that many people share this can be everyone. Then [nobody is left who may approve](#an-open-approval-holds-the-conversation), and only a new conversation or somebody new helps. The other side: whoever wrote to another task of the conversation, or was answered by one, may approve here.

**Who started the task** is the person for whom the best of these is known:

1. The task answered their message.
2. The history of the task shows their message, and no answer to it is known. This does not count if the message named another conversation that something in Taskbay belongs to.
3. The history shows it, and the agent answered it directly.
4. None of the above is known for anybody, and their message may have started the task: the history shows it although it belongs to another task, or it was lost or is on its way and was sent at most 24 hours before the task was found. Such a message counts if it named this conversation or none, or one that nothing in Taskbay belongs to, because the agent may have given the conversation an ID of its own.

Everybody else who counts is a sender. With 3 and 4 the start is only likely, so the approval says that somebody "may have started" the task (`likely` in the API). While only 4 is left, everyone who wrote in the conversation counts, whatever answered them. If nothing points to anybody, the task was started elsewhere: any eligible reviewer may decide, and the approval says that its starter is not known.

**People who work alone** set `A2A_APPROVAL_SELF_REVIEW=allow`. It is the default with development sign-in, as with `npx agent-taskbay`, and `deny` otherwise. An installation with real sign-in and one person must set it, or that person can only reject and cancel. It also lifts the rules about an approval that was not given and an answer that was lost, but an open approval holds the conversation in either case. Every decision records whether the reviewer had a part in the work (`selfReview`), in both modes. There is no switch in the console, because the person it restrains could turn it off.

### Expiry and replacement

A request has an expiry of at most 30 days. A worker sweep (every 15 s by default, `A2A_DECISION_SWEEP_MS`, minimum 100 ms) expires overdue requests and supersedes those whose task has finished, so a request closes even if nobody opens it. Opening a new request for a task supersedes the older open one: at most one live approval per task. A person cannot replace a request the agent opened that way (`409`): it has to be decided, or run out, first. After approval, the delivery is watched for seven days. Expired, superseded, rejected or approved requests cannot authorize anything.

### Agent-originated approvals

An operator can open a request on an agent's behalf. An agent that advertises the approval-request extension can also open one itself, by putting a data part with media type `application/vnd.agent-taskbay.approval-request+json` in its `INPUT_REQUIRED` message. The console applies the same validation a person's proposal gets before it writes anything. It then opens a pending request that has no requester and a first revision authored by `agent`.

The agent has no authority here. It cannot name an assignee, reviewer, policy or other task. It cannot decide its own request. At worst it creates a request a person reads and may reject. The agent may propose a lifetime, which the console clamps to between 5 minutes and 7 days (default 24 hours). One live request per task and the existing rate limits bound a flood. Format and examples: [approval-request extension](../reference/extensions/approval-request.md).

### What approvals do not do

- There is no "approval required" policy that forces risky actions through review: the agent or a person has to ask ([#16](https://github.com/allsrc/agent-taskbay/issues/16)).
- A message that left moments before Taskbay learned of the approval cannot be called back.
- An agent that uses one conversation ID for all its work is held everywhere by one approval.
- The agent-side contract for echoing the digest and proving "executed as approved" is open ([#17](https://github.com/allsrc/agent-taskbay/issues/17)).
- Only two action kinds exist. A new kind needs new code.

## Ownership, due times and escalation

Ownership is local to the console and is never sent to the agent. Each task can have one assignment: an assignee, a claim time, a due time and an escalation level.

- Anyone with `operate` access can claim or assign unowned work.
- Only the owner or an administrator can release, reassign or change the due time of owned work.
- The assignee must be an enabled operator or administrator who can operate that agent and skill.
- Finished tasks cannot be claimed, assigned or given a due time. Their history stays.
- A due time must be in the future and within a year.
- Repeating a change that is already true writes nothing.

Every change appends an immutable event (assigned, claimed, released, due set, due cleared, escalated), with an audit fact and a freshness signal in the same transaction.

**Escalation policy.** An administrator names a reviewer who receives overdue work, for the whole organization or for one agent (the agent rule wins). A worker sweep hands each overdue owned task to that reviewer once per due time, raises its escalation level and records a system event. If the target can no longer operate the agent, the owner keeps the task and the event says so. Setting a new due time re-arms it. With no enabled policy, nothing is reassigned, and the task is only shown as overdue. Escalation is one hop, and teams cannot be targets.

**Internal notes.** Notes (up to 4000 characters) are append-only and never sent to an agent. Viewers can read them but not write.

Approval requests keep their own assignee and `delegate` outcome. They are not merged with task ownership.

## Audit trail

The audit view is a read-only, newest-first timeline built from the sources of truth: approval requests, revisions and decisions with exact content, digest, rationale, reviewer and delivery result, ownership events, note existence, and facts such as login, provisioning, agent registration, credential changes and sent messages. A database test cross-checks that nothing is missing or invented.

- The organization-wide trail is for administrators. A member who can read a task can read that task's trail, minus identity, access and credential facts.
- A completed assisted cancel run records `task.cancel.related` with browser-reported counts (`requested`, `canceled`, `refused`, `failed`). Each cancel also keeps its ordinary command audit fact; the summary does not prove execution. Retrying the summary uses the same run ID and writes it once. Closing the browser before the summary is saved can leave only the individual command facts.
- Note text is never included, only that a note was added, by whom and when.
- Pages are at most 200 rows. Administrators can export one page as CSV (cells starting with a formula character are neutralized). Reading the audit trail is not itself audited.
- Audit facts are append-only by database trigger. This is immutability, not cryptographic tamper evidence. There is no hash chain or external anchor.
- Audit records are separate from raw A2A events and chat history.

## Notifications

People are told through a durable in-app inbox, and optionally through one signed outgoing webhook.

Two different things are called "webhook" in Taskbay. The outgoing notification webhook is Taskbay telling your systems that a person needs to act ([Notifications](../guides/notifications.md)). Incoming A2A push callbacks are agents telling Taskbay that a task changed ([Receive push callbacks from agents](../guides/agent-push-callbacks.md)). This section is about the outgoing one.

- Events are raised in the transaction that causes them: approval opened, revised, assigned, decided, expiring (within 15 minutes of expiry), expired, superseded, or its text not sent; task assigned, escalated, needing input or auth, finished, failed.
- A fan-out worker decides who is told from current state and writes one notification and one recipient row per person, using the event's ID so reprocessing writes nothing. It stops retrying an event after 5 attempts.
- Recipients are the assignee, or else eligible reviewers (up to 25 for unowned input-required work), excluding the person who caused the event. People who may not decide an approval because they had a part in the work are left out; if that leaves nobody, administrators hear that no one else can review it. A task that needs input notifies nobody while an approval on it is waiting for a decision, because the approval has its own notice. Every recipient must hold at least a read grant on the agent. Revoking access hides what a notification said.
- Wording is limited to titles the console already shows to anyone who can open the task. Proposal text, rationales and note bodies are never included.
- Read state is per person and only the person can change it.
- The webhook posts JSON with `X-Agent-Taskbay-Delivery`, `-Timestamp` and `-Signature` headers (`v1=` plus an HMAC-SHA256 of `timestamp.body`). Delivery is at least once, so receivers should de-duplicate on the delivery ID. It retries with exponential backoff up to 8 attempts and then shows `failed`. Failures never affect the in-app inbox. The operator sets it up with `A2A_NOTIFY_WEBHOOK_URL` and `A2A_NOTIFY_WEBHOOK_SECRET`, or allows administrators to do it in the browser, and its origin must be allowed. It is one destination per organization. Setup: [Notifications](../guides/notifications.md).

Not yet: per-person subscriptions and preferences, email, per-user channels, and notices for ready artifacts.

## When it fails

The full table of messages is in [Approvals and ownership](../guides/approvals-and-ownership.md#when-it-fails). The most common ones:

| Message or symptom | Cause | Fix |
| --- | --- | --- |
| "A newer revision exists; review it before deciding." | The proposal changed after you opened it (`409`). | Reload and review the new revision. |
| "This conversation is waiting for an approval." (`409`) | An approval in the conversation is open. | Decide or reject it, cancel the task, or start a new conversation. |
| "You started this work, so someone else must decide it." and similar (`403`) | You had a part in the work under review. | Ask another operator or admin to decide it. You can reject it. |
| A task or approval you expect returns `404`, or the inbox is empty | You have no read grant for that agent or skill. | Ask an administrator for a grant ([Give people access to agents and skills](../guides/teams-and-grants.md)). |

Webhook delivery failures are covered in [Notifications](../guides/notifications.md#when-it-fails).

## Limits

- Notification and audit retention is not limited yet.
- No saved views or text search in the inbox ([#5](https://github.com/allsrc/agent-taskbay/issues/5)).
- Agents cannot decide anything. The console records approvals, and the agent must honor them.
- No policy forces risky actions through review ([#16](https://github.com/allsrc/agent-taskbay/issues/16)).
- One outgoing notification webhook per deployment.

## Further reading

- [Decision record: typed approvals executed on an exact revision](../archive/adr/0015-decision-aggregates.md)

## Related

- [Approvals and ownership guide](../guides/approvals-and-ownership.md): the how-to for the inbox, approvals and ownership
- [Use the console](../guides/use-the-console.md)
- [Notifications guide](../guides/notifications.md)
- [Identity and access](identity-and-access.md)
- [approval-request extension](../reference/extensions/approval-request.md)
