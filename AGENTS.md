# Working on QA Vibe

QA Vibe is an MIT-licensed TypeScript/npm-workspaces project. Read `README.md`
(English) or `README_RU.md` (Russian), then `docs/ARCHITECTURE.md` and
`docs/TESTING.md`.

## Boundaries

- `packages/catalog`: generic schemas, scenario DSL, metadata, templates, and catalog compilation
- `packages/control`: Express API, MongoDB persistence, scheduling, and runners
- `packages/e2e`: generic Playwright execution, browser session capture, and examples
- `packages/panel`: React/Vite client
- `packs/atlas-demo`: the original three-test Atlas fixture pack, with explicit versioned source and inventory
- `scripts` and `tests/platform`: isolated local demo, tooling, and integration fixtures

Keep generic behavior independent of an application's authentication or selectors.
The shared DSL must remain application-independent. Preserve project scoping
and the immutable target/scenario/account context saved with a run. Add
regression coverage for both accepted and rejected inputs.

When updating a versioned source pack, read its README, review the source,
regenerate its inventory/checksum with the explicit-input tooling, and verify
that manifest, runtime, and tests agree. Do not silently redirect an existing
version to different source or assume an external pack is trusted.

## Safe workflow

Use Node.js 24+ and `npm ci`. `npm run demo` creates a temporary local workspace;
`npm test` runs local unit/adapter checks. Use Atlas for routine local validation.

Do not read or commit local `.env`, `.auth`, databases, session snapshots, or
credentials. Do not include tokens, personal data, or private endpoints in test
output, screenshots, issues, or documentation. Use synthetic fixtures.

Do not run an external example, authenticated browser flow, paid LLM call,
outgoing webhook, or destructive action without authorization for its target
and side effects. `npm run example:external` accesses a public practice site
and is intentionally excluded from the default checks.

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
panel at desktop and mobile widths, including failure/retry, dismissal, and
repeated navigation. Keep screenshots accurate and use synthetic data.

Inspect the diff; avoid unrelated reformatting. Update both README languages
when setup or public behavior changes. Update dependency notices when panel
runtime dependencies change. Report exact commands, outcomes, and untested
boundaries; do not claim a mock/unit test validates a live provider.

`npm run check:secrets` is a lightweight current-tree guard, not a complete
history scan. Follow `docs/PUBLISHING.md` before a public release. Preserve the
MIT license and required notices for third-party components.
