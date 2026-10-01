# Browser execution engine

`@qa/e2e` executes generic Playwright scenarios and ships three freshly authored Atlas local-fixture examples. It has no application-specific auth endpoints, account provisioning, selectors, billing adapters or database access.

## Local checks

From the repository root, with Node.js 24+ and Chromium installed:

```bash
npm run test:unit --workspace @qa/e2e
npm run typecheck --workspace @qa/e2e
QA_LOAD_ENV=0 npm run test:local --workspace @qa/e2e
```

The self-contained local suite starts `scripts/platform-fixture.mjs` on `127.0.0.1:4174`. It exercises Atlas smoke, demo order persistence, navigation, generic upload/image assertions, browser-state capture and snapshot isolation. No real account, order or payment is used. The local test configuration explicitly enables its synthetic upload/JS checks and ignores `.env` files.

`npm run test:e2e` runs the default configuration: the Atlas project and the active custom project (a skipped placeholder if no custom-scenario file is supplied). With no target override it starts the same fixture automatically. Setting `E2E_BASE_URL` (or `WEB_URL`) selects an existing target instead. `QA_CUSTOM_ONLY=1` never starts the fixture and runs only the selected custom project.

`QA_BROWSER_EXECUTABLE_PATH` optionally selects a compatible installed browser. The override applies only to projects using the selected engine. `QA_BROWSER_ENGINE`, `QA_BROWSER_CHANNEL` and `QA_DEVICE` configure that engine/device; `QA_PLATFORMS=all` adds Atlas Firefox, WebKit and mobile Chrome/Safari projects. `QA_PLATFORMS` is a standalone CLI option only. Managed panel/API runs use one explicitly chosen engine/device or browser profile; compare browsers with separate runs. Nonempty managed matrix flags are rejected rather than recorded without execution. The Internet practice example is opt-in through the root `npm run example:external` script.

## Custom scenarios and isolation

The control plane writes validated scenario JSON to `QA_CUSTOM_SCENARIOS_FILE`. The engine executes the shared `@qa/catalog` DSL through `tests/web/custom/custom-scenarios.spec.ts`. Supported steps include navigation, selectors, fills/clicks, text/URL/count/attribute checks, downloads, project-owned uploads, image assertions, visual checks and explicitly gated JavaScript.

- `custom-guest`: fresh empty browser context, even if an unrelated snapshot exists
- `custom-auth`: requires the explicitly selected `QA_CUSTOM_STORAGE_STATE` path
- `QA_CUSTOM_AUTH_MODE=guest|login` declares intent; login without a path fails
- No global setup reads local sessions, creates accounts or performs login
- Capturing a snapshot never selects it implicitly for a future run

Browser state overrides, live view, console/network/SSE observation, visual comparisons and the control reporter remain generic. Analytics blocking is opt-in (`QA_BLOCK_ANALYTICS=1`); the engine does not alter any site's consent or auth storage.

## Authorized session capture

```bash
QA_CAPTURE_URL=http://127.0.0.1:4174 \
QA_CAPTURE_OUT=/tmp/selected-session.json \
npm run auth:capture --workspace @qa/e2e
```

This opens a headed browser. Complete the authorized site's login yourself, then type `SAVE` and press Enter in the terminal. Any other answer cancels. `QA_CAPTURE_READY_SELECTOR` optionally waits for a visible success element before asking for that confirmation; it never authorizes saving. `QA_CAPTURE_TIMEOUT_MS` defaults to five minutes. A terminal and graphical browser environment are required.

The URL falls back to `E2E_BASE_URL`/`WEB_URL`; the output defaults to `.auth/session.json` under optional `QA_AUTH_DIR`. Cookies, localStorage and IndexedDB are saved atomically with owner-only file permissions. SessionStorage is not captured. No password is accepted through env variables, no endpoint is inferred, and no Vault upload happens automatically. Import the selected file through the panel or explicitly pass its path for an authorized run. Treat every snapshot as a credential; never commit it. A successful capture proves state was saved, not that the website still accepts the session.

## Safety and load testing

All environment labels (`local`, `dev`, `prod`) default to the local fixture and leave spending/destructive switches off. Remote URLs use strict production scenario policy even when labelled `dev`. `QA_ALLOW_DESTRUCTIVE=1` gates asset uploads; `eval_js` requires both that flag and `QA_ALLOW_CREDIT_SPEND=1`. These are opt-in guards, not a sandbox: generic clicks, navigation and arbitrary scripts still require trusted scenarios and authorization for their effects.

The separate HTTP load runner requires `QA_LOAD_URL`; all non-loopback targets additionally require `QA_LOAD_ALLOW_REMOTE=1`. It caps concurrency and rejects redirects so a local URL cannot silently redirect load to another target. Only run it against explicitly authorized services and load levels. The public practice website is not a load-test target.

```bash
QA_LOAD_ENV=0 QA_LOAD_URL=http://127.0.0.1:4174 \
QA_LOAD_ITERATIONS=10 QA_LOAD_CONCURRENCY=1 \
npm run load --workspace @qa/e2e
```

See `.env.example` for configuration and the root testing guide for aggregate platform checks. Atlas source snapshots live in `packs/atlas-demo`; they are synthetic examples, not coverage of a real product.

## Source-pack runtime contract

Source packs import `runtimeBrowserUse` and `runtimeTimeouts` from `@qa/e2e/runtime-config`, and `test`/`expect` from `@qa/e2e/fixtures`. The shared config applies the selected engine, device, viewport, locale, timezone, user agent and explicit `QA_AUTH_STORAGE_STATE` before context creation. An empty state variable produces an empty context. Packs never discover a captured file themselves.

The shared fixture applies cookie/cache controls and supported network throttling, then attaches live view and observation before test steps. CDP live view/cache/throttling require Chromium; locale, timezone, user agent, viewport and offline mode work at context creation across supported engines. Use both helpers together. The helper reads only supplied environment values and performs no login, secret-file discovery or dotenv loading. A source pack's scenario code remains versioned; its generic runtime is provided by the installed QA Vibe workspace.
