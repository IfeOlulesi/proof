#!/usr/bin/env bash
# What a reply's changes make the gate run: renames, prose-only changes and skipWhen, per reply and before a commit.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
export LOG=$T/log
mkdir -p src docs .claude
echo 'export const a = 1' > src/a.ts
echo '# app' > README.md
echo 'guide' > docs/guide.md
echo 'snap' > src/a.snap
cat > .claude/proof.json <<'EOF'
{ "checks": [
  {"name":"test","run":"echo test-full >> \"$LOG\" # jest --ci","fast":"printf 'test-fast %s\\n' {files} >> \"$LOG\" # jest --findRelatedTests","when":["src/","README.md","docs/"],"cache":false},
  {"name":"script","run":"echo script-full >> \"$LOG\"","when":["src/","README.md","docs/"]},
  {"name":"skipper","run":"echo skipper-full >> \"$LOG\"","skipWhen":["**/*.snap"],"when":["src/"]}
] }
EOF
git add -A && git commit -qm init

stop() { node -e 'process.stdout.write(JSON.stringify({session_id:process.argv[1],cwd:process.argv[2],prompt_id:process.argv[3],stop_hook_active:false,last_assistant_message:"Done."}))' "$1" "$R" "$2" | node "$S/gate.mjs"; }
commit() { node -e 'process.stdout.write(JSON.stringify({session_id:process.argv[1],cwd:process.argv[2],tool_name:"Bash",tool_input:{command:"git commit -m x"}}))' "$1" "$R" | node "$S/gate.mjs" --commit >/dev/null 2>&1; }
newlog() { : > "$LOG"; }
reset() { git reset -q --hard; git clean -qfd; }

echo "== git mv of a source file"
git mv src/a.ts src/b.ts; newlog; stop s1 p1 >/dev/null
expect "test ran fast on the new path, not full" "grep -q \"test-fast $R/src/b.ts\" \$LOG && ! grep -q test-full \$LOG"
reset

echo "== plain mv of a source file (old path deleted, new one untracked)"
mv src/a.ts src/c.ts; newlog; stop s2 p1 >/dev/null
expect "test ran fast on the new path, not full" "grep -q \"test-fast $R/src/c.ts\" \$LOG && ! grep -q test-full \$LOG"
reset

echo "== a file moved out of a check's folders still runs that check"
mkdir -p lib; git mv src/a.ts lib/a.ts; newlog; stop s6 p1 >/dev/null
expect "per reply: test ran full" "grep -q test-full \$LOG"
newlog; commit s6
expect "at commit: test ran" "grep -q test-full \$LOG"
reset; mkdir -p lib; mv src/a.ts lib/a.ts; newlog; commit s7
expect "plain mv out of src/, at commit: test ran" "grep -q test-full \$LOG"
reset

echo "== a real deletion still forces the full command"
git rm -q src/a.ts; newlog; stop s3 p1 >/dev/null
expect "test ran full" "grep -q test-full \$LOG"
reset

echo "== prose-only change"
echo 'more' >> README.md; echo 'more' >> docs/guide.md; newlog; stop s4 p1 >/dev/null
expect "a test-tool check skips it" "! grep -q '^test-' \$LOG"
expect "a check that isn't a known tool still runs" "grep -q script-full \$LOG"
newlog; commit s4
expect "before a commit nothing is skipped" "grep -q test-full \$LOG"
reset

echo "== code files named like prose aren't prose"
echo 'export const c = 1' > src/changelog.ts; newlog; stop s8 p1 >/dev/null
expect "src/changelog.ts runs the test check" "grep -q 'test-fast .*changelog.ts' \$LOG"
reset

echo "== skipWhen"
echo 'snap2' > src/a.snap; newlog; stop s5 p1 >/dev/null
expect "a change matching only skipWhen doesn't run that check" "! grep -q skipper \$LOG && grep -q script-full \$LOG"
echo 'export const a = 2' > src/a.ts; newlog; stop s5 p2 >/dev/null
expect "a code change alongside still runs it" "grep -q skipper-full \$LOG"
reset

echo "== related.mjs: only the related tests, or the full command when there are none"
REL="$S/related.mjs"; mkdir -p rel/src rel/tests; cd rel
echo 'x' > src/foo.py; echo 'y' > src/bar.py; echo 'import foo' > tests/test_foo.py; echo 'z' > tests/test_other.py; echo 'n' > tests/helpers.py
r() { node "$REL" --tests '**/{test_*,*_test}.py' --exclude 'tests/test_other.py' --run 'echo RUN' --full 'echo FULL' -- "$@" 2>/dev/null; }
expect "a source file runs the test that imports it" "r src/foo.py | grep -q 'tests/test_foo.py'"
expect "a changed test file runs itself (absolute path given)" "[ \"\$(r \"$PWD/tests/test_foo.py\")\" = 'RUN tests/test_foo.py' ]"
expect "no related test: the full command runs" "[ \"\$(r src/bar.py)\" = FULL ]"
echo 'from foo import x' > tests/test_from.py; echo "const f = require('../src/foo')" > tests/test_req.py
expect "imports by bare module name count" "r src/foo.py | grep -q test_from.py && r src/foo.py | grep -q test_req.py"
echo 'import foobar' > tests/test_foobar_only.py
expect "a longer name that contains it doesn't" "! r src/foo.py | grep -q test_foobar_only"
expect "--exclude leaves a file out" "[ \"\$(r tests/test_other.py)\" = FULL ]"
expect "--names passes bare names" "node \"$REL\" --tests '**/test_*.py' --run 'echo RUN' --full 'echo FULL' --names -- src/foo.py 2>/dev/null | grep -qE '^RUN( test_[a-z]+)+\$'"
node "$REL" --tests 'x' --run 'exit 3' --full 'exit 4' -- nothing 2>/dev/null
code=$?; expect "the command's exit code comes back" "[ $code = 4 ]"; cd "$R"

finish
