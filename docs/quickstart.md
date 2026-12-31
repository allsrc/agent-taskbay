# Quickstart

> Who this is for: someone who wants to see Agent Taskbay work on their own machine. At the end you will have run the console, connected a sample A2A agent, sent it a task, approved an action as a reviewer, and seen the result recorded.

Agent Taskbay is stable (package version `1.0.0`). It is published to npm, so there are two ways to run it: `npx agent-taskbay`, which needs no checkout, or from a git checkout, which is also how you develop it. Steps 1 and 2 show both paths. This guide describes the current checkout; features marked **Unreleased** in the [changelog](../CHANGELOG.md#unreleased), require the source path until included in a published release.

## Before you start

- Node.js 22.19.0 or newer (`engines` in `package.json`; `.nvmrc` pins 22.19.0). The source path also needs git.
- Two free local ports: 3002 for the console and 4010 for the sample agent. Both paths use these defaults, and both can be changed.
- No database, account or `.env` file is needed. The default database is an embedded PGlite directory, migrations are applied on start, and both the launcher and `npm run dev` sign you in as a development administrator.

This quickstart is local-only. The development identity grants administrator rights to anyone who can reach the port, so do not expose it. For real sign-in see [Sign in and roles](guides/sign-in-and-roles.md).

## 1. Run the console

### With `npx`

```bash
npx agent-taskbay
```

The launcher starts the console at `http://127.0.0.1:3002` and opens a browser tab when it is attached to a terminal (`--no-open` turns that off). It prints the Next.js start banner, then whether it is creating a new database or upgrading an existing one (an existing PGlite database is backed up first), then a summary. This is the summary from a run with `--data-dir ./scratch-data --no-open -p 3055`:

```text
  Agent Taskbay 1.0.0 is running at http://127.0.0.1:3055
  Data: <your data dir>
  Local mode: you are signed in as a development administrator. Only this machine can connect.
  Try it with sample agents: npx agent-taskbay demo-agent
```

The launcher's data directory defaults to `~/.agent-taskbay` (or `A2A_DATA_DIR`). It writes generated vault keys to `secrets.json` in that directory with mode 0600, and it refuses to bind a non-loopback address unless OIDC is configured. All flags are in the [CLI reference](reference/cli.md).

### From source

```bash
git clone https://github.com/allsrc/agent-taskbay.git
```

```bash
cd agent-taskbay && npm ci
```

```bash
npm run dev
```

The dev script runs `next dev -p 3002`, so the console is at `http://localhost:3002`. The first start applies the database migrations and can take a while because pages compile on demand. The output of `npm run dev` is not reproduced here.

You can also run the launcher from a checkout with `node bin/agent-taskbay.mjs`. It needs a production build: run `npm run build` first. Without it the launcher stops with "There is no production build." The published package ships one.

## 2. Start the sample agents

### With `npx`

In a second terminal:

```bash
npx agent-taskbay demo-agent
```

It prints the card URLs used below (`showcase`, `form`, `approver`, `a2ui`, `automation`) on port 4010, or on the port you pass as an argument. The text it prints says "choose Connect agent", but the button in the Agents list is **Add agent**.

### From source

In a second terminal, from the same checkout:

```bash
node scripts/fixture-form-agent.mjs 4010
```

Expected output:

```text
http://127.0.0.1:4010/form/card.json
http://127.0.0.1:4010/plain/card.json
http://127.0.0.1:4010/invalid/card.json
```

The printed list only shows `form`, `plain` and `invalid`; the other variants are served by the same process. `demo-agent` uses the same fixture code.

### The variants

This is a test fixture, not a real agent. One server serves several variants, each with its own Agent Card at `/<variant>/card.json`:

| Card URL | What the agent does |
| --- | --- |
| `http://127.0.0.1:4010/showcase/card.json` | Picks a behavior from your message: a form (default), an A2UI surface (message contains "surface") or an approval request (message contains "approve"). Used below. |
| `http://127.0.0.1:4010/form/card.json` | Asks for a deployment form. Advertises the structured-form extension. |
| `http://127.0.0.1:4010/approver/card.json` | Asks a person to approve an action. |
| `http://127.0.0.1:4010/a2ui/card.json` | Asks for confirmation with an A2UI surface. |
| `http://127.0.0.1:4010/automation/card.json` | Already has two tasks another system "started" (one waiting for you, one finished), for [the second walk-through](#7-find-a-task-another-system-started). |
| `http://127.0.0.1:4010/plain/card.json` | Sends a form without advertising the extension, so the console shows it as plain data. |
| `http://127.0.0.1:4010/invalid/card.json` | Advertises the extension but sends a form outside the supported subset, so the console falls back to plain data. |

## 3. Connect the agent

1. On **Home**, choose **Connect agent**. (Or open **Agents** and choose **Add agent**.) The dialog is titled "Connect agent".
2. Paste `http://127.0.0.1:4010/showcase/card.json` and choose **Fetch Agent Card**. You see the agent name, version, skill count, whether it streams, and its advertised security (the fixture advertises none).
3. Choose **Continue**, then **Connect agent**. The console opens a new chat with the agent.

On **Agents**, the agent appears in the list with a success-coloured dot ("Reachable" on hover). **Register URL** on the first step saves the URL without fetching the card; an unreachable URL then shows up in the list with a different dot ("Discovery failed" on hover) and an error instead of failing the dialog.

More detail, including protected agents, is in [Connect an agent](guides/connect-an-agent.md).

## 4. Send a task that needs a person

1. In the chat that opened (or **New chat**, then the agent), send this message: `please approve the deploy`.

The showcase agent creates a task, moves it to input-required, and attaches an approval request. The console opens a pending approval titled "Delete the staging cluster" with risk High and quotes your message in its summary.

This exchange was checked against a running server through the HTTP API (`POST /api/agents/<id>/commands`, which returns 202 with a command ID). The chat screens were described from the source, and their exact on-screen layout is not covered by automated tests.

## 5. Review and approve

1. Open **Home**. The default view, "Needs you", lists the approval once (the task waiting on it is not listed separately). The sidebar badge on Home shows how many items need you. You can also approve from the chat, on the **Needs your approval** card under the task. Notifications also appear under **Notifications**.
2. Open the approval. It shows the proposed action, a content digest and revision number, and a note that the agent opened it and cannot decide it.
3. Choose **Approve**. A confirmation shows the exact content that will be sent; choose **Approve and send**. A rationale is optional for approve and required for every other outcome.

Approving sends exactly the displayed content to the agent, once. Against a running server, the approval becomes `approved`, an execution record reaches `succeeded`, and the task moves to `TASK_STATE_COMPLETED`. The approval page's **Result** card then reads "Delivered to the agent; task is now" followed by the state name.

The full set of reviewer actions is in [Approvals and ownership](guides/approvals-and-ownership.md).

## 6. See the durable record

- **Work** lists the task with its status timeline, history and identifiers.
- The approval page lists the decision record and every revision.
- **Admin → Audit trail** (administrators only) lists each step. The approval page links to the trail for its task.

Everything above is stored in the database, not in the browser. With `npx` the state lives in the launcher's data directory (`~/.agent-taskbay` by default). From source it lives in `./.data/pglite` (database) and `./.data/artifacts` (binary content). The state survives a restart: `npm run verify:package` installs the packaged launcher, registers an agent, sends it a command, restarts, and checks that the agent and task are still there.

## 7. Find a task another system started

Real agents are often driven by more than one system. The `automation` sample agent plays that: it already has a task, "Rotate staging credentials", waiting for an answer, as if a pipeline had started it.

1. In **Agents**, choose **Add agent**, paste `http://127.0.0.1:4010/automation/card.json`, then **Fetch Agent Card**, **Continue** and **Connect**.
2. Open **Work**, choose **Find**, and pick the **Automation fixture** agent (or open the agent and choose **Browse tasks**). You see two tasks, with the agent's question in quotes: "Which environment should I rotate?". Nothing has been stored yet.
3. Choose **Track** on "Rotate staging credentials". The row says **Tracked**; choose **Open**.
4. Open the task in chat and reply `staging`. The task completes ("Done. Rotated staging.").

**What you should see:** the task in **Work** with a **Discovered** tag, and, before you answered, under **Needs you** on **Home**. The finished "Nightly report" task never appeared, because you did not track it.
How it works, who may do this and how to switch it off: [Find and steer tasks started elsewhere](guides/find-and-steer-tasks-started-elsewhere.md).

## When it fails

| Symptom | Likely cause | What to do |
| --- | --- | --- |
| `npx`, `npm ci` or the dev server refuses to run | Node older than 22.19.0 | Check `node --version`; use `nvm use` in the checkout. |
| The Agents list shows your agent with the "Discovery failed" dot and "Agent network request failed." | The card URL is unreachable, for example a card on a closed port. | Check the sample agent is running and the URL matches its output. |
| The error says the target is not in the allowlist, or blocked | Production builds only reach exact origins in `A2A_ALLOWED_AGENT_ORIGINS`, and block private addresses unless `A2A_ALLOW_PRIVATE_NETWORKS=true`. The launcher sets the private-network option for you in local mode. | See [Connect an agent](guides/connect-an-agent.md#when-it-fails). |
| `Agent Taskbay is already running for <dir> (pid ...)` | A second launcher on the same data directory. The embedded database allows one owner. | Stop the first process or pass `--data-dir`. |
| "There is no production build." | The launcher was run from a checkout without a build. | Run `npm run build` first, or use `npx agent-taskbay`. |
| `The embedded database in <dir> is already open in another process` when starting a second `npm run dev` or running a script against the same `.data` | PGlite has a single owner process, and Taskbay refuses a second one instead of sharing the folder. | Stop the other process. CLIs that touch the database need `--offline-pglite` while it is stopped. See [Development setup](contributing/development.md#where-the-database-is). |
| **Browse tasks** is missing, or says task discovery is off | Your role cannot browse (viewers and skill-only grants cannot), or `A2A_TASK_DISCOVERY=off` | Local mode signs you in as an administrator, so check that variable. |
| The approval never appears | The message did not contain "approve", so the showcase agent sent a form instead. | Use the exact message above, or open the task and choose **Request approval** to record one yourself. |
| Approve is refused: "You started this work, so someone else must decide it." | `A2A_APPROVAL_SELF_REVIEW=deny` is set, or you use real sign-in. | In local mode one person may approve their own work, so unset the variable. With real sign-in see [If you work alone](guides/approvals-and-ownership.md#if-you-work-alone). |
| A chat message is refused: "This conversation is waiting for an approval." | The approval is still open. | Approve or reject it first. |

## Limits

- The sample agents are a test fixture. They do not do any real work and their cards are unsigned.
- This runs one user as a local administrator. Multi-user sign-in needs OIDC and provisioning ([Sign in and roles](guides/sign-in-and-roles.md)).
- The launcher has been exercised on Linux only; macOS and Windows are not verified ([Status and roadmap](project/status-and-roadmap.md)).
- Experimental features and internal console routes have separate compatibility limits.

## Related

- [Use the console](guides/use-the-console.md): the next step, a map of every screen.
- [Connect an agent](guides/connect-an-agent.md): real agents, credentials and grants.
- [Build an agent for Taskbay](guides/build-an-agent-for-taskbay.md): what the fixture agent does and how to write one.
- [Approvals and ownership](guides/approvals-and-ownership.md): the reviewer workflow.
- [Notifications](guides/notifications.md): the in-app inbox and the signed webhook.
