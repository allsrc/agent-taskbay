# Run Agent Taskbay in containers

> For operators who want to run Taskbay from container images, with Docker Compose or an orchestrator. At the end you will have PostgreSQL, a migration step, a web process and a worker running from the web and worker images, with health checks.

The repository has a `Dockerfile` that builds two images, and a Compose project in `deploy/compose/`. There are no published images yet: you build them from a checkout. For Kubernetes there is a Helm chart: [Deploy on Kubernetes with Helm](kubernetes-deployment.md). Everything else about running Taskbay in production (OIDC, the proxy, scaling, what each process does) is in [Production deployment](production-deployment.md); this page covers only what is specific to containers.

## Before you start

- Docker with BuildKit (Docker Engine 23 or newer) and Docker Compose v2.24 or newer. Verified here with Docker Engine 29.9 and Compose 5.7.
- HTTPS access from the build to the npm registry and to Google Fonts: the console's fonts are downloaded during `next build`.
- For a real deployment: an OIDC provider, an HTTPS proxy and the values in [Production deployment, step 2](production-deployment.md#2-write-the-environment).

## The images

One `Dockerfile` builds two images from the same source, chosen with `--target`:

| Image | Target | Runs | Health | Size (measured here) |
| --- | --- | --- | --- | --- |
| Web | `web` (the default) | The Next.js standalone server on port 3002 (`PORT` to change): the UI, the API, the agent push receiver and the live-update stream | `GET /api/health/live`, `GET /api/health/ready` on port 3002 | about 460 MB |
| Worker | `worker` | The background worker, and the one-shot commands below | `GET /health/live`, `GET /health/ready` on port 3030 | about 360 MB |

The web image holds only the files Next.js traced for its server (`A2A_BUILD_STANDALONE=1` at build time). The worker image holds the worker and the operator commands compiled to JavaScript (`npm run build:worker`) and only the installed files they load. Neither image carries development tools: no TypeScript, `tsx`, MikroORM CLI or build toolchain. Most of each image is the Node base image.

The worker image's first argument chooses what it runs:

| Command | Runs | Same as, from a checkout |
| --- | --- | --- |
| `worker` (the default) | Every loop: commands, streams, push, reconciliation, freshness, approvals, notifications, outside delivery, maintenance. Needs PostgreSQL. | `npm run worker:tasks` |
| `migrate` | Applies pending migrations and exits. Refuses a database newer than the image. Run it once per release, before the new web and worker start. | `npm run db:migrate` |
| `wait-for-schema` | Waits until the schema is the one this release needs, then exits 0; fails at once for a newer database and after `A2A_SCHEMA_WAIT_SECONDS` (default 600) otherwise. The Helm chart runs it as an init container. | none |
| `provision-identity` | Adds a person (for example the first administrator) | `npm run auth:provision --` |
| `manage-credentials` | Stores, rotates or revokes an agent credential | `npm run security:credentials --` |
| `rebuild-projections` | Rebuilds task projections from stored events | `npm run db:projections:rebuild` |
| `copy-artifacts` | Copies stored files between the filesystem, S3 and Azure Blob Storage | `npm run artifacts:copy --` |
| `clean-artifacts` | Counts stored files that nothing uses; `--apply` deletes them | `npm run artifacts:clean --` |
| anything else | That command, as given | |

Both images set `NODE_ENV=production`, `A2A_DATABASE_PROFILE=postgresql`, `A2A_COMMAND_WORKER_MODE=external` and `A2A_ARTIFACT_DATA_DIR=/var/lib/agent-taskbay/artifacts`. The web image also sets `NEXT_TELEMETRY_DISABLED=1`; the worker image sets `A2A_WORKER_HEALTH_PORT=3030` and `A2A_WORKER_HEALTH_HOST=0.0.0.0`. Both run as the unprivileged `node` user (UID 1000). The application files are owned by root and read-only to that user; only the artifact directory (and the web's Next.js cache) is writable. Web and worker must mount the same artifact volume, unless they use [S3 or Azure Blob Storage](object-storage.md).

Build them from the repository root:

```bash
docker build --target web -t agent-taskbay-web .
```

```bash
docker build --target worker -t agent-taskbay-worker .
```

Behind a proxy that intercepts TLS, pass its CA bundle as a build secret and the proxy as build arguments; neither is kept in the image:

```bash
docker build --secret id=ca,src=/path/to/ca.pem --build-arg HTTPS_PROXY=http://proxy.internal:3128 --target web -t agent-taskbay-web .
```

To build from a mirror of the official Node image, pass `--build-arg NODE_IMAGE=<mirror>/node:22.19.0-bookworm-slim`.

## Try it with Compose

The demo override signs everyone who can reach the console in as an administrator, with no OIDC provider. It keeps the port on `127.0.0.1`. Use it only on your own machine.

From `deploy/compose/`:

```bash
POSTGRES_PASSWORD=demo docker compose -f compose.yaml -f compose.demo.yaml up -d --build
```

Compose builds both images, starts PostgreSQL 18, waits for it, runs the worker image's `migrate` to completion, then starts `web` and `worker`, each with its health check. Then:

```bash
curl -s http://127.0.0.1:3002/api/health/ready
```

Expected: `{"status":"ready","checks":{"configuration":"ok","database":"ok","schema":"ok","artifacts":"ok"}}`. Open <http://127.0.0.1:3002>. To remove everything, including the database and artifact volumes:

```bash
POSTGRES_PASSWORD=demo docker compose -f compose.yaml -f compose.demo.yaml down -v
```

## Run it with OIDC

1. In `deploy/compose/`, copy `taskbay.env.example` to `taskbay.env` and fill it in. Without it, readiness reports `"configuration":"failed"`, because OIDC is not configured. Each variable is described in the [configuration reference](../reference/configuration.md). `taskbay.env` holds secrets; the repository's `.gitignore` excludes it.

   **If only one person will use this installation, set `A2A_APPROVAL_SELF_REVIEW=allow` in it.** With real sign-in nobody can approve work they caused, so that person could only reject and cancel ([why](../concepts/human-in-the-loop.md#nobody-approves-work-they-caused)). The file is read by the web process and the worker, which both need the setting.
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
   docker compose run --rm worker provision-identity --issuer https://idp.example.com --subject EXACT_SUBJECT --organization acme --name "Ada Lovelace" --role admin
   ```

   Expected output: `Identity membership provisioned.`

5. Point your HTTPS proxy at `127.0.0.1:3002` (`TASKBAY_PORT` changes the host port). The proxy requirements in [Production deployment, step 7](production-deployment.md#7-put-https-in-front) apply unchanged.

To upgrade, build the new images and run `docker compose up -d --build` again. Compose re-runs `migrate` before it starts the new web and worker. Back up first, and read what the release changes: [Upgrading and backups](upgrading-and-backups.md).

## Health checks

| Container | Probe | Route | Use |
| --- | --- | --- | --- |
| Web | Liveness | `GET :3002/api/health/live` | Restart when it stops answering |
| Web | Readiness | `GET :3002/api/health/ready` | Send traffic only when configuration, database, schema and artifact store are ready |
| Worker | Liveness | `GET :3030/health/live` | Restart when a loop has stopped starting passes (`503` names it) |
| Worker | Readiness | `GET :3030/health/ready` | Same checks as the web's readiness |

The Compose file uses the web's readiness and the worker's liveness as health checks. On an orchestrator, use liveness for liveness probes and readiness for readiness probes; do not use readiness for liveness, or a database outage restarts every container. Response shapes: [HTTP API reference](../reference/http-api.md#health-routes) and [Running and workers](../operations/running-and-workers.md#health-signals).

For monitoring, the worker also serves Prometheus metrics at `GET :3030/metrics`, and the web at `GET :3002/api/metrics` once `A2A_METRICS_TOKEN` is set in `taskbay.env`. See [Metrics](../operations/running-and-workers.md#metrics).

## When it fails

| Symptom | Cause | Fix |
| --- | --- | --- |
| `worker` is unhealthy | A loop has stalled, or the listener did not start | `docker compose exec worker node -e "fetch('http://127.0.0.1:3030/health/live').then(r=>r.text()).then(console.log)"` names the stalled loops; `docker compose logs worker`. |
| `npm ci` fails during the build with `SELF_SIGNED_CERT_IN_CHAIN` or `Exit handler never called!` | A proxy intercepts TLS | Pass its CA with `--secret id=ca,src=...` and the proxy with `--build-arg HTTPS_PROXY=...`. |
| The build fails with ``Failed to fetch `Space Grotesk` from Google Fonts`` | The build cannot reach Google Fonts | Allow it, or pass the proxy build arguments. |
| `required variable POSTGRES_PASSWORD is missing a value` | No password set | Export `POSTGRES_PASSWORD` or put it in `.env` beside `compose.yaml`. |
| `web` and `worker` never start; `migrate` exited non-zero | The migration failed, usually a wrong database URL or password | `docker compose logs migrate`. |
| `web` stays unhealthy | Readiness answers `503` | `curl -s http://127.0.0.1:3002/api/health/ready` names the failing check; `docker compose logs web` has the reason, prefixed `[agent-taskbay] readiness:`. |
| `worker` keeps restarting with `Invalid deployment configuration` | `A2A_TENANCY` is not `single` | See [Deployment model](../concepts/deployment-model.md#tenancy). |

## Limits

- No published images and no image signing yet; build from a checkout.
- For Kubernetes, use the Helm chart: [Deploy on Kubernetes with Helm](kubernetes-deployment.md).
- One organization per deployment. Run one stack per customer.
- The worker image runs compiled code; `npm run worker:tasks` from a checkout runs the same source through `tsx`. A file the worker reads only by a computed path at run time would be missing from the worker image; migrations are copied explicitly for that reason.
- Replica loss and load have not been tested; see [Production deployment](production-deployment.md#scaling-and-availability).

## Related

- [Deploy on Kubernetes with Helm](kubernetes-deployment.md)
- [Production deployment](production-deployment.md)
- [Deployment model](../concepts/deployment-model.md)
- [Configuration reference](../reference/configuration.md)
- [Upgrading and backups](upgrading-and-backups.md)
