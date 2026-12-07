#!/usr/bin/env node
// proof — the mailbox between a supervisor and its subagents. One append-only JSONL file per task, in the main
// checkout's .proof/mail/ (worktrees share it: it is found through git's common dir), so the dashboard can show every
// thread live and nobody has to ask the chat where things stand.
//   node mail.mjs send --task T --to X --kind K --body '…' [--from Y] [--unit U] [--thread ID] [--budget 30m]
//   node mail.mjs inbox --task T --as X [--all]    unread messages for X (marks them read), or all of them
//   node mail.mjs status --task T                  each unit: elapsed vs budget, and whether it has reported
// Kinds: dispatch (supervisor → subagent, starts a unit and its clock), progress, nudge, report (the unit is done),
// merge (landed), blocked (a merge the checks refused: needs the user), note. A dispatch without --budget gets 30 minutes. --from defaults to $PROOF_AGENT_ID, else "supervisor".
// Who is who: mailhook.mjs (PostToolUse) hands each agent its unread mail. A subagent is known by the agent_id in its
// hook input; it reads mail sent to that agent_id, and to its unit once bound — the first time it runs this script
// with PROOF_AGENT_ID=<unit> or --from <unit>, the hook records agent_id → unit in .proof/mail/.agents.json.
// Node stdlib only.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const KINDS = ['dispatch', 'progress', 'nudge', 'report', 'merge', 'blocked', 'note'];
export const DEFAULT_BUDGET_MS = 30 * 60e3;

// The main checkout's root, from any worktree of it (or the folder itself outside git).
export function mailRoot(cwd = process.cwd()) {
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return dirname(common);
  } catch { return resolve(cwd); }
}
const dir = root => join(root, '.proof', 'mail');
const safe = s => String(s).replace(/[^\w.-]/g, '_');
const file = (root, task) => join(dir(root), `${safe(task)}.jsonl`);
const seenFile = (root, task, who) => join(dir(root), `.seen-${safe(task)}-${safe(who)}.json`);

export function parseBudget(v) {
  if (v == null || v === '') return null;
  const m = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h)?$/.exec(String(v).trim());
  if (!m) throw new Error(`bad budget "${v}" (use e.g. 45m, 2h, 900s)`);
  return Math.round(Number(m[1]) * { ms: 1, s: 1e3, m: 60e3, h: 3600e3 }[m[2] || 'm']);
}

export function send(root, { task, from, to, kind, body, unit, thread, budget }) {
  if (!task || !to || !kind || body == null) throw new Error('send needs --task, --to, --kind and --body');
  if (!KINDS.includes(kind)) throw new Error(`unknown kind "${kind}" (one of ${KINDS.join(', ')})`);
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  from = from || process.env.PROOF_AGENT_ID || 'supervisor';
  // The unit a message belongs to: the one dispatched, else the subagent on either end.
  unit = unit || (kind === 'dispatch' || from === 'supervisor' ? String(to) : from);
  const msg = { id, thread: thread || (kind === 'dispatch' ? id : threadFor(root, task, unit) || id), task: String(task),
    from, to: String(to), unit, kind, body: String(body), sent_at: Date.now() };
  if (kind === 'dispatch') msg.budget_ms = budget ?? DEFAULT_BUDGET_MS;
  mkdirSync(dir(root), { recursive: true });
  appendFileSync(file(root, task), `${JSON.stringify(msg)}\n`);
  return msg;
}

export function read(root, task) {
  try { return readFileSync(file(root, task), 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } }); }
  catch { return []; }
}
export function tasks(root) {
  try { return readdirSync(dir(root)).filter(f => f.endsWith('.jsonl')).map(f => f.slice(0, -6)); } catch { return []; }
}
function threadFor(root, task, unit) {
  return read(root, task).filter(m => m.kind === 'dispatch' && (m.unit === unit || m.to === unit)).at(-1)?.thread || null;
}

