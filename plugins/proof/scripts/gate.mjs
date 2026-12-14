#!/usr/bin/env node
// proof — completion gate. One script, three entry points:
//   Stop hook (no flag)       After a reply that changed files, run the relevant checks, using each check's `fast`
//                             variant where one is configured. Failures go back to Claude until they pass.
//   --commit (PreToolUse)     Before `git commit`, run every relevant check in full. A failure blocks the commit.
//   --run [dir] [--no-cache]  By hand: run every check in full and print the results.
//   --quick <session-id>      Quick mode for this session (the proof:quick skill turns it on): small, clear fixes skip
//                             the full process; if the change grows past the limits, the gate switches back.
//   --bg <file>               A check the Stop hook handed off (slow, or `background: true`): run it detached, so the
//                             reply ends at once, and leave the result for the next prompt or turn end to report.
//   --subagent (SubagentStop) The Stop gate for a subagent, run inside its worktree and keyed by session + agent id,
//                             so a red check sends back the subagent, not the supervisor (see subagentDir()).
//   --prompt (user prompt)    For agents whose turn end doesn't say whether it's a fix round: a new prompt from the
//                             user, so the next turn end starts a fresh count. Claude Code doesn't need it.
// A pass is cached against the exact content of the code, so identical code is never checked twice.
// A session that loosens the checks themselves (removes or rewrites a check, edits the fidelity kit) has to ask the user.
// Every check runs under the proof guard (guard.mjs): a time limit and memory ceilings that keep working even if
// this process is killed. The whole gate also finishes inside its hook's timeout, so it is never cut off mid-check.
// Checks fit the memory there is: each runs with as many test workers as fit, or waits for room (see room()).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cacheGet, cachePut, dataDir, git, gitRoot, loadConfig, loadState, protectedSnapshot, saveState, sha, shellCode, treeFingerprint,
} from './lib.mjs';
import { hookInput } from './agents/index.mjs';
import { mergeAbortNote, mergeRefusal } from './merge.mjs';
import { fromHook, logEvent } from './agents/events.mjs';
import { wordsFor } from './agents/words.mjs';
import { planRun } from './fit.mjs';
import { admit, hold, liveRuns } from './mem.mjs';
import { checkOf, duration, readLedger, record, tally } from './ledger.mjs';
import * as mail from './mail.mjs';

// Checks may reference $CLAUDE_PLUGIN_ROOT; make sure it is set even when run by hand.
process.env.CLAUDE_PLUGIN_ROOT ||= resolve(dirname(fileURLToPath(import.meta.url)), '..');
process.env.PROOF_ROOT ||= process.env.CLAUDE_PLUGIN_ROOT;   // the same folder, as other agents' skills name it

const argv = process.argv.slice(2);
const MODE = argv.includes('--commit') ? 'commit' : argv.includes('--run') ? 'manual' : argv.includes('--bg') ? 'bg' : argv.includes('--quick') ? 'quick' : argv.includes('--prompt') ? 'prompt' : argv.includes('--subagent') ? 'subagent' : 'stop';
const NO_CACHE = argv.includes('--no-cache');
const TTL = 12 * 3600e3;
const GUARD = join(dirname(fileURLToPath(import.meta.url)), 'guard.mjs');
const RAM_MB = os.totalmem() / 2 ** 20;
// The hooks get 900s from Claude Code. Finish well inside that, or Claude Code cancels the gate and moves on.
const DEADLINE = MODE === 'manual' || MODE === 'bg' ? Infinity : Date.now() + (Number(process.env.PROOF_GATE_BUDGET) || 840) * 1000;
// The agent's hook input as proof's event (agents/index.mjs), and the reply in that agent's terms.
const { ev, reply, adapter } = MODE === 'manual' || MODE === 'quick' || MODE === 'bg' ? { ev: {}, reply: () => {} } : hookInput({ commit: 'beforeTool', prompt: 'userPrompt' }[MODE] || 'turnEnd', { log: MODE === 'stop' });
// A subagent's turn end is a Stop for everything below (rounds, cache, background), just in its own worktree and with
// its own round state: the parent's session id plus the agent id, so it never shares a count with the supervisor.
const SUB = MODE === 'subagent';
const STOP = MODE === 'stop' || SUB;
if (SUB && ev.agentId) { ev.parentSession = ev.session; ev.session = `${ev.session || 'none'}:${ev.agentId}`; }   // a commit is logged as its tool call; a prompt only when it's new
const WHO = adapter?.label || wordsFor(adapter).agent;   // the agent's name, in messages to the user
const QUICK_TTL = 3 * 3600e3;
const BG_AFTER = 60e3;                    // a check whose last run took longer runs in the background per reply
let bgNote = '';                          // the checks this turn end handed to the background, for its message
const SENSITIVE = /(^|\/)\(?(auth|security|payments?|billing|checkout|migrations?|policies|rls)\)?(\/|\.|_|-|$)|\.sql$|(^|\/)\.claude\/|(^|\/)\.github\/workflows\//i;
// Prose files, and checks that run a tool that never reads them (see skipped()).
const TOOL = /\b(jest|vitest|pytest|mocha|tsc|eslint|biome|ruff|mypy|pyright|flake8|go (test|vet)|cargo (test|check|clippy)|node --test|flutter (test|analyze)|swift test|gradlew?|rspec|phpunit)\b/;
const PROSE = /(^|\/)(LICEN[CS]E|CHANGELOG|AUTHORS)(\.(md|txt|rst))?$|\.(md|markdown|txt|rst)$/i;

if (MODE === 'quick') { quickOn(argv[argv.indexOf('--quick') + 1]); process.exit(0); }
if (MODE === 'prompt') { userPrompt(); process.exit(0); }
if (ev.skip) process.exit(0);   // the agent fired its turn-end hook for something else (the session closing, an error)

