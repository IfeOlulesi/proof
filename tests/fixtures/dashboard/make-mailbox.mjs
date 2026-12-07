#!/usr/bin/env node
// Writes mailbox--*.json: the Mailbox frames of mockup/v3/mailbox.html as dashboard feeds, for the fidelity inventories
// (fidelity/inventory/mailbox--*.json). The units, messages, times and budgets are the mockup's own (its BASE data and
// the per-frame edits), set as the page gets them from dashboard.mjs mailbox(). The mockup gives each unit its elapsed
// minutes outright, so `started` is set from those rather than from the dispatch time. The clock is UTC (the inventories
// render in UTC) and the feed's `now` is 34 minutes after the mockup's T0, so the over-budget unit reads 34m of 30m.
// It keeps everything else of home--working.json; the mail goes on its first session (checkout). Re-run after editing:
//   node tests/fixtures/dashboard/make-mailbox.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const base = JSON.parse(readFileSync(join(here, 'home--working.json'), 'utf8'));
const T0 = Date.UTC(2026, 10, 26, 14, 2), NOW = T0 + 34 * 60e3, min = m => T0 + m * 60e3;

// mockup/v3/mailbox.html BASE: [name, state, elapsed, budget, messages [kind, from, t, body]]
const BASE = [
  ['A2+A3 · supervisor mode', 'working', 22, 30, [
    ['dispatch', 'supervisor', 0, 'Build A2 and A3 in proof-a23: supervisor-mode rules, and a SubagentStop gate that checks the worktree. Tests first. Don\'t commit.'],
    ['progress', 'A2+A3', 13, 'supervisor.sh 6/6 green. Starting the SubagentStop gate.']]],
  ['A4+A5 · mail & time', 'over', 34, 30, [
    ['dispatch', 'supervisor', 0, 'Build A4 and A5 in proof-a45: mail reaches a subagent at its next tool call; the supervisor sees elapsed vs budget.'],
    ['progress', 'A4+A5', 16, 'mail-hook.sh red: "injected once" fails, nothing injected yet. Writing mailhook.mjs.'],
    ['nudge', 'proof', 30, 'Budget passed (32m of 30m). Report where you are, or what\'s blocking.'],
    ['progress', 'A4+A5', 31, 'Mail injects once. The nudge throttle still sends twice; about 5 more minutes.']]],
  ['A6 · merge gate', 'merged', 18, 30, [
    ['dispatch', 'supervisor', 0, 'Build A6 in proof-a6: merging a subagent branch must go through the commit gate.'],
    ['report', 'A6', 18, 'gate-merge.sh 12/12, gate.sh 45/45. Plain merges of agent branches are refused.'],
    ['merge', 'supervisor', 19, 'Merged v1-a6. Full checks passed in 6m 40s.']]],
];
const clone = () => JSON.parse(JSON.stringify(BASE));

// A unit as mailbox() gives it. One that reported stops its clock at its report (`end`), `elapsed` minutes after it
// started; a running one started `elapsed` minutes before now.
const unit = ([name, state, elapsed, budget, msgs], i) => {
  const report = msgs.findLast(m => m[0] === 'report'), end = report ? min(report[2]) : null;
  const started = (end ?? NOW) - elapsed * 60e3;
  return { unit: name, to: name, thread: `th${i + 1}`, budget_ms: budget * 60e3, started, end, state,
    msgs: msgs.map(([kind, from, t, body], j) => ({ id: `m${i + 1}-${j + 1}`, kind, from, to: from === 'supervisor' || from === 'proof' ? name : 'supervisor', body, t: min(t) })),
    total: msgs.length };
};
const task = (units, extra = {}) => ({ task: 'proof 1.0 · A2–A6', file: '.proof/mail/proof-1.0.jsonl', units: units.map(unit),
  last: Math.max(...units.flatMap(u => u[4].map(m => min(m[2])))), needsYou: units.some(u => u[1] === 'blocked'), error: null, ...extra });
const write = (name, t) => {
  const data = { ...base, now: NOW, sessions: base.sessions.map((s, i) => (i ? s : { ...s, mail: { tasks: [t] } })) };
  writeFileSync(join(here, `${name}.json`), `${JSON.stringify(data, null, 1)}\n`);
  console.log(`wrote ${name}.json`);
};

// Lanes and Conversation (both themes): BASE as it is.
write('mailbox', task(clone()));
// Needs you: the second unit's merge is blocked by a failing check.
{ const u = clone(); u[1][1] = 'blocked'; u[1][2] = 29; u[1][4] = u[1][4].slice(0, 2).concat([
    ['report', 'A4+A5', 26, 'Done: mail-hook.sh 12/12, mail.sh 13/13.'],
    ['blocked', 'proof', 28, 'Merge blocked: mail-hook.sh fails on the merged tree (status line sent twice). Back out with git merge --abort, or send it back to the unit.']]);
  write('mailbox--needs-you', task(u)); }
// All done: every unit reported and merged.
{ const u = clone(); u.forEach(x => { x[1] = 'merged'; x[2] = Math.min(x[2], 29); });
  u[0][4].push(['report', 'A2+A3', 26, 'Done: supervisor.sh and gate-subagent.sh green.'], ['merge', 'supervisor', 28, 'Merged v1-a23. Full checks passed.']);
  u[1][4] = u[1][4].slice(0, 2).concat([['report', 'A4+A5', 27, 'Done: mail-hook.sh 12/12.'], ['merge', 'supervisor', 29, 'Merged v1-a45. Full checks passed.']]);
  write('mailbox--all-done', task(u)); }
// Error: the mailbox's last line is cut off; the 9 messages before it still show.
write('mailbox--error', task(clone(), { error: { line: 10, last: true, shown: 9 } }));
