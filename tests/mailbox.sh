#!/usr/bin/env bash
# The dashboard's Mailbox tab, its data: each task's units read from .proof/mail/<task>.jsonl (mail.mjs), with elapsed
# vs budget, the state each unit is in, and an error (with the rest still shown) when a line can't be read.
# The page itself is tested in a browser by tests/dashboard-page.mjs (== mailbox).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
M="$S/mail.mjs"
echo x > a && git add -A && git commit -qm init
BOX="$R/.proof/mail/build.jsonl"
# mb [now offset in minutes]: the mailbox as the page gets it, for the repo, looked up from a worktree-free cwd.
mb() { node --input-type=module -e "import { mailbox } from '$S/dashboard.mjs'; console.log(JSON.stringify(mailbox('$R', { now: Date.now() + Number('${1:-0}') * 60e3 })))"; }
field() { node -e 'const v = JSON.parse(require("fs").readFileSync(0, "utf8")); console.log(JSON.stringify(eval(process.argv[1])))' "$1"; }
# put <minutes ago> <json>: append a raw message, stamped that many minutes ago.
put() { node -e 'const [f, ago, j] = process.argv.slice(1); const m = JSON.parse(j); m.sent_at = Date.now() - Number(ago) * 60e3; m.id = m.id || Math.random().toString(36).slice(2); m.task = "build"; require("fs").mkdirSync(require("path").dirname(f), { recursive: true }); require("fs").appendFileSync(f, JSON.stringify(m) + "\n")' "$BOX" "$@"; }

echo "== no mailbox"
v=$(mb)
expect "a repo with no mailbox has no tasks" "[ \$(field 'v.tasks.length' <<<\"\$v\") = 0 ]"

echo "== a dispatch and progress"
put 22 '{"id":"d1","thread":"d1","from":"supervisor","to":"A2","unit":"A2","kind":"dispatch","body":"Build A2","budget_ms":1800000}'
put 9 '{"thread":"d1","from":"A2","to":"supervisor","unit":"A2","kind":"progress","body":"6/6 green"}'
v=$(mb)
expect "one task, named for its file" "[ \$(field 'v.tasks.map(t=>t.task).join()' <<<\"\$v\") = '\"build\"' ]"
expect "one unit with both messages, oldest first" "[ \$(field 'v.tasks[0].units[0].msgs.map(m=>m.kind).join()' <<<\"\$v\") = '\"dispatch,progress\"' ]"
expect "its budget and when it started" "[ \$(field 'v.tasks[0].units[0].budget_ms' <<<\"\$v\") = 1800000 ] && [ \$(field 'Math.round((Date.now()-v.tasks[0].units[0].started)/60e3)' <<<\"\$v\") = 22 ]"
expect "working, within budget" "[ \$(field 'v.tasks[0].units[0].state' <<<\"\$v\") = '\"working\"' ]"
expect "the file the page names in an error" "[ \$(field 'v.tasks[0].file' <<<\"\$v\") = '\".proof/mail/build.jsonl\"' ]"

echo "== over budget"
v=$(mb 10)
expect "32 minutes into a 30-minute budget is over budget" "[ \$(field 'v.tasks[0].units[0].state' <<<\"\$v\") = '\"over\"' ]"

echo "== abandoned: no report and no word from it for 4x its budget (at least 2 hours)"
v=$(mb 115)
expect "two hours without word from a 30-minute unit: abandoned, not over budget" "[ \$(field 'v.tasks[0].units[0].state' <<<\"\$v\") = '\"abandoned\"' ]"
node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ d1: Date.now() }))' "$R/.proof/mail/.alive.json"
v=$(mb 115)
expect "a tool call its subagent made since (.alive.json) is word from it: over budget, not abandoned" "[ \$(field 'v.tasks[0].units[0].state' <<<\"\$v\") = '\"over\"' ]"