// The PreToolUse hook sees every git command; anything that isn't a commit passes straight through.
if (MODE === 'commit') {
  const cmd = ev.tool?.input.command;
  const refused = mergeRefusal(cmd, loadConfig(gitRoot(ev.cwd || process.cwd()) || ev.cwd || process.cwd()).config);
  if (refused) { reply({ block: { reason: refused } }); process.exit(process.exitCode); }
  // Found in the command's code, not in text it only carries (a PR body, a heredoc written to a file): see shellCode.
  const code = shellCode(cmd), at = commitIndex(code);
  if (at < 0) process.exit(0);
  // This hook runs before the command does, so it can't see files the same command writes before committing.
  // Only cd and git steps that leave the files alone (add, status, diff…) may come before the commit; anything else,
  // a merge included, has to run as its own step first. Steps split where the code does, not inside quotes.
  const steps = [];
  let from = 0;
  for (const m of code.slice(0, at).matchAll(/&&|\|\||[;|\n]/g)) { steps.push(cmd.slice(from, m.index)); from = m.index + m[0].length; }
  steps.push(cmd.slice(from, at));
  const before = steps.map(s => s.trim()).filter(Boolean)
    .filter(s => !/^(?:[A-Za-z_]\w*=\S*\s*)+$/.test(s) && !/^(?:[A-Za-z_]\w*=\S*\s+)*(?:cd|pushd|true|:)(?:\s|$)/.test(s)
      && !/^(?:[A-Za-z_]\w*=\S*\s+)*git(?:\s+-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+)|\s+--?[\w-]+(?:=\S+)?)*\s+(?:add|stage|status|diff|log|show|config|rev-parse|branch|tag|ls-files|fetch|remote|notes)(?:\s|$)/.test(s));
  if (before.length) {
    const merge = before.find(s => /\bgit\b.*\s(?:merge|pull)(?:\s|$)/.test(s));
    reply({ block: { reason: merge
      ? `proof: commit refused — this command merges before committing, so the commit gate would check the tree from before the merge. Run \`${short(merge)}\` on its own, then \`git commit\` as its own step: the full checks run once on the merged tree.`
      : `proof: commit refused — this command runs \`${short(before[0])}\` before committing. The commit gate checks files before the command runs, so it can't see what the same command changes. Make the file changes first, in their own step, then run \`git add … && git commit …\` on its own.` } });
    process.exit(process.exitCode);
  }
}

const cwd = SUB ? subagentDir(ev) : (MODE === 'manual' && argv.find(a => !a.startsWith('--'))) || ev.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
const root = gitRoot(cwd);
const base = root || cwd;

// Each running check is a guard process. SIGTERM lets a guard stop its run cleanly; its watcher covers the rest.
const running = new Set();
const START = Date.now();
let inflight = 0;
let runTree = null;                       // the code fingerprint the checks ran on, for the ledger
process.on('SIGTERM', () => { for (const pid of running) killGroup(pid, 'SIGTERM'); process.exit(1); });

if (MODE === 'bg') await bgRun(argv[argv.indexOf('--bg') + 1]);
else await main();

async function main() {
  const { config, error } = loadConfig(base);
  // Supervisor mode is on unless a project sets "supervisor": false (the worktree's copy of proof.json may predate the
  // switch, so the main checkout's counts too). A subagent's stop is gated only when it builds in its own worktree: an
  // explorer or reviewer in the main checkout isn't proof's to gate, and would only meet the chat's own red.
  if (MODE === 'subagent' && (config?.supervisor === false || loadConfig(mail.mailRoot(base)).config?.supervisor === false
    || git(['rev-parse', '--path-format=absolute', '--git-dir'], base) === git(['rev-parse', '--path-format=absolute', '--git-common-dir'], base))) return;
  const st = MODE === 'manual' ? {} : loadState(ev.session, base) || {};
  // Is this turn end a fix round proof asked for? The agent says so (Claude: stop_hook_active), or else proof
  // remembers sending it back; a new user prompt (--prompt) forgets that.
  const continuation = ev.continuation ?? st.sentBack === true;

  let changed = [];
  if (MODE !== 'manual') {
    if (!root) return;                          // the gate needs git to see what this session changed
    changed = changedFiles(root, st);
    if (SUB && ev.agentId) noteWorktree(root);
  }
  const tamper = MODE === 'manual' ? null : checkTamper(st);
  const bgDone = STOP ? takeBg() : [];      // background runs that finished since the last turn end
  if (MODE === 'commit') await waitBg();               // never two copies of a suite at once; a pass is then cached
  if (STOP && st.quick && changed.length && quickTripped(st, changed)) return;
  if (!config && !error && !tamper) {
    if (MODE === 'manual') console.log(`No .claude/proof.json in ${base} — nothing to run.`);
    return;
  }
  if (MODE !== 'manual' && !changed.length && !tamper && !bgDone.length) {         // chats and brainstorms pass straight through
    // Back to the committed code with a check still failing: the failure went away without being fixed, so it can't
    // count as a catch later.
    if (STOP && st.lastFailing) {
      record({ session: ev.session || null, prompt: ev.turn || null, mode: MODE, outcome: 'clean', root: base, checks: [] });
      st.lastFailing = null;
      saveState(ev.session, base, st);
    }
    return;
  }

  // A new prompt whose reply left the code exactly as the last check saw it (a question, a chat) has nothing new to
  // check, even while the session has uncommitted work. Fix rounds within a prompt still re-run, and so does the commit.
  const snap = STOP ? treeFingerprint(base) : null;
  const newPrompt = ev.turn ? ev.turn !== st.promptId : continuation !== true;
  if (snap && newPrompt && !tamper && !bgDone.length && snap === st.lastTree) {
    if (st.lastFailing) reply({ message: `proof: no file changes since the last check (${st.lastFailing} still failing).` });
    return;
  }

  const tier = STOP ? 'fast' : 'full';
  const checks = error || !config ? [] : normalize(config.checks);
  // Supervisor mode: the main chat only does small fixes while subagents build, so its turn end runs fast checks on
  // its own edits and nothing in full (a full-only check, or one a deletion or fullWhen would push to full, waits for
  // the commit, which still runs everything). Subagents keep the normal Stop rules.
  // Supervisor mode is on by default, but the chat is only quiet while it is supervising: some dispatched unit has no
  // report yet. With none out, the chat is building itself, and its Stop runs as usual.
  const quiet = MODE === 'stop' && !ev.agentId && config?.supervisor !== false && unitsOut(base);
  const caching = !NO_CACHE && checks.some(c => c.cache !== false);
  const tree = caching ? snap ?? treeFingerprint(base) : null;

  // Decide what runs, and skip anything that already passed on identical code.
  const jobs = [];
  for (const c of checks) {
    const p = MODE === 'manual' ? { cmd: c.run, kind: 'full' } : plan(c, changed, tier);
    if (!p || (quiet && p.kind === 'full')) continue;
    const cacheable = tree && c.cache !== false;
    const cacheKey = cacheable ? sha(JSON.stringify([tree, c.name, p.cmd])) : null;
    const fullKey = cacheable ? sha(JSON.stringify([tree, c.name, c.run])) : null;
    const cached = !!(cacheable && (cacheGet(fullKey, TTL) || cacheGet(cacheKey, TTL)));
    jobs.push({
      name: c.name, run: p.cmd, kind: p.kind, cacheKey, cached, timeout: c.timeout, background: STOP && background(c, p.kind),
      mem: Number(c.maxMemoryMB) || Number(config?.maxMemoryMB) || Math.round(RAM_MB / 2),
      procMem: Number(c.maxProcessMemoryMB) || Number(config?.maxProcessMemoryMB) || Math.round(RAM_MB / 4),
    });
  }

  const env = { ...process.env, CI: process.env.CI ?? 'true', PROOF_CHANGED_FILES: changed.join('\n'), PROOF_TIER: tier };
  const limit = Math.max(1, Number(config?.concurrency) || 4);
  const toBg = jobs.filter(j => !j.cached && j.background);
  const toRun = jobs.filter(j => !j.cached && !j.background);
  if (toBg.length) startBg(toBg, tree ?? snap, env);
  const ran = await runAll(toRun, limit, env, Number(config?.timeout) || 300);
  toRun.forEach((j, i) => { j.result = ran[i]; if (ran[i].ok && j.cacheKey) cachePut(j.cacheKey, { name: j.name }); });

  const results = [];
  if (error) results.push({ name: 'proof.json', run: 'parse .claude/proof.json', ok: false, code: 1, out: `Invalid JSON: ${error}`, weight: 1 });
  if (tamper) results.push(tamper.result);
  for (const j of jobs) if (!toBg.includes(j)) results.push(j.cached ? { ...j, ok: true, weight: 0 } : j.result);
  results.push(...bgDone);
  if (!results.length) {
    if (toBg.length) { Object.assign(st, { lastTree: snap }); saveState(ev.session, base, st); reply({ message: `proof: ${bgNote}` }); }
    return;
  }
  const failed = results.filter(r => !r.ok);
  runTree = tree ?? snap ?? (root ? treeFingerprint(base) : null);

  if (MODE === 'manual') return report(results, failed);
  if (MODE === 'commit') return commitDecision(results, failed);
  const stillFailing = failed.filter(r => r !== tamper?.result);   // changed checks are asked about once, not repeated
  Object.assign(st, { lastTree: snap, lastFailing: stillFailing.length ? names(stillFailing) : null });
  return stopDecision(st, results, failed, tamper, Number(config?.maxRounds) || 5, continuation);
}

