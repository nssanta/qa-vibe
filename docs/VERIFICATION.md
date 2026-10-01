# Verification report · 2026-10-01

This report separates current-tree local validation from retained evidence of
an explicitly opted-in public practice-site example. Checks run locally;
GitHub Actions workflows are intentionally not included.

The results below were recorded against the generic-platform replacement on
2026-10-01. They are a dated verification record, not a live coverage badge.
Re-run the commands for later revisions.

## Environment and method

The local validation uses Node.js 24, TypeScript 5.9, Playwright 1.62, Chromium
on Linux, and a real local MongoDB 7.0.24 instance. It exercises the Express
control plane, run queue, Playwright child processes, and the bundled Atlas
loopback fixture with synthetic state.

Optional paid providers, real user accounts, external notifications, and shared
production deployments require separate validation. Atlas is a synthetic local
application; its checks do not make claims about other websites.

## Reproduce

```bash
npm ci
npm run install:browsers --workspace @qa/e2e
npm run check
npm run test:e2e
npm run test:local --workspace @qa/e2e
npm run test:platform
npm run audit:pack
npm audit
npm run screenshots
```

`QA_BROWSER_EXECUTABLE_PATH` may select a compatible installed Chromium when
the managed browser download is unavailable. Install Playwright's recorder
with `npx playwright install ffmpeg` when using a preinstalled browser. Browser
commands need Chromium's normal local process/socket support.

## Current-tree validation

| Check                                    | Result                                                                                                                             |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`                          | Passed: **872 tests**, zero failures/skips; all workspace typechecks, builds, formatting, publication guard and dependency notices |
| Test breakdown                           | Catalog 65; control 563; E2E core 167; panel utilities 17; tooling 60                                                              |
| Catalog                                  | **10 scenarios / 3 suites**: 3 Atlas examples and 7 universal manual reviews                                                       |
| `npm run test:e2e`                       | **3 Atlas tests passed**; one empty custom-scenario placeholder intentionally skipped because no custom file was provided          |
| `npm run test:local --workspace @qa/e2e` | **6/6 passed**, real Chromium and local fixture                                                                                    |
| `npm run test:platform`                  | **23/23 passed**, real MongoDB, API, Chromium and child runners                                                                    |
| `npm run audit:pack`                     | Atlas source/inventory checksum and exact inventory verified                                                                       |
| Clean dependency installation            | Fresh `npm ci`, then typecheck, catalog, build, pack audit and notices passed                                                      |
| `npm audit`                              | **0 reported vulnerabilities**, including development dependencies, at check time                                                  |
| `npm run screenshots`                    | Four fresh panel screenshots plus a separate Atlas target preview generated and visually reviewed                                  |

The platform workflows cover success/failure/retry and reports, persistence,
project/target boundaries, immutable queued scenarios, cancellation, schedules
and browser profiles, error recovery and slow polling, responsive navigation,
live custom runs, real imported-pack execution and frames, retired-pack repair,
pack editor Save/Cancel/reload, and browser-capture confirmation, project
switching, guest isolation, late startup, saving, and expired-capture dismissal.

Exact pack selection also has real Playwright discovery regressions for
regex-sensitive/case-sensitive filenames and nonstandard test directories.
Captured-state tests include cookies, localStorage and IndexedDB using only
synthetic local data. Managed runs select one engine/device/profile; unsupported
matrix flags are rejected, including on queued or repeated historical runs.

## Real external practice-site results

After the local regression pass, QA Vibe executed the [The Internet Dynamic Controls example](https://the-internet.herokuapp.com/dynamic_controls) through its real project API and runner. The [upstream application](https://github.com/saucelabs/the-internet) is expressly intended for automation practice.

- Functional scope: **31 workflow steps, including 21 assertions**, passed in the original and independent repeat runs. Each used one attempt, zero retries, no seeded history, and an isolated guest browser
- Measured scenario durations: **16.288s** and **16.415s**
- Strict scope: the original **32-step** case correctly failed on third-party Optimizely CORS console errors observed in this environment. The preceding 31 steps passed on both attempts; no platform filtering was changed to hide the finding
- Captured evidence includes genuine panel screenshots, the actual runner video frame, original failure screenshot, and separately labelled read-only target preview
- [Exact scenarios, result metadata and reproduction](examples/the-internet/README.md)

The external example explicitly preserves existing standard proxy routing where needed; it changes no network settings and still excludes application/LLM credentials. Pure environment tests cover default isolation and the opt-in behavior.

The generic runner was also rechecked on 2026-10-01: 31/31 steps, including
21 assertions, passed in 15.921s with one attempt and no retries. See the
[current result metadata](examples/external-generic-run.json) and its actual
panel screenshot. The strict failure and independent earlier run remain
separate dated evidence.

## Coverage boundaries

- Local unit and adapter tests cover schemas, generic steps, inventory,
  validation, runner helpers, session policy, UI utilities, and tooling
- Whole-platform tests exercise real MongoDB, HTTP, Playwright execution,
  project/target scoping, snapshots, events, artifacts, and the affected panel
  flows against the local fixture
- Guest execution uses empty browser state. Authenticated execution needs an
  explicitly selected snapshot. Synthetic-state tests do not validate a real
  identity provider or an external user's session
- Scheduled-run CRUD and mocked timer checks do not establish long-running cron
  reliability. Outgoing webhooks need separately authorized delivery tests
- Chromium desktop/mobile viewports do not establish behavior on physical
  devices or every browser engine. Live CDP capture is engine-specific
- Local startup and token middleware tests do not provision or validate an
  authenticated proxy, SSO, or multi-user deployment
- Model providers, log sources, fixture-broker Docker jobs, image builds, and
  Compose runtime are unverified unless a specific result above says otherwise

## Screenshot provenance

- `dashboard.png`, `catalog.png`, `run-detail.png`, and `mobile.png` show the
  actual local QA Vibe panel. Preloaded history is synthetic; the pictured
  scenario result comes from a real run against Atlas
- `atlas-store.png` is a separate direct-browser preview of the local Atlas
  fixture. It is not a runner frame or evidence that a test passed
- External screenshots retain their functional/strict labels; the new generic-runner
  result has its own dated metadata. The
  successful target frame comes from the actual runner video; the target
  preview was captured separately. See the linked example for exact metadata

## Remaining limits

The application is a trusted-operator tool, not a sandbox for arbitrary
untrusted code or a multi-tenant authorization service. Browser actions and
`eval_js` can affect the selected target. Passing the recorded checks establishes
the covered behavior only; integrations and deployment environments need their
own acceptance tests.