echo "== reported, merged, merge blocked"
put 20 '{"id":"d2","thread":"d2","from":"supervisor","to":"A6","unit":"A6","kind":"dispatch","body":"Build A6","budget_ms":1800000}'
put 4 '{"thread":"d2","from":"A6","to":"supervisor","unit":"A6","kind":"report","body":"12/12"}'
v=$(mb 60)
expect "a report stops the clock: reported, not over budget an hour later" "[ \$(field 'v.tasks[0].units.find(u=>u.unit===\"A6\").state' <<<\"\$v\") = '\"reported\"' ] && [ \$(field 'v.tasks[0].units.find(u=>u.unit===\"A6\").end !== null' <<<\"\$v\") = true ]"
put 3 '{"thread":"d2","from":"supervisor","to":"A6","unit":"A6","kind":"merge","body":"Merged v1-a6."}'
v=$(mb)
expect "a merge after it: merged" "[ \$(field 'v.tasks[0].units.find(u=>u.unit===\"A6\").state' <<<\"\$v\") = '\"merged\"' ]"
expect "nothing needs you yet" "[ \$(field 'v.tasks[0].needsYou' <<<\"\$v\") = false ]"
put 2 '{"thread":"d1","from":"proof","to":"supervisor","unit":"A2","kind":"merge","body":"Merge blocked: mail-hook.sh fails on the merged tree."}'
v=$(mb)
expect "a merge message that says blocked: merge blocked" "[ \$(field 'v.tasks[0].units.find(u=>u.unit===\"A2\").state' <<<\"\$v\") = '\"blocked\"' ]"
expect "and the task needs you" "[ \$(field 'v.tasks[0].needsYou' <<<\"\$v\") = true ]"

echo "== from the CLI, live"
node "$M" send --task build --to A9 --kind dispatch --body 'Queued: build A9 later' --budget 45m >/dev/null
v=$(mb)
expect "a message sent with mail.mjs shows on the next read" "[ \$(field 'v.tasks[0].units.find(u=>u.unit===\"A9\").budget_ms' <<<\"\$v\") = 2700000 ]"
expect "a queued dispatch nobody answered yet is waiting" "[ \$(field 'v.tasks[0].units.find(u=>u.unit===\"A9\").state' <<<\"\$v\") = '\"idle\"' ]"

echo "== a line that can't be read"
n0=$(field 'v.tasks[0].units.flatMap(u=>u.msgs).length' <<<"$v")
printf '{"id":"cut","thread":"d1","kind":"progr' >> "$BOX"
v=$(mb)
expect "the rest still shows" "[ \$(field 'v.tasks[0].units.flatMap(u=>u.msgs).length' <<<\"\$v\") = $n0 ]"
expect "with an error: the last line is cut off, and how many messages show" "[ \$(field 'v.tasks[0].error.last' <<<\"\$v\") = true ] && [ \$(field 'v.tasks[0].error.shown' <<<\"\$v\") = $n0 ]"
printf '\n{"thread":"d1","from":"A2","to":"supervisor","unit":"A2","kind":"progress","body":"after","sent_at":%s,"id":"z"}\n' "$(now_ms)" >> "$BOX"
v=$(mb)
expect "a bad line in the middle is named by its number" "[ \$(field 'v.tasks[0].error.last' <<<\"\$v\") = false ] && [ \$(field 'v.tasks[0].error.line' <<<\"\$v\") = 8 ]"

echo "== on the session, through board()"
mkdir -p "$T/logs"
node -e 'const r = { type: "user", message: { role: "user", content: "go" }, timestamp: new Date().toISOString(), uuid: "u1", sessionId: "s1", cwd: process.argv[1] }; require("fs").writeFileSync(process.argv[2], JSON.stringify(r) + "\n")' "$R" "$T/logs/s1.jsonl"
git worktree add -q "$T/wt" -b w 2>/dev/null
v=$(node --input-type=module -e "import { loadSessions } from '$S/timeline.mjs'; import { board } from '$S/dashboard.mjs'; const [s] = loadSessions(['$T/logs']); console.log(JSON.stringify(board([s], { windowMs: 24 * 3600e3 }).sessions[0]))")
expect "each session carries its repo's mailbox" "[ \$(field 'v.mail.tasks[0].task' <<<\"\$v\") = '\"build\"' ]"
v=$(node --input-type=module -e "import { mailbox } from '$S/dashboard.mjs'; console.log(JSON.stringify(mailbox('$T/wt')))")
expect "a session in a worktree reads the main checkout's mailbox" "[ \$(field 'v.tasks[0].task' <<<\"\$v\") = '\"build\"' ]"

finish