// ---- decisions --------------------------------------------------------------------------------------------------

function report(results, failed) {
  for (const r of results) {
    const how = r.cached ? ' (cached — passed on this exact code)' : r.ms != null ? ` (${(r.ms / 1000).toFixed(1)}s)` : '';
    const why = r.killed || r.notRun ? `\n    ${outcome(r)}` : '';
    console.log(`${r.ok ? '✓' : '✗'} ${r.name}${how}${why}${r.ok ? '' : `\n${indent(tail(r.out, 40))}`}`);
  }
  console.log(failed.length ? `\n${failed.length} of ${results.length} checks failing.` : `\nAll ${results.length} checks passed.`);
  logRun(failed.length ? 'fail' : 'pass', results);
  process.exitCode = failed.length ? 1 : 0;
}

function commitDecision(results, failed) {
  if (!failed.length) {
    const st = loadState(ev.session, base);
    if (st?.quick) { delete st.quick; saveState(ev.session, base, st); }   // the quick fix is done
    logRun('commitAllowed', results);
    // To the agent as well as the screen: a supervisor reports whether its merge commits were checked.
    const pass = `proof ✓ full checks passed — commit allowed: ${summary(results)}`;
    return reply({ message: pass, context: pass });
  }
  logRun('commitBlocked', results);
  const each = Math.max(600, Math.floor(7000 / failed.length));
  reply({ block: { reason: [
    `proof: commit blocked — ${failed.length} of ${results.length} full check(s) failing. Every relevant check must pass in full before a commit.`,
    ...killedNote(failed),
    ...failed.map(r => `✗ ${r.name} — ${outcome(r)}\n${tail(r.out, 60).slice(-each)}`),
    'Fix the cause, then commit again. If a failure is not caused by your change, say so and end your message with a line starting NEEDS-INPUT:.',
    ...[mergeAbortNote(root)].filter(Boolean),
  ].join('\n\n').slice(0, 9500) } });
}

// A check the guard stopped is a loop, a leak or a hang. Say so, so Claude doesn't spend rounds re-running it.
function killedNote(failed) {
  const notes = [];
  if (failed.some(r => r.killed && !/^machine memory/.test(r.killReason))) notes.push('A check was stopped by the proof guard for runaway memory or time. That means a loop, a leak or a hang, not a failing assertion. The output below shows where it was (pytest prints every thread\'s stack for a test that runs past 60s). Fix the cause; running it again won\'t change the result.');
  if (failed.some(r => r.killed && /^machine memory/.test(r.killReason))) notes.push('A check was stopped because the machine ran short of memory, not because of the check itself. Free memory (stop your own dev servers, simulators and browsers you no longer need; if the user\'s apps hold it, ask them), then finish again.');
  return notes;
}

function outcome(r) {
  if (r.killed) return `stopped by the proof guard: ${r.killReason}`;
  if (r.notRun) return 'not run: the gate ran out of time before it could start';
  return `\`${short(r.run)}\` ${r.timedOut ? 'timed out' : `exited ${r.code}`}`;
}

function stopDecision(st, results, failed, tamper, max, continuation) {
  // A new user prompt starts a fresh count of fix rounds.
  const newTurn = ev.turn ? ev.turn !== st.promptId : continuation !== true;
  if (newTurn) Object.assign(st, { promptId: ev.turn ?? null, rounds: 0, lastWeight: null, stall: 0 });
  st.sentBack = false;                       // set again below only if this turn end is sent back

  if (!failed.length) {
    Object.assign(st, { rounds: 0, lastWeight: null, stall: 0 });
    saveState(ev.session, base, st);
    logRun('pass', results);
    const fast = results.some(r => r.kind === 'fast');
    return reply({ message: `proof ✓ ${summary(results)}${fast ? ' · full checks run before each commit' : ''}${bgNote ? ` · ${bgNote}` : ''}${receipt()}` });
  }

  if (/^\s*NEEDS-INPUT:/m.test(ev.lastMessage || '')) {
    if (tamper) st.ackedProtected = tamper.sig;   // the user has now been asked about the changed checks
    saveState(ev.session, base, st);
    logRun('askedUser', results);
    return reply({ message: `proof: ${names(failed)} still failing — ${WHO} stopped to ask you something.` });
  }

  const weight = failed.reduce((n, r) => n + r.weight, 0);
  st.rounds = (st.rounds || 0) + 1;
  st.stall = st.lastWeight != null && weight >= st.lastWeight ? (st.stall || 0) + 1 : 0;
  st.lastWeight = weight;
  if (st.rounds > max || st.stall >= 2) {
    if (tamper) st.ackedProtected = tamper.sig;
    saveState(ev.session, base, st);
    logRun('gaveUp', results, st.rounds - 1);
    return reply({ message: `proof ✗ ${names(failed)} still failing after ${st.rounds - 1} fix round(s). ${WHO} was allowed to stop — this is not done.` });
  }
  const reason = stopReason(failed, results.length, st.rounds, max);
  st.sentBack = true;
  st.sentBackText = reason;   // agents that send it as a user message (Cursor) mustn't have it count as a new prompt
  saveState(ev.session, base, st);
  logRun('block', results, st.rounds);
  reply({
    block: { reason },
    message: `proof: ${names(failed)} failing — sent back to ${WHO} (round ${st.rounds}/${max})`,
  });
}

