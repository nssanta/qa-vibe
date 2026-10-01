# Architecture

[English overview](../README.md) · [Обзор на русском](../README_RU.md) · [Testing](TESTING.md)

QA Vibe is a TypeScript monorepo for trusted QA operators. It separates scenario definitions, execution, stored results, and presentation. The current runtime is one Express control plane with Playwright child processes and MongoDB, rather than a distributed execution service.

## Components

```text
                         React + Vite panel
                                │
                     same-origin REST / SSE
                                │
                         Express control plane
                          /              \
                   MongoDB              Playwright processes
            configuration + queue        /              \
            snapshots + results    target application   artifact directory
                                        │
                              console / network / steps
                                        │
                              reporter → control plane
```

| Component             | Entry points and responsibilities                                                                                                                                      |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Panel                 | `packages/panel/src/App.tsx`, `sections/`, `components/`, and `api/`: project context, run history, catalog, editor, live execution, analytics, accounts, and settings |
| HTTP application      | `packages/control/src/app.ts` assembles Express. `server.ts` connects MongoDB, prepares defaults, starts the runner and schedulers, and manages shutdown               |
| API                   | `packages/control/src/http/api.ts` and `http/routes/`: validation, project-aware operations, run requests, artifacts, and integration endpoints                        |
| Persistence           | `packages/control/src/store/`: MongoDB collections, indexes, project/target configuration, run state, and shared types                                                 |
| Execution             | `packages/control/src/runner/`: queue claiming, execution selection, browser profiles, session materialization, event ingestion, subprocess lifecycle, and retention   |
| Scenario contracts    | `packages/catalog/src/`: shared Zod schemas, typed metadata, generic step definitions, catalog construction, pack manifests, and inventories                           |
| Browser engine        | `packages/e2e/`: Playwright projects, environment profiles, fixtures, step executors, authentication helpers, and reporters                                            |
| Optional integrations | `packages/control/src/llm`, `observability`, `schedules`, `webhooks`, `hitl`, `vault`, `visual`, and `testAssets`                                                      |

## Project and execution identity

A project owns target profiles and test-pack references. Targets describe the tested application's URLs, optional authentication conventions, environment, safety classification, and log-source configuration. Accounts, sessions, scenarios, and other project-aware records carry project identifiers.

A new database begins with a neutral, empty project. It does not automatically create a live product target or provide a working account. The local demo is a separate, deliberately seeded experience.

At enqueue time, run records can capture an immutable execution context and scenario snapshot: project, target, selected account/session, browser profile, pack versions, and scenario definitions. These snapshots let run history refer to the original execution inputs rather than whatever is selected or edited later.

The active project is currently stored as a shared control-plane setting. Project scoping is useful organization within a trusted workspace; it is not user identity, role-based access control, or tenant isolation.

### Stored-run compatibility

Upgrading does not delete stored project or run records, and saved results remain viewable. Unavailable pack versions and historical runs without an explicit execution context fail closed when execution is requested. A version is never silently mapped to a different pack, and an unscoped run is never redirected to the currently active target. Configure an explicit project/target and create a generic scenario or select an available pack for new work.

## Scenario sources

### Repository scenarios and manual review

Playwright specs can have adjacent `*.meta.ts` files using `defineScenario()`. Metadata describes IDs, titles, checks, suites, platforms, requirements, environment policy, and related services. The catalog builder scans the configured E2E metadata directories, adds a general web-review checklist, validates metadata and duplicate IDs, then writes `packages/catalog/catalog.json`. Review prompts cover responsive layout, keyboard navigation, form feedback, failure recovery, browser history, session boundaries, and accessible content.

Run `npm run catalog` after changing repository scenario metadata. Do not edit the generated catalog as the source of truth.

### Custom scenarios

The panel stores custom scenarios in MongoDB. Step shapes and labels come from the shared catalog package; Playwright implementations live in `packages/e2e/src/templates/registry.ts`.

Examples of generic steps include opening a page, finding or filling an element, checking text/URLs/counts, uploading a stored asset, and collecting visual evidence. The vocabulary is application-independent; scenarios supply the selectors and expected behavior for their target.

The step schema constrains structure, not all effects. In particular, `eval_js` intentionally executes a scenario author's JavaScript in the browser page. It can read or change page state with the active browser session. Known custom steps check spend/destructive permissions, and `eval_js` requires both. Generic click/key actions and arbitrary target behavior cannot be completely classified by those guards. Treat authors, generated drafts, and imported scenarios as executable input requiring review.

