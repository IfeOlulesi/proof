# Codex evidence delivery

Baseline: upstream main at f77a318. Delivery branch: `feat/codex-workflow-dashboard-evidence-reports`. No upstream merge, promotion, deployment, user hook-trust change, or telemetry export is part of this delivery.

## Implemented

- A shared, read-only evidence projection with project/agent/session isolation, working-tree scope, typed provenance, bounded inputs, and explicit incomplete states.
- A live Evidence tab with selectable records, source facts, relationship links, and a keyboard-usable event table.
- A static offline HTML report from either the exact browser preview or an explicitly selected CLI session, with bounded optional raster screenshots.
- Long-title wrapping, wrapping narrow navigation tabs, and scoped thin native scrollbars.
- A dedicated browser CI job preserving existing interactions and adding overflow, evidence selection, invalid-image recovery, offline export, and exact-preview download assertions.
- An isolated hook-protocol runner, actual-client availability diagnostics, and a native Codex telemetry feasibility assessment. A telemetry bridge was not enabled without verified payload/correlation evidence.

## Passing local evidence

| Check | Observed result |
|---|---|
| `node tests/evidence.mjs` | 16 passed |
| `node tests/report.mjs` | 7 passed |
| `node tests/codex-protocol-report.test.mjs` | 5 passed |
| `node tests/wait-for-json.test.mjs` | 4 passed |
| `node tests/agents.mjs` | 60 adapter fixtures passed |
| Existing ledger suite | 46 passed, zero failed |
| Syntax checks | Updated ESM/CommonJS/browser-runner scripts valid |
| Long-title regression | Baseline document width 2021 at a 500 px viewport; corrected widths fit 500, 768, 1024, and 1280 px |
| Final Evidence view in direct Chrome | Seven graph/table records, source selection and changed-code relationship, prepared report present, zero page errors, no horizontal overflow at those four widths |
| Browser/CLI report parity | The actual browser-prepared HTML equals the CLI-generated HTML byte-for-byte at all four locally measured widths |

Local Chrome clamps the requested 390 px window to 500 CSS px. Do not claim a local 390 px result; that width is configured in browser CI.

## Observed failures and corrections

The tests were observed failing before the corresponding corrections. Each fix and regression is committed together:

- `9e227cd`: equal timestamps no longer create strict observed-order links.
- `cd4ed94`: the image budget accounts for base64 expansion of four valid 2 MiB screenshots while preserving the 12 MiB whole-report limit.
- `83abea0`: missing project identity and linked worktrees use evidence scope rather than shared-mailbox scope.
- `f317283`: cross-directory commit commands do not assign another project's output to the starting directory; absent scoped commit records are disclosed.
- `886005a`: the visual-arrow correction draws only supported timestamp relationships. Its browser regression checks four supported arrows rather than six arrows across tied timestamps.
- `d151cd1`: long titles no longer force horizontal page overflow; detail tabs wrap on narrow layouts.

Local red receipts are retained in `.proof/evidence-final/validation/`. No existing guard assertion or gate outcome was weakened.

## Validation limits and release blockers

- The installed manifest validator reports `Not validated: couldn't start the check`. Therefore `bash tests/run.sh evidence` exits nonzero despite passing syntax and all evidence/report cases.
- The broader targeted run reported dashboard 37 passed and 2 failed because monitor response files were empty after loopback `listen EPERM`; the ledger portion passed all 46 checks. Installer-output assertions failed under restricted subprocess capture, and the agent portion reached the 120-second bound. This is not a passing full suite.
- Full Playwright execution is unavailable in the agent's restricted environment because loopback setup hits `EPERM`. Direct Chrome fixture rendering was used for the explicitly listed local checks. The first actual CI run passed 166 browser assertions, including the 390 px dashboard layouts, before the Evidence test's feed interception replaced its own HTML navigation. The follow-up targets only the feed pathname and preserves the remaining assertions. A full rerun is pending.
- Actual Codex CLI 0.172.0 stopped before app-server initialization on read-only client state; the disposable project was untrusted. No authenticated model turn or accepted live hook invocation was observed. The protocol runner reports unavailable rather than manufacturing a failure/pass cycle on this host.
- Public GitHub API access is now available. The baseline's red test run is attributable to macOS hosted-runner acquisition failure; Linux and manifest jobs passed. Earlier dashboard work passed on the owner fork, while its historical upstream failure lacks retained job details. See the [remote pipeline investigation](github-pipeline-validation.md). No claim is made that the new contribution's remote jobs or a separate Codex client defect have passed.
- The optional outside review wrapper could not stage its prompt (`EPERM` on write); no external model review completed. Native review and observed regression fixes do not replace that missing coverage.

See [runtime diagnostics](codex-runtime-validation.md) and [telemetry assessment](../../plugins/proof/docs/codex-telemetry.md). Guard behavior was preserved because the safe diagnostics established an environment limitation, not a production defect.

## Inspectable local artifacts

These artifacts are intentionally outside tracked source and contain only the committed scripted fixture:

- `.proof/evidence-final/dashboard.html`: current embedded dashboard.
- `.proof/evidence-final/report.html`: actual static report, explicitly marked as a scripted fixture.
- `.proof/evidence-final/dashboard-1280.png` and `dashboard-500.png`: implemented live view captures.
- `.proof/evidence-final/report-1280.png`: implemented offline report capture.
- `.proof/evidence-final/measurements.json`: actual viewport, overflow, source-selection, error, and exact-preview parity receipts.
- `.proof/evidence-final/layout-observations.json`: the observed long-title failure and corrected dimensions.

## History and next verification

Responsibilities have separate branches and atomic behavior/test commits. Their merge commits on `feat/codex-workflow-dashboard-evidence-reports` preserve the groups without squash. The next validation is an unrestricted run of the existing suites and browser CI, followed by a trusted disposable Codex session. Promotion to another branch or release remains separate.

The PR description is prepared in [PR_DESCRIPTION.md](PR_DESCRIPTION.md). It reports the implementation and verification limits without claiming a green remote pipeline.

Follow-up: the CI protocol job now executes the real hook scripts in an isolated project on Linux/macOS and publishes only its receipt and verified filtered snapshot/report. The export validator requires actual retained failure/recovery and blocked/allowed gate records, with no incomplete evidence. Its five local tests pass, bringing `bash tests/evidence.sh` to 28 passing cases. The symlinked temporary-directory regression was observed failing with `No records match the selected session, agent and project scope` before canonicalizing the protocol output directory. Remote job execution remains unverified because GitHub connectivity and authentication are unavailable here.

The owner subsequently published commit `cb17981`. Its actual CI run passes all Linux full suites, manifest validation, and both hook-protocol/export jobs. Browser navigation and the full macOS suite exposed the two test-synchronization/setup defects described in [the CI investigation](github-pipeline-validation.md). Their original failures were preserved before separate correction commits. No full green result is claimed before the follow-up runs complete.

At follow-up commit `e73bcaa`, all full Linux/macOS suites, manifests, and both protocol jobs pass. A native Chrome probe separately established that opening an extensionless temporary download displays raw text; the offline browser test now opens its saved `.html` report. The full browser result remains pending. See the linked investigation for both run IDs and the exact limits of these observations.
