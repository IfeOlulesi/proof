# GitHub pipeline investigation

Observed 2026-12-14 through GitHub's public REST API. The `gh` command still cannot connect from this session, but public API access using `curl` works. This supersedes the earlier blanket statement that remote pipeline status was inaccessible.

## Baseline main

The [tests run at f77a318](https://github.com/IfeOlulesi/proof/actions/runs/47867900057) has an overall `failure` conclusion. Its Ubuntu jobs on Node 20, 22, and 24 passed, and its plugin-manifest job passed. The macOS Node 24 job was cancelled without executing any steps.

The [macOS check annotations](https://api.github.com/repos/IfeOlulesi/proof/check-runs/146799100866/annotations) report that a hosted runner could not acquire the job after repeated attempts, with a separate capacity notice for macOS arm64 runners. This is observed runner-capacity failure, not an observed failing product test. No assertion or job was removed to change that status.

The [release run for the same commit](https://github.com/IfeOlulesi/proof/actions/runs/47867900214) passed. A successful release job does not substitute for the missing macOS test execution.

## Owner fork and earlier dashboard work

The owner fork is [Y4NN777/mishkan-proof-layer-base](https://github.com/Y4NN777/mishkan-proof-layer-base), not `Y4NN777/proof`. Its `main` is at `e0cc9bec`; the contribution remains based on newer upstream `f77a318` and will use its own branch without updating the fork's `main`.

For the earlier dashboard commit `f2a728b`, the [fork test run](https://github.com/Y4NN777/mishkan-proof-layer-base/actions/runs/41939530777) passed while the [upstream pull-request run](https://github.com/IfeOlulesi/proof/actions/runs/41939540085) reports failure. The historical upstream jobs response contains no retained jobs, so its precise failure cause remains unavailable. The fork's passing result does not prove that the separate upstream failure had the same cause as the current baseline's capacity issue.

## First contribution run

The [first contribution run](https://github.com/Y4NN777/mishkan-proof-layer-base/actions/runs/49194654227) tested published commit `cb179816fcd736b5a14f2d3167ca0e30ed908f1e` on `feat/codex-workflow-dashboard-evidence-reports`.

| Job | Result |
|---|---|
| Ubuntu, Node 20/22/24 | All three full suites passed |
| Plugin manifests | Passed |
| Codex hook protocol, Ubuntu/macOS | Both passed, including verified offline report generation and artifact upload |
| Dashboard browser | 166 assertions passed, then Evidence navigation timed out |
| Full macOS suite, Node 24 | Failed one memory-learning assertion: `peaks.json` did not exist when read |

The owner downloaded failed-job logs and browser artifacts through authenticated `gh`. The original receipts are kept locally in `.proof/ci-failures-49194654227.log`, `.proof/ci-browser-49194654227.log`, and `.proof/ci-browser-49194654227/`. The 390 px dashboard/title layouts passed and have actual CI screenshots; the Evidence-specific checks had not executed when navigation failed.

The browser's failure screenshot shows a JSON document in place of the dashboard. The test's glob route matched the dashboard document's `?data=/evidence-sample.json` query. Commit `d8d5450` matches only the feed request's pathname and adds an assertion that dashboard navigation returns HTML. It retains the existing evidence/export assertions and their timeout.

For macOS, the foreground guard exits separately from its detached watcher, whose footprint sampling can still be running. The absent peak file was observed; the precise scheduling delay is inferred from that lifecycle, not measured in the remote log. Commit `feb6526` replaces fixed sleeps with a bounded wait for complete JSON and the specific worker record before retaining the original assertions. The memory thresholds, worker count, guard timeouts, and gate decisions remain unchanged. Four helper tests pass locally. A fresh macOS run must confirm the correction.

## Follow-up run

The [follow-up run](https://github.com/Y4NN777/mishkan-proof-layer-base/actions/runs/49196356601) tests published commit `e73bcaa`. All three full Linux suites, the full macOS suite, manifest validation, and both protocol jobs passed. This confirms the macOS synchronization correction. The browser job was still running when this update was written; its success is not asserted.

A separate native Chrome probe reproduced the file-type issue in the offline test: identical HTML without a filename extension opens as plain text, while a `.html` file renders its heading. The test had opened Playwright's extensionless temporary download path. It now saves the download as `evidence-report.html`, verifies the suggested download name and exact bytes, and opens that saved file offline. Its heading wait and download wait have explicit bounds so a missing event cannot consume the entire runner budget. The report's production download name and renderer are unchanged.

## Still required

- Publish the offline-file navigation correction and observe the full browser rerun for its exact commit.
- Preserve the required macOS and other checks; no infrastructure cancellation is counted as a passing test.
- Authenticated Codex hook acceptance and native telemetry payload/correlation remain separate, unverified client-level checks.