### Versioned source packs

`packages/catalog/src/packs.ts` registers `generic-web@1` and `atlas-demo@v1`. The generic pack supplies the visual builder's step vocabulary. The Atlas pack demonstrates versioned source execution using the synthetic Atlas Store fixture included in this repository.

The Atlas runtime is `packs/atlas-demo/source-v1`; its inventory is `packs/atlas-demo/inventory-v1.json`. It exposes the Playwright project `atlas` and three checks: homepage smoke, order-form persistence, and navigation. The pack needs a web target, no account credentials, and no application-specific DSL extensions. Its original source is distributed under the repository's MIT license.

Manifests describe runtime location, project names, endpoint/credential requirements, safety capabilities, source identity, and inventory. A queued run records the selected pack version. Selection resolves inventory entries rather than accepting arbitrary Playwright command-line arguments. A manifest's test count describes its contents, not a measured pass rate.

Use the [Atlas pack guide](../packs/atlas-demo/README.md) for its exact contract. Pack audit and sync tooling require explicit manifest/source inputs; do not infer an external target or repository from a pack name.

### Browser sessions

A generic guest run starts with empty browser state. An authenticated run must identify the exact selected session snapshot; an unrelated previously captured session is never silently adopted.

The optional capture helper opens a headed browser at `QA_CAPTURE_URL` so the operator can sign in through the target's normal UI. `QA_CAPTURE_OUT` selects the storage-state output, with `.auth/session.json` under `QA_AUTH_DIR` as the default. The operator types `SAVE` and presses Enter to confirm capture; `QA_CAPTURE_READY_SELECTOR` can wait for a visible element without replacing that confirmation, and `QA_CAPTURE_TIMEOUT_MS` bounds the session (default 300000 ms). This flow does not assume a particular password endpoint, identity provider, or application backend. Captured state is sensitive and belongs in ignored runtime storage; the helper does not automatically upload it to the vault. See the [E2E guide](../packages/e2e/README.md) for the complete variable names and command.

## Run lifecycle

1. The panel or API selects a project, target, scenarios or pack inventory, browser configuration, and any test session
2. The control plane validates the request and places a run in the MongoDB queue with its execution identity
3. The runner claims queued work, prepares the selected runtime and session files, then starts Playwright subprocesses
4. Reporters send progress and test/step events back to the control plane; MongoDB keeps run state and the chronological event log
5. Playwright writes result files and supported artifacts to the run directory. The control plane normalizes results and serves them to the panel
6. Completion can trigger configured webhooks and optional diagnosis. Retention removes older artifacts and associated event data according to configured policy

Supported run states distinguish queued/running work from passed, failed, stopped, and infrastructure-error outcomes. A stopped or failed process is not equivalent to a completed passing test suite.

### Scheduled runs

Schedules retain a concrete project/target execution context. The selected target must match the requested environment; if several targets share that environment, a specific target ID is required. Enabling a live-target schedule requires explicit confirmed safety mode. Changing its target or execution selection requires reevaluating that approval.

Older schedules without a captured execution context must be reviewed and saved again before they can fire. They must not silently execute against whichever project is currently active.

The default control plane starts execution itself. `Dockerfile.runner` and the runner Compose profile are supporting packaging, not an independently managed distributed queue-worker topology.

## Live view and investigation

The live hub relays browser frames and interaction data between the runner and panel. Its Chromium CDP-based capture path has different support constraints from an ordinary headless run; do not assume live view works identically for every browser engine.

Run detail brings together status, test results, step events, and available artifacts. Console/network evidence and server logs depend on capture configuration and source availability. Traces, screenshots, and videos are generated according to Playwright settings; absence of an artifact should not be interpreted as proof that nothing happened.

Analytics cover previous/golden-run comparisons, trends, flaky signals, known-issue annotations, and visual baselines. These describe recorded runs and may have small or incomplete samples. Known-issue annotations do not turn a failing test into a passing one.

## API surface

The main API prefix is `/api/v1/qa`. Useful areas include:

| Area                    | Representative routes                                                            |
| ----------------------- | -------------------------------------------------------------------------------- |
| Operational status      | `/health`, `/healthz` (outside the API prefix); `/ready`, `/version` (inside it) |
| Workspace configuration | `/projects`, `/projects/active`, `/browser-profiles`                             |
| Test definitions        | `/catalog`, `/custom-scenarios`, `/test-packs`                                   |
| Execution               | `/runs`, `/runs/:seq`, `/runs/:seq/stop`, `/runs/:seq/log`, `/runs/:seq/live`    |
| Investigation           | `/runs/:seq/diff`, `/runs/:seq/golden`, `/trends`, `/flaky`, `/known-issues`     |
| Operator participation  | `/hitl`, `/hitl/pending`, `/hitl/:id/answer`                                     |
| Optional AI             | `/ai/step-templates`, `/ai/draft`, `/ai/diagnose`                                |

