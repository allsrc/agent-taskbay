# Approval request extension (v1)

> For agent authors: how to ask a human reviewer to approve one exact action, and what you can rely on when they do. The agent proposes; it has no authority to decide.

- **URI:** `https://extensions.allsrc.dev/agent-taskbay/approval-request/v1`
- **Media type of the request part:** `application/vnd.agent-taskbay.approval-request+json`
- **Status:** defined by this project only; not an A2A standard. Follow-up work is open ([#15](https://github.com/allsrc/agent-taskbay/issues/15), [#16](https://github.com/allsrc/agent-taskbay/issues/16), [#17](https://github.com/allsrc/agent-taskbay/issues/17)).

## What you must supply, and what Agent Taskbay does

| The agent supplies | Agent Taskbay supplies |
| --- | --- |
| The URI in its card's `capabilities.extensions` | A pending approval request visible in the inbox, with notifications |
| The request in its `INPUT_REQUIRED` status message | Reviewer authorization, expiry, an exact-revision decision and an audit trail |
| **Honoring the outcome**: acting only on the approved action, and ideally verifying the digest it receives | Sending the approved action to the agent once |

While your request is open, Agent Taskbay sends nothing else to its conversation: ordinary messages are refused, and only an approved message can arrive. Agent Taskbay cannot stop an agent from
acting without approval, though, and nothing forces an agent to ask ([#16](https://github.com/allsrc/agent-taskbay/issues/16) tracks an optional "approval required" policy).

**Use a context ID of its own for each conversation.** An open request holds every task with the same `contextId`. An agent that uses one fixed context ID for all its work is held everywhere by one request. IDs that differ only in capital letters, or in braces, spaces or invisible characters around them, count as one.

**Keep the question the same while you wait, its links included.** An approved text is sent only while you still ask what it was written for. Agent Taskbay compares the text, data, files and links of your question, with their media types and file names, not its message ID, time or metadata. If a part of it is new on every read, such as a freshly signed link or a countdown, no approved text can reach you: another link can point to something else. Sign a link once, for as long as the request may stay open.

**Put the question into the status message.** Agent Taskbay reads it only there. If you ask somewhere else, for example in an artifact, nobody notices when that question changes, and a text that was approved for the old one reaches you as the answer to the new one.

**Say when, and keep the ID of a message.** Set `status.timestamp`, with fractions of a second. Without it, or with whole seconds, an approval that you ask for may open only when Agent Taskbay reads the task again, which takes about 15 seconds. Return a question under the same message ID for as long as you wait, and give the next question a new one: if you ask for the same action again under the same ID, no second approval opens.

**Keep IDs to 512 characters.** Agent Taskbay stores longer task, context, message and artifact IDs in a short form. It then shows the task and holds its conversation, but cannot address the task when it sends.

## Request

In the `INPUT_REQUIRED` status message, include a data part with the approval media type:

```json
{
  "data": {
    "title": "Delete the staging cluster",
    "summary": "Removes all staging nodes and volumes.",
    "risk": "high",
    "expiresInSeconds": 3600,
    "action": { "kind": "send_message", "text": "Approved. Delete the staging cluster." }
  },
  "mediaType": "application/vnd.agent-taskbay.approval-request+json"
}
```

| Field | Required | Rules |
| --- | --- | --- |
| `title` | yes | Non-empty after trimming. Cut to 300 characters. |
| `summary` | no | Cut to 4,000 characters. Default empty. |
| `risk` | no | `low`, `medium` (default) or `high`. |
| `expiresInSeconds` | no | A finite number. Clamped to between 300 (5 minutes) and 604,800 (7 days). Default 86,400 (24 hours). |
| `action` | yes | One of the two shapes below. |

`action` is either:

- `{ "kind": "send_message", "text": "<1-20000 chars>", "data": { ... } }` (`data` optional, an object of at most 64 KB). On approval the `text` is sent as the reply; `data` is passed in the reply's `metadata.decision`.
- `{ "kind": "send_data", "form": { ... }, "values": { ... } }`. `form` is a definition in the [structured-form subset](structured-form.md) (at most 64 KB) and `values` must validate against it. On approval `values` is sent as one `application/json` data part.

A request whose `action` is over its limit is not opened, so nothing holds the conversation. If you quote what a person wrote in `text` or `data`, shorten it first.

The whole part may be at most 128 KB of JSON, counted after the title and summary are cut. Scope (agent, tenant, skill, task) always comes from the task. The part cannot name an assignee, reviewer, policy, status or another task; such fields are not read.

## What happens

1. After the observation is stored, Agent Taskbay looks at the task's **latest agent message that carries the input request** (a status message of an `INPUT_REQUIRED` task). If it contains a valid approval part, a **pending** request is opened. The first valid part in the message wins.
2. The agent must advertise the URI in its stored card. The check reads the latest stored card snapshot. Registering an agent stores its card, and so does every message that finds a new or changed one, before it leaves. If your card changes while a task is running, choose **Refresh Agent Card** on the agent's page, or call `GET /api/agents/{agentId}` ([negotiation rules](README.md#negotiation-rules)).
3. Validation happens before anything is written. A malformed, over-limit or non-advertised request is ignored and the message stays ordinary content; it never fails the observation.
4. The request key is `agent:<local task id>:<message id>:<first 16 hex characters of the action digest>`. A message ID longer than 195 characters is replaced by its SHA-256. A replay of the same message opens nothing new. Neither does the same question in a new message, for example because you make a new message ID on every read, as long as no message was sent to the task since the request opened, and none to its conversation that you answered directly or not at all. A **changed** request (another action, or other words in a new message) creates a new request, and so does the same one in a new message after you were sent one. The older open request on that task is then marked `superseded`: only one approval is live per task. An existing request is never edited by the agent.
5. The request has no requester (`requesterUserId` is `null`) and its audit entries record actor type `agent`. All outcomes are allowed and nobody is assigned. A person who opens a request on the task meanwhile is refused, so your request cannot be replaced by theirs.
6. A reviewer decides it. Only authenticated people with the `operate` permission for that agent (and skill) can: they may **approve**, **edit then approve**, **reject**, **request changes** or **delegate**. People who caused the work can only reject it, unless the installation allows self-review ([who may decide](../../concepts/human-in-the-loop.md#nobody-approves-work-they-caused)). A decision binds to one revision and its digest. See [Approvals and ownership](../../guides/approvals-and-ownership.md).
7. On approval (or edit-then-approve) Agent Taskbay sends the action **once** to the agent, as a message on the same task and context, via the normal command path. Rejecting or requesting changes sends nothing. After that, or when the request ran out, someone who had no part in the work may send you an ordinary message. **It is not an approval**: only a message with `metadata.approval` is.

## What the approved message carries

The message's `metadata.approval` identifies exactly what was approved so a cooperating agent can verify it:

```json
{
  "approval": {
    "requestId": "<uuid>",
    "decisionId": "<uuid>",
    "revision": 1,
    "revisionDigest": "<sha-256 hex of the approved action>"
  }
}
```

The digest is the SHA-256 (hex) of the canonical JSON, with object keys sorted at every level, of `{ kind, text, data }` (`data` is `null` when absent) for `send_message` or `{ kind, form, values }` for `send_data`, so an agent can recompute it from what it receives. A published verification contract and "executed as approved"
evidence are not done ([#17](https://github.com/allsrc/agent-taskbay/issues/17)); until then, whether the agent checks the digest is the agent's choice.

Agent Taskbay records an execution for each approval and shows the task state it later observed. This is correlation, not proof that the agent did exactly what was approved.

`metadata.approval` cannot be forged through Agent Taskbay: it refuses messages from people and API clients whose metadata has a key `approval` or `decision`.

## Limits and failure modes

| Situation | Result |
| --- | --- |
| Extension not advertised in the stored card | The part is shown as ordinary data; no request is opened |
| Invalid title, risk, action, form or values, or part over 128 KB | Same: ignored |
| Task not `INPUT_REQUIRED`, or the part is in an older message | No request |
| Task finished before a decision | The request becomes `superseded`; a decision attempt answers `409` and authorizes nothing |
| Not decided before `expiresAt` | The request becomes `expired`; deciding answers `409` |
| Agent sends a new request | The old one is `superseded`. An approved text that was still queued is not sent (`Not sent: after this was approved, the agent asked for something else. …`) |
| Agent asks another question without a request | The request stays open. If it is approved while the agent waits for the answer to the other question, the text is not sent (`Not sent: the agent now asks something else …`) |
| Reviewer sets a different action | The approved revision is the edited one; its digest differs from what the agent proposed |

- One live approval per task; there is no queue of requests per task.
- Only `send_message` and `send_data` actions exist. Approving cannot run a tool or change the agent's configuration.
- Not every A2A runtime exposes human-approval pauses in the same way. Adapting to an agent framework's own approval mechanism (for example ADK) is future work ([#18](https://github.com/allsrc/agent-taskbay/issues/18)). Approvals are not yet mapped to AG-UI interrupts ([#20](https://github.com/allsrc/agent-taskbay/issues/20)).
- Proposing the extension to the A2A project: [#19](https://github.com/allsrc/agent-taskbay/issues/19).

Try it: the `showcase` and `approver` agents in `npx agent-taskbay demo-agent` send this request. Sending the showcase agent the message `approve` produced a pending request titled "Delete the staging cluster" with risk `high` and no requester when tried against a development server.

## Further reading

- [Decision record: agent-originated approvals](../../archive/adr/0023-agent-originated-approvals.md)

## Related

- [Approvals and ownership](../../guides/approvals-and-ownership.md)
- [HTTP API: approvals](../http-api.md#approvals)
- [Extensions overview](README.md)
- [Human in the loop](../../concepts/human-in-the-loop.md)
