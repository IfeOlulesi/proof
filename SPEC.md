# proof 0.10 → 1.0: a chat that never waits on the suite

## Goal
Today proof runs the checks inside the chat you are talking to: after any reply that touched a watched folder, the
Stop hook runs the full suite and the chat is locked until it ends. Users cancel the hook by hand, which defeats it,
and one user turned proof off. When this works, the chat stays responsive: a rename or a button copy change runs
only what it can break (often nothing), heavy runs never block the chat, and for real build work the chat becomes a
supervisor that hands units to subagents in their own git worktrees, keeps time on them, and merges their work. Every
message between supervisor and subagents shows up live on the proof dashboard, so the user can see where things
stand without asking.

Built in two stages: **C (0.10) — a gate that runs only what applies**, then **A (1.0) — supervisor and subagents**.

## Non-goals
- No separate headless worker sessions (`claude -p`) and no mail server. Workers are the agent's native subagents.
- No dependency on mai (github.com/monorithm/mai) or any Docker/Go runtime; its design is borrowed, not its code.
- No git submodules. Worktrees cover parallel work; submodules solve cross-repo code sharing, which isn't the problem.
- No live two-way chat with a subagent mid-task. Messages are delivered at the subagent's next tool step.
- No weakening of the commit gate: before each commit, every check still runs in full.
- Supervisor mode in other agents (opencode, Codex, …) only where their subagents and hooks allow; Claude Code first.

## Users
- Primary: a developer using proof in Claude Code on a project with a slow suite (minutes), who wants to keep talking
  to the chat while work and checks run.
- Secondary: the same developer watching the dashboard to follow a multi-unit build without interrupting the chat.

## Core flows
1. Small change (C): user asks for a rename or copy change → reply ends → gate classifies the change → runs only
   related checks (or none, for docs/copy-only) → reply ends in seconds.
2. Heavy check (C): reply changes code with a slow suite → gate starts the run in the background and lets the reply
   end → the result is reported at the start of the next turn (or blocks the next commit if red).
3. Dispatch (A): user asks for a multi-unit build → supervisor splits it into units → spawns one subagent per unit in
   its own worktree, each with a time budget → posts a dispatch message per unit to the mailbox.
4. Work (A): subagent works in its worktree → its own gate runs at SubagentStop → it posts progress and a final
   report (what changed, what checks ran, evidence) to the mailbox.
5. Time (A): a unit passes its budget → the supervisor is told at its next step (elapsed vs budget) → it nudges,
   re-scopes or stops the subagent, and that message goes to the mailbox too.
6. Merge (A): supervisor merges a finished worktree → full checks run once on the merged result → green merges land,
   red goes back to a subagent with the failure.
7. Follow (A): user opens the dashboard → clicks a task's Mailbox → sees the thread (dispatch, progress, nudges,
   report) updating live.

