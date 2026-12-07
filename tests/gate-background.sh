#!/usr/bin/env bash
# Slow checks run in the background per reply: the reply ends first, the result comes with the next prompt or turn
# end, and a commit waits for a run still going.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
export LOG=$T/log GO=$T/go
mkdir -p src .claude
echo 'export const a = 1' > src/a.ts
# "slow" waits for $GO, which the test creates only after the gate has returned, so the order is what's tested, not
# a time. It fails when src/a.ts says BUG.
cat > .claude/proof.json <<'EOF'
{ "checks": [
  {"name":"slow","run":"while [ ! -e \"$GO\" ]; do sleep 0.2; done; echo slow-done >> \"$LOG\"; ! grep -q BUG src/a.ts","background":true,"when":["src/"]},
  {"name":"quick","run":"echo quick >> \"$LOG\"","when":["src/"]}
] }
EOF
git add -A && git commit -qm init

stop() { node -e 'process.stdout.write(JSON.stringify({session_id:process.argv[1],cwd:process.argv[2],prompt_id:process.argv[3],stop_hook_active:false,last_assistant_message:"Done."}))' "$1" "$R" "$2" | node "$S/gate.mjs"; }
prompt() { node -e 'process.stdout.write(JSON.stringify({hook_event_name:"UserPromptSubmit",session_id:process.argv[1],cwd:process.argv[2],prompt:process.argv[3]}))' "$1" "$R" "$2" | node "$S/gate.mjs" --prompt; }
commit() { node -e 'process.stdout.write(JSON.stringify({session_id:process.argv[1],cwd:process.argv[2],tool_name:"Bash",tool_input:{command:"git commit -m x"}}))' "$1" "$R" | node "$S/gate.mjs" --commit 2>"$T/stderr"; echo "exit=$?"; }
# Waits (up to 20s) until the background run for this repo has written its result.
settle() { for _ in $(seq 100); do grep -lq '"status":"done"' "$T"/data/bg/*.json 2>/dev/null && return; sleep 0.2; done; }
newlog() { : > "$LOG"; rm -f "$GO"; }

echo "== Claude Code runs the prompt hook"
expect "hooks.json registers gate.mjs --prompt on UserPromptSubmit" "grep -A8 '\"UserPromptSubmit\"' \"$P/hooks/hooks.json\" | grep -q 'gate.mjs.*--prompt'"

echo "== a background check doesn't hold the reply"
echo 'export const a = 2' > src/a.ts; newlog
out=$(stop s1 p1)
expect "the gate returned before the slow check finished" "! grep -q slow-done \$LOG"
expect "the quick check ran in the foreground" "grep -q quick \$LOG"
expect "the message says it's running in the background" "grep -q 'running in the background' <<<\"\$out\""
touch "$GO"; settle
expect "the slow check finished afterwards" "grep -q slow-done \$LOG"

echo "== a green result comes with the next prompt, once"
out=$(prompt s1 'next thing')
expect "the prompt hook says it passed" "grep -q 'background check passed: slow' <<<\"\$out\""
out=$(prompt s1 'another thing')
expect "and doesn't say it again" "! grep -q 'background' <<<\"\$out\""

echo "== a red result is a failure the agent must fix"
echo 'BUG' >> src/a.ts; newlog; stop s1 p2 >/dev/null; touch "$GO"; settle
out=$(prompt s1 'and now')
expect "the prompt hook injects the failure as context" "grep -q 'additionalContext' <<<\"\$out\" && grep -q 'background check slow FAILED' <<<\"\$out\""
echo 'BUG' >> src/a.ts; newlog; stop s1 p3 >/dev/null; touch "$GO"; settle
out=$(stop s1 p3)
expect "a turn end that finds it red sends the agent back" "grep -q '\"decision\":\"block\"' <<<\"\$out\" && grep -q slow <<<\"\$out\""

echo "== a commit waits for a run still going"
git checkout -q src/a.ts; echo 'export const a = 3' > src/a.ts; newlog; stop s2 p1 >/dev/null
( sleep 2; touch "$GO" ) &
r=$(commit s2)
expect "the background run had finished before the commit ran its checks" "[ \"\$(grep -c slow-done \$LOG)\" -ge 1 ]"
expect "the commit is allowed on green" "grep -q 'exit=0' <<<\"\$r\""
echo 'BUG' >> src/a.ts; newlog; touch "$GO"; r=$(commit s2)
expect "and denied on red" "grep -q 'exit=2' <<<\"\$r\""
git checkout -q src/a.ts

echo "== background: false keeps a check in the foreground"
sed -i '' 's/"background":true/"background":false/' .claude/proof.json 2>/dev/null || sed -i 's/"background":true/"background":false/' .claude/proof.json
echo 'export const a = 4' > src/a.ts; newlog; touch "$GO"; stop s3 p1 >/dev/null
expect "the slow check ran before the gate returned" "grep -q slow-done \$LOG"

finish
