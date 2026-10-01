# Third-party notices and provenance

QA Vibe's original code, including the Atlas fixture and demo pack, is licensed
under the [MIT License](LICENSE), copyright 2026 nssanta. Third-party components
retain their own copyright and license terms as described below.

## Panel dependencies and fonts

The panel uses React, Framer Motion, dnd-kit, augmented-ui and their runtime
dependencies, plus locally bundled JetBrains Mono and Russo One fonts from
Fontsource. Original copyright and license texts for the panel's 16-package
runtime dependency closure are preserved in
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
line endings to LF) and follows the panel's declared runtime dependencies.
This intentionally includes dependencies that a particular build may
tree-shake away. It is not a full software bill of materials or a legal
assessment of every distribution method. Backend and development dependencies
retain their own licenses in their npm packages; review those when distributing
a server image or dependency bundle.

## Atlas fixture and screenshots

Atlas Store is an original synthetic application created for this repository.
The `atlas-demo@v1` pack exercises that local fixture with homepage, order-form
persistence, and navigation checks. Its source, manifest, and inventory are
included under `packs/atlas-demo` and covered by the project's MIT license.

Local panel screenshots in `docs/screenshots` are captured from QA Vibe with
synthetic demo data. The dashboard's preloaded history is seeded; the local
result view shows a scenario that actually ran. The separately labelled Atlas
website preview is a direct browser capture of the local fixture, not a frame
from a test run.

## External practice example

The external example screenshots show the public
[The Internet](https://github.com/saucelabs/the-internet) practice application
and the actual QA Vibe runs described in
[the example guide](docs/examples/the-internet/README.md). The site is credited
as the target, not presented as QA Vibe artwork or an endorsement. No account,
payment, or private user data was used in those screenshots.

The successful target image is an unretouched frame from the runner's video.
The read-only target preview and preserved strict-failure screenshot are
labelled separately. This repository does not bundle the external practice
application's source; its upstream license applies to that application.
