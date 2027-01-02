# Upgrading and backups

> For operators of a running Agent Taskbay. At the end you will know what to back up, how to upgrade without losing data, and how to restore.

Taskbay keeps three kinds of state that must stay consistent with each other: the database, the artifact directory, and the vault keys. Backups, upgrades and restores are all about treating those three
as one unit. Backup and restore tooling is not provided; this page tells you what to copy and what to check.

The project is stable (1.0.0). Read the upgrade instructions for every release; database upgrades can require migrations. Read [`CHANGELOG.md`](../../CHANGELOG.md) before each upgrade.

## Before you start

- A source checkout deployment as described in [Production deployment](./production-deployment.md). The migration and rebuild commands are npm scripts in the repository.
- Database access for dumps (`pg_dump` and `pg_restore` for PostgreSQL).

## What to back up

| Item | Where | Why it matters |
|---|---|---|
| Database | PostgreSQL, or the PGlite directory (`A2A_PGLITE_DATA_DIR`, default `.data/pglite`; launcher: `pglite/` in its data directory) | Tasks, protocol event ledger, projections, audit log, grants, sessions, encrypted credentials. |
| Artifact directory | `A2A_ARTIFACT_DATA_DIR` (default `.data/artifacts`; launcher: `artifacts/`), or the bucket or container of `A2A_ARTIFACT_STORE` | Binary artifacts and the archived original protocol events. A projection rebuild reads these archives; without them a task with binary content cannot be rebuilt. |
| Vault keys | `A2A_VAULT_KEYS` and `A2A_VAULT_ACTIVE_KEY` (launcher: `secrets.json`) | Without the keys the encrypted credentials and channel secrets in the database cannot be read. Store this backup **apart** from the database backup. |
| Other server secrets | `A2A_AUTH_FLOW_KEY`, `A2A_OIDC_CLIENT_SECRET`, `A2A_PUSH_SIGNING_KEY`, `A2A_NOTIFY_WEBHOOK_SECRET` | They live only in your environment. The flow key can be regenerated (pending logins are lost). Changing the push signing key invalidates existing push callbacks. |

Take the database dump and the artifact copy at the same time, and do not restore one without the other. The store writes artifact bytes before the database transaction commits, so a newer artifact
directory than the database is harmless (extra files are never referenced). A newer database than the artifact directory is not: the database then points at archives that are missing.

For PGlite, stop the web process before copying the directory; only one process may own it, and a copy of a live directory is not known to be consistent.

```bash
pg_dump --format=custom --file=taskbay.dump "$A2A_DATABASE_URL"
```

Then copy the artifact directory, for example with `rsync -a`, immediately after. With [object storage](object-storage.md), use the provider's replication or versioning, or `npm run artifacts:copy`, instead.

## Upgrade

