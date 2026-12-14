#!/usr/bin/env bash
# Runs proof's checks: syntax, the manifests (when the claude CLI is installed), then the scenario suites.
#   bash tests/run.sh                 everything (about three minutes)
#   bash tests/run.sh gate gate-guard only the named suites (file names in tests/, without .sh)
set -u
cd "$(dirname "${BASH_SOURCE[0]}")/.."
fail=0

echo "== syntax"
while IFS= read -r f; do node --check "$f" || { echo "  syntax error: $f"; fail=1; }; done < <(find plugins -name '*.mjs')
while IFS= read -r f; do bash -n "$f" || { echo "  syntax error: $f"; fail=1; }; done < <(find plugins tests -name '*.sh')
# The repo's own JSON (tracked, plus new files not ignored), in one node process: one per file took most of a minute,
# and a find also walked other worktrees under .claude/worktrees and node_modules.
git ls-files -z -co --exclude-standard -- '*.json' | node -e '
  const fs = require("fs"); let bad = 0;
  for (const f of fs.readFileSync(0, "utf8").split("\0").filter(f => f && fs.existsSync(f))) {
    try { JSON.parse(fs.readFileSync(f, "utf8")); } catch { console.log(`  bad JSON: ${f}`); bad = 1; }
  }
  process.exit(bad);' || fail=1
[ $fail -eq 0 ] && echo "  ok"

if command -v claude >/dev/null 2>&1; then
  echo "== manifests"
  if claude plugin validate --strict . >/dev/null && claude plugin validate --strict plugins/proof >/dev/null; then echo "  ok"
  else echo "  claude plugin validate --strict failed"; fail=1; fi
fi

suites=("$@")
[ ${#suites[@]} -gt 0 ] || suites=(memory-reading gate gate-classify gate-background gate-guard gate-merge gate-subagent supervisor memory-quick-dashboard dashboard updates release setup ledger agents rounds mail mail-hook mailbox evidence)
for s in "${suites[@]}"; do
  echo; echo "#### $s"
  bash "tests/$s.sh" || fail=1
done

echo
if [ $fail -eq 0 ]; then echo "all passed"; else echo "FAILED"; fi
exit $fail
