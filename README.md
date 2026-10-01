# QA Vibe

### Browser testing, with the whole investigation in one workspace

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js 24+](https://img.shields.io/badge/Node.js-24%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![TypeScript 5.9](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Playwright 1.62](https://img.shields.io/badge/Playwright-1.62-2EAD33)](https://playwright.dev/)
[![React 18](https://img.shields.io/badge/React-18-149ECA?logo=react&logoColor=white)](https://react.dev/)
[![Vite 6](https://img.shields.io/badge/Vite-6-646CFF?logo=vite&logoColor=white)](https://vite.dev/)
[![MongoDB 7](https://img.shields.io/badge/MongoDB-7-47A248?logo=mongodb&logoColor=white)](https://www.mongodb.com/)

**English** · [Русский](README_RU.md)

QA Vibe is a self-hosted workspace for authoring browser checks, running Playwright, and understanding failures. Organize projects and targets, build reusable scenarios, watch execution, and inspect the evidence without stitching together a terminal, a report folder, and a spreadsheet.

The platform combines a React panel, an Express control plane, a MongoDB run store, and a TypeScript test engine. Generic web scenarios work alongside versioned Playwright test packs. The included Atlas Store fixture and three-test demo pack give you a local place to learn the workflow. AI assistance is optional; the panel currently uses Russian interface labels.

[Quick start](#quick-start) · [Features](#what-you-can-do) · [Architecture](docs/ARCHITECTURE.md) · [Testing](docs/TESTING.md) · [Verification](docs/VERIFICATION.md) · [Contributing](CONTRIBUTING.md)

![QA Vibe dashboard showing project context, run health, and recent runs](docs/screenshots/dashboard.png)

> Actual screenshots of the running local panel. The sample project and preloaded history/metrics are synthetic; new demo runs execute real Playwright checks against the bundled local fixture. These are not live product results.

## What you can do

| Workflow        | Included capabilities                                                                                                                   |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **Organize**    | Projects, target environments, browser profiles, test accounts, scenario groups, and versioned test packs                               |
| **Author**      | A visual step builder, reusable templates, typed scenario metadata, assertions, uploads, and optional AI-assisted drafts                |
| **Execute**     | Queued Playwright runs, selected scenarios, repeat/stop controls, browser and device profiles, schedules, and human-in-the-loop prompts |
| **Investigate** | Live browser view, step timeline, console/network evidence, Playwright reports, screenshots, traces, and video when captured            |
| **Compare**     | Run diffs, golden baselines, trends, flaky-test signals, known issues, and visual comparisons                                           |
| **Extend**      | REST API, completion webhooks, configurable log sources, LLM provider routing, and versioned Playwright packs                           |

### A catalog you can work from

![QA Vibe scenario catalog with groups and reusable checks](docs/screenshots/catalog.png)

### Evidence stays with the run

![QA Vibe run detail with execution results and investigation tools](docs/screenshots/run-detail.png)

## Real external website example

QA Vibe was also exercised on [The Internet / Dynamic Controls](https://the-internet.herokuapp.com/dynamic_controls), a public practice application [intended for automated acceptance tests](https://github.com/saucelabs/the-internet).

The **31-step functional scenario passed** through the actual control plane and Playwright runner: asynchronous remove/restore, checkbox state, input enable/fill/disable, and reload. An independent repeat also passed on its first attempt. This example has no seeded history or mocked result.

```bash
npm run example:external
```

![Actual QA Vibe result for the external practice website](docs/screenshots/external-generic-run-detail.png)

The generic runner was rechecked on 2026-10-01: **31/31 steps passed in 15.921s**, first attempt, zero retries. The image above is that actual run; [recorded result](docs/examples/external-generic-run.json).

A separate **32-step strict console-health run failed** on external Optimizely CORS errors in this browser environment. Its original red result is preserved; the functional scenario explicitly excludes that global console assertion. [Scenario, real evidence, target preview and reproduction details](docs/examples/the-internet/README.md).

<details>
<summary>See the actual practice website and the strict failure</summary>

![Actual frame from the successful run on Dynamic Controls](docs/screenshots/external-target-runner-frame.png)

The site image above is an unretouched frame from the successful runner’s video. The image below is the actual failed QA Vibe run, not a generated mockup.

![Real strict console-health failure preserved for inspection](docs/screenshots/external-strict-run-detail.png)

Each example uses a new disposable database, so its run numbers restart at #1.

</details>

## Quick start

### 1. Install prerequisites

- **Node.js 24 or newer** and npm
- Git to clone the repository
- A supported Playwright host with Chromium system dependencies
- Internet access for the initial npm, browser, and demo MongoDB binary downloads

Docker and model credentials are **not required for the demo**. On Windows, use WSL2 for the shell-based development commands. Exact dependency versions are recorded in `package-lock.json`.

### 2. Start the local demo

```bash
git clone https://github.com/nssanta/qa-vibe.git
cd qa-vibe
npm ci
npm run install:browsers --workspace @qa/e2e
npm run demo
```

Open **http://127.0.0.1:8091**, or the URL printed in the terminal if you set `QA_DEMO_PORT`. The demo starts a real control plane, an isolated MongoDB instance, and a local fixture website with clearly labeled sample data. It does not need a production account or an LLM key. The first launch downloads MongoDB 7.0.24; subsequent launches reuse `node_modules/.cache/mongodb-binaries` (override with `MONGOMS_DOWNLOAD_DIR`).

Keep the terminal open and use `Ctrl+C` to stop. The demo uses a fresh disposable vault-encryption key. Its database, auth state, key, and artifacts are temporary and removed on a normal shutdown. The harness excludes inherited service credentials and disables loading the E2E `.env` file. For persistent work, use the local development setup below.

On Linux, if Chromium reports missing system libraries, install Playwright's host dependencies using the supported package manager for your distribution:

```bash
npx playwright install-deps chromium
```

This command can require administrator privileges.

### 3. Try the workflow

1. Explore the sample dashboard, catalog, and run details
2. Create a small scenario for the demo's local target, such as opening a page and checking visible text
3. Run it, then inspect its status, steps, and available artifacts
4. When ready to use your own application, create a project and explicitly configure its target URL and any required test session

Only run checks against systems you own or have permission to test. Review the target, scenario steps, and any side effects before starting a run.

### Included local example

**Atlas Store** is a synthetic fixture bundled with the repository. Its `atlas-demo@v1` pack contains three Playwright checks: homepage smoke, order-form persistence, and navigation. The manifest, source snapshot, and inventory live in [`packs/atlas-demo`](packs/atlas-demo/README.md). Use it to explore source-pack selection and reporting without configuring an external account.

![Atlas Store local fixture website, captured directly in a browser](docs/screenshots/atlas-store.png)

> Direct browser preview of the bundled local Atlas fixture. This image is separate from the executed run evidence shown above.

The gallery also includes six generic starters, all marked for customization, plus a manual checklist for layout, keyboard access, forms, recovery, navigation, sessions, and accessible content.

For your own application, start with a project and one target URL. Add a short generic scenario such as open page → fill a field → check the result. Guest runs use a fresh browser state; authenticated runs use an explicitly selected session. The [E2E guide](packages/e2e/README.md) describes generic headed-browser session capture.

## Persistent local development

Use a running Docker Engine for MongoDB, plus Node.js 24+, Bash, `make`, and `curl`:

```bash
npm ci
npm run install:browsers --workspace @qa/e2e
make local
```

The panel is served at **http://127.0.0.1:8091**. A fresh database starts with an empty project; add your target in **Проекты** (Projects). Model access and any application credentials are configured separately.

The helper rebuilds the catalog and panel on every start, publishes MongoDB on loopback, and only stops the server recorded for this checkout. It does not source `.env` files into the shell or import LLM settings automatically; supply control-plane variables explicitly in its process environment. Use `QA_PORT` / `QA_MONGO_PORT` if the default ports are occupied.

```bash
make local-down        # Stop the local control plane; keep MongoDB and its data
docker stop qa-mongo-local  # Optionally stop the retained local database
```

For panel development with hot reload, start the control plane first, then run:

```bash
npm run dev --workspace @qa/panel
```

The Vite development server proxies `/api` to the local control plane on port 8091. See [env.example](env.example) for control-plane settings and [the E2E guide](packages/e2e/README.md) for target-test configuration. The control plane reads process environment variables; it does not automatically load the root `env.example` file.

### Existing workspaces

Upgrading does not delete stored project or run records. Saved results remain viewable, but replay of unavailable pack versions or historical runs without an explicit execution context fails closed. Configure a concrete project/target and use generic scenarios or a current pack; the runner will not silently choose a different target or pack. Persistent installations need their own stable `QA_VAULT_KEY`.

## Architecture at a glance

```text
React panel / REST client
          │
          ▼
Express control plane ───── MongoDB
          │                 projects · queue · results · configuration
          ▼
Playwright runner ───────── Authorized target application
          │
          └──────────────── Reports · traces · screenshots · video
```

| Location                   | Responsibility                                                                               |
| -------------------------- | -------------------------------------------------------------------------------------------- |
| `packages/panel`           | React + Vite interface, scenario editor, live view, and investigation screens                |
| `packages/control`         | Express API, MongoDB state, queue/runner, vault, schedules, webhooks, and integrations       |
| `packages/catalog`         | Shared Zod schemas, step vocabulary, scenario metadata, and test-pack manifests              |
| `packages/e2e`             | Generic Playwright configuration, fixtures, step execution, session capture, and reporters   |
| `packs/atlas-demo`         | Original Atlas Store demo: three local checks, a versioned source snapshot, and an inventory |
| `packages/fixture-sandbox` | Optional Docker-based service for generated test files                                       |

The control plane currently launches Playwright child processes itself. A separate runner image is available, but this is not a distributed worker-cluster claim. See [the architecture guide](docs/ARCHITECTURE.md) for execution flow and trust boundaries.

## Quality checks

Run these from the repository root:

```bash
npm run check          # Types, tests, catalog, builds, formatting, secrets, licenses
npm run test:platform  # Browser tests of this platform using isolated local fixtures
```

Useful focused commands:

| Command                 | Purpose                                                                     |
| ----------------------- | --------------------------------------------------------------------------- |
| `npm test`              | Unit/adapter checks for catalog, control, E2E, panel utilities, and tooling |
| `npm run typecheck`     | TypeScript checks for all workspaces                                        |
| `npm run catalog`       | Build and validate scenario metadata                                        |
| `npm run build`         | Build the control plane and panel                                           |
| `npm run check:secrets` | Check tracked content for known secret patterns                             |
| `npm run test:e2e`      | Run generic examples; starts the local Atlas fixture when no target is set  |

`test:platform` and `test:e2e` have different purposes. A passing platform check does not establish that an arbitrary external application works. See [the testing guide](docs/TESTING.md) for coverage and prerequisites.

Managed runs use one browser engine/device/profile at a time. For cross-browser comparison, create separate runs; unsupported matrix flags are rejected.

## Configuration and safety

QA Vibe is a **trusted-operator tool**. It runs browser automation with the permissions and sessions you give it; project separation is not a multi-tenant authentication or authorization system.

- **Keep local services private.** Use loopback access for development. A shared deployment needs an authenticated gateway, TLS, access controls, and a reviewed network boundary. In `proxy` mode, the gateway supplies `X-Internal-Secret` server-side; do not embed this secret in browser code
- **Protect credentials.** Supply test credentials locally and never commit them. Configure a persistent 64-character hexadecimal `QA_VAULT_KEY` before storing real secrets. With no key, supported local vault storage can be plaintext; back up the key separately from the database
- **Review executable content.** Source packs are trusted repository code. The advanced `eval_js` step executes JavaScript in the target page and can act with its session. Schema validation does not make arbitrary checks harmless
- **Treat artifacts as sensitive.** Screenshots, traces, network evidence, logs, and reports can contain user data and tokens. Review them before sharing, and set retention appropriate to your environment
- **Make side effects explicit.** Authentication, form submissions, uploads, deletion, and load tests can change data or incur cost. A profile name or a UI confirmation is not a sandbox
- **Configure integrations deliberately.** LLM features send relevant prompts and investigation context to the provider you configure. Webhooks and log sources also cross system boundaries. Review destinations and data handling before enabling them

### Optional integrations

| Integration                | Setup / boundary                                                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| LLM drafting and diagnosis | Configure provider connections/routes in the panel or the `QA_LLM_*` environment settings; provider access and any usage charges are yours |
| Log sources                | Configure a target's supported log source and credentials; unavailable sources should not be mistaken for empty application logs           |
| Completion webhooks        | Register an endpoint you control; inspect the delivery data before enabling external notifications                                         |
| Generated test files       | Requires the fixture-sandbox service; its broker has Docker socket access and must remain private                                          |
| Versioned test packs       | Enable the relevant pack, review its inventory, and supply only the test accounts/endpoints it needs                                       |

## Documentation

- [Architecture and execution model](docs/ARCHITECTURE.md)
- [Testing and validation](docs/TESTING.md)
- [Contributing](CONTRIBUTING.md) and [coding-agent guidance](AGENTS.md)
- [Public-release checklist](docs/PUBLISHING.md) and [third-party notices](THIRD_PARTY_NOTICES.md)
- [Playwright execution and session capture](packages/e2e/README.md)
- [Docker and deployment considerations](DOCKER.md)
- [Control-plane configuration](env.example)

The included Atlas checks are examples for the bundled fixture. Write assertions for the behavior of your own application. Browser emulation does not replace real-device testing, and optional provider, remote target, and Docker deployment paths need validation in your environment.

## License

QA Vibe is released under the [MIT License](LICENSE), copyright 2026 nssanta. Dependencies and bundled fonts retain their own licenses; see [third-party notices](THIRD_PARTY_NOTICES.md).
