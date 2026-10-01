# Working on QA Vibe

QA Vibe is a TypeScript/npm-workspaces project. Read `README.md` (English) or
`README_RU.md` (Russian), then `docs/ARCHITECTURE.md` and `docs/TESTING.md`.

## Boundaries

- `packages/catalog`: schemas, scenario DSL, metadata and catalog compilation
- `packages/control`: Express API, MongoDB persistence, scheduling and runners
- `packages/e2e`: Playwright execution, generic steps and product-specific tests
- `packages/panel`: React/Vite client
- `packs`: immutable versioned product-test snapshots; preserve existing files,
  IDs and checksums. Read the pack's README before changing import tooling
- `scripts` and `tests/platform`: isolated local demo and integration fixtures

Keep generic behavior independent of a product's authentication or selectors.
Preserve project scoping and the immutable target/scenario/account context saved
with a run. Add regression coverage for both accepted and rejected inputs.

## Safe workflow

Use Node.js 24+ and `npm ci`. `npm run demo` creates a temporary local workspace;
`npm test` runs local unit tests. Product suites are a separate opt-in command.

Do not read or commit local `.env`, `.auth`, databases, session snapshots or
credentials. Do not include tokens, personal data or private endpoints in test
output, screenshots, issues or documentation. Use synthetic fixtures.

Do not run a product suite, external example, authenticated browser flow, paid
LLM call, outgoing webhook, or destructive action without authorization for its
target and side effects. `npm run example:external` accesses a public practice
site and is intentionally excluded from the default checks.

Do not change repository visibility, rewrite history, rotate credentials,
publish releases, merge, or deploy as part of an unrelated code change. Those
actions require the maintainer's direction. Do not add GitHub Actions workflows;
the repository's verification workflow is local.

## Validate and report

Run focused tests while iterating. Before delivering changes, run:

```bash
npm run check
npm run test:platform
```

The browser suite needs installed Playwright browsers and a supported local
MongoDB binary; see `docs/TESTING.md`. For UI changes, inspect the real running
panel at desktop and mobile widths, including failure/retry, dismissal and
repeated navigation. Keep screenshots accurate and use synthetic data.

Inspect the diff; avoid unrelated reformatting. Update both README languages
when setup or public behavior changes. Update dependency notices when panel
runtime dependencies change. Report exact commands, outcomes and untested
boundaries; do not claim a mock/unit test validates a live provider.

`npm run check:secrets` is a lightweight tracked-file guard, not a history scan.
Follow `docs/PUBLISHING.md` before a public release. Do not invent a project
license or assume a bundled product pack is cleared for redistribution.