Use the route implementations and tests as the detailed request/response contract. `/health` is a liveness check, not proof that every integration or test target is ready.

## Configuration and data

The control plane reads environment variables in `packages/control/src/config.ts`. It does not automatically read the root `env.example`; deployment tooling or the calling shell supplies values. The E2E package separately loads its optional `.env`, without overriding already supplied environment variables; `QA_LOAD_ENV=0` disables this for isolated harnesses. `QA_AUTH_DIR` selects isolated session storage.

Important configuration groups:

- `PORT`, `QA_PANEL_ACCESS_MODE`, `QA_LISTEN_HOST`, and `INTERNAL_SECRET`: HTTP access boundary
- `QA_MONGO_URI` and `QA_DB_NAME`: persistent state
- `QA_E2E_DIR`, `QA_PANEL_DIR`, and `QA_ARTIFACTS_DIR`: runtime and build locations
- `QA_RETENTION_RUNS` and `QA_MAX_CONCURRENT_RUNS`: retention and runner capacity
- `QA_BROWSER_EXECUTABLE_PATH`: optional operator-selected Chromium binary for managed installations
- `QA_VAULT_KEY`: persistent vault encryption key, 32 bytes encoded as 64 hexadecimal characters
- `QA_LLM_*`, `QA_LLM_CUSTOM_HOST_ALLOWLIST`, and optional web-fetch settings: external model/browser-assistance integrations
- `QA_TEST_ASSETS_DIR` and `QA_FIXTURE_SANDBOX_URL`: stored fixtures and optional generated-file service

Artifacts and temporarily materialized sessions exist on disk. Database backups alone are not a complete backup of reports, test assets, or the vault key. Store keys separately and plan backup/retention around the actual configured directories.

## Trust boundaries

### Operator access

Local development is for loopback access. Local mode defaults to binding `127.0.0.1`; proxy mode defaults to `0.0.0.0`. The explicit `QA_LISTEN_HOST` override supports private container networking; using `0.0.0.0` in local mode provides no token authentication and is safe only behind an intentionally private boundary such as a loopback-only Docker port mapping. A shared installation requires its own authenticated gateway, TLS, and network policy. In proxy mode, the gateway supplies the internal service secret on the server side. Do not place that secret in frontend configuration, URLs, screenshots, or public logs.

This application does not provide a complete public-facing, multi-tenant security layer. A browser test runner with trusted sessions should not be exposed as an unauthenticated internet service.

### Secrets and artifacts

Vault encryption uses AES-256-GCM when configured with a valid key. The isolated demo generates a fresh disposable key for its temporary workspace; persistent installations must configure and preserve their own `QA_VAULT_KEY`. Supported local plaintext mode is a convenience for disposable development, not protection for real credentials. Preserve the encryption key across restarts; generating a new one does not decrypt old records.

Reports, traces, screenshots, logs, and generated files may contain sensitive application data. Masking a credential in the panel does not sanitize every artifact created by the target application.

### Target and model access

Browser actions run against configured targets and can use stored sessions. Navigation constraints and safety checks reduce mistakes, but they do not guarantee that arbitrary product code or scenario steps cannot mutate data or spend money. Use least-privileged test accounts and isolated target environments.

LLM drafting/diagnosis can transmit scenario text, page context, and failure evidence to the configured provider. Generated drafts require review. An LLM endpoint is optional; the core catalog, panel, and test execution do not require one.

### Generated-file service

The optional fixture broker creates constrained, temporary Docker jobs for generated files. Job controls include resource limits, no network, a read-only root filesystem, and a non-root user. The broker itself mounts the host Docker socket, which is privileged access. Keep it on a private boundary and review this operational risk before enabling it. It is not needed for the standard local demo.

## Current boundaries

- Browser emulation is not certification on physical iOS/Android devices
- Atlas checks describe the bundled fixture; other applications need their own scenarios and assertions
- Shared active-project state is not designed as per-user multi-tenant state
- Unit tests, fixture-based platform browser tests, authorized application tests, and optional integration/deployment checks are separate validation layers
- Source packs are trusted executable code, so inspect their provenance and behavior before registering them
