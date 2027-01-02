# Running and workers

> For operators who need to know what Agent Taskbay's processes do, how to run the worker separately, and how to tell whether it is healthy.

Taskbay has a web server and a set of background loops (the "worker"). The browser never drives agent work: a send is saved first, then the worker delivers it, watches the task and records what
comes back. That is why you can close the browser and the task keeps being tracked. The mechanism is explained in [Durable tasks](../concepts/durable-tasks.md); this page is the operator's view.

## Before you start

- A source checkout with `npm ci` and `npm run build` done. Keep the development dependencies: the worker runs under `tsx`.
- For a separate worker: a PostgreSQL database, `A2A_DATABASE_PROFILE=postgresql` and `A2A_DATABASE_URL` set, and migrations applied with `npm run db:migrate`. Workers never migrate.
- One environment shared by the web server and every worker. The full procedure is in [Production deployment](../guides/production-deployment.md); ready-made variable sets are in [Configuration recipes](../guides/configuration-recipes.md).
- A process supervisor that restarts both processes.

## Two ways to run

| Mode | Setting | How it runs | When to use |
|---|---|---|---|
| Embedded (default) | `A2A_COMMAND_WORKER_MODE=embedded` or unset | The loops start inside the Next.js Node server when it boots. One process. | Local use, demos, PGlite. |
| External | `A2A_COMMAND_WORKER_MODE=external` | The web server starts no loops. You run `npm run worker:tasks` as its own process. | Production with PostgreSQL. |

Details:

- Embedded mode needs a long-running Node server. A serverless or scale-to-zero host will not run the loops reliably.
- External mode requires PostgreSQL. With PGlite the web server fails at start with `External command workers require PostgreSQL.`, and the worker script refuses with `The separate worker requires PostgreSQL; PGlite uses embedded dispatch.`
  PGlite allows one process to own its data directory.
- Any other value for the mode fails at start with `Invalid A2A_COMMAND_WORKER_MODE.`
- The worker needs the same database, artifact directory and server configuration as the web server (see [Production deployment](../guides/production-deployment.md)). It also needs `NODE_ENV=production` in its own
  environment: `next start` sets it for web, but the worker runs under `tsx` and does not.
- `worker:commands` is an alias for `worker:tasks`; both run `scripts/command-worker.ts`.

Stop a worker with SIGTERM or SIGINT. It stops each loop, waits for the current step, closes the database connection and exits. Open task streams are handed back at once for the next worker, and a webhook request that was cut short does not count as a failed attempt. Messages that are on their way to a chat or a mail server may take up to 20 seconds more, so that nobody gets one twice: give the process at least 30 seconds before you kill it.

In embedded mode the loops end with the web server and hand nothing back. The next process takes over work that was under way when its lease runs out (see the table below): a send that was being delivered becomes `uncertain` and is not resent, and a webhook request that was cut short is sent again and counts as an attempt.

## Start the web server and a separate worker

Export the shared environment in the shell or the service definition of both processes. Both also read `.env.production.local`, `.env.local`, `.env.production` and `.env` from the working directory;
values already in the environment win. Set at least:

```bash
export NODE_ENV=production A2A_COMMAND_WORKER_MODE=external A2A_DATABASE_PROFILE=postgresql
```

```bash
export A2A_DATABASE_URL=postgresql://taskbay:PASSWORD@db.internal:5432/taskbay
```

Start the web server (`next start -p 3002`):

```bash
npm start
```

In a second terminal or service, start the worker (`worker:commands` runs the same script):

```bash
npm run worker:tasks
```

Add more workers by starting the same command again, on the same or another host.