function stopReason(failed, total, round, max) {
  const each = Math.max(600, Math.floor(7000 / failed.length));
  return [
    `proof gate: ${failed.length} of ${total} check(s) failing — round ${round} of ${max}. Fix the cause and finish again; the gate re-runs the checks. While iterating, run only the failing test or file, not the whole suite.`,
    ...killedNote(failed),
    ...failed.map(r => `✗ ${r.name} — ${outcome(r)}\n${tail(r.out, 60).slice(-each)}`),
    'Do not edit tests, specs, inventories or .claude/proof.json to get past this. If a check is wrong, or you need the user, explain why and end your message with a line starting NEEDS-INPUT:.',
  ].join('\n\n').slice(0, 9500);
}

// One line in the permanent ledger for this run (ledger.mjs): what ran, what it decided, on which code.
function logRun(outcome, results, round) {
  record({
    session: ev.session || null, prompt: ev.turn || null, mode: MODE, outcome, root: base,
    branch: root ? git(['rev-parse', '--abbrev-ref', 'HEAD'], root) : null, head: root ? git(['rev-parse', 'HEAD'], root) : null,
    tree: runTree, treeMeta: { kind: 'content', algorithm: 'git-write-tree-v1', scope: base }, ...(round ? { round } : {}), ms: Date.now() - START, checks: results.map(checkOf),
  });
  // The dashboard's view of the same run, for agents that keep an event log (not Claude Code).
  const agent = process.env.PROOF_AGENT;
  logEvent(agent, ev.session, { kind: 'gate', cwd: base, mode: MODE, outcome, ...(round ? { round } : {}), ms: Date.now() - START,
    checks: results.map(r => ({ name: checkOf(r).name, ok: checkOf(r).ok })) });
  if (outcome === 'askedUser' || outcome === 'gaveUp') logEvent(agent, ev.session, { kind: 'waiting', cwd: base, reason: outcome });
}

// After a turn in which proof caught something: what it caught, and the session so far. Quiet otherwise.
// The turn is this prompt's runs, or (without prompt ids) the runs since the last turn that ended.
function receipt() {
  if (!ev.session) return '';
  try { return receiptText(); } catch { return ''; }   // the ledger is a nicety; it never costs the gate its message
}

function receiptText() {
  const mine = readLedger({ tailBytes: 4 << 20 }).filter(e => e.session === ev.session);
  const ended = ['pass', 'gaveUp', 'askedUser'];
  let from = 0;
  if (ev.turn) from = mine.find(e => e.prompt === ev.turn)?.t ?? Infinity;
  else for (let i = mine.length - 2; i >= 0; i--) if (mine[i].mode === 'stop' && ended.includes(mine[i].outcome)) { from = mine[i].t + 1; break; }
  const turn = tally(mine, { from });
  if (!turn.caught) return '';
  const s = tally(mine);
  const what = Object.keys(turn.caughtChecks).join(', ');
  const blocked = s.commitsBlocked ? `, ${s.commitsBlocked} commit${s.commitsBlocked > 1 ? 's' : ''} blocked` : '';
  return ` · caught ${turn.caught} failure${turn.caught > 1 ? 's' : ''} this turn before you saw ${turn.caught > 1 ? 'them' : 'it'} (${what}) · this session: ${s.caught} caught${blocked}, ${duration(s.checkMs)} in checks`;
}

// ---- what to run ------------------------------------------------------------------------------------------------

function normalize(list) {
  const arr = v => (v ? [].concat(v) : null);
  return (Array.isArray(list) ? list : [])
    .map(c => (typeof c === 'string' ? { name: c, run: c } : c))
    .filter(c => c && typeof c.run === 'string' && c.run.trim())
    .map(c => ({
      ...c,
      name: c.name || c.run,
      when: arr(c.when),
      files: arr(c.files),
      fullWhen: arr(c.fullWhen),
      skipWhen: arr(c.skipWhen),
      fast: typeof c.fast === 'string' && c.fast.trim() ? c.fast : null,
    }));
}

// Per reply: a check's `fast` command over the changed files it cares about, unless something forces the full run.
// Before a commit: always the full command.
function plan(c, changed, tier) {
  const moved = changed.moved || new Set();
  if (tier !== 'full') changed = changed.filter(f => !skipped(c, f));
  if (c.when && !c.when.some(g => changed.some(f => globMatch(g, f)))) return null;
  if (tier === 'full' || !c.fast) return { cmd: c.run, kind: 'full' };
  if (c.fullWhen && c.fullWhen.some(g => changed.some(f => globMatch(g, f)))) return { cmd: c.run, kind: 'full' };
  const filter = c.files || c.when;
  const picked = filter ? changed.filter(f => filter.some(g => globMatch(g, f))) : changed;
  if (!picked.length) return null;                                   // nothing this check looks at was touched
  // A file moved away is no deletion, but if all this check sees is files moved out of it, their importers may break.
  const here = picked.filter(f => !moved.has(f));
  if (!here.length) return { cmd: c.run, kind: 'full' };
  const abs = here.map(f => join(base, f));
  if (here.length > 200 || abs.some(p => !existsSync(p))) return { cmd: c.run, kind: 'full' };   // deletions and big changes: full
  return { cmd: c.fast.split('{files}').join(abs.map(shq).join(' ')), kind: 'fast' };
}

