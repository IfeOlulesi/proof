#!/usr/bin/env bash
# The you-have-mail hook on every tool call: unread mail injected once into the right agent, and the supervisor's
# status line of running units with an automatic nudge for one over budget.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
M="$S/mail.mjs"; H="$S/mailhook.mjs"
echo x > a && git add -A && git commit -qm init
# ev <tool> [agent_id] [command]: a PostToolUse hook input from the main chat, or from a subagent when agent_id is given.
ev() { node -e 'const [t,a,c,cmd]=process.argv.slice(1);const e={session_id:"s1",hook_event_name:"PostToolUse",tool_name:t,tool_input:t==="Bash"?{command:cmd||"ls"}:{file_path:"x"},cwd:c};if(a){e.agent_id=a;e.agent_type="general-purpose"}console.log(JSON.stringify(e))' "$1" "${2:-}" "$R" "${3:-}"; }
hook() { ev "$@" | node "$H"; }
ctx() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{if(!s.trim())return;console.log(JSON.parse(s).hookSpecificOutput.additionalContext)})'; }
count() { grep -c "\"kind\":\"$1\"" "$R/.proof/mail/build.jsonl"; }

echo "== no mailbox"
out=$(hook Edit ag1)
expect "no mailbox means no output" "[ -z \"\$out\" ]"
t0=$(now_ms); hook Bash >/dev/null; t1=$(now_ms)
expect "and it returns fast ($((t1-t0)) ms)" "[ $((t1-t0)) -lt 1000 ]"

echo "== a subagent's mail"
node "$M" send --task build --to unit-1 --kind dispatch --body 'Build the login form' >/dev/null
out=$(hook Edit ag1 | ctx)
expect "an unbound subagent gets nothing addressed to another unit" "[ -z \"\$out\" ]"
out=$(hook Bash ag1 'PROOF_AGENT_ID=unit-1 node mail.mjs inbox --task build' | ctx)
expect "once it names its unit, its dispatch is injected on that call" "grep -q 'proof mail' <<<\"\$out\" && grep -q 'Build the login form' <<<\"\$out\""
out=$(hook Edit ag1 | ctx)
expect "and only once (the next Edit gets nothing)" "[ -z \"\$out\" ]"
expect "it is marked read" "grep -q 'no new mail' <<<\"\$(node "$M" inbox --task build --as unit-1)\""
node "$M" send --task build --to ag2 --kind note --body 'hi by id' >/dev/null
out=$(hook Bash ag2 | ctx)
expect "mail addressed to an agent_id reaches it" "grep -q 'hi by id' <<<\"\$out\""

echo "== supervisor status and nudge"
node "$M" send --task build --to unit-2 --kind dispatch --body 'Profile' --budget 10m >/dev/null
# unit-2 started 13 minutes ago: 130% of its budget.
node -e 'const fs=require("fs"),f=process.argv[1],l=fs.readFileSync(f,"utf8").trim().split("\n").map(JSON.parse);for(const m of l)if(m.to==="unit-2")m.sent_at-=13*60e3;fs.writeFileSync(f,l.map(JSON.stringify).join("\n")+"\n")' "$R/.proof/mail/build.jsonl"
out=$(hook Bash | ctx)
expect "the supervisor gets a status line with the unit over budget" "grep -q 'unit-2: 13m of 10m OVER' <<<\"\$out\" && grep -q 'unit-1:' <<<\"\$out\""
expect "unit-2 got exactly one nudge" "[ \$(count nudge) = 1 ] && grep '\"kind\":\"nudge\"' $R/.proof/mail/build.jsonl | grep -q '\"to\":\"unit-2\"'"
out=$(hook Edit | ctx)
expect "no second status line within 60 s" "[ -z \"\$out\" ]"
rm -f "$R/.proof/mail/.status-at"
hook Bash >/dev/null
expect "and no second nudge for the same crossing" "[ \$(count nudge) = 1 ]"
out=$(hook Bash ag3 'node mail.mjs send --from unit-2 --task build --to supervisor --kind progress --body x' | ctx)
expect "the nudge reaches unit-2's subagent through its mail hook" "grep -q '\[nudge\]' <<<\"\$out\""

echo "== binding by --as (the supervisor rules have each subagent read its inbox first)"
node "$S/mail.mjs" send --task build --to unit-9 --kind dispatch --body 'unit nine work' >/dev/null
hook Bash agent-9 "node mail.mjs inbox --task build --as unit-9" >/dev/null
expect "inbox --as binds the agent to its unit" "grep -q '\"agent-9\":\"unit-9\"' $R/.proof/mail/.agents.json"