## Acceptance criteria
- [ ] (C) The gate sees renames as renames: changed files come from `git diff --name-status -M` (plus a plain mv paired by content), so a rename counts as its new path and doesn't force the full command; a renamed file can still break its importers, so the check's `fast` runs on the new path. verify: tests/gate-classify.sh `git mv` and plain mv cases asserting fast ran on the new path and full did not; a real deletion still runs full
- [ ] (C) Per reply, a check skips changes it can't be affected by: its own `skipWhen` globs, and prose files (*.md, *.txt, LICENSE, CHANGELOG…) for a check that runs a known test, type or lint tool; a check that isn't a known tool still runs on prose (proof's own suite tests its .md rules). Before a commit nothing is skipped. verify: tests/gate-classify.sh prose and skipWhen cases (marker files, not wall time)
- [ ] (C) Code changes run only related tests by building on the existing `fast` + `{files}` field, no new field: setup writes `fast` for jest, vitest, and (through proof's related.mjs, which runs the full command when it finds no related test) pytest and node --test; proof's own `all` check gets a `fast` that runs only the related suites. verify: tests/gate-classify.sh related.mjs cases; tests/setup.sh asserting the written `fast` per runner
- [ ] (C) A check runs in the background per reply when it says `background: true`, or (unset) when its last run of the same kind here took over 60 s by the ledger; `background: false` keeps it in the foreground. The reply ends before it finishes. verify: tests/gate-background.sh with a check that waits on a file the test creates only after the gate returned
- [ ] (C) proof registers a UserPromptSubmit hook in Claude Code (hooks.json, gate.mjs --prompt); a finished background run is reported there via additionalContext (green as one line, red as a failure to fix first) or, if no prompt came first, at the next Stop as a block. verify: tests/gate-background.sh prompt and turn-end cases plus the hooks.json assertion
- [ ] (C) A commit while a background run is still going waits for it, then runs the full checks (reusing its pass from the cache), and is denied if red. verify: tests/gate-background.sh commit cases
- [ ] (C) `background` and `skipWhen` are covered by checkTamper: background is never weakening; a new skipWhen glob is, unless it only skips prose. verify: tests/gate.sh check-definition cases
- [ ] (C) On proof itself, fewer full-suite runs per reply. verify: node tests/replay-gate.mjs over the last 50 commits (an estimate: commits stand in for replies, since the ledger doesn't keep changed files) exits 0 with after < before and every full run listed with its reason
- [ ] (A) Supervisor mode is on by default (decided 2026-12-02) and turned off per project by `"supervisor": false` in .claude/proof.json; with it on, session-start rules tell the main chat to dispatch build units to background subagents and keep proof:quick-size fixes for itself, and the main chat's Stop gate runs only fast checks on its own edits. verify: session-start fixture test asserting the rule text when on by default and its absence with "supervisor": false; gate test asserting supervisor-mode Stop plans no full run
- [ ] (A) Subagents run in background (run_in_background) with the Agent tool's native `isolation: "worktree"`; proof learns each worktree path from the SubagentStop hook input and records it in the mailbox. verify: hook-input fixture test from a captured real SubagentStop payload; manual steps: 1) set supervisor: true in a sample repo and ask for a 2-unit build, 2) `git worktree list` shows two worktrees, 3) the mailbox has a worktree path for each unit
- [ ] (A) proof registers a SubagentStop hook, and gate.mjs gets a subagent mode that runs the checks inside that worktree (cwd from the hook input) and blocks the subagent, not the supervisor, on red. verify: tests/gate-subagent.sh with a fixture worktree and a red check asserting the block targets the subagent and runs with that cwd
- [ ] (A) Mail is written with `node scripts/mail.mjs send --task T --to X --kind dispatch|progress|nudge|report|merge --body ...` (supervisors and subagents are told to use it in their rules), appending to `.proof/mail/<task>.jsonl` with id, thread, from, to, kind, body, sent_at, budget_ms (dispatch only; default 30 min when not set). verify: tests/mail.sh of the CLI and schema, including the default budget
- [ ] (A) Unread mail for an agent is injected once at its next tool call of any kind: proof adds a PreToolUse (or PostToolUse, whichever can add context) hook matching every tool that reads the mailbox for that agent's id. verify: tests/mail-hook.sh feeding Edit and Bash events for a subagent with one unread message, asserting it is injected once and marked read
- [ ] (A) Time awareness without blocking: because subagents run in background, the supervisor gets a status line at each of its tool calls and each prompt (elapsed vs budget per running unit, over-budget flagged); a subagent over budget gets an automatic nudge through its own mail hook. verify: tests/mail-hook.sh with a fixture unit at 130% of budget asserting the supervisor status line and the nudge in the subagent's mailbox
- [ ] (A) Merges go through the commit gate: the supervisor merges with `git merge --no-ff --no-commit` and then commits, so gate --commit runs every check on the merged tree; guard.mjs denies a plain `git merge` of a subagent branch in supervisor mode. verify: tests/gate-merge.sh with a fixture worktree whose merge breaks a test asserting the commit is denied and a plain merge is refused
- [ ] (A) The dashboard shows a Mailbox per task: threads in order with sender, kind and time, elapsed vs budget per unit, updating live. verify: dashboard test that appends a message to a fixture mailbox and asserts it renders on the next update poll (no fixed-time assert); screen matched to its mockup with fidelity/verify-screen.sh
- [ ] (A) New subagents wait their turn near the memory ceiling (admit.mjs, already on Agent/Task). verify: admit test with a fixture memory reading near the ceiling asserting the spawn waits

## Risks and assumptions
- MEASURED 2026-11-26 (captured hook input from a real isolation: "worktree" subagent): a subagent's PreToolUse input carries `agent_id` and `agent_type`, the parent's `session_id`, and `cwd` = its worktree `.claude/worktrees/agent-<agent_id>` on branch `worktree-agent-<agent_id>`; the main chat's calls have no `agent_id`. Still to capture: the SubagentStop payload (documented to carry agent_id/agent_type; its cwd is not documented). — cheapest test: register SubagentStop and log one.
- PreToolUse/PostToolUse additionalContext reaches the model mid-turn (documented as supported; timing not documented). — cheapest test: inject a marker from PostToolUse and ask a subagent to echo it.
- Change classification can miss code hidden in "copy" files (e.g. JSON config that code reads). — cheapest test: run the classifier over the replay set and hand-check every "skip".
- Background runs compete for memory with the next turn's work. — cheapest test: run one under admit/guard while a second test run starts, and read mem.mjs.
- Users accept the supervisor not editing code itself for small fixes. — assumption; proof:quick stays in the main chat.

## Decision log
- 2026-11-26 — Related tests build on the existing `fast` + `{files}` field, not a new `related` field, so there's one mechanism and one set of tamper rules.
- 2026-11-26 — Use the Agent tool's native worktree isolation, not proof-named worktrees, so proof doesn't fight the agent's own lifecycle.
- 2026-11-26 — Native subagents in worktrees (option A), not headless sessions (B), because they need no extra process machinery and fit units that end when done. Revisit if users need mid-task back-and-forth with a worker.
- 2026-12-02 — Supervisor mode is on by default (user decision), opt-out with "supervisor": false. To keep the gate's guarantee, the main chat's Stop goes quiet only while a dispatched unit is out, and only worktree subagents are gated.
- 2026-11-26 — Ship the smarter gate (C) first as 0.10 because it fixes the blocking complaint on its own and A reuses it per worktree. Revisit if C's replay shows little saving.
- 2026-11-26 — Borrow mai's design (addresses, threads, "you have mail" hook, small tool set) but not mai itself, because it needs Docker + a mail server, has no time awareness, and is a two-week-old solo project with a breaking 3.0. Revisit if it becomes a widely used standard.
- 2026-11-26 — No submodules, because they don't help parallel agents in one repo.

## Open questions
- Supervisor mode opt-in for 1.0 (proposed) or on by default? — owner: user
- Should the user be able to send mail to a subagent from the dashboard? Not in 1.0 (proposed). — owner: user
- Default budget per unit: 30 min proposed. — owner: user