// Per reply, a check ignores changes it can't be affected by: its own `skipWhen` globs, and prose files for a check
// that runs a known test, type or lint tool (none of them read a README). Before a commit, nothing is skipped.
function skipped(c, f) {
  if (c.skipWhen?.some(g => globMatch(g, f))) return true;
  return PROSE.test(f) && TOOL.test(`${c.run} ${c.fast || ''}`);
}

// Files this session touched: tracked changes since the session's starting commit (or HEAD, if that commit isn't
// known in this repo), plus untracked files modified since it began. Changes against HEAD — staged or not — are
// always included, so a commit can never slip past with an empty change list.
// A renamed file is listed under both paths, so a check that watches either one runs. The old path is also kept in
// `.moved`: it no longer exists, but nothing was deleted, so plan() doesn't treat it as a deletion. That covers
// `git mv` (git pairs it, -M) and a plain mv (a deleted path whose exact content is now an untracked file).
function changedFiles(dir, st) {
  const set = new Set();
  const gone = new Map();                    // deleted path → its blob, to pair with untracked files
  const moved = new Set();
  const start = st.startHead && git(['cat-file', '-e', `${st.startHead}^{commit}`], dir) !== null ? st.startHead : null;
  for (const ref of start ? [start, 'HEAD'] : ['HEAD'])
    for (const line of (git(['diff', '--name-status', '-M', ref], dir) || '').split('\n')) {
      const [status, a, b] = line.split('\t');
      if (!a) continue;
      if (status.startsWith('R')) { set.add(a); set.add(b); moved.add(a); continue; }
      set.add(a);
      if (status === 'D') gone.set(a, ref);
    }
  const untracked = [];
  for (const f of (git(['ls-files', '--others', '--exclude-standard'], dir) || '').split('\n')) {
    if (!f) continue;
    untracked.push(f);
    if (!st.startTime) { set.add(f); continue; }
    try { if (statSync(join(dir, f)).mtimeMs >= st.startTime - 1000) set.add(f); } catch {}
  }
  if (gone.size && untracked.length && untracked.length <= 200) {
    const blobs = new Set((git(['hash-object', '--', ...untracked], dir) || '').split('\n'));
    for (const [f, ref] of gone) if (blobs.has(git(['rev-parse', `${ref}:${f}`], dir))) moved.add(f);
  }
  const out = [...set].filter(f => !f.startsWith('.proof/'));
  out.moved = moved;
  return out;
}

// Check definitions this session loosened, compared with how they were when it started, and not yet shown to the user.
// Setting checks up or adding to them is the agent's job and isn't asked about: a file the session created, and a
// proof.json that still runs every starting command on at least the same paths, pass. Removing a check, changing its
// command or `fast`, narrowing its `when` or `files`, deleting the file, creating or editing settings.json, or editing
// the fidelity kit still stops for the user.
function checkTamper(st) {
  if (!st.protectedAtStart) return null;
  const now = protectedSnapshot(base);
  const diffs = Object.keys(now)
    .filter(p => now[p] !== st.protectedAtStart[p] && (st.protectedAtStart[p] !== null || p === '.claude/settings.json'))
    .map(p => ({ p, why: !now[p] ? null : p === '.claude/proof.json' ? loosened(st.checksAtStart) : [] }))
    .filter(d => d.p !== '.claude/proof.json' || !d.why || d.why.length);
  if (!diffs.length) return null;
  const sig = sha(JSON.stringify(diffs.map(({ p }) => [p, now[p]])));
  if (st.ackedProtected === sig) return null;
  return {
    sig,
    result: {
      name: 'check definitions', run: 'compare with session start', ok: false, code: 1, weight: 1,
      out: `${diffs.map(({ p, why }) => [`${why ? 'changed' : 'deleted'}: ${p}`, ...(why || []).map(w => `  ${w}`)].join('\n')).join('\n')}\nThis weakens what proves the work, so it needs the user's OK: say in plain words what would no longer be checked and why, then end your message with a line starting NEEDS-INPUT:.`,
    },
  };
}

// What the current proof.json no longer checks that the starting one did. Checks are matched by command, so renaming
// or reordering them is fine. Without a starting copy (an older session's state), any change counts.
function loosened(before) {
  if (before === undefined) return ['changed since the session started'];
  if (before === null) return [];
  const { config } = loadConfig(base);
  const after = normalize(config?.checks);
  const out = [];
  for (const s of normalize(before)) {
    const c = after.find(a => a.run === s.run);
    if (!c) { out.push(`check "${s.name}" removed or its command changed (was: ${short(s.run)})`); continue; }
    if (s.fast && c.fast !== s.fast) out.push(`check "${s.name}" per-reply command changed (was: ${short(s.fast)})`);
    const lostFiles = s.files && c.files ? s.files.filter(g => !c.files.includes(g)) : [];
    if (lostFiles.length) out.push(`check "${s.name}" per-reply run no longer covers ${lostFiles.join(', ')}`);
    // A new skipWhen is a narrower per-reply run, unless it only skips prose (which test tools skip anyway).
    // `background` only changes when a result arrives, never whether the check runs, so it isn't asked about.
    const newSkips = (c.skipWhen || []).filter(g => !(s.skipWhen || []).includes(g) && !PROSE.test(g.replace(/\*+/g, 'x')));
    if (newSkips.length) out.push(`check "${s.name}" per-reply run now skips ${newSkips.join(', ')}`);
    if (!c.when) continue;
    const lost = s.when ? s.when.filter(g => !c.when.includes(g)) : ['every change'];
    if (lost.length) out.push(`check "${s.name}" no longer runs on ${lost.join(', ')}`);
  }
  return out;
}

