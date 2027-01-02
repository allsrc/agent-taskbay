# Durable tasks

> For readers who want to know why a task survives a closed browser, what the console does when something goes wrong, and what "uncertain" means.

A task in Taskbay is a database record that the console keeps current. Browser tabs, SSE connections and agent streams are only ways of finding out that the record changed.

## The path of a command

When you send a message, reply, or cancel a task, the console does this:

1. Checks your session and your permission for that agent (and skill).
2. Validates the input and assigns a command ID and a fixed A2A `messageId`.
3. In one database transaction, saves the command and a row in a transactional outbox. The request body is archived in the artifact store. The database row holds its digest.
4. Returns `202 Accepted` from the command endpoint. Convenience endpoints wait for that command’s outcome. Dispatch can begin as soon as the transaction commits.
5. A worker claims the outbox row under a lease and calls the agent.
6. The agent's response goes through the same ingestion path as every other source (below).

Once the transaction commits, you can close the browser. The worker carries on.

### Command order

A worker delivers several commands at once (`A2A_COMMAND_CONCURRENCY`), so a slow agent does not hold up the rest.

- Sends in the same conversation with an agent (same `contextId`, or the same task when it has none) are delivered one at a time, in the order they were accepted, across all workers. One that is waiting to retry holds its place. One that ends `failed`, `rejected` or `uncertain` releases the next; after `uncertain`, the next message of the same person is [held](human-in-the-loop.md#an-open-approval-holds-the-conversation).
- A send that starts a new conversation, and every cancel, waits for nothing.
- At most `A2A_COMMAND_CONCURRENCY_PER_AGENT` (default 4) sends are in flight to one agent, counted across all workers, so a slow agent cannot occupy every slot. Cancels are not held back by this limit, though they still need a free worker slot.

Taskbay asks agents to return immediately by default. An agent that ignores this holds its slot, and its conversation, until it answers or the request fails. An agent without streaming is then followed by polling, so progress can appear about 15 seconds late.

```mermaid
sequenceDiagram
  participant B as Browser
  participant W as Web API
  participant D as Database
  participant K as Worker
  participant A as Agent
  B->>W: send (Idempotency-Key)
  W->>D: command + outbox row (one transaction)
  W-->>B: 202 command accepted
  K->>D: claim outbox row (lease)
  K->>A: SendMessage (stable messageId)
  A-->>K: Task / Message
  K->>D: ingest events, update projection, queue freshness signal
  D-->>B: browser re-reads on freshness signal
```

### Idempotency

Commands carry an `Idempotency-Key` header (1 to 255 characters), scoped to the organization. Repeating a key with the same content returns the same command, also when the task has finished since. Reusing a key for different content returns `409`. The A2A `messageId` is fixed once and reused on every attempt. No second command may use it in the same conversation ([message IDs](../reference/http-api.md#message-ids)).

A stable `messageId` is a hint to the agent, not a guarantee. Taskbay cannot know whether a particular agent de-duplicates on it.

## Uncertain outcomes

The one dangerous moment is a failure after the request has left the console. The agent may have received it and started work, or not.

| Failure | What the worker does |
| --- | --- |
| Agent discovery, or a step before it such as reading the database or the saved input, fails before anything is sent | Retries with backoff, up to three attempts, then marks the command `failed`. Safe, because nothing was sent. |
| Agent disabled, or the input archive is missing | Marks the command `failed`. |
| While the message waited, an approval in its conversation opened or changed, the answer to its sender's previous message there was lost, or its sender lost access | Does not send it. Marks the command `rejected` with `approval_open`, `approval_unknown` or `sender_not_permitted`, and records it in the audit trail. |
| The agent answers with a definite A2A error (task not found, not cancelable, unsupported operation, unsupported content type, required extension, unsupported version, malformed request) | Marks the command `rejected` with the kind of error. The agent said it did not act, so sending again with a new idempotency key is safe. Nothing is resent automatically. |
| Anything else after the request was dispatched (timeout, connection drop, an error that does not say the agent refused, such as an internal error or an invalid response) | Marks the command `uncertain`. Does not resend. |
| The worker dies mid-dispatch and its lease expires | Marks the command `uncertain`. |
| The worker stands still, as on a paused machine, and its lease expires before the request leaves | Another worker marks the command `uncertain`. The first one does not send it any more when it goes on. |

What an agent sends is always stored. Taskbay replaces characters that a database cannot hold (NUL, half of a surrogate pair) with "�", shortens IDs of more than 512 characters, and puts a line of text in place of a file that is damaged or larger than 16 MB. The same input from a person is refused with `400` before anything is sent, because the answer to it could not be stored beside it.

A command that names a finished task (`COMPLETED`, `FAILED`, `CANCELED` or `REJECTED`) is refused with `409` and `task_terminal` before it is saved, because a finished task cannot be restarted in A2A. The console starts a new task in the same context instead.

The console never resends an uncertain command and never declares one successful by guessing. The command status says "Remote outcome is uncertain. Automatic resend is disabled; check the task before submitting new work." A person decides whether to send again. For an initial send, reconciliation cannot tie an arbitrary remote task to a lost send, so it will not adopt one.

## Tasks that Taskbay did not start

Most tasks begin as a command from the console. An administrator or operator with operate access to the whole agent can also **browse** the agent's tasks (a live `ListTasks` call; nothing is stored) and **track** one.
Tracking reads that task from the agent and stores it as a *discovered* task. From then on it is followed like any other: streamed or polled, answered, steered or canceled, shown in the Inbox
when it needs a person. Tracking does not notify anyone about the state the task is already in, and does not assign it to the person who tracked it.

Turning discovery Off blocks browsing and tracking and prevents automatic storage of unknown tasks. It does not delete stored tasks or stop their streams, push callbacks or reconciliation; existing list cursors can still refresh known tasks.

An administrator can instead let a worker find them: in **automatic** discovery the reconciliation worker lists the agent's tasks, asks only for what changed after the first full read, and stores unknown ones within fixed limits ([Task discovery](../guides/connect-an-agent.md#task-discovery)).

## Taskbay's record and the agent's history

The ledger is Taskbay's record of what it received. An agent keeps its own history for a task, which can hold more (messages from before Taskbay followed the task) or less (agents decide what to keep and may trim it). Taskbay does not treat the agent's history as the record, and never replaces the ledger with it.

On request, a person can ask for it (**Load agent history**): Taskbay makes one `GetTask` call with a `historyLength` (1 to 200, default 50) and ingests the answer through the same path as any read, as a `reconcile` event. If the task changed while the agent was asked, nothing is stored and the person can try again. Entries already in the ledger are matched by message ID, so nothing is duplicated, and loading the same answer again is the same ledger entry. A message that only that answer carries is labelled `origin: "agent-history"` in the projection, and the console shows it apart from what Taskbay received. The label is derived from the ledger (the event is marked as a history load), so a projection rebuild keeps it. A message Taskbay already had keeps its provenance, a later read by Taskbay's own worker does not relabel a message, and a message that later arrives live on a stream, push or command reply counts as received.

The task's current status message is not labelled, because the agent is saying it now. Nothing here is automatic and there is no retention: loaded history stays with the task.

## One ingestion path

Task state can arrive by four routes:

- the response to a command,
- a worker-owned `SubscribeToTask` stream (commands are dispatched with `SendMessage`),
- a push webhook from the agent,
- polling with `GetTask` and `ListTasks`.

All four are validated, normalized and written by the same service. It locks the task row, de-duplicates the event, appends the raw protocol event to a ledger, applies it to the task's [projection](#projections-and-freshness), and queues any freshness or notification intents, in one transaction. Stream reconnects and at-least-once webhooks replay events, so duplicates are normal. De-duplication uses source identity when the source supplies one and a payload fingerprint otherwise.

### Chunked artifacts

A2A artifact chunks carry no sequence number, so Taskbay tells a repeat from a new chunk by where it arrived:

- Each stream connection is counted on its own. A resubscribed stream starts with a task snapshot and sends only new updates, so a chunk on a new connection is kept even when its bytes match an earlier one. For an agent that does replay old chunks, an administrator turns on **Agent replays chunks on reconnect** on its page; chunks are then counted across connections, and a genuinely new chunk identical to an earlier one can be dropped until the final read. Set it before the agent's tasks run: counting starts when it is turned on, so a task already in progress can repeat a chunk once.
- A task that finishes after receiving any appended chunk is read once more with `GetTask`. Each artifact the agent returns with content replaces what was assembled, and later chunks for it are ignored. An artifact the agent leaves out, or returns empty, stays as received. No task snapshot, from any source, erases content with an empty artifact.
- The final read is tried up to six times, with backoff, while the agent is unreachable or does not yet report the finished state. After that Taskbay keeps what it received, which may be incomplete.

Known gaps: identical append chunks pushed without `X-A2A-Delivery-ID` are still collapsed, and a push that overlaps a reconnected stream can drop or repeat a chunk. The final read corrects both only if the agent returns its artifacts. Agents should send a stable delivery ID on pushes and return complete artifacts from `GetTask`.

## Keeping a task current without a browser

| Mechanism | Behavior |
| --- | --- |
| Subscription (stream) | One per active task. Each worker holds up to `A2A_STREAM_CONCURRENCY` streams (default 8). Reconnect uses `SubscribeToTask`, so it observes and never resends. Backoff is exponential, capped at 30 s. Stops at a terminal, input-required or auth-required state, and is re-armed when a new command makes the task active again. Needs the agent to advertise streaming. |
| Push webhook | Opt-in. Needs `A2A_PUSH_CALLBACK_ORIGIN` and `A2A_PUSH_SIGNING_KEY`. Each task gets a registration ID and a derived bearer credential. Callbacks are authenticated, rate-limited per registration, and checked against the expected task. Without these settings, push is simply not used. How to turn it on: [Receive push callbacks from agents](../guides/agent-push-callbacks.md). |
| Reconciliation | `GetTask` for each open known task every 15 s, including tasks waiting for input, plus the one [final read](#chunked-artifacts) of a finished task. `ListTasks` sweeps per agent and tenant, repeating 60 s after a sweep finishes. It updates known tasks; in automatic discovery mode it also stores unknown tasks within the history, sweep and lifetime limits. Browse only and Off do not add unknown tasks automatically. Agents without `ListTasks` fall back to `GetTask`. |

If every stream and webhook fails, reconciliation still converges the state. A reconciliation read that arrives after a concurrent update loses to it, and a terminal task is never reopened by a late response.

Otherwise the agent's own time decides which report is newer. Some agents give none, or whole seconds. Without a time, a question that Taskbay has not stored yet counts at once. An earlier one that arrives once more in a stream or a webhook does not, and neither does one in the answer to a message if a newer question came while that message was on its way. Any other state counts only once until somebody writes, because events can arrive twice or late. Where the time cannot tell, what a `GetTask` shows counts, if nothing was stored since it began. So the stored state is right again after the next read, about 15 seconds later.

## Projections and freshness

Raw events live in an append-only ledger. What the screens read is a projection: a task header with typed, indexed columns (state, owner, due time, timestamps), ordered message rows and assembled artifact rows. Inbox queries use the indexed columns and do not scan event payloads.

One event costs about the same for a task with ten stored events as for one with ten thousand. The projector keeps a small working state beside the projection, loads only the messages and artifacts the event names, and writes only those rows. The ledger is replayed in full when that state is missing or was saved by a different projector release (a task from before an upgrade, or just after a rebuild), when more than 100 stored events are still unapplied, or when a message changes its author. A replay saves a fresh state, so it happens once. Cost still follows the size of what an event touches: each chunk rewrites the artifact it extends.

A message in the thread is known by its ID, and agents and clients can use one ID twice. If a person's message has the ID of a question of the agent, the thread shows the question, whatever the clocks say, so nobody can hide what the agent asks. The person's text is then no longer shown, in the thread or anywhere else. An operator can find it in the archived input of the command that sent it: the file in the artifact store that `task_commands.payload_object_key` names ([data model](../reference/data-model.md)). Its sender still counts for the task. A message that changes its author gets a new place at the end.

An agent that uses one of its own IDs again changes the words of that message, which stays where it is and is still taken for what the agent asks now. If a read shows the question that waits under a new ID, the thread does not show it again, unless a message was sent in between.

The projection is derived by a deterministic reducer, so it can be rebuilt from retained events. Replay and live processing run the same step for each event, and a test compares them after every event. Rebuild prepares the new generation outside the task lock, verifies archived binary digests, then swaps it in only if the task has not changed in the meantime. A failed rebuild keeps the old generation readable. Rebuild never sends anything to an agent. It cannot restore history that retention has deleted. See [Upgrading and backups](../guides/upgrading-and-backups.md) for the command.

To tell browsers something changed, every accepted projection write queues a `task.freshness` outbox row. A worker publishes it. `GET /api/tasks/events` streams three content-free events: `ready` (sent on every connection), `freshness` and `resync` (after about 15 s of quiet). Connections last 40 to 55 s (randomized) and then the browser reconnects. Signals carry no task data. On any signal, on reconnect and on focus, the browser re-queries. It polls (about every 5–7.5 seconds, with jitter) only while the stream is down: when the browser has no `EventSource`, or no frame has arrived for 20 seconds or a reconnect has failed for 5. The stream stays open for 40 to 55 seconds at a time, so an idle tab makes one re-query per signal, about one every 15 seconds, and no timer reads while the stream is healthy. Re-queries send `If-None-Match` from tab memory and get `304` when nothing changed, so an unchanged read costs no response body and no re-render.

## Identity of remote IDs

Agents issue task, context and message IDs, and two agents can issue the same string. The console therefore keys remote tasks by `(agentId, tenant, remoteTaskId)` and uses its own UUIDs for every URL and permission check. Two tenants are told apart for certain only if the agent's card names both. Otherwise the same task in the same conversation keeps its first row, whichever tenant a message, a person who tracks it or automatic discovery names. The same number in another conversation is another task. An agent that has several tenants should name them on its card. Remote IDs are shown for diagnosis only. A direct `Message` reply (no task) is kept as a message and is never turned into a fake task.

Known `referenceTaskIds` on user and agent messages create durable local links within the same organization, agent and tenant. Each linked task requires its own read permission; unknown IDs are not fetched. Context siblings share a context, while related tasks carry explicit message references. Neither implies a parent-child hierarchy, dependency order or automatic cancellation. See [Related work](human-in-the-loop.md#related-work).

## When it fails

| Symptom | Likely cause | What to do |
| --- | --- | --- |
| Command stuck `pending` | No worker running, or the agent is disabled | Check the worker is running. See [Running and workers](../operations/running-and-workers.md) |
| Command `uncertain` | Failure after dispatch, or lease expiry | Open the task, check its state, and send again only if the agent did nothing |
| Task never leaves `working` with no browser open | Agent lacks streaming and push is off | Reconciliation will catch up within about 15 s. Check agent health |
| UI is a few seconds stale | Freshness signal lost | The next `resync` (within 15 s) covers it, or the fallback poll if the stream is down |
| Rebuild refuses | Ledger empty or an archive is missing or corrupt | Restore from backup. It fails closed on purpose |

More in [Troubleshooting](../operations/troubleshooting.md).

## Limits

- The ledger can hold sensitive content. Retention controls are not yet implemented, so ledger and archives grow without bound.
- The audit and inbox queries are computed on request and are bounded by page size. Very large organizations may need further indexing.
- The local profile runs the workers in the web process. Stopping the process stops all background work.

## Further reading

- [Decision records: durable commands, ledger and outbox](../archive/adr/0007-command-dispatch-and-local-worker.md)

## Related

- [Overview](overview.md)
- [Human in the loop](human-in-the-loop.md)
- [Running and workers](../operations/running-and-workers.md)
- [Data model](../reference/data-model.md)
- [Glossary](../reference/glossary.md)
