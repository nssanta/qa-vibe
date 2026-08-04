# Maracuya test pack

`source-v20/` is the current immutable source-only snapshot of the real
acceptance suite. `source-v8/` remains available only for historical run
compatibility. Neither snapshot contains environment files, browser state,
credentials, reports or dependencies. Platform runtime configuration and
credentials come from the project target and encrypted vault.

The current importer also excludes upstream `tests-local/` and
`playwright.local.config.ts`: they are not part of any acceptance project and
are machine-bound local diagnostics rather than portable pack tests.

`inventory-v20.json` is generated from Playwright `--list --reporter=json` for
the nine explicit acceptance projects. Its stable test IDs are built from
`project/file/titlePath`; line numbers are metadata and do not affect identity.

Reproducible verification:

```bash
npm run sync:maracuya-pack
npm run audit:maracuya-pack
```

To create a new immutable snapshot after deliberately bumping the manifest
version and runtime paths, use `npm run sync:maracuya-pack -- --write`. The
command refuses to overwrite a different snapshot or inventory.

The default OTP provider for platform runs is HITL. Grafana is an optional
domain adapter and is never required by the generic platform.
