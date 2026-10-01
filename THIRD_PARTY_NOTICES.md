# Third-party notices and provenance

This file describes third-party material; it does not license QA Vibe. The
repository owner has not selected a repository-level license. Do not infer
permission to redistribute a product-specific pack from its presence here.

## Panel dependencies and fonts

The panel uses React, Framer Motion, dnd-kit, augmented-ui and their runtime
dependencies, plus locally bundled JetBrains Mono and Russo One fonts from
Fontsource. Their original copyright and license texts are preserved in
[`third-party-notices.txt`](packages/panel/public/third-party-notices.txt).
Vite copies that file into the panel build alongside the bundled assets.

- JetBrains Mono: SIL Open Font License 1.1; JetBrains Mono Project Authors
- Russo One: SIL Open Font License 1.1; Jovanny Lemonad
- JavaScript/CSS components: the individual MIT, BSD-2-Clause and 0BSD notices
  in the generated file apply to their respective components

After changing panel dependencies, install the lockfile and regenerate:

```bash
npm ci
npm run licenses:panel
npm run check:licenses
```

The generator reads the installed packages' own notice files (normalizing only
line endings to LF) and follows the
panel's declared runtime dependencies. This intentionally includes dependencies
that a particular build may tree-shake away. It is not a full software bill of
materials or a legal assessment of every distribution method. Backend and
development dependencies retain their own licenses in their npm packages;
review those when distributing a server image or dependency bundle.

## Screenshots and examples

Local panel screenshots in `docs/screenshots` were captured from QA Vibe with
synthetic demo data. The dashboard's history is seeded; the local result view
shows a scenario that actually ran. The external example screenshots show
the public [The Internet](https://github.com/saucelabs/the-internet) practice
application and the real QA Vibe runs described in
[the example guide](docs/examples/the-internet/README.md). The site is credited
as the target, not presented as QA Vibe artwork or an endorsement. No account,
payment, or private user data was used in those screenshots.

The generated red-square vision-test image is a synthetic test fixture.
Repository code does not bundle the external practice application's source.

## Product-specific test packs

`packs/maracuya` contains imported immutable test-suite snapshots. The manifest
records source revisions and checksums, but no upstream license or public
source repository is declared. These hashes demonstrate payload identity,
not ownership or redistribution rights. The owner must clear that material,
including product-specific tests elsewhere in the repository, before public
release. See the [publication checklist](docs/PUBLISHING.md).
