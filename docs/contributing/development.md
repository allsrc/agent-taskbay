# Development setup

> Who this is for: someone who wants to change Agent Taskbay. You will have it running from source, know which test layer to use, and know the code boundaries your change must respect.

## Before you start

- Node.js 22.19.0 or newer. `.nvmrc` pins `22.19.0`, which is what CI uses; `package.json` requires `>=22.19.0`.
- npm. No database server and no `.env` file are needed for development.
- For PostgreSQL tests: Docker or any disposable PostgreSQL server (CI uses `postgres:18-alpine`).

## Run it

```bash
git clone https://github.com/allsrc/agent-taskbay.git
cd agent-taskbay
npm ci
npm run dev
```

The console is at `http://localhost:3002`. `npm run dev` uses embedded PGlite under `.data/`, applies migrations on start (`A2A_AUTO_MIGRATE`), and signs you in as a labelled development administrator. Copy `.env.example` to `.env.local` to change settings; see the [configuration reference](../reference/configuration.md).

### Where the database is

| How you start it | Database | Migrations | Sign-in |
| --- | --- | --- | --- |
| `npx agent-taskbay` (or `node bin/agent-taskbay.mjs` after `npm run build`) | PGlite in `~/.agent-taskbay/pglite` (`--data-dir` or `A2A_DATA_DIR` to change), with generated secrets and artifacts beside it | Applied on start, after a backup of an existing database | Local development administrator, loopback only |
| `npm run dev` | PGlite in `.data/pglite` under the repository (`A2A_PGLITE_DATA_DIR` to change) | Applied on start | Local development administrator |
| `npm run db:migrate`, `npm run auth:provision` and the other scripts | The same folder `npm run dev` uses, unless you set `A2A_*` variables | `db:migrate` applies them | Not applicable |
| PostgreSQL (`A2A_DATABASE_PROFILE=postgresql`, `A2A_DATABASE_URL`) | Your server | Explicit `npm run db:migrate`, unless `A2A_AUTO_MIGRATE=true` | OIDC |

PGlite allows one owner. Taskbay now takes a lock file beside the folder (`<folder>.lock`), so a second process, such as `npm run db:migrate` while `npm run dev` is running, stops with "already open in another process" instead of sharing the folder. Stop the dev server before running a script against its database, or point the script at a different folder.

If the folder is damaged (typically by a process killed while writing, or by two processes opening it before the lock existed), opening it fails with "could not be opened (PGlite aborted)". Taskbay does not delete or move it for you, because it holds your data. Move the folder aside (`mv .data/pglite .data/pglite.damaged`), start again to get a fresh one, and keep the old one if you need to recover anything. Stop the dev server with Ctrl+C rather than killing it.

To give it agents, start the sample ones in a second terminal and register a printed Agent Card URL in the console:

```bash
node scripts/fixture-form-agent.mjs 4010
```

