# Codex runtime validation

Date: 2026-12-14. Baseline: f77a318. Host: Linux, Node 24.21.0, Codex CLI 0.172.0.

## Results and limits

| Check | Result | What it establishes |
|---|---|---|
| `codex --version` and command help | passed | Installed CLI version and available flags |
| `codex app-server generate-json-schema --experimental --out <scratch>` | passed | Installed CLI can generate its app-server schema, including hooks inspection types |
| Isolated Proof install and uninstall | passed | Project hook/skill files were installed and removed; no files remained outside the fixture's `.git` directory |
| `node tests/agents.mjs` | 60 fixtures passed | Existing documented adapter input/output contracts |
| Scripted hook session preflight | unavailable, exit 2 | The host cannot support the synchronous subprocess capture used by the unchanged hooks |
| Actual `codex exec --ephemeral` invocation | unavailable, exit 1 | The client failed before app-server initialization; no model turn or hook acceptance was observed |
| Original GitHub pipeline | inspected through public API on follow-up | Baseline Linux/manifest jobs passed; macOS could not acquire a hosted runner. Earlier upstream dashboard failure has no retained job details |

The actual client was invoked in an isolated Git fixture using `--no-daemon`, `--sandbox read-only`, `--ask-for-approval never`, and `exec --ephemeral --json --skip-git-repo-check`. It warned that project configuration was untrusted and failed with `failed to initialize in-process app-server client: Read-only file system (os error 30)`. The validation did not change hook trust, user configuration, `HOME`, or `CODEX_HOME`.

The adapter remains labeled built from documentation. CLI schema generation and fixture tests do not establish a successful authenticated Codex workflow. Current official documentation distinguishes [local Codex hooks](https://learn.chatgpt.com/docs/hooks) from unsupported local command hooks under cloud orchestration; validate the intended client surface explicitly.

## Guard diagnosis

The preserved baseline run passed memory-reading, gate, gate-classify, and gate-background. Its next suite logged two failures: the memory-leak classification took 69,801 ms rather than the asserted less-than-4,000 ms, and Stop lacked the expected guard-memory diagnosis. That run was interrupted; it was not a full passing run.

A safe follow-up used a fixed, self-expiring Node process rather than the unbounded allocator. A two-second guard limit stopped it with status 124 after about 3.15 seconds, but synchronous captured output was unavailable.

The narrower diagnostic found:

```
spawnSync('ps', ['-A', '-o', 'pid=,comm='])
  error.code = EPERM, status = 0, partial stdout present
spawnSync('node', ['-e', 'console.log("probe")']) with pipe capture
  error.code = EPERM, status = 0, stdout empty
same Node child with stdout/stderr redirected to regular files
  no spawn error, status = 0, stdout = "probe\n"
```

`guard.mjs` reads process memory through `execFileSync('ps', ...)`. When that call throws, its existing fallback treats the process group as running with unknown memory, represented as zero MB. This explains why the present host cannot reliably exercise memory classification. It does not establish a product defect on an unrestricted host, and it does not identify the original pipeline failure. Guard limits, assertions, and product behavior were not changed.

## Reproducing a failure-to-pass hook session

Run on a host where the preflight succeeds:

```sh
node tests/codex-session.mjs --out /tmp/proof-codex-session-new
```

The output directory must not already exist. The runner creates an isolated project, installs Proof there, sends documented Codex hook inputs to the real hook scripts, observes a failing check and denied commit permission, changes the fixture code, and requires a passing check and permitted commit command. It preserves the event log, ledger, fixture, command captures, and `validation.json`, then removes the installed hook/skill files. It never claims that commit permission means a commit occurred.

The runner exits 0 only when the scripted protocol assertions pass, 1 on a protocol failure, and 2 when prerequisites are unavailable. Its receipt always identifies `source` as `scripted Codex hook protocol` and `liveClient` as `false`. An unavailable preflight produces no fabricated check outcomes or failure-to-pass evidence.

This runner is not an authenticated Codex model session. Complete live validation separately in a trusted disposable project using the normal client hook review flow, preserve sanitized observed inputs, and exercise pass, block, recovery, install, and uninstall. Preserve a failing result before any adapter correction.

## Follow-up automation

The dedicated Linux/macOS CI job now runs the isolated protocol and then `node tests/codex-protocol-report.mjs <output-directory>`. Report publication requires a successful receipt plus complete scoped check failure, changed-content recovery, and blocked/allowed commit-gate records. It uses the existing shared projection and static renderer. Five tests verify exact snapshot/report output, unavailable/failed receipt rejection, missing/incompatible evidence rejection, overwrite protection, and physical project scope through a temporary-directory symlink.

Only the diagnostic receipt and filtered snapshot/report are uploaded. A prerequisite failure is a job failure, not a successful skip. This job has not run remotely in this environment. A fresh local attempt still exits unavailable with synchronous-capture `EPERM`; the browser runner still fails on loopback `listen EPERM`.

Fresh `gh run list` and `gh api` attempts cannot reach `api.github.com`. `gh auth status` also reports invalid authentication for the configured account. Remote authentication and connectivity must be restored before inspecting or triggering the real pipeline. No token was printed or modified.

Public REST access later became available through `curl`; see the [pipeline investigation](github-pipeline-validation.md). That permits read-only inspection without resolving the `gh` command's authenticated access. Failure of `gh auth status` while connectivity fails is not independent proof that the stored token is invalid.