// Index where a `git … commit` starts in a shell command, or -1.
function commitIndex(cmd) {
  if (typeof cmd !== 'string') return -1;
  // Option values may be quoted (-C "my dir"); `-c commit.gpgsign=false` is an option, not the commit. A quote
  // or backtick before git is a shell running it (bash -c "git commit", `git commit`): shellCode keeps only those.
  const m = /(^|[\s;&|("'`])git(?:\s+-{1,2}[\w-]+(?:[= ](?:"[^"]*"|'[^']*'|(?!commit(?:\s|$))\S+))?)*\s+commit(?![\w.=-])/.exec(cmd);
  return m ? m.index + m[1].length : -1;
}

// ---- running ----------------------------------------------------------------------------------------------------

async function runAll(jobs, limit, env, defaultTimeout) {
  const out = new Array(jobs.length);
  let next = 0;
  const live = liveStatus(jobs);
  const worker = async () => {
    while (next < jobs.length) {
      const i = next++;
      await room(jobs[i]);                 // counts the job as in flight before it returns
      live.set(i, 'running');
      try { out[i] = await runOne(jobs[i], env, defaultTimeout); } finally { inflight--; }
      live.set(i, out[i].ok ? 'passed' : 'failed');
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, worker));
  live.done();
  return out;
}

// Checks fit the memory there is. A check whose runner can be capped (Jest, Vitest, Playwright, node --test, go test,
// Gradle) runs with as many workers as fit; one that can't, or doesn't fit even at one worker, waits while other runs
// finish. With nothing left to wait for, it runs anyway, at one worker if it can be capped; the guard stops it if the
// machine actually reaches the ceiling. `inflight` (declared at the top) counts this gate's admitted checks; it
// changes in the same tick as the decision, so two workers can't both see an empty machine and start together.
async function room(job) {
  const plan = planRun(job.run, base, 'check');
  // Held from the moment a check is admitted until its guard has registered it with its need.
  const take = f => {
    Object.assign(job, f ? { run: f.cmd, capped: f.workers, need: f.need } : { need: plan.need });
    job.hold = hold(job.need);
    inflight++;
  };
  for (;;) {
    let a = null;
    try { a = admit(plan.need); } catch {}
    if (!a || a.ok) return take(null);
    const f = a.system.pressure === 'critical' ? null : plan.fit(a.roomMB);
    if (f) return take(f);
    if (DEADLINE - Date.now() < 90e3 || (!inflight && !liveRuns().length)) return take(plan.least());
    await new Promise(r => setTimeout(r, 2000));
  }
}

// What the gate is doing right now, for the dashboard: <data>/live/gate-<session>.json while it runs.
function liveStatus(jobs) {
  const file = MODE === 'manual' ? null : join(dataDir(), 'live', `gate-${String(ev.session || 'none').replace(/[^\w.-]/g, '_')}.json`);
  const state = jobs.map(j => ({ name: j.name, kind: j.kind, state: 'queued' }));
  const write = () => { if (file) try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify({ pid: process.pid, mode: MODE, root: base, start: START, checks: state })); } catch {} };
  write();
  return { set: (i, s) => { state[i].state = s; write(); }, done: () => { if (file) try { unlinkSync(file); } catch {} } };
}

function runOne(job, env, defaultTimeout) {
  let limitS = Number(job.timeout) || defaultTimeout;
  const leftS = (DEADLINE - Date.now()) / 1000;
  if (leftS < 20) return Promise.resolve({ ...job, ok: false, notRun: true, code: null, out: '', weight: 1, ms: 0 });
  limitS = Math.min(limitS, Math.max(5, Math.floor(leftS - 10)));   // the budget never cuts a check below 5s
  return new Promise(done => {
    const t0 = Date.now();
    let out = '', timedOut = false, finished = false;
    // The guard enforces the limits; it runs detached, so killing this gate doesn't kill it.
    const child = spawn(process.execPath,
      [GUARD, '--timeout', String(limitS), '--mem', String(job.mem), '--proc-mem', String(job.procMem), '--kind', 'check', '--need', String(Math.round(job.need || 0)), '--hold', String(job.hold || ''), '--data', dataDir(), '--', job.run],
      { cwd: base, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env });
    if (child.pid) running.add(child.pid);
    const add = d => { out += d; if (out.length > 400000) out = out.slice(-200000); };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    const timer = setTimeout(() => {            // backstop, in case the guard itself is stuck
      timedOut = true;
      killGroup(child.pid, 'SIGTERM');
      setTimeout(() => killGroup(child.pid, 'SIGKILL'), 5000);
    }, (limitS + 15) * 1000);
    const finish = code => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      running.delete(child.pid);
      const m = out.match(/\[proof guard\] stopped this run — ([^\n]*?)(?: Find the cause[^\n]*)?$/m);
      const killed = !!m;
      if (timedOut) out += `\n(timed out after ${limitS}s)`;
      const ok = !timedOut && !killed && code === 0;
      // Lines like "FAIL x" or "✕ y" give a finer progress signal than pass/fail per check.
      const marks = out.split('\n').filter(l => /^\s*(?:FAIL(?:ED)?\b|[✗✕✖×])/.test(l)).length;
      done({ ...job, ok, code, timedOut, killed, killReason: m ? m[1] : `exceeded its ${limitS}s or memory limit`, out, weight: ok ? 0 : Math.max(1, marks), ms: Date.now() - t0 });
    };
    child.on('error', e => { out += `\n${e.message}`; finish(null); });
    child.on('close', code => finish(code));
    // A background process left holding stdout open must not hang the gate.
    child.on('exit', code => setTimeout(() => { if (!finished) { killGroup(child.pid, 'SIGKILL'); finish(code); } }, 2000).unref());
  });
}

function killGroup(pid, sig) {
  if (!pid) return;
  try { process.kill(-pid, sig); } catch { try { process.kill(pid, sig); } catch {} }
}

// ---- subagents ---------------------------------------------------------------------------------------------------

// Where a subagent works. Its hook input's cwd is its worktree (measured on tool hooks; SubagentStop's isn't
// documented), so: that cwd if it is a linked worktree; else the folder the Agent tool's isolation: "worktree" makes,
// <repo>/.claude/worktrees/agent-<id>, if it exists; else the repo itself (a subagent without isolation).
function subagentDir(e) {
  const at = e.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const top = gitRoot(at);
  if (top && git(['rev-parse', '--path-format=absolute', '--git-dir'], top) !== git(['rev-parse', '--path-format=absolute', '--git-common-dir'], top)) return top;
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], at);
  const repo = common ? dirname(common) : top || at;
  const wt = e.agentId ? join(repo, '.claude', 'worktrees', `agent-${e.agentId}`) : null;
  return wt && existsSync(wt) ? wt : repo;
}

// Tell the supervisor where a dispatched unit's worktree is, once: a `note` from the agent in that unit's thread. A
// unit is this agent's when its dispatch was sent to the agent's id or type. The mailbox is a nicety; never fail on it.
function noteWorktree(dir) {
  try {
    const mroot = mail.mailRoot(dir);
    for (const task of mail.tasks(mroot)) {
      const msgs = mail.read(mroot, task);
      // The unit this agent took: its mail binding (mailhook.mjs, from its first mail.mjs call), else its id or type.
      let bound = null;
      try { bound = JSON.parse(readFileSync(join(mroot, '.proof', 'mail', '.agents.json'), 'utf8'))[ev.agentId]; } catch {}
      const d = msgs.filter(m => m.kind === 'dispatch' && [bound, ev.agentId, ev.agentType].includes(m.to)).at(-1);
      if (!d || msgs.some(m => m.kind === 'note' && m.from === ev.agentId && m.thread === d.thread && /^worktree: /.test(m.body))) continue;
      mail.send(mroot, { task, from: ev.agentId, to: d.from || 'supervisor', kind: 'note', unit: d.unit, thread: d.thread, body: `worktree: ${dir}` });
    }
  } catch {}
}

