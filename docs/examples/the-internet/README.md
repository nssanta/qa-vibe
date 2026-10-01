# Real external practice example

The target is [The Internet / Dynamic Controls](https://the-internet.herokuapp.com/dynamic_controls). Its [upstream Sauce Labs repository](https://github.com/saucelabs/the-internet) identifies it as an application for automated acceptance tests.

These runs used QA Vibe's real project/target API, MongoDB queue, custom Playwright runner, and panel. No API response or successful outcome was mocked. There is no synthetic run history in this example.

## Functional scope

The [31-step scenario](../../../examples/the-internet-functional.json) removes/restores a checkbox, checks/unchecks it, enables an input, types harmless synthetic text, disables it, reloads the page and verifies the initial controls. It does not submit a form, log in, make a purchase, upload files, or change shared application data.

Recorded first run: one scenario passed, 31/31 named steps, one attempt, zero retries, 16.288 seconds. See [captured metadata](../external-functional-run.json) and [the real run-detail screenshot](../../screenshots/external-run-detail.png).

Global console health is deliberately outside this functional scenario. This is a distinct scope, not a relabeling of the strict failed run below.

An independent repeat also passed all 31 steps, including 21 assertion steps, on its first attempt in 16.415 seconds. The scenario input exactly matched the recorded snapshot, and the HTML report/video survived cleanup. See [independent repeat metadata](../external-independent-run.json).

## Strict console-health finding

The [32-step strict scenario](../../../examples/the-internet-strict-health.json) adds `expect_no_errors`. In the recorded browser environment, external Optimizely analytics produced CORS errors. QA Vibe correctly marked this scenario failed and retained its evidence. On both attempts, the first 31 steps succeeded; only the final console-health assertion failed.

See the [unaltered failed-run metadata](../external-strict-run.json) and [real failed-run screenshot](../../screenshots/external-strict-run-detail.png). The tracker behavior has not been repaired or suppressed. This observation does not establish that the target fails identically in every environment.

Each command starts a new disposable database, so both historical screenshots can show run #1 while representing different executions and scenario definitions.

## Reproduce

From the repository root after installing dependencies and Chromium:

```bash
npm run example:external
npm run example:external -- --strict-health
```

The second command exits nonzero if the strict check finds browser errors. Neither command is part of `npm test` or the local platform regression suite. Keep external runs small and only test systems where automation is authorized.

The script fixes its target to this public practice site. It can inherit existing standard proxy environment settings for managed network environments; it does not change those settings or inherit application/LLM credentials. The default local demo and local test harness remain isolated from proxy environment variables.

Output defaults to `platform-results/external` or `platform-results/external-strict`. Set `QA_EXTERNAL_OUTPUT_DIR` to preserve separate repeat runs. Output includes `run.json`, `events.json`, `summary.json`, real screenshots and copied Playwright HTML/video/trace artifacts when available. The temporary database is removed after the run. Artifact paths in summary JSON refer to that generated output directory; full HTML/video/trace artifacts are intentionally not committed here.

## Screenshot provenance

- `external-run-detail.png`: actual QA Vibe panel displaying the recorded run
- `external-catalog.png`: actual QA Vibe catalog containing the executed scenario
- `external-target-runner-frame.png`: unretouched 12-second frame extracted from the actual successful run video
- `external-strict-target.png`: actual Playwright failure screenshot from the strict run
- `external-target-preview.png`: separate read-only browser view of the same real external page; it is not a screenshot from the scenario's browser context

The functional and strict-health summaries preserve separate outcomes. The normal demo screenshots elsewhere in this repository use explicitly labeled synthetic historical metrics and must not be confused with these external runs.

## Generic-runner verification

After the generic-platform replacement, the same functional scenario was run
again through the real API and Playwright runner on 2026-10-01. It passed all
31 workflow steps (21 assertions), first attempt, zero retries, in 15.921s.
The original strict console-health failure and earlier independent result
remain separate evidence; no console filtering was relaxed.

[Current recorded result](../external-generic-run.json)

![Actual result from the generic runner](../../screenshots/external-generic-run-detail.png)