To check how chat shows content an agent labels with the wrong media type, run `node scripts/fixture-content-agent.mjs 4011` and register
`http://127.0.0.1:4011/card.json`; see the [CLI reference](../reference/cli.md#fixture-agent-script).

Open the dev console on `localhost` or `127.0.0.1`; both work (`allowedDevOrigins` in `next.config.mjs`). Any other host name needs adding there, or the page loads but never becomes interactive and the dev server logs "Blocked cross-origin request to Next.js dev resource".

If `npm run dev` fails on an in-use port, something else holds 3002 (the script fixes the port). If it fails with a database error, another process probably owns the PGlite directory; PGlite allows one owner.

## Check your change

```bash
npm run check
```

That runs, in order: `lint`, `typecheck`, `test`, `test:db`, `db:migrate`, `db:schema:check`, `build`, `test:http`. You can run the parts alone:

| Command | Layer | Notes |
| --- | --- | --- |
| `npm run lint` | ESLint | |
| `npm run typecheck` | TypeScript (`tsc --noEmit`) | Works on a fresh checkout, without a build. It does not cover the plain `scripts/*.mjs`. |
| `npm test` | Unit tests (Vitest project `unit`): every test file except `*.db.test.*` | Pure logic, components, adapters with fakes. `npm run test:coverage` adds coverage. |
| `npm run test:db` | Database contract tests (Vitest project `db`): every `*.db.test.*` | Run on PGlite; also on PostgreSQL when `A2A_TEST_POSTGRES_URL` is set. Single worker, 30 s timeout for tests and hooks. |
| `npm run db:schema:check` | Migrations match the entities | Run `npm run db:migrate` first, as `check` does. |
| `npm run build` | Production build (webpack) | |
| `npm run test:http` | End-to-end HTTP suites (`scripts/verify-*-http.mjs`) | Needs the production build. Starts fixture agents and real production servers, and restarts them. Slow. The steering suite loads the shared browser restart helpers through `tsx` to check retry identity and attachment restoration against real HTTP commands. |
| `npm run test:keycloak` | Sign-in against a real provider (`scripts/verify-keycloak-http.mjs`) | Not part of `check`. Needs the production build and a running Keycloak. See [Keycloak](#keycloak). |
| `npm run test:load` | Load test (`scripts/load-events.ts`) | Not part of `check`. See [Load test](#load-test). |
| `npm run verify:package` | Packs the project, installs the tarball into an empty directory, launches it | Needs network access to install dependencies. |

A test belongs to a group by its file name (`vitest.config.ts`): a database-backed test goes in a `*.db.test.ts` file under `src/` and is found by itself. A new HTTP suite must be added to the `test:http` chain in `package.json`.

The shadcn generator is a development dependency: builds compile its stylesheet into the console; published installations do not need the generator. Run `npm audit --omit=dev` for runtime dependencies and `npm audit` separately for development tooling. Dependency patch reviews keep the MikroORM packages on the same version and align `eslint-config-next` with Next.js.

### PostgreSQL

CI sets `A2A_TEST_POSTGRES_URL`, `A2A_DATABASE_PROFILE=postgresql` and `A2A_DATABASE_URL`. To reproduce locally:

```bash
docker run -d --name taskbay-pg -e POSTGRES_PASSWORD=postgres -p 55432:5432 postgres:18-alpine
```

```bash
export A2A_TEST_POSTGRES_URL=postgresql://postgres:postgres@127.0.0.1:55432/postgres
```

The test account must be able to create and drop temporary databases. Use a disposable server, never a real one.

The `verify` and `package` jobs run on Linux. A `keycloak` job signs in through a real Keycloak. A `python` job installs `sdk/python` and runs its unit tests. An informational `platforms` job also runs lint, the type check, the unit tests, the embedded-database lock and people tests, and the production build on macOS and Windows; it is allowed to fail without blocking a merge until it has proved stable. The Python helper needs Python 3.10 or newer; CI uses 3.12.

### Object storage emulators

CI runs the artifact store contract against S3 and Azure emulators. To run it locally, start both and run the test:

```bash
docker run -d -p 127.0.0.1:7070:7070 --entrypoint sh ghcr.io/versity/versitygw:v1.12.0 -c 'mkdir -p /data && exec versitygw --access taskbay --secret taskbay-secret posix /data'
docker run -d -p 127.0.0.1:10000:10000 mcr.microsoft.com/azure-storage/azurite:3.38.0 azurite-blob --blobHost 0.0.0.0 --skipApiVersionCheck
export A2A_TEST_S3_URL='http://taskbay:taskbay-secret@127.0.0.1:7070'
export A2A_TEST_AZURE_URL='http://devstoreaccount1:Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq%2FK1SZFPTOtr%2FKBHBeksoGMGw%3D%3D@127.0.0.1:10000/devstoreaccount1'
npx vitest run src/server/adapters/blob
```

The Azure key is the emulator's published one, the same on every machine.

### Keycloak

`verify-identity-http.mjs` signs in through a small provider written for the test. The `keycloak` job in CI does it with a real one. To run it locally you need Docker, `openssl` and a production build:

```bash
npm run build
bash scripts/keycloak/start.sh /tmp/taskbay-keycloak
NODE_EXTRA_CA_CERTS=/tmp/taskbay-keycloak/ca.pem A2A_KEYCLOAK_ISSUER=https://localhost:8443/realms/taskbay npm run test:keycloak
docker rm -f taskbay-keycloak
```

`start.sh` makes a private certificate authority, starts Keycloak on ports 8443 and 9000 of the loopback address and imports `scripts/keycloak/taskbay-realm.json`. The accounts and passwords in that file exist only in the container.

### Load test

`npm run test:load` measures what one more event costs for a task that already holds 100, 1,000 and 10,000 of them, as artifact chunks and as status messages. It fails when the largest costs more than twice the smallest. Run it after changing ingestion or the projector, against PostgreSQL:

```bash
A2A_TEST_POSTGRES_URL=postgresql://postgres:postgres@127.0.0.1:55432/load_test npm run test:load
```

The database must exist, have `test` in its name, and be disposable: the script drops and recreates the schema. Without the variable it uses a temporary PGlite directory. Reference medians on one development machine with PostgreSQL 16, before and after the projector saved its state:

| Stored events | Chunk, before | Chunk, after | Message, before | Message, after |
| --- | --- | --- | --- | --- |
| 100 | 48 ms | 31 ms | 61 ms | 23 ms |
| 1,000 | 108 ms | 30 ms | 296 ms | 25 ms |
| 10,000 | 706 ms | 35 ms | 11,749 ms | 23 ms |

### Test and verification variables

These are for the repository's tests and verification scripts, so they are not in the [configuration reference](../reference/configuration.md).

| Variable | Used by |
| --- | --- |
| `A2A_TEST_POSTGRES_URL` | Database tests (`npm run test:db`), the load test and HTTP verification scripts; a PostgreSQL URL for a disposable test database. |
| `A2A_TEST_S3_URL`, `A2A_TEST_AZURE_URL` | The artifact store contract in `npm test`: an emulator's URL with its test key as user name and password. Without them only the filesystem store is tested. See [Object storage emulators](#object-storage-emulators). |
| `A2A_HTTP_TEST_PROFILE`, `A2A_IDENTITY_HTTP_TEST_PROFILE`, `A2A_HTTP_TEST_KEEP_SERVER` | `scripts/verify-*-http.mjs` |
| `A2A_*_HTTP_TEST_PORT` (`A2A_HTTP_TEST_PORT`, `A2A_AGUI_HTTP_TEST_PORT`, `A2A_A2UI_HTTP_TEST_PORT`, `A2A_FORMS_HTTP_TEST_PORT`, `A2A_DECISIONS_HTTP_TEST_PORT`, `A2A_IDENTITY_HTTP_TEST_PORT`, `A2A_WORKFLOW_HTTP_TEST_PORT`, `A2A_NOTIFICATIONS_HTTP_TEST_PORT`, `A2A_AGENT_APPROVALS_HTTP_TEST_PORT`, `A2A_PHASE6_EXIT_HTTP_TEST_PORT`, `A2A_DISCOVERY_HTTP_TEST_PORT`, `A2A_STEERING_HTTP_TEST_PORT`, `A2A_EXTENDED_CARD_HTTP_TEST_PORT`, `A2A_PYTHON_SDK_HTTP_TEST_PORT`) | Port overrides for the matching script. `verify-python-sdk-http.mjs` also needs Python 3.10 or newer on `PATH` (`PYTHON` to choose the interpreter). |
| `A2A_KEYCLOAK_ISSUER`, `A2A_KEYCLOAK_HTTP_TEST_PORT` | `scripts/verify-keycloak-http.mjs`: the realm URL (required) and the console's port. |
| `A2A_CHANNEL_TEST_ORIGIN` | The application, for tests only: one address on this computer that stands in for Slack and every other platform. It and `A2A_AUTH_ORIGIN` must be loopback addresses, or the application does not work. A production build also needs `A2A_ALLOW_PRIVATE_NETWORKS=true` to reach it. |
| `A2A_SERVICE_FIXTURE_DIR` | `scripts/verify-service-security.mjs` |
| `A2A_PACKAGE_TARBALL` | `scripts/verify-package.mjs`: reuse an existing tarball. |

## Repository layout

| Path | Contents |
| --- | --- |
| `src/app/` | Next.js routes: pages, and HTTP handlers under `src/app/api/` |
| `src/components/`, `src/store/`, `src/hooks/`, `src/lib/` | UI, client state and browser helpers |
| `src/shared/` | Pure code and types that the server and the browser both use: content, cards, forms, A2UI, task views, extension addresses |
| `src/components/ui/`, `patterns/`, `theme/`, `navigation/`, `brand/`, `src/styles/globals.css` | The http2xx design system (see [User interface](#user-interface)) |
| `src/server/domain/` | Domain models and rules; no framework or database imports |
| `src/server/application/` | Use cases and services behind ports |
| `src/server/adapters/` | Implementations: `db` (MikroORM, migrations), `a2a` (gateway, card checks), `outbound-http` (safe fetch, URL checks), `auth`, `blob`, `live`, `notify`, `slack`, `email`, `agui` |
| `src/server/runtime/` | Wiring of use cases to adapters per request |
| `src/server/http/` | Helpers for route handlers: sign-in and who is acting (`authenticated-route.ts`), reading JSON, error and conditional responses |
| `src/server/workers/` | Background loops (commands, subscriptions, push, reconciliation, decisions, notifications, freshness, maintenance) |
| `bin/` | The `agent-taskbay` launcher |
| `Dockerfile`, `deploy/` | The web and worker images, the worker image's entrypoint, and the Compose project; CI's `container` job builds and starts them. `deploy/helm/agent-taskbay` is the Helm chart; CI's `helm` job lints it and installs it on kind (`deploy/helm/ci/`). `scripts/build-worker.mjs` compiles the worker for its image; a new script the worker image should run is added there and to `deploy/worker-entrypoint.sh` |
| `sdk/python/` | Experimental helper that serves an A2A agent and can ask for an approval. Not the console client SDK. |
| `examples/` | `python-requests-taskbay` is an agent built with that helper. The LangGraph, CrewAI, and ADK directories are sketches and do not connect. |
| `scripts/` | Operator CLIs (`*.ts`), fixture agents (including the controllable `fixture-scenario-agent.mjs`, see the [CLI reference](../reference/cli.md#fixture-agent-script)), and `verify-*` end-to-end checks |

## Boundaries

Every file under `src/` belongs to one layer, and a layer may import only what this table lists. `npm run lint` enforces it (`eslint.boundaries.mjs`), and `src/architecture.test.ts` checks that every file is in a layer, that no modules import each other at run time, and that the imports in `scripts/` point at files that exist.

| Layer | May import | Packages |
| --- | --- | --- |
| `src/shared` | `src/shared` | None |
| `src/server/domain` | Domain, `src/shared` | None |
| `src/server/application/ports` | Domain, ports, `src/shared` | None |
| `src/server/application` (services) | Domain, application, `src/shared` | `node:crypto` and `zod` only |
| `src/server/adapters/<kind>` | Domain, ports, `src/shared`, its own kind, `adapters/outbound-http` | Any; MikroORM only in `db` |
| `src/server/runtime` | Everything in `src/server` except workers and HTTP helpers, and `src/shared` | Any |
| `src/server/workers`, `src/server/http` | Domain, application, `src/shared`, runtime, its own folder | No MikroORM |
| `src/app/api` (routes) | Domain, application, `src/shared`, runtime, `src/server/http`, other routes | No MikroORM |
| `src/app` (pages) | UI, `src/shared`, and runtime in server components only | No MikroORM |
| `src/components`, `src/hooks`, `src/store` | UI, `src/lib`, `src/shared` | No server packages |
| `src/lib` | `src/lib`, `src/shared` | No server packages |

Domain, application, ports and `src/shared` also never use `process`: read a setting in runtime or an adapter and pass it in. Write types as a top-level `import type`, and the path of an `import()` as a plain string: the rules cannot see any other form, so lint refuses it. Tests are exempt.

There is no list of exceptions: do not add a suppressions file or an `eslint-disable`. Four more rules are checked the same way:

- **Nothing travels hidden along a request.** `node:async_hooks` is refused in `src/`. Pass the actor as an argument.
- **Who may act is a short list.** Only the files named in `src/architecture.test.ts` may use `systemActor`, `personActor` or `provisionIdentity`; tests and `scripts/verify-*` may too. A new entry is a new way to act, so review it as one.
- **Screens and components never call `fetch`.** Use `apiFetch`, or a helper in `src/lib`.
- **Every button in a `<form>` says its type**, and every form has a button with `type="submit"` (or an `id` that a submit button outside it names in `form`). The console's `Button` is `type="button"` unless told otherwise, so a form without one never submits.

- New persistence goes behind a port with an adapter.
- Every route except the health, metrics, sign-in and webhook ones is wrapped in `authenticatedRoute(permission, handler, surface)` from `src/server/http/authenticated-route.ts`. The handler gets the signed-in person as its third argument, a `PersonActor`. `surface` says how people reach the route (`web`, or `ag-ui`) and is stored with audit entries.
- Code that acts for Taskbay itself, such as a worker, uses `systemActor(reason)` with a reason from the list in `src/server/application/ports/actor.ts`. `accessFor(em, actor)` in `src/server/runtime/access.ts` loads what an actor may see and do; pass the result to `createPersistenceRepositories(em, access)`. Without it there is no `tasks` and no `taskLinks`. The other repositories do not check anything: check access before you use them.
- A runtime function that reads or changes data for a person takes the `PersonActor` as its first argument and loads access inside. A function that is polled loads it on every call, and a stream before everything it sends. Check the role inside the function too, not only in the route. Add it to the table in `src/server/adapters/db/actor-access.db.test.ts`; that test fails for a function or a runtime file that is missing.
- An error reaches the person who asked only if it has a `status`, or is an `ExplainedError` (`src/server/domain/explained-error.ts`), whose text you wrote for them. Any other error becomes a fixed text and a line in the server log. Never log an error object: a database error carries its query and values.
- A new kind of audit entry is added to `src/shared/audit-actions.ts` first. The type check then asks for its sentence in `src/lib/audit.ts`.
- Migrations are additive. Create one with `npm run db:migration:create`. Migrations are numbered, not timestamped: the generator names the next one `Migration<nnnn>_<name>`. The generator writes a CommonJS `.cjs` file; rename it to `.js` and change it to ESM (`import { Migration } from "@mikro-orm/migrations"` and `export class …`), as `Migration0001_Baseline.js` and `Migration0002_TaskDiscovery.js` are, so migration names are recorded the same way. Raise `DB_SCHEMA_VERSION` in `src/server/adapters/db/schema-version.ts` to that number in the same change (a test fails otherwise). Do not edit a released migration, the baseline included.
- Browser code never receives agent credentials; credentials are resolved on the server.
- Security-relevant changes (authentication, credentials, outbound requests, webhooks, artifacts) update the [threat model](../security/threat-model.md) and add a regression test.

## User interface

The console uses the http2xx design system: Tailwind 4 with Base UI primitives, tokens in `src/styles/globals.css`, and a light and dark theme stored under `agent-taskbay-theme`. Rules when you change the UI:

- Take colors from the semantic tokens (`bg-card`, `text-muted-foreground`, `text-brand-text`, `bg-signal`). Do not write hex values, `oklch()` or Tailwind palette classes.
- Text colors must read at 4.5:1 on every surface, in both themes. Fix a color in the tokens, not where it is used; `src/styles/contrast.test.ts` measures them. `signal` and `attention` are for dots only, `brand-strong` is the blue behind small text.
- Status colors are tones (`brand`, `success`, `warning`, `danger`, `info`, `neutral`). `Pill` colors its border and text by its tone. Task and approval states map onto the tones in `src/shared/task-view.ts` and `src/lib/approvals.ts`.
- Use the existing primitives and patterns; the table below says which. Buttons that navigate use `buttonVariants` on a link; Base UI has no `asChild`, it uses `render`.
- Components in `ui/`, `patterns/`, `theme/` and `navigation/` come from the design system. Add product-specific components next to the feature that needs them. The one addition to `ui/` is `NativeSelect`, for plain forms that read values with `FormData`. The repository keeps only what a screen uses: delete a shared component when its last user goes, and get a missing primitive with the shadcn generator. A file in `ui/` stays whole, as the generator wrote it.
- Screens are built from `src/components/console/`. `Page` is a full page (design-system header, width-limited container). `MasterDetail`, `ListPane`, `ListRow` and `ListStatus` build list-and-detail screens (Work, Home, Agents). Do not hand-roll a scroll container.
- Layout is responsive by default. From `md` up the screen fills the viewport and each pane scrolls on its own. On a phone the document scrolls, the top bar shows a back button for detail screens (see `parentOf` in `app-shell.tsx`) and the tab bar stays fixed. Check a new screen at phone width, and make sure nothing makes the page scroll sideways. A scroll region you add yourself needs `relative`: a visually hidden label inside it would otherwise stretch the document into a second scrollbar.

| You need | Use |
| --- | --- |
| Data from Taskbay that stays live | `useServerResource(url)`, or `usePagedResource(url)` for a list with "load more" (`src/lib/`). The second reads every open page again after a change, so no row is lost between pages. |
| To send something, or read once | `apiFetch(url, { json, idempotencyKey })` from `src/lib/api-fetch.ts`, never `fetch`. It throws a `CommandFailureError` with the server's message, `kind` and `status`. |
| To handle an ended session | Nothing. Both report a 401 as the `SESSION_ENDED` window event, and the shell offers to sign in again on the same screen. It takes the offer back once the person is signed in again, for example in another tab. |
| A date | `formatDateTime`, `formatDate`, `relativeTime` or, inside a sentence, `ago` from `src/lib/format-time.ts`. Never format one yourself, and never cut a date out of ISO text: that is the date in UTC. |
| The signed-in person's user ID, name and role | `useSession()`. For wording only; the server decides. |
| To ask before acting | `useConfirm()` with `destructive` (removes or stops something) or `irreversible` (cannot be undone). Either starts the focus on **Cancel**. |
| Any other dialog | `ResponsiveDialog`: a dialog on a desktop, a sheet on a phone. To start in a field, pass its ref as `initialFocus`. Do not use `autoFocus`: closing the dialog would then not return the focus to the button that opened it. |
| To decide an approval | `useDecision(requestId, onChanged)` from `src/components/approvals/use-decision.tsx`: the confirmation, the idempotency key and what went wrong. What a person may do comes from the server as `viewer`; `whyNotYou` words it. |
| To show a text that an agent or a person wrote | `TheirText` for a paragraph, `<bdi>` for a name or a title inside a line of ours, `isolate(text)` from `src/shared/isolate.ts` where that line is plain text, and `oneLine(text)` from `src/server/domain/card-view.ts` in a message that leaves Taskbay. Give a field that they type in `dir="auto"`. Otherwise a Hebrew or Arabic text takes the direction of the page and can read as something else. |
| The values of a form | `valueRows` from `src/lib/form-values.ts` with `ValueList`: the words of the form, and beside them what is sent where that differs. |
| The name of a task | `taskTitle(task)`, or `untitledTask(taskId)` where there are no messages. |
| Filters | `FilterChips`. Without `multiple` exactly one stays chosen. |
| A name for the screen | `Page`, `PageHeader` or `ListPane` with a `title`. They set the browser tab, the phone's top bar and what a screen reader announces, also when the title comes later with the data. Elsewhere render `ScreenTitle`. Do not export `metadata.title` or render `<title>`. |
| To change the address without a navigation | `window.history.replaceState`, but never while `isNavigating()` from `src/lib/pending-navigation.ts`: Next.js would drop the navigation under way. |
| Nothing to show, or a message | `EmptyState` from `src/components/a2a/primitives.tsx`, `Callout`, or `ListStatus` in a list. When it is the whole screen, `heading="h1"` gives the screen its main heading and its name. |
| A person | `PersonAvatar` beside the name. For an agent `AgentAvatar`. |
| What became of an approval | `useLastApproval` from `src/components/approvals/use-last-approval.ts`: not given, or given and on its way to the agent. |
| A different layout by width | CSS first. In code `useIsDesktop()` (768 px and up) or `useIsWide()` (1024 px and up). |

- A screen that throws is replaced by `src/app/error.tsx`, and by `src/app/global-error.tsx` when the shell itself throws. `src/app/loading.tsx` shows while a screen is on its way. Because it starts the response early, `redirect()` in a page answers 200 and moves on in the browser: put a fixed redirect in `redirects()` in `next.config.mjs`.

## Next.js caveat

This project uses a Next.js version with breaking changes from older releases. Before changing Next.js code, read the relevant guide in `node_modules/next/dist/docs/` (as `AGENTS.md` says), and heed deprecation notices. Development uses Turbopack; the production build uses webpack (`next build --webpack`) so the package can ship through npm.

## When it fails

| Symptom | Likely cause |
| --- | --- |
| `test:http` fails at start | No production build; run `npm run build` first (`check` does) |
| `db:schema:check` reports drift | Entities changed without a migration; run `npm run db:migration:create` |
| Service-security suite cannot make certificates | `openssl` is missing from PATH |
| PostgreSQL contract runs do not happen | `A2A_TEST_POSTGRES_URL` unset or the server is unreachable |

## Related

- [Documentation guide](documentation.md)
- [CONTRIBUTING.md](../../CONTRIBUTING.md)
- [CLI reference](../reference/cli.md)
