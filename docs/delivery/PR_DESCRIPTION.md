# Add source-backed evidence graphs and offline session reports

Proof already records gate outcomes and session activity, but inspecting a failure-to-pass sequence or sharing its supporting evidence requires reading separate logs. This change adds an Evidence tab and a self-contained HTML report driven by one scoped projection. A maintainer can inspect check results, code-state comparisons, available commit-output records, and explicitly selected screenshots without running the monitor.

The projection distinguishes recorded, inferred, and unavailable facts. It compares only compatible content fingerprints, preserves incomplete/cached/skipped/interrupted states, isolates working trees and sessions, and never treats gate permission as a completed commit. Reports exclude raw prompts, commands/output, private paths, and unrelated records by default. Screenshot inclusion is explicit and bounded; saved reports disable scripts and network resources.

The dashboard also wraps long titles and narrow navigation tabs instead of creating horizontal page overflow. A dedicated Chromium CI job preserves existing dashboard interactions and adds evidence/export regressions with screenshots and traces.

Validation:

- 28 evidence/report/protocol-export cases and 60 adapter fixtures pass locally.
- Four asynchronous-result helper tests pass locally.
- The existing ledger suite passes all 46 checks.
- Direct Chrome checks at 500, 768, 1024, and 1280 px show no horizontal overflow or page errors. The prepared browser report exactly matches the CLI output.
- Regression cases were observed failing before the ordering, screenshot-budget, project-scope, commit-scope, and title-overflow fixes.

Remaining verification:

- The first contribution CI run passes all three full Linux suites, manifest validation, and both Linux/macOS hook-protocol jobs. Dashboard/title layout checks at 390 px passed and produced screenshots. The browser test then intercepted its own HTML navigation as fixture JSON; a pathname-only route and HTML-response assertion correct that test setup. Evidence-specific browser checks need a rerun.
- The full macOS suite observed a missing peak file before its detached watcher saved it. The test now waits for complete JSON and the expected key before keeping its original memory/worker assertions. The follow-up full macOS run passed; thresholds and gate decisions were not relaxed.
- A native Chrome probe also reproduced an offline test issue: Playwright's extensionless temporary download opens as plain text. The test now opens the saved `.html` report, retaining the exact-byte, network-offline, and event-count assertions. Full browser confirmation of this correction is pending.
- The installed manifest validator cannot start its check here. Broader monitor/installer tests are affected by loopback/subprocess restrictions; the full suite is not claimed green.
- Codex CLI 0.172.0 cannot initialize its client state in this environment. Scripted fixtures and the hook-protocol runner are explicitly distinguished from authenticated client validation.
- The baseline remote test run was inspected: Linux and manifest jobs passed, while macOS could not acquire a hosted runner. Earlier dashboard work passed on the owner fork, but its historical upstream failure has no retained job details. Native telemetry was assessed separately; no exporter or collector was enabled without actual payload/correlation evidence.

See `plugins/proof/docs/evidence.md` for usage and `docs/delivery/codex-evidence.md` for validation receipts and limitations. Commit groups preserve responsibility history without squash. No deployment or upstream merge is included.

A dedicated Linux/macOS job executes a scripted failure-to-pass session through the real Codex hook scripts, verifies the retained evidence, and uploads only the diagnostic receipt and filtered offline snapshot/report. Both protocol jobs passed in the first contribution run. Missing prerequisites fail the job. This establishes hook-protocol execution, without claiming authenticated model execution.
