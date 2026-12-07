#!/usr/bin/env node
// proof — SessionStart hook.
// Puts the operating rules and this project's proof status into Claude's context (on startup, resume, /clear and
// after compaction), and records where the session started: the commit, the time, and the check definitions, so the
// gate can tell what this session changed.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { adapterFor, hookInput } from './agents/index.mjs';
import { renderRules } from './agents/words.mjs';
import { dataDir, git, gitRoot, loadConfig, loadState, protectedSnapshot, pruneData, saveState } from './lib.mjs';
import { backfillDone, markerPath } from './backfill.mjs';
import { gb, machineConfig, readSystemFast } from './mem.mjs';
import { updateNotice } from './updates.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = process.env.CLAUDE_PLUGIN_ROOT || resolve(here, '..');
const { ev, reply } = hookInput('sessionStart');
const cwd = ev.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
const root = gitRoot(cwd);
const base = root || cwd;

if (ev.session && !loadState(ev.session, base)) {
  saveState(ev.session, base, {
    startHead: root ? git(['rev-parse', 'HEAD'], root) : null,
    startTime: Date.now(),
    protectedAtStart: protectedSnapshot(base),
    checksAtStart: loadConfig(base).config?.checks ?? null,
  });
  pruneData();
}

const lines = [];
const { config, error } = loadConfig(base);
if (error) {
  lines.push(`Completion gate: BROKEN — .claude/proof.json is not valid JSON (${error}). Fix it before anything else.`);
} else if (config) {
  const names = (Array.isArray(config.checks) ? config.checks : []).map(c => (typeof c === 'string' ? c : c?.name || c?.run)).filter(Boolean);
  lines.push(`Completion gate: ON — checks: ${names.join(', ') || '(none listed)'}. After each reply that changed files, the relevant ones run (fast variants where configured); before each git commit, they run in full.`);
  if (config.phase) lines.push(`Project phase (from .claude/proof.json): ${config.phase}.`);
} else {
  lines.push(root
    ? 'Completion gate: OFF here (no .claude/proof.json). Before any build work, run the proof:setup skill to set it up from this project\'s own checks (or set it up as the proof:build skill describes).'
    : 'Completion gate: OFF (not a git repository).');
}
lines.push(`To run every check by hand (the baseline at session start, or when asked): node "${join(pluginRoot, 'scripts', 'gate.mjs')}" --run. Otherwise let the gate run them; while fixing a failure, run only the failing test.`);

const found = [];
for (const f of ['SPEC.md', 'PROGRESS.md']) if (existsSync(join(base, f))) found.push(f);
const feat = readJSON(join(base, 'features.json'));
if (feat) {
  const list = Array.isArray(feat) ? feat : Array.isArray(feat.features) ? feat.features : [];
  found.push(`features.json (${list.filter(x => x && x.passes === true).length}/${list.length} passing)`);
}
if (existsSync(join(base, 'mockup'))) found.push('mockup/');
if (existsSync(join(base, 'fidelity', 'inventory'))) found.push('fidelity/ (screen inventories)');
if (found.length) lines.push(`Project state: ${found.join(', ')}. Read what's relevant before starting.`);

// Memory, and the live dashboard (started here if it isn't running).
const mcfg = machineConfig();
try {
  const m = readSystemFast();
  lines.push(`Memory now: ${m.pct.toFixed(0)}% (${gb(m.usedMB)} of ${gb(m.totalMB)}).${m.strain ? ` ${m.strain}` : ''} proof keeps the machine under ${m.ceilingPct}%: test runs use fewer workers when there isn't room for all of them, other heavy runs and new agents wait their turn, and the newest run is stopped if it gets there. To see what is using memory: node "${join(here, 'mem.mjs')}".`);
} catch {}
if (process.env.PROOF_MONITOR !== '0' && !(await monitorUp())) {
  try { spawn(process.execPath, [join(here, 'monitor.mjs'), '--daemon'], { detached: true, stdio: 'ignore', env: { ...process.env, PROOF_DATA_DIR: dataDir() } }).unref(); } catch {}
}
lines.push(`Live dashboard of every session: http://127.0.0.1:${mcfg.port}/ (the proof:watch skill opens it). For work you expect to take more than an hour, open it at the start and keep your task list current, one item per unit, so it shows progress.`);

// Once per machine: add the gate runs already in Claude's session logs to the ledger, in the background. The lock is
// taken before starting it, so two sessions starting together can't both run it; a lock left by a backfill that died
// (10 minutes old, no marker) is taken over. A rerun is safe: sessions already backfilled are skipped.
if (process.env.PROOF_BACKFILL !== '0' && !backfillDone()) {
  try {
    const lock = `${markerPath()}.lock`;
    mkdirSync(dirname(lock), { recursive: true });
    try { if (Date.now() - statSync(lock).mtimeMs > 600e3) unlinkSync(lock); } catch {}
    writeFileSync(lock, String(Date.now()), { flag: 'wx' });
    spawn(process.execPath, [join(here, 'backfill.mjs'), '--quiet'], { detached: true, stdio: 'ignore' }).unref();
  } catch {}
}

let notice = null;
if (mcfg.updateCheck) {
  notice = updateNotice(pluginRoot, adapterFor().name);
  if (notice) lines.push(notice);
}

// Supervisor mode (on unless "supervisor": false) adds its own rules after the usual ones; off, the rules are exactly rules.md.
const supervisor = config && config.supervisor !== false ? `\n\n${readFileSync(join(here, 'supervisor.md'), 'utf8').trim().split('{{mail}}').join(`node "${join(pluginRoot, 'scripts', 'mail.mjs')}"`)}` : '';
const rules = renderRules(readFileSync(join(here, 'rules.md'), 'utf8').trim() + supervisor, adapterFor());
reply({ context: `${rules}\n\n${lines.join('\n')}`, ...(notice ? { message: notice } : {}) });

function readJSON(p) { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } }

function monitorUp() {
  return new Promise(done => {
    const req = http.get({ host: '127.0.0.1', port: mcfg.port, path: '/health', timeout: 300, headers: { host: `127.0.0.1:${mcfg.port}` } }, res => {
      let b = ''; res.on('data', d => { b += d; }); res.on('end', () => { try { done(!!JSON.parse(b).proof); } catch { done(false); } });
    });
    req.on('timeout', () => { req.destroy(); done(false); });
    req.on('error', () => done(false));
  });
}
