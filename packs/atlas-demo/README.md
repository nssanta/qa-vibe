# Atlas Store demo pack

This original MIT-licensed, synthetic pack exercises the local Atlas Store in
`scripts/platform-fixture.mjs`. It contains no production integrations, paid
operations, credentials, account provisioning or third-party application source.

`atlas-demo@v1` has one Playwright project (`atlas`) and three acceptance tests:

- Atlas landing page is ready
- Demo order survives a reload
- Details navigation returns to the store

The source requires an explicit `E2E_BASE_URL` or `WEB_URL` when executing. Point it only at
the locally running Atlas fixture. Listing uses `QA_LIST_ONLY=1` and needs no
server. The normal QA Vibe demo and platform tests start a fixture automatically.

The pack uses the platform's `@qa/e2e/runtime-config` and `@qa/e2e/fixtures`
APIs. Browser engine/device/profile overrides, the run's selected
`QA_AUTH_STORAGE_STATE`, and live frames/events use the same generic runtime as
built-in tests. No ambient session is inherited. The source checksum covers this
pack's source files; shared platform runtime code remains a platform dependency.

## Immutable contract

`manifest.json` declares the source-only allowlist, version, checksum and expected
counts. `inventory-v1.json` records the exact collected tests. The checksum is
SHA-256 of sorted `<file sha256>  <POSIX relative path>\n` entries. Stable test IDs
use project, file and title path, excluding line numbers.

Audit without executing browser tests:

```sh
node scripts/audit-pack.mjs --manifest packs/atlas-demo/manifest.json
```

Verify an explicitly supplied, trusted source checkout or import a new version:

```sh
node scripts/sync-pack.mjs --source /path/to/source --manifest /path/to/manifest.json
node scripts/sync-pack.mjs --source /path/to/source --manifest /path/to/manifest.json --write
```

The importer copies only `source.included`, rejects symlinks and sensitive payload,
checks the declared version/checksum/counts, and never overwrites a different
snapshot or inventory. Playwright collection loads executable source/configuration;
only import code you trust. Source directories and inventories must live inside
`packs/<id>/`; the manifest is supplied explicitly. No personal source path or
machine-specific fallback is stored.

Create a fresh version and register it in `packages/catalog/src/packs.ts` for any
change. Unknown or removed pack IDs/versions fail closed; they are never remapped
to this demo. Generic custom scenarios remain independent of this optional pack.
