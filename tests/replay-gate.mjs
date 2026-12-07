#!/usr/bin/env node
// How often proof's own "all" check would run the full suite per reply, before and after 0.10's rules, over the last
// N commits (default 50). An estimate: the ledger doesn't keep each reply's changed files, so each commit's files
// stand in for one reply's.
//   node tests/replay-gate.mjs [N]
// Before: any change under plugins/ or tests/ ran `bash tests/run.sh` in full. After: a deletion that isn't a rename,
// or a fullWhen file, still runs it in full; otherwise related.mjs picks the suites, and it runs in full only when it
// finds none. Exits 1 if "after" isn't lower.
import { execFileSync } from 'node:child_process';

const N = Number(process.argv[2]) || 50;
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const suites = git('ls-files', 'tests/*.sh').split('\n').filter(f => !/tests\/(lib|run)\.sh$/.test(f));
const fullWhen = f => f === 'tests/lib.sh' || f === 'tests/run.sh' || f.startsWith('tests/fixtures/');
const name = f => f.split('/').pop().replace(/\.[^.]+$/, '');

let before = 0, after = 0, considered = 0;
const rows = [];
for (const sha of git('rev-list', '--no-merges', `-${N}`, 'HEAD').split('\n')) {
  const lines = git('show', '--name-status', '-M', '--format=', sha).split('\n').filter(Boolean).map(l => l.split('\t'));
  const files = lines.map(l => l[2] || l[1]);
  if (!files.some(f => f.startsWith('plugins/') || f.startsWith('tests/'))) continue;
  considered++; before++;
  let why;
  if (lines.some(l => l[0] === 'D')) why = 'a file deleted';
  else if (files.some(fullWhen)) why = 'test harness changed';
  else {
    const picked = suites.filter(t => files.includes(t) || files.some(f => name(f) === name(t)) ||
      files.some(f => mentions(t, f.split('/').pop())));
    if (!picked.length) why = 'no related suite';
    else rows.push(`  ${sha.slice(0, 7)}  suites only: ${picked.map(name).join(' ')}`);
  }
  if (why) { after++; rows.push(`  ${sha.slice(0, 7)}  full: ${why}`); }
}
console.log(rows.join('\n'));
console.log(`\n${considered} of the last ${N} commits touched plugins/ or tests/.`);
console.log(`Full-suite runs per reply (estimate): before ${before}, after ${after}.`);
process.exit(after < before ? 0 : 1);

function mentions(test, base) {
  let text = '';
  try { text = execFileSync('git', ['show', `HEAD:${test}`], { encoding: 'utf8' }); } catch {}
  return new RegExp(`(^|[^\\w.-])${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\w-])`, 'm').test(text);
}
