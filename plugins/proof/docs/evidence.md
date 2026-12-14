# Evidence graphs and offline reports

Open a session in the dashboard and choose **Evidence**. The graph shows retained check, tool, and scoped commit-output records in timestamp order. Select a node or use the event table to inspect its source facts. Source records and comparisons come from the same read-only projection used by the report command.

The graph does not assert causation. A passing check on changed code is distinct from a possible flake on equal code. Both labels require compatible content-fingerprint provenance. Transcript edit counters, missing provenance, different algorithms, and different working trees leave the relationship unknown. Equal timestamps do not create strict timestamp-order links.

## Export from the dashboard

1. Optionally select up to four PNG or JPEG screenshots, each at most 2 MiB and 20 million pixels.
2. Choose **Prepare report** and inspect the preview.
3. Choose **Download previewed report**. This downloads the exact prepared HTML, even if polling has since updated the live session.

Changing the selected images clears the prepared report. The preview is sandboxed. Downloads stay on your machine; this feature does not upload or post anything.

The report is one static HTML file. It works without the monitor or a network connection. Its content policy disables scripts, network connections, forms, and external resources. Only explicitly selected raster images are embedded. SVG, external references, oversized images, and symlink inputs in the CLI are rejected. Image bytes are included as selected; inspect them before sharing.

## Export from the command line

Use the exact session ID, agent, project root, and Proof data/log location. The installed hook commands contain their shared data location after `--data`. For a linked worktree, use that worktree's root, not the main checkout's common Git directory.

```sh
node plugins/proof/scripts/report.mjs \
  --logs /path/to/proof-data \
  --session SESSION_ID \
  --agent codex \
  --project /path/to/project-root \
  --out /path/to/new-report.html
```

`--logs` accepts one log file or a directory containing exactly one matching session file in a supported layout. Session prefixes, ambiguous matches, and mismatched project/agent identities are rejected. `--ledger` overrides the default `~/.config/proof/ledger.jsonl`. Repeat `--screenshot /path/to/image.png` to attach selected images.

The output must be a new file. Existing files are never overwritten. Success exits 0; invalid input or output errors exit 2. Use `--help` for the command contract.

## Privacy and evidence limits

- The shareable snapshot excludes raw prompts, session titles, command output, commands, commit messages, credentials fields, private paths, and unrelated session records. Session/project IDs and check names use aliases. Check aliases are local to the retained snapshot.
- Source IDs refer to embedded, allowlisted facts. Record numbers refer to the supplied retained input window, not necessarily absolute line numbers in an entire permanent ledger.
- Tool durations matched by tool ID are measured. Fallback end matching is labeled inferred. Missing or cross-scope ends yield unavailable durations. Durations of parallel work are not summed into a wall-time claim.
- A commit gate allowing a command does not produce a commit node. Commit-output records are transcript evidence, not Git-object verification or proof that this run created a commit. Commands that change directory, use Git directory overrides, or otherwise lack conservative scope evidence remain unscoped. No scoped commit record is reported explicitly as unavailable.
- Model time, token counts, and cost remain unavailable. No metrics are inferred from hook gaps. See [native telemetry assessment](codex-telemetry.md).
- Cached, skipped, timed-out, interrupted, and unknown outcomes remain distinct. A skipped or cached check is not a newly observed passing run.
- A session without project identity remains visible with unavailable evidence. Linked worktrees retain their own scope. Tools and checks from another project or agent are not joined by timing proximity.

The projection reads at most 4 MiB of ledger data and retains at most 1,000 ledger records and 300 graph nodes. The report loader reads at most 8 MiB of the selected session log. Truncation, missing data, and malformed input are disclosed as partial evidence. The whole exported HTML is limited to 12 MiB, including base64 image expansion.

Older ledger records lack the new fingerprint metadata. They remain usable as check records, but their code-state relationships remain unknown. No ledger migration or gate-policy change is required.

## Reproducible examples

This committed dataset is a scripted example, not an authenticated Codex run:

```sh
node plugins/proof/scripts/report.mjs \
  --logs tests/fixtures/evidence \
  --session scripted-codex-example \
  --project /fixture/project \
  --ledger tests/fixtures/evidence/ledger.jsonl \
  --out /tmp/proof-scripted-example-new.html \
  --fixture
```

`--fixture` adds an explicit disclosure to the report. Do not present this example as live-client validation.

For a real hook-protocol execution in an isolated project, run `node tests/codex-session.mjs --out /tmp/proof-protocol-new`. It records its own availability and outcomes and always distinguishes scripted hook inputs from a model session. An unavailable prerequisite yields exit 2 instead of fabricated check results. See the [runtime validation record](../../../docs/delivery/codex-runtime-validation.md).

After that execution passes, run `node tests/codex-protocol-report.mjs /tmp/proof-protocol-new`. It requires observed failing and passing checks on comparable changed code, blocked and allowed commit gates, and complete evidence. It writes `report.html` and the exact filtered `snapshot.json` without overwriting existing files. Failed or unavailable executions cannot publish a successful report. The report remains explicitly marked as a scripted hook protocol, without an authenticated model turn.

The dedicated Codex protocol CI job runs this sequence on Linux and macOS. Its artifacts include only `validation.json`, `snapshot.json`, and `report.html`. Raw hook inputs, command captures, project files, and the original ledger are not uploaded. A failed prerequisite fails the job and preserves its diagnostic receipt.

## Checks

```sh
bash tests/evidence.sh
node tests/agents.mjs
node tests/browser-run.mjs
```

The browser runner requires the pinned Playwright version installed by `.github/workflows/test.yml`. It serves only repository fixtures on an ephemeral loopback port, runs the existing dashboard interactions plus evidence/export and overflow regressions, and writes screenshots, traces, and the exported example under `.proof/browser-artifacts/`. Browser CI covers 390, 768, 1024, and 1280 px. Local host restrictions and failed validations must remain visible in delivery records.
