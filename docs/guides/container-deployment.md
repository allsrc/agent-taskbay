# Run Agent Taskbay in containers

> For operators who want to run Taskbay from a container image, with Docker Compose or an orchestrator. At the end you will have PostgreSQL, a migration step, a web process and a worker running from one image, with health checks.

The repository has a `Dockerfile` and a Compose project in `deploy/compose/`. There is no published image yet: you build it from a checkout. There is no Helm chart yet. Everything else about running Taskbay in production (OIDC, the proxy, scaling, what each process does) is in [Production deployment](production-deployment.md); this page covers only what is specific to containers.

## Before you start

- Docker with BuildKit (Docker Engine 23 or newer) and Docker Compose v2.24 or newer. Verified here with Docker Engine 29.9 and Compose 5.7.
- HTTPS access from the build to the npm registry and to Google Fonts: the console's fonts are downloaded during `next build`.
- For a real deployment: an OIDC provider, an HTTPS proxy and the values in [Production deployment, step 2](production-deployment.md#2-write-the-environment).

## The image

One image runs every process. Its first argument chooses which:

| Command | Runs | Notes |
| --- | --- | --- |
| `web` (the default) | `next start` on port 3002 (`PORT` to change) | The UI, the API, the agent push receiver and the live-update stream. |
| `worker` | The background worker (`scripts/command-worker.ts`) | Every loop: commands, streams, push, reconciliation, freshness, approvals, notifications. Needs PostgreSQL. |
| `migrate` | `mikro-orm migration:up` | Applies pending migrations and exits. Run it once per release, before the new web and worker start. |
| anything else | That command, as given | For example `npm run auth:provision -- ...` or `npm run security:credentials -- ...`. |

The image sets `NODE_ENV=production`, `A2A_DATABASE_PROFILE=postgresql`, `A2A_COMMAND_WORKER_MODE=external`, `A2A_ARTIFACT_DATA_DIR=/var/lib/agent-taskbay/artifacts` and `NEXT_TELEMETRY_DISABLED=1`. It runs as the unprivileged `node` user (UID 1000). The application files are owned by root and read-only to that user; only the artifact directory and the Next.js cache are writable. It keeps the development dependencies, because the worker, the migration command and the operator scripts run through `tsx` and the MikroORM CLI, so it is large (about 1.4 GB unpacked).

Build it from the repository root:

```bash
docker build -t agent-taskbay .
```

Behind a proxy that intercepts TLS, pass its CA bundle as a build secret and the proxy as build arguments; neither is kept in the image:

```bash
docker build --secret id=ca,src=/path/to/ca.pem --build-arg HTTPS_PROXY=http://proxy.internal:3128 -t agent-taskbay .
```

To build from a mirror of the official Node image, pass `--build-arg NODE_IMAGE=<mirror>/node:22.19.0-bookworm-slim`.

## Try it with Compose

The demo override signs everyone who can reach the console in as an administrator, with no OIDC provider. It keeps the port on `127.0.0.1`. Use it only on your own machine.

From `deploy/compose/`:

```bash
POSTGRES_PASSWORD=demo docker compose -f compose.yaml -f compose.demo.yaml up -d --build
```

Compose starts PostgreSQL 18, waits for it, runs `migrate` to completion, then starts `web` and `worker`. Then:

```bash
curl -s http://127.0.0.1:3002/api/health/ready
```

Expected: `{"status":"ready","checks":{"configuration":"ok","database":"ok","schema":"ok"}}`. Open <http://127.0.0.1:3002>. To remove everything, including the database and artifact volumes:

```bash
POSTGRES_PASSWORD=demo docker compose -f compose.yaml -f compose.demo.yaml down -v
```

## Run it with OIDC

1. In `deploy/compose/`, copy `taskbay.env.example` to `taskbay.env` and fill it in. Each variable is described in the [configuration reference](../reference/configuration.md). `taskbay.env` holds secrets; the repository's `.gitignore` excludes it.
2. Put the database password in a `.env` file next to `compose.yaml`, or export it:

   ```bash
   export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
   ```

3. Start the stack:

   ```bash
   docker compose up -d --build
   ```

4. Provision the first administrator, with the organization slug from `A2A_AUTH_ORGANIZATION_SLUG`:

   ```bash
   docker compose run --rm web npm run auth:provision -- --issuer https://idp.example.com --subject EXACT_SUBJECT --organization acme --name "Ada Lovelace" --role admin
   ```

   Expected output: `Identity membership provisioned.`

5. Point your HTTPS proxy at `127.0.0.1:3002` (`TASKBAY_PORT` changes the host port). The proxy requirements in [Production deployment, step 7](production-deployment.md#7-put-https-in-front) apply unchanged.

To upgrade, build or pull the new image and run `docker compose up -d` again. Compose re-runs `migrate` before it starts the new web and worker. Back up first: [Upgrading and backups](upgrading-and-backups.md).

## Health checks

| Probe | Use | Route |
| --- | --- | --- |
| Liveness | Restart the web container when it stops answering | `GET /api/health/live` |
| Readiness | Send traffic only when configuration, database and schema are ready | `GET /api/health/ready` |

The Compose file uses readiness as the web container's health check. On an orchestrator, use liveness for the liveness probe and readiness for the readiness probe; do not use readiness for liveness, or a database outage restarts every web container. Response shapes are in the [HTTP API reference](../reference/http-api.md#health-routes). The worker has no HTTP listener: run it with a restart policy, as the Compose file does.

## When it fails

| Symptom | Cause | Fix |
| --- | --- | --- |
| `npm ci` fails during the build with `SELF_SIGNED_CERT_IN_CHAIN` or `Exit handler never called!` | A proxy intercepts TLS | Pass its CA with `--secret id=ca,src=...` and the proxy with `--build-arg HTTPS_PROXY=...`. |
| The build fails with ``Failed to fetch `Space Grotesk` from Google Fonts`` | The build cannot reach Google Fonts | Allow it, or pass the proxy build arguments. |
| `required variable POSTGRES_PASSWORD is missing a value` | No password set | Export `POSTGRES_PASSWORD` or put it in `.env` beside `compose.yaml`. |
| `web` and `worker` never start; `migrate` exited non-zero | The migration failed, usually a wrong database URL or password | `docker compose logs migrate`. |
| `web` stays unhealthy | Readiness answers `503` | `curl -s http://127.0.0.1:3002/api/health/ready` names the failing check; `docker compose logs web` has the reason, prefixed `[agent-taskbay] readiness:`. |
| `worker` keeps restarting with `Invalid deployment configuration` | `A2A_TENANCY` is not `single` | See [Deployment model](../concepts/deployment-model.md#tenancy). |

## Limits

- No published image and no image signing yet; build from a checkout.
- No Helm chart. The image, the commands and the health routes above are what a chart would use.
- One organization per deployment. Run one stack per customer.
- The image is large because it keeps the development dependencies.
- Replica loss and load have not been tested; see [Production deployment](production-deployment.md#scaling-and-availability).

## Related

- [Production deployment](production-deployment.md)
- [Deployment model](../concepts/deployment-model.md)
- [Configuration reference](../reference/configuration.md)
- [Upgrading and backups](upgrading-and-backups.md)