1. Read the changelog for anything that needs manual steps, starting with **Before you upgrade**. From 1.0.0, also read [Before you upgrade from 1.0.0](#before-you-upgrade-from-100).
2. Back up (above).
3. Stop the workers and the web process. This is the supported order: nothing runs against a schema it was not built for.
4. Update the code and rebuild:

   ```bash
   git pull
   ```

   ```bash
   npm ci
   ```

   ```bash
   npm run build
   ```

5. Apply migrations (see below).
6. Start web, then workers.
7. Check `curl -i https://YOUR_ORIGIN/api/auth/session` (expect 401 `Sign in to continue.`), sign in, open a task that existed before the upgrade, and send a message.

### Before you upgrade from 1.0.0

Check these before you start the new version.

- **One person and real sign-in: set `A2A_APPROVAL_SELF_REVIEW=allow` first**, for the web process and the worker. Outside development sign-in, nobody can approve work they caused any more. Without the setting, a person who works alone can only reject approvals and cancel tasks. Local mode (`npx agent-taskbay`) needs nothing. See [If you work alone](approvals-and-ownership.md#if-you-work-alone).
- **Two or more people: check that somebody else can decide.** For each agent that asks for approvals, at least two people need the `operator` or `admin` role and access to it. Administrators cannot approve work they caused either.
- **Let the queue run empty before you stop 1.0.0, and look at messages whose outcome is `uncertain`.** What those led to is not known after the upgrade: 1.0.0 did not store which task a message was for. So its sender is not held back, and could approve work that the message caused. Ask people to stop sending, and wait until this query shows no `pending` and no `dispatching`:

  ```sql
  select c.created_at, c.status, u.display_name from task_commands c
    left join security_audit_events a on a.event_key = 'command:' || c.id left join users u on u.id = a.actor_user_id
    where c.status in ('pending', 'dispatching', 'uncertain') order by c.created_at;
  ```

  Ask the senders of recent `uncertain` messages which task they wrote to. If it still runs and the agent asks for an approval there, let somebody else decide it.

- **Microsoft Entra ID: check `A2A_OIDC_ISSUER`.** Only `https://login.microsoftonline.com/<tenant ID>/v2.0` and its US Government and China hosts are accepted. With any other form nobody can sign in. People you added by `sub` keep working; add new ones by Object ID. See [Your provider](sign-in-and-roles.md#your-provider).
- **Scripts that read the audit trail or call the API:** some audit entries have a new name, the CSV export has more columns, and API clients can get answers they did not get before. The [changelog](../../CHANGELOG.md#unreleased) lists them.

### Migrations

Migration files are applied in order and recorded in the `agent_taskbay_migrations` table.

| Command | Does |
|---|---|
| `npm run db:migration:pending` | Lists unapplied migrations. |
| `npm run db:migration:list` | Lists applied migrations. |
| `npm run db:migrate` | Applies every pending migration. |
| `npm run db:schema:check` | Fails if the database schema differs from the entity definitions (drift). Used in `npm run check`. |
| `npm run db:migrate:down` | Reverts migrations (the MikroORM `migration:down` command). |

When migrations run by themselves:

| Situation | Default |
|---|---|
| `next dev` with PGlite | On |
| `npx agent-taskbay` launcher with PGlite | On |
| Everything else, including production builds and PostgreSQL | **Off.** Run `npm run db:migrate` yourself. |
| Any situation with `A2A_AUTO_MIGRATE` set | `true` turns it on, any other non-empty value turns it off. |

Migrations are numbered (`Migration0001_Baseline`, `Migration0002_…`), and the number of the newest one is the **schema version** of a release (`DB_SCHEMA_VERSION` in `src/server/adapters/db/schema-version.ts`, kept equal to the files by a test). A database at version N
reaches the current version by running every migration after N, in order.

When automatic migration is on, startup says which case it found:

| Found | Message | What happens |
|---|---|---|
| No migrations recorded (a new installation) | `No existing database found. Creating a new one (schema vN).` | The schema is created. Nothing exists to back up. |
| Recorded migrations, some pending (an upgrade) | `Existing database found at schema vA. Upgrading to vB.` | An embedded PGlite directory is copied to `<pglite dir>.backup-vA-<timestamp>` first, then migrated. The newest 3 copies are kept. If the copy fails, nothing is migrated and startup fails. PostgreSQL is **not** backed up for you. |
| Nothing pending | no message | Nothing runs. |
| Database newer than the release (a downgrade) | `This database is at schema vA, but this version of Agent Taskbay only knows schema vB.` | Startup is refused. Start a newer version, or restore a backup. |

Releases up to 0.2.0 shipped sixteen timestamp-named migrations; they were squashed into `Migration0001_Baseline`. A database from 0.2.0 or earlier that has all sixteen applied is recognised and adopted: its tables are kept and the
migrations table is rewritten to the single baseline. It is shown as schema v0 in the messages and backup name until then. A database that is missing some of the sixteen is refused with `This database was created by an older Agent Taskbay release…`. Start it once with
`agent-taskbay@0.2.0`, then start the new version.

**Extended-card snapshots (schema version 7).** The new `kind` column defaults existing cards to `public`. Upgrade every web and worker instance before anyone uses **Fetch** for an extended card. Earlier code reads the latest snapshot without checking its kind and could mistake an extended card for the public one. Use the stop, migrate, then restart order above; mixed-version operation after the first extended fetch is unsupported.

**Channels (schema version 15).** The migration adds the tables `channels`, `channel_accounts` and `channel_deliveries`, two columns to `agents` (`approval_team_id`, `share_action`) and two to `memberships` (`quiet_hours_json`, `signed_in_at`). Nothing is sent to Slack or by email until you set [`A2A_CHANNELS`](../reference/configuration.md#notifications) and an administrator sets a channel up.

- The supported order stays: stop the workers and the web process, migrate, start both.
- If your installation rolls instead (Helm), migrate, replace the web and worker processes, and only **then** turn a channel on. A worker of the previous release tells people in the console only and ignores presses.
- `signed_in_at` is filled from the sessions that are still stored. Everybody else has to sign in once before they can decide in a chat.
- To go back, turn the channels off in the browser first, so that cards which are out lose their buttons. Reverting the migration deletes the settings, the links and the presses that were saved and not handled yet.

**Command authors (schema version 14).** The migration adds nullable columns to `task_commands` (`actor_user_id`, `task_id`, `dispatched_at`) and `security_audit_events` (`agent_id`, `task_id`, `surface`, `data_json`), and fills the first two on `task_commands` from what is already stored. Audit rows are never changed.

- The supported order stays: stop the workers and the web process, migrate, start both.
- If your installation rolls instead (Helm), replace the workers first. After the migration, web pods of the previous release report not ready (`schema: ahead`).
- PostgreSQL must store the database in `UTF8`, which is the default almost everywhere (`show server_encoding`). In any other encoding the migration stops with an error and changes nothing.
- Agents keep the address they were registered with. If one agent is registered twice in two spellings of its address, both stay, each with approvals of its own: remove one of them.
- Until the last process of the previous release is gone, people can still decide their own work there, and its workers send messages without checking for an open approval.
- The updates and the three index builds run in one transaction and block writes to `task_commands` and `tasks` until they finish. The third index, on `tasks`, finds a conversation however its ID is spelled. Plan for that on a large installation: 100,000 commands took about 5 seconds on embedded PGlite; PostgreSQL was not timed.
- A command that was answered by a direct message before the upgrade stays linked to no task, and one that was answered by another task stays linked to that one. New commands are linked exactly, and so are messages that are still waiting to be sent when you upgrade.

**File catalog (schema version 13).** The migration adds the tables `stored_objects`, `object_refs` and `object_catalogs`. Apply it before deploying. Workers then read the existing rows once and **start deleting files that nothing uses**; see [Unused files](../operations/running-and-workers.md#unused-files). To look first, start the new version with `A2A_ARTIFACT_CLEANUP=report` and run `npm run artifacts:clean`. Older instances can coexist: cleanup reads the rows they wrote before it deletes anything. Still, replace them promptly.

**Command ordering (schema version 12).** The migration adds a nullable `outbox_messages.ordering_key` and an index. Apply it before deploying. While old and new workers run together, old ones ignore the order, so replace all workers promptly. Commands queued before the upgrade have no key. The console setting **Return immediately** is reset to on once in each browser.

**Saved projector state (schema version 11).** The migration adds the table `projection_marks` and the nullable columns `task_projections.state_json` and `message_projections.clock`. Apply it before deploying new web and worker code. Nothing needs a rebuild: the first event for each existing task replays its stored events once, as every event did before, and saves the state. Older instances can coexist against the additive schema; an event handled by one clears the task's state, and the next event on an updated instance replays once more.

**Final task read (schema version 10).** The migration adds a nullable `sync_cursors.final_read_requested_at` and `agents.stream_replays_chunks` (default off). If an agent of yours resends chunks when a stream is reopened, turn on **Agent replays chunks on reconnect** for it. Apply it before deploying new web and worker code. Older instances can coexist against the additive schema, but a final read claimed by an older worker is dropped. Tasks that already finished are not read again unless a new event arrives for them, and chunks lost before the upgrade are not recovered.

**Related-task links (schema version 8).** The migration adds `task_links` without changing existing task rows. Apply it before deploying new web and worker code. New message projections derive links as they are stored. To populate links for existing history immediately, [rebuild the projections](#rebuild-projections); a rebuild reuses the ledger and does not contact agents. Older instances can coexist against the additive schema, but only updated instances derive links.

With more than one web replica keep `A2A_AUTO_MIGRATE` off and run `db:migrate` once per release. Replicas racing to migrate is the case the default avoids.

The migrations add append-only triggers on the security audit table and on the fixed core of approval requests. Updates and deletes on those rows fail with `audit records are append-only` or
`decision request core is immutable`. Do not try to clean them up; take them into account when you write data fixes.

Treat `db:migrate:down` as a developer tool. It is not a substitute for restoring a backup: whether every migration can be reverted without losing data is not verified, and projection data may need
rebuilding afterwards.

## Rebuild projections

The task views Taskbay shows are projections of an append-only event ledger. A rebuild recomputes them from the retained events and original artifact archives. It does not send messages to agents and does
not modify the ledger. You need it when:

- you upgrade across a version whose notes say so (older tasks stay readable but may use an older projection until they are observed again or rebuilt), or
- tasks with binary artifacts predate artifact permission records. A rebuild creates the server-side references that authorize downloads.

Apply migrations first, then:

```bash
npm run db:projections:rebuild
```

| Option | Meaning |
|---|---|
| `--organization UUID` | Organization to rebuild. Without it the script uses the organization with slug `local`, and stops with `No local organization; specify --organization UUID.` if there is none, which is the case for any deployment that provisioned another slug. |
| `--task UUID` | Rebuild a single task. |
| `--offline-pglite` | Required with PGlite, after stopping the web process. |

With PostgreSQL the web process can stay up and keeps serving the last readable projection. It prints one line per task, `Rebuilt task <id> with projector 2.`, and ends with
`Rebuilt <n> task projections. Re-running safely resumes by task.` Interrupted runs can simply be repeated.

Use the same database and artifact settings as the web and worker. If the environment differs, the rebuild looks at the wrong data.

### Rebuild failures

A failed task keeps its previous projection. The script stops at the first error.

| Message | Cause |
|---|---|
| `Apply pending database migrations before rebuilding.` | Run `npm run db:migrate`. |
| `Stop the PGlite web process, then pass --offline-pglite; a running owner must use the runtime rebuild service.` | PGlite, flag missing. |
| `Usage: db:projections:rebuild -- [--offline-pglite] [--organization UUID] [--task UUID]` | An unknown argument. |
| `--organization requires a local UUID.` / `--task requires a local UUID.` | The value is not a UUID. Use the local ID, not a remote task ID. |
| `Unknown task in organization.` | The `--task` UUID is not in that organization. |
| `Protocol archive missing or corrupt.` | An archive file is absent or unreadable. Restore the artifact directory from backup. |
| `Protocol archive event digest mismatch.` | An archive file was altered or damaged. Restore it from backup. |
| `Cannot rebuild a task without retained protocol events.` | The task has no ledger events to rebuild from. |
| `Task changed during rebuild; retry later.` | The task was updated while it was rebuilt. Run it again. |

## Restore

1. Stop web and workers.
2. Restore the database into an empty database from the dump:

   ```bash
   pg_restore --dbname="$A2A_DATABASE_URL" --no-owner taskbay.dump
   ```

3. Restore the artifact directory from the copy made at the same time or later.
4. Restore the vault keys into `A2A_VAULT_KEYS` and `A2A_VAULT_ACTIVE_KEY`, plus your other server secrets.
5. Run `npm run db:migration:pending`. It should list nothing if the dump came from the same version; if you restore into a newer code version, run `npm run db:migrate`.
6. Start web, then workers. Workers pick up unfinished work after leases expire (15 seconds for streams, 60 seconds for command dispatch).
7. Run the checks from the upgrade steps, and open a task that has an artifact to confirm the download works.

Practice this on a copy before you need it. Whether a restored deployment resumes cleanly after losing a worker or host has not been tested by the project.

After a restore, a command that was dispatched but whose outcome is not recorded is shown as needing investigation. Taskbay never resends it on its own, because the agent may have processed it.

## Moving between database profiles

There is no tool to move data from PGlite to PostgreSQL, or back. Start production on PostgreSQL. If you need to keep a PGlite demo's data, that is not supported by anything in this repository.

## When it fails

| Symptom | Cause | Fix |
|---|---|---|
| Server errors on every request right after upgrading | Pending migrations | `npm run db:migrate` |
| `npm run db:schema:check` fails | Schema drift: the database does not match the code | Check which migrations are pending; do not edit the schema by hand |
| Credentials fail with `Credential vault unavailable.` after restore | Wrong or missing vault key | Restore the key ring that was active when the binding was stored |
| Artifact downloads fail or a rebuild reports `Protocol archive missing or corrupt.` | Artifact directory older than the database, or lost | Restore a newer artifact copy |
| Push callbacks answer 401 after restore | Different `A2A_PUSH_SIGNING_KEY` | Restore the original key, or follow the rotation steps in [Troubleshooting](../operations/troubleshooting.md). See [Receive push callbacks from agents](agent-push-callbacks.md#limits). |

## Limits

- No scripted backup, restore or retention. No online consistent snapshot across database and artifacts.
- Only files that nothing uses are deleted. Tasks are kept forever, so the store still grows with use.
- If you restore an older database with newer files, the files it does not know are deleted once they are 24 hours old. Set `A2A_ARTIFACT_CLEANUP=report` first if you may still go back to the newer database.
- A second deployment made from a copy of the database must not use the same store. Copy the files too, or set `A2A_ARTIFACT_CLEANUP=report` in both.
- Version 1.0.0 requires schema version 9. Follow the migration procedure above when upgrading from 0.2.0, and upgrade all instances before fetching extended cards. Agent nicknames are added by migration 9; existing agents keep their card names until a nickname is set. Earlier releases were 0.1.0, 0.1.1 and 0.2.0. 0.1.1 changed no runtime behavior. 0.2.0 redesigns the console and adds a Home screen; it changes no HTTP API, database schema or configuration, so there is nothing to migrate when upgrading from 0.1.x. The theme preference is stored under a new key, so the console falls back to your system theme once.

## Related

- [Production deployment](./production-deployment.md)
- [Running and workers](../operations/running-and-workers.md)
- [Troubleshooting](../operations/troubleshooting.md)
- [Durable tasks](../concepts/durable-tasks.md)