// Unread messages to `who` (marks them read unless peek).
export function inbox(root, task, who, { peek = false } = {}) {
  const f = seenFile(root, task, who);
  let seen = [];
  try { seen = JSON.parse(readFileSync(f, 'utf8')); } catch {}
  const mine = read(root, task).filter(m => m.to === who && !seen.includes(m.id));
  if (!peek && mine.length) { mkdirSync(dir(root), { recursive: true }); writeFileSync(f, JSON.stringify([...seen, ...mine.map(m => m.id)])); }
  return mine;
}

// A unit with no report and no word from it for 4x its budget (at least 2 hours) is abandoned: its subagent ended with
// its session. Word is a message from it, or a tool call its subagent made (mailhook.mjs records those per thread in
// .alive.json). It leaves the running units, the supervisor's clock and the nudges until it is heard from again.
export const ABANDON_MIN_MS = 2 * 3600e3;

// Each dispatched unit: who has it, its budget, elapsed time, and whether it reported. Abandoned units only on request.
export function status(root, task, now = Date.now(), { abandoned = false } = {}) {
  const msgs = read(root, task);
  let alive = {};
  try { alive = JSON.parse(readFileSync(join(dir(root), '.alive.json'), 'utf8')); } catch {}
  return msgs.filter(m => m.kind === 'dispatch').map(d => {
    const thread = msgs.filter(m => m.thread === d.thread);
    const report = thread.filter(m => m.kind === 'report').at(-1);
    const end = report ? report.sent_at : now;
    const heard = Math.max(d.sent_at, Number(alive[d.thread]) || 0, ...thread.filter(m => m.from !== 'supervisor').map(m => m.sent_at));
    return { unit: d.unit, to: d.to, thread: d.thread, budget_ms: d.budget_ms, started: d.sent_at, elapsed_ms: end - d.sent_at,
      done: !!report, over: end - d.sent_at > d.budget_ms, last: thread.at(-1),
      abandoned: !report && now - heard > Math.max(4 * d.budget_ms, ABANDON_MIN_MS), heard };
  }).filter(r => abandoned || !r.abandoned);
}

export const fmt = ms => (ms >= 3600e3 ? `${Math.floor(ms / 3600e3)}h${String(Math.round((ms % 3600e3) / 60e3)).padStart(2, '0')}m` : ms >= 60e3 ? `${Math.round(ms / 60e3)}m` : `${Math.round(ms / 1e3)}s`);

// ---- CLI --------------------------------------------------------------------------------------------------------
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  const opt = k => { const i = rest.indexOf(`--${k}`); return i >= 0 ? rest[i + 1] : undefined; };
  const root = mailRoot();
  try {
    if (cmd === 'send') {
      const m = send(root, { task: opt('task'), from: opt('from'), to: opt('to'), kind: opt('kind'), body: opt('body'), unit: opt('unit'), thread: opt('thread'), budget: parseBudget(opt('budget')) });
      console.log(`sent ${m.kind} ${m.id} to ${m.to}${m.budget_ms ? ` (budget ${fmt(m.budget_ms)})` : ''}`);
    } else if (cmd === 'inbox') {
      const who = opt('as') || process.env.PROOF_AGENT_ID || 'supervisor';
      const list = rest.includes('--all') ? read(root, opt('task')).filter(m => m.to === who) : inbox(root, opt('task'), who);
      if (!list.length) console.log('no new mail');
      for (const m of list) console.log(`[${m.kind}] from ${m.from} (${new Date(m.sent_at).toISOString()}):\n${m.body}\n`);
    } else if (cmd === 'status') {
      const now = Date.now();
      const rows = status(root, opt('task'), now, { abandoned: true });
      if (!rows.length) console.log('no units dispatched');
      for (const r of rows) console.log(r.abandoned ? `${r.unit}: abandoned, no word for ${fmt(now - r.heard)} (budget ${fmt(r.budget_ms)})`
        : `${r.unit}: ${r.done ? 'reported' : 'working'}, ${fmt(r.elapsed_ms)} of ${fmt(r.budget_ms)}${r.over ? ' — OVER BUDGET' : ''}`);
    } else {
      console.error('usage: mail.mjs send|inbox|status --task T …'); process.exit(2);
    }
  } catch (e) { console.error(`proof mail: ${e.message}`); process.exit(2); }
}
