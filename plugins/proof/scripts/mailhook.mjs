#!/usr/bin/env node
// proof — the you-have-mail hook (PostToolUse, every tool). A background subagent can't be interrupted, but every
// tool call it makes passes through here, so its unread mail is handed to it as additionalContext at its next step,
// once. The main chat (the supervisor) gets, at most once a minute, a status line of every running unit, and a unit
// that crosses its budget is nudged automatically — that nudge reaches it the same way.
// Identity: a call with agent_id is a subagent; without one it is the supervisor. A subagent reads mail addressed to
// its agent_id and to the unit it is bound to; it is bound the first time it runs mail.mjs with PROOF_AGENT_ID=<unit>, --from <unit> or --as <unit>
// or --from <unit> (the dispatch rules tell it to), recorded in .proof/mail/.agents.json.
// Silent and fast when there is no mailbox. Node stdlib only.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fmt, inbox, mailRoot, send, status, tasks } from './mail.mjs';
import { readStdin } from './lib.mjs';

const STATUS_EVERY_MS = 60e3;
const ev = readStdin();
const root = mailRoot(ev.cwd || process.cwd());
const box = join(root, '.proof', 'mail');
if (!existsSync(box)) process.exit(0);

const load = (f, d) => { try { return JSON.parse(readFileSync(join(box, f), 'utf8')); } catch { return d; } };
const save = (f, v) => { try { writeFileSync(join(box, f), JSON.stringify(v)); } catch {} };
const all = tasks(root);
const lines = [];

// One nudge per doubling of the budget (at 1x, 2x, 4x, …) for each unit over budget, shared by both sides through .nudged.json.
// The supervisor often sits idle while its background subagents work, so a subagent's own calls nudge it too.
function nudgeOver(rows, now) {
  const nudged = load('.nudged.json', {});
  let changed = false;
  for (const { t, r } of rows) {
    const key = `${t}:${r.thread}:${Math.floor(Math.log2(r.elapsed_ms / r.budget_ms))}`;
    if (!r.over || r.done || nudged[key]) continue;
    nudged[key] = now; changed = true;
    send(root, { task: t, from: 'supervisor', to: r.to, unit: r.unit, thread: r.thread, kind: 'nudge',
      body: `You are over budget (${fmt(r.elapsed_ms)} of ${fmt(r.budget_ms)}). Wrap up: post progress or a report, or say what is blocking you.` });
  }
  if (changed) save('.nudged.json', nudged);
}

if (ev.agent_id) {
  const agents = load('.agents.json', {});
  // Binding: the subagent names its unit when it first uses the mailbox.
  const cmd = ev.tool_name === 'Bash' ? String(ev.tool_input?.command || '') : '';
  const named = /mail\.mjs/.test(cmd) && (/PROOF_AGENT_ID=["']?([\w.-]+)/.exec(cmd) || /--(?:from|as)\s+["']?([\w.-]+)/.exec(cmd));
  if (named && named[1] !== 'supervisor' && agents[ev.agent_id] !== named[1]) { agents[ev.agent_id] = named[1]; save('.agents.json', agents); }
  const mine = new Set([ev.agent_id, agents[ev.agent_id]].filter(Boolean));
  const now = Date.now();
  // This call is word from its unit (the latest dispatch to it that hasn't reported), so a quiet one isn't abandoned.
  const unit = all.flatMap(t => status(root, t, now, { abandoned: true })).filter(r => mine.has(r.to) || mine.has(r.unit))
    .sort((a, b) => b.started - a.started)[0];
  if (unit && !unit.done) save('.alive.json', { ...load('.alive.json', {}), [unit.thread]: now });
  nudgeOver(all.flatMap(t => status(root, t, now).filter(r => mine.has(r.to) || mine.has(r.unit)).map(r => ({ t, r }))), now);
  for (const who of mine)
    for (const t of all) for (const m of inbox(root, t, who)) lines.push(`[${m.kind}] from ${m.from} (task ${t}): ${m.body}`);
} else {
  for (const t of all) for (const m of inbox(root, t, 'supervisor')) lines.push(`[${m.kind}] from ${m.from} (task ${t}): ${m.body}`);
  const now = Date.now();
  if (now - load('.status-at', 0) >= STATUS_EVERY_MS) {
    save('.status-at', now);
    const running = all.flatMap(t => status(root, t, now).filter(r => !r.done).map(r => ({ t, r })));
    nudgeOver(running, now);
    const rows = running.map(({ r }) => `${r.unit}: ${fmt(r.elapsed_ms)} of ${fmt(r.budget_ms)}${r.over ? ' OVER' : ''}`);
    if (rows.length) lines.push(`units running — ${rows.join('; ')}`);
  }
}

if (lines.length) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: ev.hook_event_name || 'PostToolUse',
  additionalContext: `proof mail:\n${lines.join('\n')}` } }));
