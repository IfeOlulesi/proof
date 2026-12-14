# GitHub pipeline investigation

Observed 2026-12-14 through GitHub's public REST API. The `gh` command still cannot connect from this session, but public API access using `curl` works. This supersedes the earlier blanket statement that remote pipeline status was inaccessible.

## Baseline main

The [tests run at f77a318](https://github.com/IfeOlulesi/proof/actions/runs/47867900057) has an overall `failure` conclusion. Its Ubuntu jobs on Node 20, 22, and 24 passed, and its plugin-manifest job passed. The macOS Node 24 job was cancelled without executing any steps.

The [macOS check annotations](https://api.github.com/repos/IfeOlulesi/proof/check-runs/146799100866/annotations) report that a hosted runner could not acquire the job after repeated attempts, with a separate capacity notice for macOS arm64 runners. This is observed runner-capacity failure, not an observed failing product test. No assertion or job was removed to change that status.

The [release run for the same commit](https://github.com/IfeOlulesi/proof/actions/runs/47867900214) passed. A successful release job does not substitute for the missing macOS test execution.

## Owner fork and earlier dashboard work

The owner fork is [Y4NN777/mishkan-proof-layer-base](https://github.com/Y4NN777/mishkan-proof-layer-base), not `Y4NN777/proof`. Its `main` is at `e0cc9bec`; the contribution remains based on newer upstream `f77a318` and will use its own branch without updating the fork's `main`.

For the earlier dashboard commit `f2a728b`, the [fork test run](https://github.com/Y4NN777/mishkan-proof-layer-base/actions/runs/41939530777) passed while the [upstream pull-request run](https://github.com/IfeOlulesi/proof/actions/runs/41939540085) reports failure. The historical upstream jobs response contains no retained jobs, so its precise failure cause remains unavailable. The fork's passing result does not prove that the separate upstream failure had the same cause as the current baseline's capacity issue.

## Still required

- Publish the contribution branch to the owner fork and observe the runs for its exact commit.
- Inspect failures and preserve their evidence before changes. New browser/protocol jobs have not run remotely yet.
- Preserve the required macOS and other checks; no infrastructure cancellation is counted as a passing test.
- Authenticated Codex hook acceptance and native telemetry payload/correlation remain separate, unverified client-level checks.