echo "== an idle supervisor: the subagent's own call nudges it"
rm -f $R/.proof/mail/.nudged.json $R/.proof/mail/.status-at
node "$S/mail.mjs" send --task idle --to unit-5 --kind dispatch --body 'slow unit' --budget 1m >/dev/null
node -e 'const fs=require("fs"),f=process.argv[1],l=fs.readFileSync(f,"utf8").trim().split("\n").map(JSON.parse);l.at(-1).sent_at-=3*60e3;fs.writeFileSync(f,l.map(JSON.stringify).join("\n")+"\n")' "$R/.proof/mail/idle.jsonl"
out=$(hook Bash agent-5 "node mail.mjs inbox --task idle --as unit-5" | ctx)
expect "the nudge is sent and delivered on that same call" "grep -q 'over budget' <<<\"\$out\" && [ \"\$(grep -c '\"kind\":\"nudge\"' $R/.proof/mail/idle.jsonl)\" = 1 ]"
hook Edit agent-5 >/dev/null
expect "and only once per budget crossing" "[ \"\$(grep -c '\"kind\":\"nudge\"' $R/.proof/mail/idle.jsonl)\" = 1 ]"


# ago <task> <minutes>: move every message of a task that many minutes into the past.
ago() { node -e 'const fs=require("fs"),f=process.argv[1],l=fs.readFileSync(f,"utf8").trim().split("\n").map(JSON.parse);for(const m of l)m.sent_at-=process.argv[2]*60e3;fs.writeFileSync(f,l.map(JSON.stringify).join("\n")+"\n")' "$R/.proof/mail/$1.jsonl" "$2"; }
nudges() { grep -c '"kind":"nudge"' "$R/.proof/mail/$1.jsonl"; }

echo "== nudges back off: at 1x, 2x, 4x… its budget, not every budget"
rm -f $R/.proof/mail/.status-at
node "$M" send --task slow --to unit-8 --kind dispatch --body 'slow unit' --budget 10m >/dev/null
ago slow 25; hook Bash >/dev/null
expect "a unit at 2.5x its budget gets one nudge" "[ \$(nudges slow) = 1 ]"
ago slow 10; rm -f $R/.proof/mail/.status-at; hook Bash >/dev/null
expect "no second nudge at 3.5x" "[ \$(nudges slow) = 1 ]"
ago slow 10; rm -f $R/.proof/mail/.status-at; hook Bash >/dev/null
expect "the next one at 4x" "[ \$(nudges slow) = 2 ]"

echo "== an abandoned unit: no word from it for 4x its budget and 2 hours"
rm -f $R/.proof/mail/.status-at
node "$M" send --task old --to unit-7 --kind dispatch --body 'left behind' --budget 20m >/dev/null
node "$M" send --task old --from unit-7 --to supervisor --kind progress --body 'started' >/dev/null
ago old 180
out=$(hook Bash | ctx)
expect "it drops out of the supervisor's status line" "grep -q 'units running' <<<\"\$out\" && ! grep -q 'unit-7:' <<<\"\$out\""
expect "and is not nudged" "[ \$(nudges old) = 0 ]"
expect "mail.mjs status still lists it, as abandoned" "grep -q 'unit-7: abandoned' <<<\"\$(node "$M" status --task old)\""
node "$M" send --task old --from unit-7 --to supervisor --kind progress --body 'still here' >/dev/null
rm -f $R/.proof/mail/.status-at
out=$(hook Bash | ctx)
expect "a word from it brings it back, over budget" "grep -q 'unit-7: 3h00m of 20m OVER' <<<\"\$out\""


echo "== a subagent that keeps working without posting is not abandoned"
rm -f $R/.proof/mail/.status-at
node "$M" send --task quiet --to unit-6 --kind dispatch --body 'heads down' --budget 20m >/dev/null
ago quiet 150
hook Bash agent-6 "node mail.mjs inbox --task quiet --as unit-6" >/dev/null
expect "its tool calls count as word from it: it gets its nudge (7.5x)" "[ \$(nudges quiet) = 1 ]"
out=$(hook Bash | ctx)
expect "and stays in the supervisor's status line" "grep -q 'unit-6: 2h30m of 20m OVER' <<<\"\$out\""


echo "== a unit name reused across tasks: liveness goes to the newest dispatch only"
rm -f $R/.proof/mail/.status-at
node "$M" send --task t-old --to unit-4 --kind dispatch --body 'old run' --budget 20m >/dev/null; ago t-old 600
node "$M" send --task t-new --to unit-4 --kind dispatch --body 'new run' --budget 20m >/dev/null
node "$M" send --task t-new --from unit-4 --to supervisor --kind report --body 'done' >/dev/null
hook Bash agent-4 "node mail.mjs inbox --task t-new --as unit-4" >/dev/null
expect "the old abandoned unit-4 stays abandoned and isn't nudged" "grep -q 'unit-4: abandoned' <<<\"\$(node "$M" status --task t-old)\" && [ \$(nudges t-old) = 0 ]"

finish
