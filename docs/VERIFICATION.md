# Verification report · 2026-10-01

This report describes the local platform checks performed for the workspace-polish change. GitHub Actions workflows were removed at the repository owner’s request. It is not a certification of every integration or a live target product.

## Environment and method

- Node.js 24.19, TypeScript 5.9, Playwright 1.62
- Real Chromium 151 on Linux; local MongoDB 7.0.24
- Real Express control plane, real run queue, real Playwright child processes, and the bundled loopback-only fixture application
- Synthetic projects, accounts in unit fixtures, and example history only; no production accounts, paid model calls, external messages, or live product mutations
- README images captured from the running application by `npm run screenshots`; historical overview data is synthetic, while the pictured scenario result was actually executed

## Reproduce

```bash
npm ci
npm run install:browsers --workspace @qa/e2e
npm run check
npm run test:platform
npm audit
npm run screenshots
```

`QA_BROWSER_EXECUTABLE_PATH` may select a compatible installed Chromium when the managed browser download is unavailable. Run browser commands in an environment that supports Chromium's normal local process/socket requirements.

## Recorded local results

- `npm run check`: passed. **813 tests**, zero failures and zero skipped: catalog 62, control 546, E2E core 202, panel utilities 3
- All workspace type checks, control/panel builds, formatting and tracked-file secret checks passed
- Catalog compiled: 83 scenarios across 7 suites
- `npm run test:platform`: **15/15 passed** against real local MongoDB, API and Chromium
- `npm audit`: **0 reported vulnerabilities**, including development dependencies, at the time of this check
- `npm run screenshots`: four real panel screenshots generated and visually reviewed
- Shell syntax and relative documentation links checked successfully

The first expanded browser pass exposed queued-cancellation and occupied-port bugs; both were fixed, given regression tests, independently re-reviewed, and the complete suite was rerun successfully. The passing result above is from that final rerun, not a subset or an earlier revision.

## Coverage boundaries

| Surface                             | Evidence obtained                                                                                                                                    | Limits                                                                                                        |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Catalog and DSL                     | Schema, validation, inventory, template and safety regressions; catalog compilation                                                                  | Does not prove every scenario against every target                                                            |
| Projects and targets                | Real Mongo/API project switching and isolation; custom `staging` target executed                                                                     | Shared multi-user/RBAC isolation is not a supported product claim                                             |
| Scenario execution                  | Real success, intentional failure, retry, reload/persistence, step events and HTML report retrieval                                                  | Tests run against the bundled local fixture only                                                              |
| Queue and snapshots                 | Queue-time edit/archive regression; run definitions stay tied to captured inputs                                                                     | External source-pack deployments were not exercised                                                           |
| Live browser                        | Real Chromium JPEG frames over SSE and keyboard input applied to the local form; closed-stream and late-input behavior                               | Popups, real user takeover and non-Chromium live mode were not tested                                         |
| Schedules and profiles              | Real CRUD/persistence without triggering external jobs; extensive mocked timer/safety/scope regressions                                              | Long-running cron operation and real outgoing webhooks were not observed                                      |
| Panel                               | Every implemented route renders; modal cancellation/reopen/save, error/retry, slow requests, navigation, theme persistence and keyboard/focus checks | Route rendering alone does not prove every control on every page                                              |
| Responsive UI                       | Chromium at 320, 390, 768 and 1440px; no page-width overflow in reviewed views                                                                       | Physical mobile devices and browser engines other than Chromium were not tested                               |
| Vault and authentication            | Encryption, redaction, project scoping, selected-state and poisoned-state regression tests                                                           | Real identity-provider login, production credentials and external authenticated session capture were not used |
| Access modes                        | Local startup/binding and token middleware/configuration tests                                                                                       | An external proxy/SSO/shared deployment was not provisioned                                                   |
| Optional AI, logs and notifications | Local/unit fakes and unavailable-service behavior                                                                                                    | No real LLM provider, Grafana/Loki, Telegram or external webhook integration was exercised                    |
| Docker and fixture broker           | Configuration and documentation reviewed; privileged broker made opt-in                                                                              | Docker image builds, Compose runtime and Docker-sandbox fixture generation were not run                       |

Generic custom runs explicitly skip product-specific authentication setup. A guest run uses an empty browser state; an authenticated run needs the exact selected Vault snapshot. The tests exercise these boundaries with synthetic state, without reading a user's real captured sessions.

## Remaining engineering limits

- The production panel build succeeds but still warns about a large, eagerly loaded JavaScript bundle. Route-level code splitting remains a future performance improvement
- The application is a trusted-operator tool, not a sandbox for arbitrary untrusted code or a multi-tenant authorization service. Browser actions and `eval_js` can affect an explicitly selected target
- Passing these checks establishes the covered local behavior. External integrations and a deployment environment require their own acceptance tests