A worker that started correctly prints nothing: the script has no startup message, and it writes to the log only when something fails. To confirm it is working, send a message and follow the
command (see [Health signals](#health-signals)). If the worker exits immediately, read the first line of its error output and look it up in [When it fails](#when-it-fails).

## What each loop does

All loops are idempotent and retry after a database error, logging a single line and trying again.

| Loop | Job | Timing |
|---|---|---|
| Command dispatch | Takes a saved send or cancel and delivers it to the agent with the same message ID. Retries agent discovery failures, and any other failure before the request leaves, up to three attempts (1 s, then 2 s apart); after that the command is `failed`. A crash or lease expiry mid-delivery leaves it `uncertain` and it is **never resent automatically**. | Polls every 250 ms. Up to `A2A_COMMAND_CONCURRENCY` (default 8) at once per process; see [Command order](../concepts/durable-tasks.md#command-order). Lease 60 s. |
| Subscriptions | Holds streaming connections to agents for active tasks, renews its lease, reconnects with backoff (1 s doubling to 30 s) and writes events. Stops at input-required, auth-required or a terminal state; a new reply re-arms it. | Looks every 250 to 500 ms. Up to `A2A_STREAM_CONCURRENCY` (default 8) open streams per process. Lease 15 s. |
| Push | Registers webhook callbacks with agents that advertise push, and keeps them in step. When idle it also removes configurations it left behind for finished tasks (see [Leftover configurations](../guides/agent-push-callbacks.md#leftover-configurations)). Does nothing unless `A2A_PUSH_CALLBACK_ORIGIN` is set. | Idle poll 500 ms. Lease 15 s. Cleanup looks about once a minute, one agent per 5 minutes, 50 tasks at most. |
| Reconciliation | Polls each known unfinished task with `GetTask` and lists tasks with `ListTasks` per agent, so missed events heal even without streaming or push. For an agent set to automatic task discovery it also stores tasks the agent has that Taskbay does not (see [Task discovery](../guides/connect-an-agent.md#task-discovery)); a sweep keeps its progress on the cursor, so any worker can continue it. | `GetTask` about every 15 s per task, `ListTasks` about every 60 s per scope. Looks every 250 ms to 2 s. Two concurrent readers per process. Lease 15 s. Failures back off from 1 s to 60 s. |
| Freshness | Publishes a content-free "something changed" signal that wakes open browsers. | Polls every 250 ms. |
| Approvals and escalation | Expires overdue approval requests, marks requests superseded when their task finished, refreshes in-flight approved deliveries, and escalates overdue owned tasks. | Every `A2A_DECISION_SWEEP_MS` (default 15000; values below 100, or not a number, fall back to 15000). |
| Notifications | Turns events into inbox rows. | Looks every 250 to 500 ms. |
| Outside delivery | Sends each notification to the signed webhook, one after another. Separate from the loop above, so a slow receiver does not delay anyone's inbox. Retries up to 8 times with backoff from 5 s to 10 min. Does nothing unless a webhook is configured. | Looks every 250 ms to 2 s. Lease 30 s. |
| Channels | Four loops for Slack, Teams and email, which start only if [`A2A_CHANNELS`](../reference/configuration.md#notifications) names one of them. Each kind has lanes of its own, so one that is slow or broken holds up nothing else. **Messages** sends what waits and changes the cards that are out, `channel-slack` for example: four at once for a chat, two for mail. **Presses** acts on the buttons that people pressed. **Checks** asks each platform whether it works, and turns a channel on again by itself. **Cards** compares cards that are out with what they should show. | Messages, presses and checks look every 250 ms to 1 s, but only for a kind that somebody has set up; the list of channels is read every 10 s. A channel that works is checked every 15 min. Cards once a minute, each open card every 5 min. Lease 60 s, for mail 180 s. |
| Maintenance | Deletes [unused files](#unused-files), and delivery records that were processed more than 7 days ago or failed more than 30 days ago. With channels, also messages to people 90 days after the last thing that happened to them. | At start, then every hour. |

Where a range is given, the wait grows to the longer value while there is nothing to do and is back at the shorter one after the next piece of work. Each loop looks for work once per wait, whatever its number of slots.
With nothing to do, one process ran about 12 database transactions a second in our test on PGlite, with 8 stream slots or 64.

The browser side: `GET /api/tasks/events` is a server-sent-events stream that sends `ready`, then `freshness` when something committed and `resync` about every 15 seconds. It closes itself after 40 to 55 seconds (randomized)
and the browser reconnects. While the stream is down or refused, for example after the session ended, an open page re-reads every 5 to 7.5 seconds and tries the stream again. It carries no task content; the browser re-reads state from the API. With PostgreSQL, each web process polls the freshness token every 500 ms while a stream is open, so a change made by a worker on another host
shows up without a message broker. Open streams in a process share those reads: the database sees at most one token read per organization per 400 ms per web process, however many browsers are connected.

## Unused files

The database records what uses each file in the artifact store: a task's artifact, the original of an event, or the payload of a command. The maintenance loop deletes two kinds of files:

- Files whose last use is gone, on its next hourly pass.
- Files the database never recorded, left when a request failed after its upload. The loop lists the store once a week and deletes the ones older than 24 hours.

After an upgrade it first reads the existing events and commands, and deletes nothing until that is finished. In our test this took about 27 seconds for 300,000 events on a local PostgreSQL. It looks only at the organizations in this database; anything else in the store is left alone.

Any number of workers can do this together. A file that is stored again while it is being deleted is kept.

To see what would be deleted, run `npm run artifacts:clean`. To keep every file, set [`A2A_ARTIFACT_CLEANUP=report`](../reference/configuration.md#database-and-storage).

## Scaling and leases

Any number of workers can share a database. Each unit of work (a command, a subscription, a push registration, a reconciliation cursor) is claimed with a time-limited lease and renewed in the background
about three times per lease. If a worker dies, its leases expire and another worker takes the work over: streams after 15 seconds, command dispatch after 60 seconds. A worker that loses a lease stops
and discards its result rather than writing it. The lease errors are not printed as such; the loop logs its generic `... could not access durable state; will retry.` line. For a command whose
dispatch lease expired, the worker that takes it over marks it `uncertain` with `A previous dispatch lease expired. Remote outcome requires reconciliation.` instead of sending it again.

The number of open streams is limited per process by `A2A_STREAM_CONCURRENCY` (default 8). When `taskbay_streams_waiting` stays above 0, more tasks are active than there are slots: raise the limit or add worker processes. A task without a stream still updates, through
reconciliation, about every 15 seconds. Slots that are free cost nothing; each open stream is one connection to the agent and one lease renewal every 5 seconds. Nothing in this repository measures throughput, so there are no capacity numbers.

## Health signals

Besides these checks, both processes export [Prometheus metrics](#metrics). What you have:

| Check | How | Healthy |
|---|---|---|
| Web process answers | `GET /api/health/live` | `200 {"status":"ok"}` |
| Web ready: configuration, database and schema | `GET /api/health/ready` | `200` with every check `ok`; see the [HTTP API reference](../reference/http-api.md#health-routes) |
| Worker loops still running | `GET http://WORKER:PORT/health/live`, when `A2A_WORKER_HEALTH_PORT` is set (the worker image sets `3030`) | `200 {"status":"ok"}`. `503 {"status":"stalled","stalledLoops":[...]}` names each loop that has not started a pass within 5 minutes (the decision sweep: 4 sweep intervals, if longer; maintenance: 2 hours). Restart the worker. |
| Worker ready: configuration, database and schema | `GET http://WORKER:PORT/health/ready` | Same body and rules as the web's readiness route. |
| Worker alive, without the listener | Your process supervisor | Running. Apart from the health line, a healthy worker is silent. |
| Worker can reach the database | Worker log | No repeating `... could not access durable state; will retry.` lines. |
| A send is being processed | `GET /api/commands/<id>` using the ID returned by the send (`202`) | `status` moves from `pending` to `dispatching` to `succeeded`. `failed`, `uncertain` and `rejected` carry a `lastError` text; `rejected` also carries `errorKind`. |
| Tasks keep updating | Open a working task and watch it; or leave a task open and stop the agent | Updates arrive; if the agent goes quiet, reconciliation polls it. |

When a push cleanup pass deletes configurations the push worker prints one status line, for example `Push cleanup removed 2 leftover configurations.`, and the security audit gets a `push.cleanup` entry with the count.

## Metrics

Both processes serve Prometheus text format (version 0.0.4):

| Process | Endpoint | Access |
| --- | --- | --- |
| Web | `GET /api/metrics` | Off (`404`) until you set `A2A_METRICS_TOKEN`, because it shares the public listener. Then the scraper sends `Authorization: Bearer <token>`; anything else gets `401`. |
| Separate worker | `GET http://WORKER:PORT/metrics` on the health listener (`A2A_WORKER_HEALTH_PORT`) | Open, because that port should not be reachable from outside. With `A2A_METRICS_TOKEN` set it requires the same bearer token. |

A Prometheus scrape job for both, with the token in a file:

```yaml
scrape_configs:
  - job_name: taskbay-web
    metrics_path: /api/metrics
    authorization: { credentials_file: /etc/prometheus/taskbay-metrics-token }
    static_configs: [{ targets: ["taskbay-web:3002"] }]
  - job_name: taskbay-worker
    metrics_path: /metrics
    authorization: { credentials_file: /etc/prometheus/taskbay-metrics-token }
    static_configs: [{ targets: ["taskbay-worker:3030"] }]
```

Each process collects at most once every 5 seconds; scrapes within that window share one result.

| Metric | Type | Meaning |
| --- | --- | --- |
| `taskbay_build_info{version,schema}` | gauge | Always 1; the release and the database schema version it needs |
| `taskbay_process_start_time_seconds`, `taskbay_process_resident_memory_bytes`, `taskbay_nodejs_heap_used_bytes` | gauge | Process start, memory and heap |
| `taskbay_ready`, `taskbay_readiness_check{check}` | gauge | The [readiness checks](../reference/http-api.md#get-apihealthready) as 1 or 0 |
| `taskbay_worker_loop_last_pass_age_seconds{loop}` | gauge | Seconds since each loop running in this process started a pass. The web process runs the loops itself unless `A2A_COMMAND_WORKER_MODE=external`. |
| `taskbay_worker_loop_stalled{loop}` | gauge | 1 when the loop missed its allowed gap; the worker's `/health/live` fails on the same rule |
| `taskbay_worker_retries_total{loop}` | counter | Passes that could not reach durable state, counted even when the log stays quiet about a repeated cause. `loop` is the name in the log lines below. |
| `taskbay_channel_requests_refused_total{kind}` | counter | Requests to the public address of a [channel](../reference/configuration.md#notifications) that were refused: they did not prove that Slack or Teams sent them, or the channel takes no presses now. Nothing is stored about them, so only this number shows a flood. Each process counts its own. |
| `taskbay_channel_up{kind}` | gauge | 1 while messages go out through a kind of channel; 0 while they wait, because it is checked, does not answer or needs a repair. Missing while it is off. These three are there only for the kinds that `A2A_CHANNELS` names. |
| `taskbay_channel_deliveries{kind,status}` | gauge | Messages to people outside Taskbay in the last 90 days, by status. `failed` ones were given up, and administrators see why. |
| `taskbay_channel_oldest_waiting_seconds{kind}` | gauge | How long the oldest due message, or change of a card, has waited; 0 when none waits |
| `taskbay_commands{status}` | gauge | Sends and cancels by status |
| `taskbay_outbox_messages{status}` | gauge | Outbox messages by status |
| `taskbay_decision_requests{status}`, `taskbay_decision_executions{status}` | gauge | Approval requests, and approved actions being carried out, by status |
| `taskbay_oldest_pending_command_age_seconds` | gauge | Age of the oldest send or cancel not yet dispatched; 0 when none waits |
| `taskbay_oldest_pending_outbox_age_seconds` | gauge | How long the oldest due outbox message has waited; 0 when none waits |
| `taskbay_streams_waiting` | gauge | Task streams that are due and that no worker has opened. It may show a few for a moment; it stays above 0 while every stream slot is taken. |
| `taskbay_database_scrape_ok` | gauge | 1 when the database gauges above were read; 0 when the database was not ready or did not answer within 3 seconds, and they are left out |

The database gauges count the whole deployment, carry no organization, agent, task or person labels, and every process reports the same
numbers: aggregate them with `max`, not `sum`. Every known status is reported, zero included, so a series does not vanish when its count
drops to zero. Suggested alerts:

| Alert | Expression |
| --- | --- |
| A loop stopped | `max by (loop) (taskbay_worker_loop_stalled) == 1` |
| Sends are not going out | `max(taskbay_oldest_pending_command_age_seconds) > 300` |
| More active tasks than stream slots | `min_over_time(max(taskbay_streams_waiting)[10m:]) > 0` |
| Messages to people do not go out | `max by (kind) (taskbay_channel_oldest_waiting_seconds) > 900` |
| The database keeps failing | `sum by (loop) (rate(taskbay_worker_retries_total[5m])) > 0` for 10 minutes |
| A process is not ready | `taskbay_ready == 0` for 5 minutes |

Log lines the loops print on a database or lease problem, one per failed pass:

```text
Command dispatcher could not access durable state; will retry.
Subscription worker could not access durable state; will retry.
Push worker could not access durable state; will retry.
Push cleanup could not access durable state; will retry.
Reconciliation worker could not access durable state; will retry.
Freshness dispatcher could not access durable state; will retry.
Decision sweeper could not access durable state; will retry.
Escalation sweeper could not access durable state; will retry.
Notification fan-out could not access durable state; will retry.
Notification delivery could not access durable state; will retry.
Sending by slack could not access durable state; will retry.
Checking channels could not access durable state; will retry.
Presses in chats could not access durable state; will retry.
Looking at cards again could not access durable state; will retry.
Message cleanup could not access durable state; will retry.
```

A line such as `[agent-taskbay] A message to slack failed in Taskbay itself: TypeError at …` is about one message and a fault of Taskbay, not of the platform. It names the kind of the error and the place in the code. Please report it.

The liveness check counts every loop: `commands`, `subscriptions`, `reconciliation`, `freshness`, `decisions`, `notifications` and `maintenance`, plus `push` and `delivery` when they are configured, and `channel-slack` or `channel-email`, `channel-presses`, `channel-checks` and `channel-cards` with these channels. For `commands`, `subscriptions` and `reconciliation` it counts the look for new work, not the work itself: a stream can legitimately stay open for hours. The worker health listener answers only those two paths and `/metrics`, `GET` and `HEAD`, with no error text; it listens on `127.0.0.1` unless `A2A_WORKER_HEALTH_HOST` says otherwise.

A single line is noise. The same line repeating means the process cannot reach PostgreSQL or the schema is wrong; check [Troubleshooting](./troubleshooting.md).

## Configuration that affects workers

| Variable | Effect |
|---|---|
| `A2A_COMMAND_WORKER_MODE` | `embedded` or `external`, above. |
| `A2A_COMMAND_CONCURRENCY`, `A2A_COMMAND_CONCURRENCY_PER_AGENT`, `A2A_STREAM_CONCURRENCY` | How many deliveries and open task streams one process handles at once. With a bad value no loop starts: the separate worker exits, and a web server that runs the loops itself answers every request with an error. Both log a message that names the variable. |
| `A2A_DECISION_SWEEP_MS` | Interval of the approval and escalation sweep. |
| `A2A_AUTH_MODE`, `A2A_APPROVAL_SELF_REVIEW` | The worker decides whom to tell about an approval, and whether a decision made in a chat counts. Web and worker need identical values. Without `A2A_AUTH_MODE` and without `NODE_ENV=production` a worker takes the installation for one with development sign-in, where people may approve their own work. |
| `A2A_CHANNELS`, `A2A_AUTH_ORIGIN` | The kinds of [channel](../reference/configuration.md#notifications) that may be used, and the address that messages link to. Web and worker need identical values. With a wrong entry, or with development sign-in on an address that others can reach, the worker does not start. |
| `A2A_PUSH_CALLBACK_ORIGIN`, `A2A_PUSH_SIGNING_KEY`, `A2A_PUSH_ALLOW_LOOPBACK_HTTP` | Turn on push. Web and worker need identical values. An invalid push key or origin stops the process at start with a named message. |
| `A2A_NOTIFY_WEBHOOK_URL`, `A2A_NOTIFY_WEBHOOK_SECRET`, `A2A_NOTIFY_WEBHOOK_ORGANIZATION` | Signed webhook channel. If misconfigured, the reason is logged and people are notified in the app only. While the URL is set, a webhook that an administrator saved in the browser is not used. |
| `A2A_ALLOWED_AGENT_ORIGINS`, `A2A_ALLOW_PRIVATE_NETWORKS`, `A2A_VAULT_KEYS`, `A2A_VAULT_ACTIVE_KEY` | Needed by the worker because it makes the outbound calls. |

The complete list is in the [configuration reference](../reference/configuration.md).

## When it fails

| Message or symptom | Where | Cause | Fix |
|---|---|---|---|
| `The separate worker requires PostgreSQL; PGlite uses embedded dispatch.` | Worker exits at start | `A2A_DATABASE_PROFILE` is not exactly `postgresql` in the worker's environment. | Set the profile and `A2A_DATABASE_URL`, or use embedded mode with PGlite. |
| `External command workers require PostgreSQL.` | Web server at start | `A2A_COMMAND_WORKER_MODE=external` with PGlite. | Use PostgreSQL, or unset the mode. |
| `Invalid A2A_COMMAND_WORKER_MODE.` | Web server at start | A value other than `embedded` or `external`. | Fix the value. |
| `A2A_PUSH_SIGNING_KEY must contain 64 hexadecimal characters.`, `Invalid A2A_PUSH_CALLBACK_ORIGIN.` or `A2A_PUSH_CALLBACK_ORIGIN requires an HTTPS origin (or explicitly enabled loopback HTTP).` | Worker (or embedded web server) at start | Push is turned on with an invalid key or origin. | Fix the values ([Agent push callbacks](../guides/agent-push-callbacks.md)), or unset `A2A_PUSH_CALLBACK_ORIGIN`. |
| The same `... could not access durable state; will retry.` line repeating | Worker log | The database is unreachable, or the schema is missing or behind. | Check `A2A_DATABASE_URL` from the worker host; run `npm run db:migration:pending`, then `npm run db:migrate`. |
| `A2A_NOTIFY_WEBHOOK_SECRET must be at least 32 characters when A2A_NOTIFY_WEBHOOK_URL is set.` (or another webhook message) | Worker log, once at start | The notification webhook is misconfigured. | Fix the webhook variables ([Notifications](../guides/notifications.md)). In-app notifications keep working meanwhile. |
| Sends stay `pending` | `GET /api/commands/<id>` | External mode and no worker running, or the worker cannot reach the database. | Start `npm run worker:tasks`; check its log. |
| `uncertain` with `A previous dispatch lease expired. Remote outcome requires reconciliation.` | `GET /api/commands/<id>` | The worker delivering the command died or stalled past the 60-second lease. | Check the task on the agent before sending again. Taskbay will not resend it. |
| `uncertain` with `Remote outcome is uncertain. Automatic resend is disabled; check the task before submitting new work.` | `GET /api/commands/<id>` | Delivery failed after the request may have reached the agent. | Same as above. |
| `failed` with `Taskbay could not prepare the command for dispatch after three attempts.` | `GET /api/commands/<id>` | The worker could not read the database or the artifact store. Nothing was sent. | Fix that, then send again with a new key. |
| `failed` with `Agent discovery failed before dispatch after three attempts.` | `GET /api/commands/<id>` | The agent could not be reached before sending. | Check the agent and the network rules in [Agent credentials](../guides/agent-credentials.md#network-policy-for-outbound-calls). |
| `A2A_CHANNELS needs real sign-in unless A2A_AUTH_ORIGIN is an address of this computer only: …` | Worker exits at start; an embedded web server answers every request with `500` | The process does not know how people sign in: `A2A_AUTH_MODE` is missing from its environment, and so is `NODE_ENV=production`. | Set `A2A_AUTH_MODE=oidc` for the web process and every worker. |
| Outbound calls follow development rules (private addresses allowed, no allowlist required) | Worker | `NODE_ENV=production` is missing from the worker's environment. | Export it for the worker. |

More symptoms: [Troubleshooting](./troubleshooting.md).

## Limits

- Workers have no human identity; they act as the system, which is why accepted work continues after a person signs out or loses access.
- No per-loop switches. The external worker always runs every loop.
- No dashboards for leases, queue depth or cursors. A user-facing view of reconciliation cursors is not built.
- Uncertain commands need a human to check the task on the agent. Taskbay will not resend them.

## Further reading

[Decision record: command dispatch and the local worker](../archive/adr/0007-command-dispatch-and-local-worker.md).

## Related

- [Troubleshooting](./troubleshooting.md)
- [Production deployment](../guides/production-deployment.md)
- [Configuration recipes](../guides/configuration-recipes.md)
- [Durable tasks](../concepts/durable-tasks.md)
- [Configuration reference](../reference/configuration.md)