// ---- background runs --------------------------------------------------------------------------------------------

// Per reply only. `background: true` or false decides; unset, a check runs in the background when its last run of the
// same kind here (fast or full, from the ledger) took longer than BG_AFTER.
function background(c, kind) {
  if (typeof c.background === 'boolean') return c.background;
  try {
    const runs = (background.runs ??= readLedger({ tailBytes: 2 << 20 }).filter(e => e.root === base));
    for (let i = runs.length - 1; i >= 0; i--) {
      const r = (runs[i].checks || []).find(x => x.name === c.name && (x.kind || 'full') === kind && !x.cached && x.ms != null);
      if (r) return r.ms > BG_AFTER;
    }
  } catch {}
  return false;
}

function bgDir() { return join(dataDir(), 'bg'); }
function bgFile(name) { return join(bgDir(), `${sha(JSON.stringify([base, ev.session || null, name])).slice(0, 20)}.json`); }
function readJSON(f) { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } }
function alivePid(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }
function bgAll() {
  let files = [];
  try { files = readdirSync(bgDir()).filter(f => f.endsWith('.json')).map(f => join(bgDir(), f)); } catch {}
  return files.map(f => ({ f, b: readJSON(f) })).filter(x => x.b && x.b.root === base);
}

// Hand each job to a detached gate of its own. A run still going for the same check is stopped: its code is gone.
function startBg(jobs, tree, env) {
  mkdirSync(bgDir(), { recursive: true });
  for (const j of jobs) {
    const f = bgFile(j.name);
    const old = readJSON(f);
    if (old?.status === 'running' && old.pid && alivePid(old.pid)) killGroup(old.pid, 'SIGTERM');
    const spec = { session: ev.session || null, root: base, tree, status: 'running', started: Date.now(),
      job: { name: j.name, run: j.run, kind: j.kind, cacheKey: j.cacheKey, timeout: j.timeout, mem: j.mem, procMem: j.procMem } };
    writeFileSync(f, JSON.stringify(spec));
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--bg', f],
      { cwd: base, detached: true, stdio: 'ignore', env: { ...env, CLAUDE_PROJECT_DIR: base } });
    child.unref();
    writeFileSync(f, JSON.stringify({ ...spec, pid: child.pid }));
  }
  bgNote = `${names(jobs)} running in the background (slow); the result comes with your next message, and a commit waits for it`;
}

async function bgRun(f) {
  const spec = readJSON(f);
  if (!spec) return;
  const job = { ...spec.job };
  const env = { ...process.env, CI: process.env.CI ?? 'true', PROOF_TIER: 'fast' };
  await room(job);
  let r;
  try { r = await runOne(job, env, 300); } finally { inflight--; }
  if (r.ok && job.cacheKey) cachePut(job.cacheKey, { name: job.name });
  const now = readJSON(f);
  if (now && now.started !== spec.started) return;     // a newer run replaced this one
  writeFileSync(f, JSON.stringify({ ...spec, pid: process.pid, status: 'done', finished: Date.now(),
    result: { name: r.name, run: r.run, kind: 'background', ok: r.ok, code: r.code, ms: r.ms, timedOut: r.timedOut, killed: r.killed, killReason: r.killReason, out: tail(r.out, 120), weight: r.weight } }));
  record({ session: spec.session, prompt: null, mode: 'background', outcome: r.ok ? 'pass' : 'fail', root: spec.root, tree: spec.tree,
    treeMeta: { kind: 'content', algorithm: 'git-write-tree-v1', scope: spec.root }, ms: r.ms, checks: [checkOf(r)] });
}

// This session's background runs that have finished and not been reported yet; marks them reported.
function takeBg() {
  const out = [];
  for (const { f, b } of bgAll()) {
    if (b.session !== (ev.session || null) || b.status !== 'done') continue;
    out.push(b.result);
    try { writeFileSync(f, JSON.stringify({ ...b, status: 'reported' })); } catch {}
  }
  return out;
}

// Before a commit: wait for this repo's background runs, so the commit's full run reuses their passes.
async function waitBg() {
  while (bgAll().some(({ b }) => b.status === 'running' && b.pid && alivePid(b.pid)) && DEADLINE - Date.now() > 120e3)
    await new Promise(r => setTimeout(r, 1000));
}

// ---- user prompts -----------------------------------------------------------------------------------------------

// A new prompt from the user: the next turn end isn't a fix round, whatever proof sent back before.
// Agents that send proof's follow-up as a user message (Cursor), or report the last prompt before every model call
// (Antigravity), call this for prompts that aren't new: those are skipped.
function userPrompt() {
  const base = gitRoot(ev.cwd || process.cwd()) || ev.cwd || process.cwd();
  const st = loadState(ev.session, base) || {};
  const text = ev.prompt == null ? null : String(ev.prompt).trim();
  if (text != null && st.sentBackText && text === st.sentBackText.trim()) return;   // proof's own follow-up
  if (text != null && text === st.lastPromptText) return;                          // the same prompt, reported again
  logEvent(process.env.PROOF_AGENT, ev.session, fromHook(ev));
  if (text != null) st.lastPromptText = text;
  st.sentBack = false;
  if (ev.session) saveState(ev.session, base, st);
  bgReport(base);
}

// Background runs that finished since the last turn, told to the agent with the new prompt.
function bgReport(dir) {
  let files = [];
  try { files = readdirSync(join(dataDir(), 'bg')).filter(f => f.endsWith('.json')).map(f => join(dataDir(), 'bg', f)); } catch {}
  const done = [];
  for (const f of files) {
    let b; try { b = JSON.parse(readFileSync(f, 'utf8')); } catch { continue; }
    if (b.root !== dir || b.session !== (ev.session || null) || b.status !== 'done') continue;
    done.push(b.result);
    try { writeFileSync(f, JSON.stringify({ ...b, status: 'reported' })); } catch {}
  }
  const units = ev.agentId ? [] : unitStatus(dir);   // the supervisor's clock, with each prompt
  if (!done.length && !units.length) return;
  const red = done.filter(r => !r.ok);
  const green = done.filter(r => r.ok).map(r => r.name);
  reply({ context: [
    units.length ? `proof units: ${units.join(' · ')}` : '',
    green.length ? `proof: background check${green.length > 1 ? 's' : ''} passed: ${green.join(', ')}.` : '',
    ...red.map(r => `proof: background check ${r.name} FAILED (\`${short(r.run)}\` ${r.timedOut ? 'timed out' : `exited ${r.code}`}). Fix this before anything else, then finish again:\n${tail(r.out, 60)}`),
  ].filter(Boolean).join('\n\n') });
}

