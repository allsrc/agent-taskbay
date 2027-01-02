# Deployment model: tenancy and licensed features

> For operators and evaluators who need to know how many organizations one Taskbay deployment serves, how that is chosen, and how features that may need a license later are kept apart from the open core.

A Taskbay deployment has a shape that is fixed when it starts, from its environment: how many organizations it serves (its **tenancy**) and which **licensed features** it may use. A request never changes either. This page explains both and what exists today.

## Before you start

- What an organization is: [Identity and access](identity-and-access.md#organizations-roles-teams-and-grants).
- Every variable named here is in the [configuration reference](../reference/configuration.md#deployment-shape).

## Tenancy

| Mode | `A2A_TENANCY` | What it means | Status |
| --- | --- | --- | --- |
| Single | `single` (the default) | One organization per deployment. With OIDC it is the organization named by `A2A_AUTH_ORGANIZATION_SLUG`; with development sign-in it is `local`. | Built. The only mode this version runs. |
| Multi | `multi` | One deployment serves several organizations, each with its own people, agents, tasks and audit trail. | Reserved. The web process and the worker refuse it at start. |

To serve several customers today, run one deployment per customer: its own web and worker processes, database, artifact directory and vault keys. Each customer's data and agent credentials are then separated by infrastructure, not only by code, and each deployment can sit in the region its customer needs. The [container image](../guides/container-deployment.md) is the same for every deployment; only the environment differs.

### Why multi-tenancy is reserved rather than missing

The data layer is already organization-scoped. Every stored row carries an organization, every request resolves the organization from the signed-in membership, and a browser cannot choose one. Database tests store agents and work for a second organization and check that it stays separate (for example `repositories.db.test.ts`, `inbox.db.test.ts`, `notifications.db.test.ts`), but they run with two organizations, not many.

What is not built is everything a shared deployment needs around that:

- Sign-in that resolves the organization from the request (for example from the host name), instead of from one configured slug.
- Per-organization settings that are deployment-wide today: the outbound origin allowlist (`A2A_ALLOWED_AGENT_ORIGINS`), the notification webhook if it is set with variables (`A2A_NOTIFY_WEBHOOK_*`), the seeded agents (`A2A_REGISTERED_AGENTS`) and the vault key ring.
- Per-organization rate limits, and a way to create an organization other than `npm run auth:provision`.
- Isolation tests that run with many organizations at once.

Until those exist, `A2A_TENANCY=multi` stops the deployment rather than running a shared service with deployment-wide settings. Choosing the mode is an operator's decision at deploy time; no setting in the console changes it.

## Licensed features

Some features planned for hosted and enterprise use may later need a license key. Taskbay keeps a fixed catalog of them in code, `LICENSED_FEATURES` in `src/server/domain/deployment.ts`, so each one is gated by one check from the day it is built:

| Feature | Identifier |
| --- | --- |
| Serve several organizations from one deployment | `multi-tenancy` |
| SAML single sign-on | `sso-saml` |
| SCIM 2.0 user and group provisioning | `scim` |
| Roles from identity-provider groups | `group-role-mapping` |
| Audit export to a SIEM with a signed hash chain | `audit-streaming` |
| Per-organization retention and purge | `retention-policies` |
| Customer-managed KMS keys for the vault and storage | `customer-managed-keys` |
| Time-boxed support access that the customer approves | `support-access` |

None of these features is built yet. Everything Taskbay does today is outside the catalog and is never gated.

**Licensing is not enforced in this version.** There is no license variable and no key verification. Every catalog entry reports as available, so nothing changes for anyone running Taskbay. When a feature from the catalog is built, its entry points call `requireFeature("<identifier>")` before they run. That call does nothing while licensing is not enforced. A later release can add a license verifier that returns the features a key grants; from then on the same call answers `403` with `This deployment's license does not include <feature>.` for a feature the key does not grant. The check is covered by `src/server/domain/deployment.test.ts`.

## Limits

- One organization per deployment. `multi` is refused.
- No license key, no verification and no enforcement yet; the catalog only reserves names.
- The tenancy mode and entitlements are read at start. Restart to change them.

## Related

- [Container deployment](../guides/container-deployment.md)
- [Production deployment](../guides/production-deployment.md)
- [Identity and access](identity-and-access.md)
- [Configuration reference](../reference/configuration.md#deployment-shape)
