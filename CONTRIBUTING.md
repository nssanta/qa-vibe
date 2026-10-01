# Contributing

Thanks for helping improve QA Vibe. Start with the [architecture](docs/ARCHITECTURE.md) and [testing guide](docs/TESTING.md) to choose the right layer for a change.

## Set up

Use Node.js 24+ and the repository lockfile:

```bash
npm ci
npm run install:browsers --workspace @qa/e2e
npm run demo
```

The demo gives you a real local panel and fixture target without application credentials. For a persistent MongoDB-backed workspace, follow [the local development setup](README.md#persistent-local-development).

## Keep changes focused

- Put shared schemas and step contracts in `packages/catalog`; keep executors in `packages/e2e`
- Keep the panel a client of the control-plane API; do not put service tokens or provider keys in frontend code
- Keep the shared step vocabulary application-independent; add reviewed application checks as scenarios or explicit source packs
- Preserve a run's captured project, target, scenario, and account context; do not resolve an old run against the current active project
- Validate request input at the boundary and cover both allowed and rejected cases
- Handle loading, empty, error, and keyboard-focus states for new UI
- Update both `README.md` and `README_RU.md` when public setup or feature descriptions change

Avoid broad reformatting in a focused change. The formatter scripts cover existing workspace globs and may expose unrelated existing formatting; inspect the diff before applying repository-wide formatting.

## Verify

```bash
npm run check
npm run test:platform
```

Run focused tests while iterating, then the relevant aggregate checks against your final code. Explain any failed or unrun checks. Changes to remote providers or application-specific checks may need separate validation; local tests are not a substitute for those results.

Use the Atlas fixture to validate panel or runner changes. Tests of another application require explicit target configuration and authorization and may incur costs or modify data.

## Pull-request checklist

- Explain the problem, the change, and any compatibility/migration impact
- Add a regression test for a fixed bug where practical
- Include the exact validation commands and outcomes
- For UI changes, include actual screenshots with synthetic or permission-cleared data
- Identify optional integrations or environments that were not tested
- Keep credentials, `.env`, `.auth`, databases, logs, reports, and private artifacts out of the diff
- Review dependency and lockfile changes together

QA Vibe uses the [MIT License](LICENSE). Preserve the project copyright and all required third-party notices. Before publishing, follow the [public-release checklist](docs/PUBLISHING.md). Coding agents should also read [AGENTS.md](AGENTS.md).

When changing panel runtime dependencies, run `npm run licenses:panel` and include the updated notices; `npm run check:licenses` verifies that they match the installed lockfile.

## Reporting bugs safely

Include the repository revision, runtime versions, reproduction steps, expected/actual behavior, and a minimal sanitized example. Avoid production account details or session material. If the issue involves a possible vulnerability, contact the repository owner privately through an established channel rather than posting exploit details or secrets in a public issue.