// Every unit still working in this repo's mailbox, as "<unit> 12m of 30m" (OVER BUDGET past it).
function unitStatus(dir) {
  try {
    const root = mail.mailRoot(dir);
    return mail.tasks(root).flatMap(t => mail.status(root, t).filter(u => !u.done)
      .map(u => `${u.unit} ${mail.fmt(u.elapsed_ms)} of ${mail.fmt(u.budget_ms)}${u.over ? ' OVER BUDGET' : ''}`));
  } catch { return []; }
}

// ---- quick mode -------------------------------------------------------------------------------------------------

// Turned on by the proof:quick skill for one session. It ends with the next commit, after 3 hours, or when the
// change outgrows a quick fix.
function quickOn(sessionId) {
  const dir = process.cwd();
  const root = gitRoot(dir);
  if (!sessionId || /CLAUDE_SESSION_ID/.test(sessionId)) {
    console.log('Quick mode could not be recorded (no session id). Follow the quick process anyway; the gate runs as usual.');
    return;
  }
  const b = root || dir;
  const st = loadState(sessionId, b) || {};
  const { config } = loadConfig(b);
  const lim = quickLimits(config);
  st.quick = { since: Date.now(), head: root ? git(['rev-parse', 'HEAD'], root) : null };
  saveState(sessionId, b, st);
  console.log(`Quick mode is on for this session: up to ${lim.files} files and ${lim.lines} changed lines, nothing in auth, payments, migrations, security rules, CI or the check definitions. The completion and commit checks still run. If the change grows past that, the gate switches you back to the full build process.`);
}

function quickLimits(config) {
  return { files: Number(config?.quick?.maxFiles) || 3, lines: Number(config?.quick?.maxLines) || 100 };
}

// Has the change outgrown a quick fix? If so, switch the session back to the full process (once) and say why.
function quickTripped(st, changed) {
  if (Date.now() - st.quick.since > QUICK_TTL) { delete st.quick; saveState(ev.session, base, st); return false; }
  const { config } = loadConfig(base);
  const lim = quickLimits(config);
  const head = st.quick.head && git(['cat-file', '-e', `${st.quick.head}^{commit}`], root) !== null ? st.quick.head : 'HEAD';
  let lines = 0;
  const files = new Set();
  for (const l of (git(['diff', '--numstat', head], root) || '').split('\n')) {
    const m = l.match(/^(\d+|-)\s+(\d+|-)\s+(.+)$/);
    if (!m) continue;
    files.add(m[3]);
    lines += (Number(m[1]) || 0) + (Number(m[2]) || 0);
  }
  for (const f of (git(['ls-files', '--others', '--exclude-standard'], root) || '').split('\n')) {
    if (!f || f.startsWith('.proof/')) continue;
    try { if (statSync(join(root, f)).mtimeMs < st.quick.since - 1000) continue; } catch { continue; }
    files.add(f);
    try { lines += readFileSync(join(root, f), 'utf8').split('\n').length; } catch {}
  }
  const sensitive = [...files].filter(f => SENSITIVE.test(f));
  const why = [];
  if (files.size > lim.files) why.push(`${files.size} files (quick allows ${lim.files})`);
  if (lines > lim.lines) why.push(`${lines} changed lines (quick allows ${lim.lines})`);
  if (sensitive.length) why.push(`touches ${sensitive.slice(0, 3).join(', ')}`);
  if (!why.length) return false;
  delete st.quick;
  saveState(ev.session, base, st);
  reply({
    block: { reason: `proof: this is no longer a quick fix: ${why.join('; ')}. Switch to the full build process now (${wordsFor(adapter).skill('build')}): write or extend the test for the behaviour you changed and record its failing run, have ${wordsFor(adapter).verifier} review the change before you commit, and add a PROGRESS.md entry. Then finish again.` },
    message: `proof: quick mode ended — ${why.join('; ')}. Back to the full process.`,
  });
  return true;
}

// ---- helpers ----------------------------------------------------------------------------------------------------

// Minimal glob: **, *, ?, {a,b}; a trailing "/" means everything below; a pattern without "/" also matches basenames.
function globMatch(glob, file) {
  return expandBraces(glob.trim()).some(g => {
    if (g.endsWith('/')) g += '**';
    let re = '';
    for (let i = 0; i < g.length; i++) {
      const ch = g[i];
      if (ch === '*') {
        if (g[i + 1] === '*') { i++; if (g[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*'; }
        else re += '[^/]*';
      } else if (ch === '?') re += '[^/]';
      else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
    const rx = new RegExp(`^${re}$`);
    return rx.test(file) || (!g.includes('/') && rx.test(file.split('/').pop()));
  });
}

function expandBraces(g) {
  const m = g.match(/\{([^{}]*)\}/);
  if (!m) return [g];
  return m[1].split(',').flatMap(alt => expandBraces(g.slice(0, m.index) + alt + g.slice(m.index + m[0].length)));
}

function summary(rs) {
  return rs.map(r => `${r.name}${r.cached ? ' (cached)' : r.kind === 'fast' ? ' (fast)' : ''}${r.capped ? ` (${r.capped} worker${r.capped > 1 ? 's' : ''}, to fit memory)` : ''}`).join(', ');
}
function names(rs) { return rs.map(r => r.name).join(', '); }
function short(cmd) { return cmd.length > 160 ? `${cmd.slice(0, 157)}…` : cmd; }
function shq(s) { return `'${s.replace(/'/g, `'\\''`)}'`; }
function tail(s, n) { return String(s || '').trim().split('\n').slice(-n).join('\n'); }
function indent(s) { return s.split('\n').map(l => `    ${l}`).join('\n'); }

// Is any dispatched unit still out (no report yet) in this repo's mailbox? The mailbox is a nicety; never fail on it.
function unitsOut(dir) {
  try { const root = mail.mailRoot(dir); return mail.tasks(root).some(t => mail.status(root, t).some(u => !u.done)); } catch { return false; }
}
