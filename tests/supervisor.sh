#!/usr/bin/env bash
# Supervisor mode (on by default; "supervisor": false in .claude/proof.json turns it off): the main chat is told to dispatch build units to
# background subagents, and its own Stop gate stays quiet: fast checks on its edits only, never a full run.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
export LOG=$T/log
mkdir -p src .claude
echo 'export const a = 1' > src/a.ts
cfg() { cat > .claude/proof.json <<J
{ $1 "checks": [
  {"name":"suite","run":"echo suite-full >> \"\$LOG\"","when":["src/"]},
  {"name":"lint","run":"echo lint-full >> \"\$LOG\"","fast":"echo lint-fast >> \"\$LOG\"","files":["src/**/*.ts"],"fullWhen":["eslint.config.js"],"when":["src/","eslint.config.js"]}
] }
J
}
cfg '"supervisor": false,'
git add -A && git commit -qm init
ss()   { node -e 'process.stdout.write(JSON.stringify({session_id:process.argv[1],cwd:process.argv[2],source:"startup"}))' "$1" "$R" | node "$S/session-start.mjs" | node -e "const o=JSON.parse(require(\"fs\").readFileSync(0,\"utf8\"));console.log(o.hookSpecificOutput.additionalContext)"; }
stop() { node -e 'process.stdout.write(JSON.stringify({session_id:process.argv[1],cwd:process.argv[2],prompt_id:process.argv[3],stop_hook_active:false,last_assistant_message:"Done."}))' "$1" "$R" "$2" | node "$S/gate.mjs"; }
commit() { node -e 'process.stdout.write(JSON.stringify({session_id:process.argv[1],cwd:process.argv[2],tool_name:"Bash",tool_input:{command:"git commit -m x"}}))' "$1" "$R" | node "$S/gate.mjs" --commit >/dev/null 2>&1; }

echo "== off (\"supervisor\": false)"
out=$(ss s0)
expect "no supervisor rules" "! grep -qi 'supervisor mode' <<<\"\$out\""
echo 'export const a = 2' > src/a.ts; : > "$LOG"; stop s0 p1 >/dev/null
expect "main-chat Stop runs the full-only check as before" "grep -q suite-full \$LOG && grep -q lint-fast \$LOG"
git checkout -q src/a.ts

echo "== on (the default: no supervisor key)"
cfg ''; git add -A && git commit -qm sup
out=$(ss s1)
expect "rules say supervisor mode is on" "grep -q 'Supervisor mode is ON' <<<\"\$out\""
expect "dispatch to background worktree subagents, one unit each" "grep -q 'run_in_background' <<<\"\$out\" && grep -q 'isolation: \"worktree\"' <<<\"\$out\" && grep -qi 'one unit' <<<\"\$out\""
expect "the dispatch command with a budget" "grep -q 'mail.mjs\" send --task' <<<\"\$out\" && grep -q -- '--kind dispatch' <<<\"\$out\" && grep -q -- '--budget 30m' <<<\"\$out\""
expect "subagents post progress and a report" "grep -q -- '--kind progress' <<<\"\$out\" && grep -q 'report' <<<\"\$out\""
expect "quick fixes stay in the main chat; no full suite there" "grep -q 'proof:quick' <<<\"\$out\" && grep -qi 'never run the full suite' <<<\"\$out\""
echo 'export const a = 3' > src/a.ts; : > "$LOG"; stop s1 p1 >/dev/null
expect "on, but no unit dispatched: the chat builds itself, so its Stop runs the full check as before" "grep -q suite-full \$LOG"
node "$S/mail.mjs" send --task live --to unit-0 --kind dispatch --body 'a unit out' >/dev/null
echo 'export const a = 4' > src/a.ts; : > "$LOG"; out=$(stop s1 p2)
expect "with a unit out, main-chat Stop: fast check ran on its edit" "grep -q lint-fast \$LOG"
expect "main-chat Stop: the full-only check did not run (ran: $(tr '\n' ' ' < "$LOG"))" "! grep -q suite-full \$LOG"
echo '{}' > eslint.config.js; : > "$LOG"; stop s1 p3 >/dev/null
expect "a fullWhen change doesn't force a full run in the main chat" "! grep -q lint-full \$LOG"
: > "$LOG"; commit s1
expect "commit still runs everything in full" "grep -q suite-full \$LOG && grep -q lint-full \$LOG"
echo "== the supervisor's clock comes with each prompt"
node "$S/mail.mjs" send --task build --to unit-1 --kind dispatch --body x --budget 1m >/dev/null
node -e 'const fs=require("fs"),f=process.argv[1],l=fs.readFileSync(f,"utf8").trim().split("\n").map(JSON.parse);l.at(-1).sent_at-=5*60e3;fs.writeFileSync(f,l.map(JSON.stringify).join("\n")+"\n")' "$R/.proof/mail/build.jsonl"
out=$(node -e 'process.stdout.write(JSON.stringify({hook_event_name:"UserPromptSubmit",session_id:"sp",cwd:process.argv[1],prompt:"how is it going"}))' "$R" | node "$S/gate.mjs" --prompt)
expect "the prompt hook lists the unit with OVER BUDGET" "grep -q 'proof units: unit-1 5m of 1m OVER BUDGET' <<<\"\$out\""
expect "the rules tell subagents to read their inbox first" "grep -q 'inbox --task <task> --as <unit>' $P/scripts/supervisor.md"

expect "the rules say how units are committed and merged" "grep -q 'committed it on its own branch' $P/scripts/supervisor.md && grep -q 'git merge --no-ff --no-commit' $P/scripts/supervisor.md"

finish
