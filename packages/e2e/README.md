# Playwright engine and target-product tests

[Platform overview](../../README.md) · [Обзор на русском](../../README_RU.md) · [Testing guide](../../docs/TESTING.md)

`@qa/e2e` contains QA Vibe's browser execution engine and product-specific Playwright tests. These are separate concerns: generic scenario steps can target a configured website, while the built-in web/admin/Telegram suites retain Maracuya-specific selectors, routes, and authentication assumptions.

**To test QA Vibe itself, use `npm run test:platform` from the repository root.** You do not need a live product account for that harness or the local demo.

## Safe local checks

Run from the repository root with Node.js 24+:

```bash
npm ci
npm run typecheck --workspace @qa/e2e
npm run test:unit --workspace @qa/e2e
npm run install:browsers --workspace @qa/e2e
npm run test:platform
```

`npm test` at the repository root runs platform unit tests. In contrast, `npm test --workspace @qa/e2e` and the root `npm run test:e2e` launch target-product Playwright tests. Do not treat the workspace command as a harmless unit-test alias.

## Running against your target

### Configure first

1. Review the selected specs and make sure you have permission to run them
2. Copy `packages/e2e/.env.example` to the ignored `packages/e2e/.env` if you need a local configuration file
3. Set the target URLs and cookie domain explicitly. Inspect inherited shell variables as well as the file; existing process variables take precedence over `.env`
4. Provide only the session/authentication inputs required by the selected tests
5. Check spend/destructive behavior before opting in to it

Provide test credentials through local configuration; never commit them. Do not commit `.env`, storage-state files, session cookies, or generated reports.

For a separately running local product stack, an explicit POSIX-shell invocation looks like this:

```bash
QA_LOAD_ENV=0 \
QA_ENV=local \
WEB_URL=http://127.0.0.1:3000 \
ADMIN_URL=http://127.0.0.1:3001 \
TELEGRAM_URL=http://127.0.0.1:3002 \
API_URL=http://127.0.0.1:8000/gateway/api/v1 \
SESSION_COOKIE_DOMAIN=127.0.0.1 \
QA_CODE_STRATEGY=none \
QA_ALLOW_CREDIT_SPEND=0 \
QA_ALLOW_DESTRUCTIVE=0 \
npm run test:e2e -- --project=web-guest
```

These addresses are placeholders for services you run locally; this command does not start them. The product-specific specs will not pass against the demo fixture site or an unrelated application. Spend/destructive flags constrain code that observes those policies; they are not a universal sandbox for arbitrary custom or imported test code.

Prefer a small project or spec selection before a full suite. Inspect the current `playwright.config.ts` and pack inventory rather than relying on an old count of tests or a historical pass total.

### Policy guards are not a sandbox

Known custom-step effects are checked before execution:

- `chat_ask`, `regenerate`, and `reply_message` require spend permission
- Named chat/agent mutations and `upload_file` / `upload_asset` require destructive permission
- `eval_js` requires both permissions because its effects cannot be inferred safely

The executor cannot infer every effect of a generic click, key press, target page, or trusted product spec. Local/dev profiles retain write-capable behavior; the demo explicitly disables spend and destructive permissions. Scenario-level `envPolicy=skip` still wins over other execution options. Review the actual test code and target, not only its profile name.

### Browser options

Chromium is the default browser install. Install other engines only when you need their coverage:

```bash
npm run install:browsers:all --workspace @qa/e2e
```

The runner supports browser engine/device configuration through the panel and variables such as `QA_BROWSER_ENGINE`, `QA_BROWSER_CHANNEL`, `QA_DEVICE`, and `QA_PLATFORMS`. A browser/device emulation profile does not prove behavior on the corresponding physical device. Live browser capture has additional engine-specific constraints.

For managed/offline installations, `QA_BROWSER_EXECUTABLE_PATH` can point to an already installed Chromium executable, for example `/usr/bin/chromium` on some Linux systems. This is an explicit operator override, not a download mechanism or a cross-version compatibility guarantee. Prefer the Playwright-managed browser when available.

The fixture harness sets `QA_LOAD_ENV=0` to skip the workspace `.env` and uses `QA_AUTH_DIR` for isolated session files. Normal CLI runs load `.env` unless opted out. The default profile is `local`; explicit `prod` and recognized production URL overrides disable spend/destructive policy by default. Review source and selected tests before overriding those policies.

### Authentication

The engine can use captured Playwright storage state, configured account sessions from the control-plane vault, or product-specific authentication helpers. The required flow depends on the target and selected project.

- Use dedicated test accounts with the least access needed
- Configure target and cookie conventions before capturing a session
- Review `src/auth/captureSession.ts` and its current target configuration before using `npm run auth:capture --workspace @qa/e2e`
- Keep session files under ignored runtime storage and treat them as credentials
- Use direct database access, internal seeding endpoints, or log-based OTP lookup only in an explicitly authorized test environment

When a prerequisite is unavailable, some tests skip while others fail during setup. A skip is not evidence that the covered behavior works.

## Layout

```text
packages/e2e/
  playwright.config.ts        Product and generic-scenario Playwright projects
  playwright.local.config.ts  Tests for a separately running local product stack
  src/
    env/                      Target profiles, capabilities, and safety policies
    auth/                     Authentication and session capture helpers
    fixtures/                 Browser/project fixtures and instrumentation
    templates/                Shared-step execution registry
    domains/                  Product-specific step behavior
    reporters/                Progress, events, and live evidence
    pages/                    Page objects and reusable components
    visual/                   Visual comparison helpers
    load/                     Optional HTTP load harness
    __tests__/                Unit tests of engine helpers
  tests/                      Product tests and custom-scenario execution specs
  tests-local/                Local product integration tests
```

Shared step definitions live in `packages/catalog`; versioned product snapshots live in `packs/maracuya`. Keep those boundaries intact when adding or updating checks.

## Artifacts and safety

Playwright can write HTML reports, traces, screenshots, and videos depending on configuration. The control plane associates these with a run; manual workspace runs use Playwright's configured output paths.

```bash
npm run report --workspace @qa/e2e
```

Review artifacts before sharing: browser storage, application content, logs, and network details can expose sensitive data. The advanced `eval_js` scenario step deliberately runs JavaScript in the target page with the current session. Load tests and authentication helpers also have real effects. Only execute reviewed code against an authorized target.
