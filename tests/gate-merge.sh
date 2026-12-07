#!/usr/bin/env bash
# Merging a subagent's branch in supervisor mode: only `git merge --no-ff --no-commit` passes, so the commit that
# follows goes through the commit gate and the full checks run once on the merged tree.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
mkdir -p src .claude
echo 'export const a = 1' > src/a.ts
cfg() { printf '{"supervisor":%s,"checks":[{"name":"unit","run":"! grep -rq BUG src"}]}' "$1" > .claude/proof.json; }
cfg true
git add -A && git commit -qm init && git branch -M main
git checkout -qb worktree-agent-x && echo 'export const a = "BUG"' > src/a.ts && git commit -qam broken
git checkout -qb feature-y main && echo 'export const b = 1' > src/b.ts && git add -A && git commit -qm fine
git checkout -q main
hook() { node -e 'process.stdout.write(JSON.stringify({session_id:"s1",cwd:process.argv[1],tool_name:"Bash",tool_input:{command:process.argv[2]}}))' "$R" "$1" | node "$S/gate.mjs" --commit 2>"$T/stderr"; echo "exit=$?"; }

echo "== supervisor on: a plain merge of a subagent branch is refused"
r=$(hook 'git merge worktree-agent-x')
expect "plain merge: denied (exit 2)" "grep -q 'exit=2' <<<\"\$r\" && grep -q 'merge refused' $T/stderr"
expect "message gives the gated way" "grep -q 'git merge --no-ff --no-commit worktree-agent-x' $T/stderr"
r=$(hook 'git merge --ff-only worktree-agent-x'); expect "--ff-only: denied" "grep -q 'exit=2' <<<\"\$r\""
r=$(hook 'git merge --no-ff worktree-agent-x'); expect "--no-ff alone (makes a commit): denied" "grep -q 'exit=2' <<<\"\$r\""
r=$(hook 'cd repo && git pull origin worktree-agent-x'); expect "git pull of a subagent branch: denied" "grep -q 'exit=2' <<<\"\$r\""
r=$(hook 'git merge proof/u2'); expect "proof/* branch: denied" "grep -q 'exit=2' <<<\"\$r\""

echo "== the gated way: merge without committing, then the commit runs the checks"
r=$(hook 'git merge --no-ff --no-commit worktree-agent-x')
expect "--no-ff --no-commit: allowed" "[ \"\$r\" = 'exit=0' ]"
git merge -q --no-ff --no-commit worktree-agent-x >/dev/null 2>&1
r=$(hook 'git commit -m "merge worktree-agent-x"')
expect "commit of the red merge: blocked by the failing check" "grep -q 'exit=2' <<<\"\$r\" && grep -q 'commit blocked' $T/stderr && grep -q '✗ unit' $T/stderr"
expect "block message says how to back out (git merge --abort)" "grep -q 'git merge --abort' $T/stderr"
git merge --abort
r=$(hook 'git merge --abort'); expect "git merge --abort passes" "[ \"\$r\" = 'exit=0' ]"

echo "== merging and committing in one command: the gate would check the tree from before the merge"
r=$(hook 'git merge --no-ff --no-commit worktree-agent-x && git commit -m "merge x"')
expect "merge && commit: refused, with the two steps to run" "grep -q 'exit=2' <<<\"\$r\" && grep -q 'commit refused' $T/stderr && grep -q 'git merge --no-ff --no-commit worktree-agent-x' $T/stderr"
r=$(hook 'git checkout worktree-agent-x -- src && git commit -m take'); expect "a git step that changes files before the commit: refused" "grep -q 'exit=2' <<<\"\$r\""
r=$(hook 'git stash pop; git commit -m pop'); expect "git stash pop before the commit: refused" "grep -q 'exit=2' <<<\"\$r\""
r=$(hook 'git add -A && git status --short && git commit -m ok'); expect "git add and status before the commit still pass" "[ \"\$r\" = 'exit=0' ]"

echo "== finding the commit: quoted options and commit.* config"
mkdir -p "my dir"
echo 'export const a = "BUG"' > src/a.ts
r=$(hook 'git -C "my dir" add . && git -C "my dir" commit -m x'); expect "a quoted -C path is still a commit: gated, and blocked on the red change" "grep -q 'exit=2' <<<\"\$r\" && grep -q 'commit blocked' $T/stderr"
git checkout -q src/a.ts
r=$(hook 'git -c commit.gpgsign=false status && sed -i "" s/a/b/ f && git commit -m x'); expect "git -c commit.gpgsign=… status isn't the commit: the sed before the real one is refused" "grep -q 'exit=2' <<<\"\$r\" && grep -q 'commit refused' $T/stderr"

