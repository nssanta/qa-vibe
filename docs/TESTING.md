# Testing and validation

[Overview](../README.md) · [Architecture](ARCHITECTURE.md) · [Contributing](../CONTRIBUTING.md)

The repository separates checks of **QA Vibe itself** from checks of an **external target product**. GitHub Actions workflows are intentionally not included; run the quality checks locally. Run commands from the repository root unless a command explicitly changes directory.

## Local platform checks

Prerequisites: Node.js 24+, dependencies installed with `npm ci`, and Playwright Chromium installed. A small number of local adapter tests launch a real browser.

```bash
npm run check
```

This runs the aggregate static/unit validation: workspace type checks, unit/adapter tests, catalog validation, builds, formatting, and the tracked-file secret scan. It does not certify a deployed product or every optional provider.

For focused feedback:

```bash
npm run typecheck
npm test
npm run catalog
npm run build
npm run check:secrets
```

| Layer         | What it establishes                                        | What it does not establish                               |
| ------------- | ---------------------------------------------------------- | -------------------------------------------------------- |
| TypeScript    | Declared contracts type-check                              | Runtime correctness or target availability               |
| Unit tests    | Covered schema, queue, API/helper, and UI-utility behavior | All database/browser interactions or all providers       |
| Catalog build | Scenario metadata validates and IDs are unique             | Scenario assertions pass against an application          |
| Build         | Control-plane and panel outputs can be produced            | Deployment, networking, or startup readiness             |
| Secret scan   | Recognized patterns are absent from checked content        | Complete detection of every secret or sensitive artifact |

Do not publish historical pass totals as a statement about the current revision. Attach the command, revision, environment, and actual outcome when reporting validation.

## Platform browser tests

Install Chromium before running the local browser harness:

```bash
npm run install:browsers --workspace @qa/e2e
npm run test:platform
```

This harness uses isolated local state and a fixture website. It exercises the application rather than a real customer's or production target. It needs Playwright host dependencies, and its first MongoDB binary download needs network access. If Linux reports missing browser libraries, use `npx playwright install-deps chromium` with appropriate administrator permission.

In managed environments where browser downloads are blocked, you can set `QA_BROWSER_EXECUTABLE_PATH` to a compatible installed Chromium binary (for example `/usr/bin/chromium` if it exists). The default remains the Playwright-managed browser. If you select a preinstalled browser, also install the recorder with `npx playwright install ffmpeg`.

The demo is also useful for manual inspection:

```bash
npm run demo
```

Sample names, historical runs, and metrics are synthetic. Inspect the URL printed at startup, and stop with `Ctrl+C` when finished.

### UI review checklist

For changes affecting the panel, verify the relevant flows in the running application:

- Empty, loading, failed-request, populated, and disabled states
- Keyboard focus and form labels; readable status text beyond color alone
- A narrow viewport as well as the desktop layout
- Switching project/target without showing stale records from the previous context
- Opening a run directly, moving Back/Forward, and reloading a deep link
- Cancelling dialogs and retrying actions after an interrupted request
- Distinguishing queued, running, passed, failed, stopped, and infrastructure-error runs

For run-control changes, use the local fixture to check create → queue → execute → complete, plus the affected stop/repeat paths. Record which paths were exercised rather than saying “everything passed.”

## Target-product acceptance tests

`npm run test:e2e` deliberately enters a different boundary. It launches the E2E workspace's product tests and can authenticate, upload, send requests, mutate data, or consume quota, depending on configuration and scenario selection.

Before running:

1. Obtain permission for the exact target and planned checks
2. Review the selected specs or pack inventory and known product gaps
3. Set all relevant target URLs, the cookie domain, environment, and required test session explicitly
4. Use least-privileged, disposable test accounts; keep spend/destructive permissions off unless the run requires and authorizes them
5. Choose the smallest relevant project/spec before considering a full suite

See [the E2E guide](../packages/e2e/README.md) for configuration and command examples. The platform does not start the target application's backend for you.

The `playwright.local.config.ts` tests expect a separately running local product stack. “Local” in that filename does not mean a self-contained fixture test; use `test:platform` for the latter.

## Optional integration validation

Model providers, webhooks, external log sources, authenticated target sessions, non-Chromium engines, and Docker-based fixture generation require their own configured environments. A passing local aggregate check should not be reported as a passing integration test for these paths.

For changes to an integration, record whether verification used a fake, a local fixture, or the actual configured service. Do not include credentials, private logs, full session state, or unreviewed trace files in an issue or pull request.

## Reports and screenshots

Playwright reports and run artifacts may contain sensitive data. Review before sharing and keep runtime outputs out of source control.

Documentation screenshots should be captured from the actual running panel. Use synthetic local data, leave realistic interface text intact, and do not replace the application with generated mockups or fabricated success claims. Update the English and Russian README captions together when changing screenshots.

For the verified scope and explicit integration limits of this change, see [the verification report](VERIFICATION.md).

## Opt-in external practice example

`npm run example:external` runs a bounded real-website scenario against The Internet. It is separate from local regression checks and does not use production accounts. See [its exact scope, preserved strict failure, and reproduction instructions](examples/the-internet/README.md).
