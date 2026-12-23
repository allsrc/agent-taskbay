# Move to object storage

Taskbay stores binary artifacts, large inputs and original event archives in an artifact store. By default that is a directory, which every web and worker process must share. This guide moves it to Amazon S3, an S3-compatible service or Azure Blob Storage.

Database rows do not change: a file has the same name, `<organization id>/<sha256>`, in every store.

## Prepare the bucket or container

1. Create it. Taskbay does not, and it needs no public access. Browsers never talk to it: downloads go through Taskbay, which checks the reader's grants each time.
2. Turn on encryption at rest, if your provider does not do so by default.
3. Give the identity of the web process and the worker access to it:

| Store | Access |
| --- | --- |
| S3 | `s3:ListBucket` on the bucket; `s3:GetObject`, `s3:PutObject` and `s3:DeleteObject` on its objects. Without `s3:ListBucket`, S3 answers "access denied" for a missing file and readiness fails. |
| Azure Blob Storage | The role **Storage Blob Data Contributor** on the container. |

Credentials are not Taskbay settings. Prefer a workload identity (an IAM role on AWS, a managed identity on Azure). Otherwise set the variables the cloud's own SDK reads, such as `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`, or `AZURE_TENANT_ID`, `AZURE_CLIENT_ID` and `AZURE_CLIENT_SECRET`. Azure account keys and shared access signatures are not supported.

## Settings

Amazon S3:

```bash
A2A_ARTIFACT_STORE=s3
A2A_ARTIFACT_S3_BUCKET=acme-taskbay
A2A_ARTIFACT_S3_REGION=eu-west-1
```

An S3-compatible service also needs `A2A_ARTIFACT_S3_ENDPOINT=https://minio.example.com`. `A2A_ARTIFACT_S3_PREFIX` puts everything under a path.

Azure Blob Storage:

```bash
A2A_ARTIFACT_STORE=azure-blob
A2A_ARTIFACT_AZURE_ACCOUNT_URL=https://acme.blob.core.windows.net
A2A_ARTIFACT_AZURE_CONTAINER=taskbay
```

All of them are in the [configuration reference](../reference/configuration.md#database-and-storage). Give web and workers the same values.

## Move the existing files

A new deployment can skip this. Run the copy where the directory and the new settings are both available. In containers the command is `copy-artifacts` in the worker image.

1. Set the new store's own settings, but leave `A2A_ARTIFACT_STORE` alone. Copy while Taskbay keeps running:

   ```bash
   npm run artifacts:copy -- --from filesystem --to s3
   ```

2. Stop the web and worker processes, so nothing writes to the old store.
3. Run the same command again. It copies only what was added since.
4. Check that it ends with `0 failed`. A file reported as damaged was already damaged in the old store: restore it from a backup and repeat, or accept that this one file cannot be read.
5. Set `A2A_ARTIFACT_STORE` to the new store and start web and workers.
6. Check that `GET /api/health/ready` answers `200` with `"artifacts":"ok"`, and open an artifact in the console.

Keep the old directory until you are satisfied. To go back, copy in the other direction with the same steps. See [`npm run artifacts:copy`](../reference/cli.md#npm-run-artifactscopy) for the flags.

## Backups and deletion

- Workers delete files that nothing uses; see [Unused files](../operations/running-and-workers.md#unused-files).
- The database and the files must match. Restore files from the same time as the database or later; see [Upgrading and backups](upgrading-and-backups.md#what-to-back-up).
- Bucket versioning and Azure soft delete protect against mistakes, but they also keep deleted content until it expires. Set a lifetime for old versions that fits your retention rules.

## When it fails

| Symptom | Cause | Fix |
| --- | --- | --- |
| Readiness has `"artifacts":"failed"` | The store cannot be reached or refuses access | The reason is in the log, prefixed `[agent-taskbay] readiness: artifact store:`. |
| `The s3 store cannot be used: Could not load credentials from any providers` | No identity and no `AWS_*` variables | Attach a role, or set the variables. |
| `Invalid A2A_ARTIFACT_STORE` or `... is required for the ... artifact store.` | A misspelled or missing setting | See [Settings](#settings). |
| `... must be a plain https URL.` | The account URL has a query, credentials or another protocol | Use only the account's address. |