echo "== text that only mentions git commit or a merge isn't one (a PR body, a heredoc written to a file)"
echo 'export const a = "BUG"' > src/a.ts
r=$(hook 'gh pr create --title t --body "Run git merge --no-ff --no-commit, then git commit on its own"'); expect "a PR body that says git commit and git merge: passes" "[ \"\$r\" = 'exit=0' ]"
r=$(hook "$(printf "cat > notes.md <<'EOF'\nthen git commit -m x\nEOF")"); expect "a heredoc written to a file that says git commit: passes" "[ \"\$r\" = 'exit=0' ]"
r=$(hook 'echo "git merge worktree-agent-x"'); expect "echoing a merge of a subagent branch: passes" "[ \"\$r\" = 'exit=0' ]"
r=$(hook 'git merge "worktree-agent-x"'); expect "a quoted subagent branch is still a plain merge: denied" "grep -q 'exit=2' <<<\"\$r\" && grep -q 'merge refused' $T/stderr"
r=$(hook 'bash -c "git commit -m x"'); expect "a commit a shell runs from quotes (bash -c) is still gated (refused, so it runs on its own)" "grep -q 'exit=2' <<<\"\$r\" && grep -q 'commit refused' $T/stderr"
r=$(hook "$(printf "cat <<'EOF' | sh\ngit commit -m x\nEOF")"); expect "a commit in a heredoc piped to sh is still gated" "grep -q 'exit=2' <<<\"\$r\""
r=$(hook 'git commit -m "say git commit in the message"'); expect "a commit whose message says git commit: gated, blocked on the red change" "grep -q 'exit=2' <<<\"\$r\" && grep -q 'commit blocked' $T/stderr"
r=$(hook 'git add "a;b" && git commit -m x'); expect "a separator inside quotes doesn't split the steps: git add then the commit, gated" "grep -q 'exit=2' <<<\"\$r\" && grep -q 'commit blocked' $T/stderr"
# Fail closed: whatever a shell could run is still found (from the verifier: each passed the gate unchecked).
for c in 'echo "$(git commit -m x)"' 'x="$(git commit -m x)"' 'echo "`git commit -m x`"' 'echo `git commit -m x`' \
  "$(printf "# don't forget\ngit commit -m x")" "$(printf "ls # it's fine\ngit commit -m x")" "$(printf 'echo $((1<<3))\ngit commit -m x')" \
  "$(printf "source /dev/stdin <<'EOF'\ngit commit -m x\nEOF")" "$(printf ". /dev/stdin <<'EOF'\ngit commit -m x\nEOF")" \
  "echo \$'it\\'s' ; git commit -m x" '/bin/bash -c "git commit -m x"' "$(printf 'cat > f <<EOF\n$(git commit -m x)\nEOF')" \
  'echo "unclosed ; git commit -m x'; do
  r=$(hook "$c"); expect "still gated: $(tr '\n' '~' <<<"$c")" "grep -q 'exit=2' <<<\"\$r\""
done
r=$(hook "$(printf "# merge the agent's branch\ngit merge worktree-agent-x")"); expect "a plain merge after a comment with an apostrophe: denied" "grep -q 'exit=2' <<<\"\$r\" && grep -q 'merge refused' $T/stderr"
r=$(hook '/bin/sh -c "git merge worktree-agent-x"'); expect "a plain merge run by /bin/sh -c: denied" "grep -q 'exit=2' <<<\"\$r\" && grep -q 'merge refused' $T/stderr"
git checkout -q src/a.ts

echo "== supervisor mode on by default (no \"supervisor\" key)"
printf '{"checks":[{"name":"unit","run":"! grep -rq BUG src"}]}' > .claude/proof.json; git commit -qam default
r=$(hook 'git merge worktree-agent-x'); expect "plain merge of a subagent branch: denied" "grep -q 'exit=2' <<<\"\$r\" && grep -q 'merge refused' $T/stderr"

echo "== what isn't a subagent merge passes through"
r=$(hook 'git merge feature-y'); expect "non-agent branch: passes" "[ \"\$r\" = 'exit=0' ]"
cfg false; git commit -qam off
r=$(hook 'git merge worktree-agent-x'); expect "supervisor off: plain merge passes" "[ \"\$r\" = 'exit=0' ]"

finish
