# Deploy on Kubernetes with Helm

> For operators running Taskbay on Kubernetes. At the end you will have web and worker deployments, a migration job per release and health probes, installed from the Helm chart in `deploy/helm/agent-taskbay`, against a PostgreSQL database you provide.

The chart deploys the two [container images](container-deployment.md). It does not install PostgreSQL, an ingress controller or an identity provider; you bring those. Neither the chart nor the images are published yet: install the chart from a checkout and push the images to a registry your cluster can pull from.

## Before you start

- Kubernetes 1.27 or newer and Helm 3.
- The web and worker images in a registry, built as in [Run Agent Taskbay in containers](container-deployment.md#the-images).
- PostgreSQL that the cluster can reach, and a role that can create tables. CI uses PostgreSQL 18.
- An OIDC client and the settings in [Production deployment, step 2](production-deployment.md#2-write-the-environment).
- For files on a volume with more than one node: a storage class with `ReadWriteMany` for the artifact volume (a network filesystem such as EFS, Azure Files or Filestore). Web and worker pods read and write the same files. With [S3 or Azure Blob Storage](object-storage.md) you need no volume.

## What the chart creates

| Resource | Purpose |
| --- | --- |
| Deployment `<release>-agent-taskbay-web` | The web image, 2 replicas by default, with startup, liveness and readiness probes on `/api/health/*` |
| Deployment `<release>-agent-taskbay-worker` | The worker image, 1 replica by default, with liveness and readiness probes on port 3030 |
| Job `<release>-agent-taskbay-migrate-<revision>` | Runs the worker image's `migrate` once for each install or upgrade |
| Init container `wait-for-schema` in every web and worker pod | Waits until the database schema is the one the release needs, so new code never runs before its migration. Gives up after `schemaWaitSeconds` (600 by default) and the pod restarts |
| ConfigMap `<release>-agent-taskbay-config` | `config` values, plus the fixed settings `A2A_DATABASE_PROFILE=postgresql`, `A2A_COMMAND_WORKER_MODE=external`, `A2A_AUTO_MIGRATE=false` and the artifact path |
| Secret `<release>-agent-taskbay-secrets` | Only when `secrets.existingSecret` is empty: `secrets.values` |
| PersistentVolumeClaim `<release>-agent-taskbay-artifacts` | Unless `artifacts.existingClaim` is set or files are in S3 or Azure Blob Storage. Kept when the release is uninstalled (`helm.sh/resource-policy: keep`) |
| Service, PodDisruptionBudget (web, when replicas > 1), ServiceAccount | The web service on port 80; at least one web pod during node drains; a service account with no API token mounted |
| Ingress, NetworkPolicy | Optional (`ingress.enabled`, `networkPolicy.enabled`) |

Every pod runs as UID 1000 with a read-only root filesystem, no capabilities, no privilege escalation and the `RuntimeDefault` seccomp profile. Writable paths are `/tmp`, the web's Next.js cache (both `emptyDir`) and the artifact volume. Pods restart on a change to the chart's ConfigMap or Secret.

The migration job is a plain resource, not a Helm hook, so `helm template` and GitOps tools render the same thing as `helm install`. With Argo CD or Flux, you can still order it explicitly by adding their sync-hook annotation under `migration.annotations`.

## Install

1. Create the Secret with the sensitive settings. `A2A_DATABASE_URL` is required; the others are the ones your setup uses:

   ```bash
   kubectl create secret generic taskbay-secrets --from-literal=A2A_DATABASE_URL='postgresql://taskbay:PASSWORD@db.internal:5432/taskbay' --from-literal=A2A_OIDC_CLIENT_SECRET='...' --from-literal=A2A_AUTH_FLOW_KEY="$(openssl rand -hex 32)" --from-literal=A2A_VAULT_KEYS="{\"key-1\":\"$(openssl rand -hex 32)\"}"
   ```

   Back up `A2A_VAULT_KEYS` with the database: agent credentials cannot be decrypted without it.

2. Write a values file, for example `taskbay-values.yaml`:

   ```yaml
   image:
     web: { repository: registry.example.com/agent-taskbay-web, tag: "1.0.0" }
     worker: { repository: registry.example.com/agent-taskbay-worker, tag: "1.0.0" }
   config:
     A2A_AUTH_ORIGIN: https://taskbay.example.com
     A2A_OIDC_ISSUER: https://idp.example.com
     A2A_OIDC_CLIENT_ID: agent-taskbay
     A2A_AUTH_ORGANIZATION_SLUG: acme
     A2A_ALLOWED_AGENT_ORIGINS: https://agents.example.com
     A2A_VAULT_ACTIVE_KEY: key-1
   secrets:
     existingSecret: taskbay-secrets
   artifacts:
     storageClassName: efs-sc
   ingress:
     enabled: true
     className: nginx
     host: taskbay.example.com
     tls:
       - secretName: taskbay-tls
         hosts: [taskbay.example.com]
   ```

   Every `A2A_*` setting is in the [configuration reference](../reference/configuration.md). Put non-secret ones under `config` and secret ones in the Secret. Every pod gets both, so a setting that the web process and the worker must share is set once.

   **If only one person will use this installation, add `A2A_APPROVAL_SELF_REVIEW: "allow"` under `config`.** With real sign-in nobody can approve work they caused, so that person could only reject and cancel ([why](../concepts/human-in-the-loop.md#nobody-approves-work-they-caused)).

3. Install from a checkout:

   ```bash
   helm install taskbay deploy/helm/agent-taskbay -f taskbay-values.yaml --wait --timeout 10m
   ```

   The migration job runs first; the web and worker pods stay in their `wait-for-schema` init container until it finishes.

4. Provision the first administrator, with the slug from `A2A_AUTH_ORGANIZATION_SLUG`:

   ```bash
   kubectl exec deploy/taskbay-agent-taskbay-worker -- ./worker-entrypoint.sh provision-identity --issuer https://idp.example.com --subject EXACT_SUBJECT --organization acme --name "Ada Lovelace" --role admin
   ```

   Expected output: `Identity membership provisioned.`

5. Check readiness:

   ```bash
   kubectl port-forward svc/taskbay-agent-taskbay-web 3002:80
   ```

   ```bash
   curl -s http://127.0.0.1:3002/api/health/ready
   ```

   Expected: `{"status":"ready","checks":{"configuration":"ok","database":"ok","schema":"ok","artifacts":"ok"}}`.

The ingress requirements in [Production deployment, step 7](production-deployment.md#7-put-https-in-front) apply: do not buffer `text/event-stream`, set the idle timeout above 60 seconds, and leave `/api/webhooks/a2a/` reachable by agents if you use push.

## Upgrade

```bash
helm upgrade taskbay deploy/helm/agent-taskbay -f taskbay-values.yaml --set image.web.tag=NEW --set image.worker.tag=NEW --wait --timeout 10m
```

The upgrade creates a new migration job (`...-migrate-<revision>`). New pods wait for it. If the release has no new migration, old web pods keep serving until the new ones are ready. After a migration they report not ready (`"schema":"ahead"`), so the console is away until the first new web pod is ready. Old workers go on by their own rules until they are replaced: one from before the approval rules changed still sends messages that a newer one would hold back. To avoid that, stop them first with `kubectl scale deploy/taskbay-agent-taskbay-worker --replicas=0`; the upgrade starts the new ones. Back up first, and read what the release changes: [Upgrading and backups](upgrading-and-backups.md). Finished migration jobs are deleted after a day (`migration.ttlSecondsAfterFinished`).

`helm rollback` rolls back the deployments, not the database. A pod of an older release refuses a database that a newer release already migrated (`wait-for-schema` fails with `newer than the v<n> this release knows`). To go back, restore the database backup taken before the upgrade.

## Settings

The full list is in `deploy/helm/agent-taskbay/values.yaml`, with a comment on each. The ones you are most likely to change:

| Value | Default | Effect |
| --- | --- | --- |
| `image.web.repository`, `image.worker.repository`, `.tag` | `agent-taskbay-web`, `agent-taskbay-worker`, the chart's `appVersion` | The images to run |
| `config` | OIDC mode, single tenancy | Non-secret `A2A_*` settings. An empty one is left out |
| `config.A2A_APPROVAL_SELF_REVIEW` | unset, which is `deny` with OIDC | `allow` lets people approve work they had a part in. An installation with one person needs it |
| `config.A2A_OIDC_CLIENT_AUTH` | unset, which is `client_secret_post` | `client_secret_basic` for providers that expect the client secret in a header, such as Okta by default |
| `config.A2A_STREAM_CONCURRENCY` | unset, which is `8` | Task streams each worker pod keeps open at once. Raise it, or `worker.replicas`, when the metric `taskbay_streams_waiting` stays above 0 |
| `secrets.existingSecret` / `secrets.values` | none | The Secret with `A2A_DATABASE_URL` and other secrets. Rendering fails with `Set secrets.existingSecret, or secrets.values.A2A_DATABASE_URL` when neither is given |
| `web.replicas`, `worker.replicas` | `2`, `1` | Both may be scaled; workers coordinate through database leases |
| `artifacts.existingClaim`, `.storageClassName`, `.accessModes`, `.size` | new claim, cluster default class, `ReadWriteMany`, `20Gi` | The shared artifact volume |
| `config.A2A_ARTIFACT_STORE` | `filesystem` | `s3` or `azure-blob` stores files there, with the other `A2A_ARTIFACT_*` settings from [Move to object storage](object-storage.md). No volume is created or mounted, so give the pods an identity through `serviceAccount.annotations` |
| `artifacts.keepVolume` | `false` | Keeps the volume mounted while you copy existing files with `copy-artifacts` |
| `schemaWaitSeconds` | `600` | How long pods wait for the migration |
| `migration.enabled` | `true` | Turn off only if you run `migrate` yourself before every upgrade |
| `ingress.*` | off | `host` must match the host of `A2A_AUTH_ORIGIN` |
| `networkPolicy.enabled`, `.allowedFrom` | off | Web accepts only its port (from `allowedFrom` when set); the worker accepts no connections. Outbound traffic is not restricted |
| `extraEnv` | none | Extra environment entries for every pod |

## When it fails

| Symptom | Cause | Fix |
| --- | --- | --- |
| Pods stay in `Init:0/1` | The migration job has not finished | `kubectl logs job/<release>-agent-taskbay-migrate-<revision>`. Usually a wrong `A2A_DATABASE_URL` or a database the cluster cannot reach. |
| Pods restart with `Gave up after 600 s. Waiting for the database: ...` | The database is unreachable from the cluster | Check the URL, network policies on the database side and DNS. |
| `wait-for-schema` fails with `newer than the v<n> this release knows` | The database belongs to a newer release (for example after `helm rollback`) | Deploy the newer images, or restore the pre-upgrade backup. |
| Web pods are not ready; `/api/health/ready` shows `"configuration":"failed"` | A setting is missing, usually an OIDC value | `kubectl logs` on a web pod shows the reason, prefixed `[agent-taskbay] readiness:`. |
| Web pods restart, and every address answers `500`, `/api/health/live` included | A setting that this version cannot run with, such as `A2A_TENANCY=multi` | `kubectl logs` on a web pod shows the reason after `Failed to prepare server`. |
| Worker pods restart, liveness `503` with `stalledLoops` | A background loop stopped starting passes | Check worker logs; the restart is the intended recovery. |
| A second web pod stays `ContainerCreating` with a multi-attach error | The artifact claim is `ReadWriteOnce` and pods are on different nodes | Use a `ReadWriteMany` storage class, or S3 or Azure Blob Storage. |
| `helm install` fails with `chart requires kubeVersion` | Kubernetes older than 1.27 | Upgrade the cluster. |

## Limits

- No published chart repository and no published images yet.
- No PostgreSQL in the chart: use a managed database or your own operator. Backups are yours: [Upgrading and backups](upgrading-and-backups.md).
- One organization per deployment: one release per customer. See [Deployment model](../concepts/deployment-model.md).
- No autoscaler. Pods export [Prometheus metrics](../operations/running-and-workers.md#metrics), but the chart creates no `ServiceMonitor`; add `A2A_METRICS_TOKEN` to the Secret and point your scraper at the pods.
- Verified by CI on a single-node kind cluster (install, probes, provisioning, an upgrade with a second migration). Replica loss and load have not been tested.

## Related

- [Run Agent Taskbay in containers](container-deployment.md)
- [Production deployment](production-deployment.md)
- [Configuration reference](../reference/configuration.md)
- [Upgrading and backups](upgrading-and-backups.md)
