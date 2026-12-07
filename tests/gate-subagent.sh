#!/usr/bin/env bash
# The SubagentStop gate: a subagent's checks run inside its own worktree and a failure blocks the subagent only.
# Hook input shape as measured from a real worktree subagent: agent_id, agent_type, the parent's session_id, and
# cwd = .claude/worktrees/agent-<agent_id> (a real SubagentStop payload is in tests/fixtures/subagent-stop.json).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
export LOG=$T/log
mkdir -p src .claude
echo 'export const a = 1' > src/a.ts
echo '.claude/worktrees/' > .gitignore
cat > .claude/proof.json <<'J'
{ "checks": [
  {"name":"unit","run":"pwd >> \"$LOG\"; ! grep -rq BUG src","fast":"pwd >> \"$LOG\"; ! grep -q BUG {files}","files":["src/**/*.ts"],"when":["src/"]}
] }
J
git add -A && git commit -qm init
ID=a1b2c3
W="$R/.claude/worktrees/agent-$ID"
git worktree add -q "$W" -b "worktree-agent-$ID"
sub() { node -e 'process.stdout.write(JSON.stringify({session_id:"parent",agent_id:process.argv[1],agent_type:"general-purpose",hook_event_name:"SubagentStop",cwd:process.argv[2],stop_hook_active:process.argv[3]==="true",last_assistant_message:"Done."}))' "$ID" "$1" "${2:-false}" | node "$S/gate.mjs" --subagent; }

echo "== hooks.json"
expect "SubagentStop runs the gate in subagent mode" "node -e 'const h=require(\"$P/hooks/hooks.json\").hooks.SubagentStop; process.exit(h && h[0].hooks.some(x => /gate\\.mjs\" --subagent/.test(x.command)) ? 0 : 1)'"

echo "== red check in the worktree"
node "$S/mail.mjs" send --task build --to "$ID" --kind dispatch --body 'unit 1' >/dev/null
echo 'export const a = "BUG"' > "$W/src/a.ts"; : > "$LOG"
out=$(sub "$W")
expect "blocks with decision:block and the failing check" "node -e 'const o=JSON.parse(process.argv[1]); process.exit(o.decision===\"block\" && /unit/.test(o.reason) ? 0 : 1)' \"\$out\""
expect "the check ran with the worktree as its cwd" "grep -qx '$W' \$LOG"
expect "the main checkout is untouched and not checked" "! grep -q BUG src/a.ts && ! grep -qx '$R' \$LOG"
expect "round state is keyed by session + agent" "ls $T/data/sessions | grep -q $ID"
expect "the worktree path is recorded in the mailbox once" "[ \"\$(grep -c \"worktree: $W\" .proof/mail/build.jsonl)\" = 1 ]"
sub "$W" true >/dev/null
expect "not recorded twice" "[ \"\$(grep -c \"worktree: $W\" .proof/mail/build.jsonl)\" = 1 ]"

echo "== the captured real SubagentStop payload (tests/fixtures/subagent-stop.json)"
echo 'export const a = "BUG"' > "$W/src/a.ts"; : > "$LOG"
out=$(sed -e "s|__CWD__|$W|g" -e "s|__AGENT_ID__|$ID|g" "$FIX/subagent-stop.json" | node "$S/gate.mjs" --subagent)
expect "its cwd is the worktree: the check runs there and blocks the subagent" "grep -qx '$W' \$LOG && node -e 'process.exit(JSON.parse(process.argv[1]).decision===\"block\"?0:1)' \"\$out\""

echo "== a dispatch addressed to the unit name, linked by the agent's mail binding"
node "$S/mail.mjs" send --task build2 --to unit-7 --kind dispatch --body 'unit 7' >/dev/null
printf '{"%s":"unit-7"}' "$ID" > .proof/mail/.agents.json
sub "$W" >/dev/null
expect "the worktree path joins unit-7's thread" "grep 'worktree: $W' .proof/mail/build2.jsonl | grep -q '\"unit\":\"unit-7\"'"

echo "== cwd not a worktree: derived from agent_id"
: > "$LOG"; out=$(sub "$R" true)
expect "still checks the agent's worktree" "grep -qx '$W' \$LOG && grep -q 'unit' <<<\"\$out\""

echo "== green"
echo 'export const a = 2' > "$W/src/a.ts"; : > "$LOG"
out=$(sub "$W" true)
expect "passes (no block)" "! grep -q '\"decision\"' <<<\"\$out\" && grep -qx '$W' \$LOG"
echo "== supervisor mode is on by default, but only a worktree subagent is gated"
echo 'export const a = "BUG"' > src/a.ts; : > "$LOG"
explore() { node -e 'process.stdout.write(JSON.stringify({session_id:"parent",agent_id:"explore1",agent_type:"Explore",hook_event_name:"SubagentStop",cwd:process.argv[1],stop_hook_active:false,last_assistant_message:"Done."}))' "$R" | node "$S/gate.mjs" --subagent; }
out=$(explore)
expect "an explorer in the main checkout isn't blocked by the chat's red" "[ -z \"\$out\" ] && [ ! -s \$LOG ]"
git checkout -q src/a.ts
echo 'export const a = "BUG"' > "$W/src/a.ts"; : > "$LOG"; out=$(sub "$W")
expect "with no supervisor key, the worktree subagent's red still blocks it" "grep -q '\"decision\"' <<<\"\$out\""

echo "== \"supervisor\": false turns it off"
node -e 'const f=process.argv[1],c=JSON.parse(require("fs").readFileSync(f,"utf8"));c.supervisor=false;require("fs").writeFileSync(f,JSON.stringify(c))' .claude/proof.json
: > "$LOG"; out=$(sub "$W")
expect "a worktree subagent's stop isn't gated" "[ -z \"\$out\" ] && [ ! -s \$LOG ]"
git checkout -q .claude/proof.json; git -C "$W" checkout -q src/a.ts

finish
