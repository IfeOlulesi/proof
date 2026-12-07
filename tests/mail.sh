#!/usr/bin/env bash
# The supervisor ↔ subagent mailbox: send, threads, inbox read once, budgets and status, shared across worktrees.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
M="$S/mail.mjs"
echo x > a && git add -A && git commit -qm init
box() { cat "$R/.proof/mail/build.jsonl"; }
field() { node -e 'const l=require("fs").readFileSync(process.argv[1],"utf8").trim().split("\n");console.log(JSON.parse(l[+process.argv[2]])[process.argv[3]])' "$R/.proof/mail/build.jsonl" "$1" "$2"; }

echo "== send"
out=$(node "$M" send --task build --to unit-1 --kind dispatch --body 'Build the login form')
expect "a dispatch is written and confirmed with its default budget" "grep -q 'budget 30m' <<<\"\$out\" && [ \"\$(field 0 budget_ms)\" = 1800000 ]"
expect "it has id, thread, from, to, kind, body, sent_at" "node -e 'const m=JSON.parse(require(\"fs\").readFileSync(\"$R/.proof/mail/build.jsonl\",\"utf8\").split(\"\\n\")[0]);for(const k of [\"id\",\"thread\",\"from\",\"to\",\"kind\",\"body\",\"sent_at\"]) if(m[k]==null) process.exit(1)'"
expect "from defaults to the supervisor" "[ \"\$(field 0 from)\" = supervisor ]"
node "$M" send --task build --to unit-2 --kind dispatch --body 'Profile screen' --budget 45m >/dev/null
expect "--budget sets it" "[ \"\$(field 1 budget_ms)\" = 2700000 ]"
node "$M" send --task build --to unit-3 --kind bogus --body x 2>/dev/null; code=$?
expect "an unknown kind is refused" "[ $code = 2 ]"

echo "== from a worktree, the same mailbox"
git worktree add -q "$T/wt" -b unit-1 2>/dev/null
( cd "$T/wt" && PROOF_AGENT_ID=unit-1 node "$M" send --task build --to supervisor --kind progress --body 'form renders' >/dev/null )
expect "a subagent in a worktree writes to the main checkout's mailbox" "[ \"\$(field 2 from)\" = unit-1 ] && [ ! -e $T/wt/.proof/mail/build.jsonl ]"
expect "its message joins the unit's thread" "[ \"\$(field 2 thread)\" = \"\$(field 0 thread)\" ]"

echo "== inbox"
out=$(node "$M" inbox --task build --as unit-1)
expect "unit-1 sees its dispatch" "grep -q 'Build the login form' <<<\"\$out\""
out=$(node "$M" inbox --task build --as unit-1)
expect "and only once" "grep -q 'no new mail' <<<\"\$out\""
out=$(node "$M" inbox --task build --as supervisor)
expect "the supervisor sees the progress note" "grep -q 'form renders' <<<\"\$out\""

echo "== status"
out=$(node "$M" status --task build)
expect "both units are working, within budget" "grep -q 'unit-1: working, .* of 30m\$' <<<\"\$out\" && grep -q 'unit-2: working' <<<\"\$out\""
( cd "$T/wt" && PROOF_AGENT_ID=unit-1 node "$M" send --task build --to supervisor --kind report --body 'done: tests pass' >/dev/null )
out=$(node "$M" status --task build)
expect "a report marks the unit reported" "grep -q 'unit-1: reported' <<<\"\$out\""
node -e 'const fs=require("fs"),f=process.argv[1],l=fs.readFileSync(f,"utf8").trim().split("\n").map(JSON.parse);l[1].sent_at-=60*60e3;fs.writeFileSync(f,l.map(JSON.stringify).join("\n")+"\n")' "$R/.proof/mail/build.jsonl"
out=$(node "$M" status --task build)
expect "a unit past its budget is flagged" "grep -q 'unit-2: working, .*OVER BUDGET' <<<\"\$out\""

node "$M" send --task build --to unit-2 --kind blocked --body 'Merge blocked: mail-hook.sh fails' >/dev/null; code=$?
expect "blocked is a kind" "[ $code = 0 ]"

finish
