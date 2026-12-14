#!/usr/bin/env node
// Reproducible Codex hook-protocol session, not an authenticated Codex/model run.
// node tests/codex-session.mjs --out <new-directory>
// Leaves the fixture, ledger and sanitized validation receipt for report generation.
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { install, uninstall } from '../plugins/proof/scripts/install.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const scripts = resolve(here, '../plugins/proof/scripts');
const at = process.argv.indexOf('--out');
if (at < 0 || !process.argv[at + 1] || process.argv.length !== 4) {
  console.error('usage: node tests/codex-session.mjs --out <new-directory>');
  process.exit(2);
}
const requested = resolve(process.argv[at + 1]);
if (existsSync(requested)) { console.error('output directory already exists; choose a new directory'); process.exit(2); }
mkdirSync(requested, { recursive: true });
// Git returns physical paths; macOS temporary directories may be symlinked.
const out = realpathSync(requested);
const repo = join(out, 'project'), data = join(out, 'data');
mkdirSync(repo);
writeFileSync(join(out, 'memory.json'), JSON.stringify({ totalMB: 24576, usedMB: 9000 }));
const env = { ...process.env, PROOF_DATA_DIR: data, PROOF_LEDGER: join(out, 'ledger.jsonl'), PROOF_INSTALLS_DIR: join(out, 'installs'),
  PROOF_MONITOR: '0', PROOF_UPDATE_CHECK: '0', PROOF_BACKFILL: '0', PROOF_ENFORCE: '0', PROOF_FAKE_MEM: join(out, 'memory.json') };
const receipt = { version: 1, source: 'scripted Codex hook protocol', liveClient: false, status: 'running', checks: [] };
let sequence = 0;

// Regular files avoid relying on pipe capture for the harness's diagnostics. The
// preflight still exercises the unchanged pipe-based helpers used by real hooks.
function run(command, args, input = '') {
  const base = join(out, `command-${++sequence}`);
  writeFileSync(`${base}.stdin`, input);
  const fds = [openSync(`${base}.stdin`, 'r'), openSync(`${base}.stdout`, 'w'), openSync(`${base}.stderr`, 'w')];
  let result;
  try { result = spawnSync(command, args, { cwd: repo, env, stdio: fds, timeout: 15000, killSignal: 'SIGTERM' }); }
  finally { fds.forEach(closeSync); }
  return { code: result.status, error: result.error?.code ?? null, stdout: readFileSync(`${base}.stdout`, 'utf8'), stderr: readFileSync(`${base}.stderr`, 'utf8') };
}
function check(name, ok) {
  receipt.checks.push({ name, ok: !!ok });
  if (!ok) throw new Error(name);
}
function hook(script, event, args = []) {
  return run(process.execPath, [join(scripts, script), ...args, '--agent', 'codex', '--data', data], JSON.stringify({ session_id: 'codex-protocol', cwd: repo, ...event }));
}
let installed = false;
try {
  const probe = run(process.execPath, ['--input-type=module', '-e',
    'import {execFileSync} from "node:child_process"; try { execFileSync("git", ["--version"], {encoding:"utf8"}); execFileSync("ps", ["-p", String(process.pid), "-o", "pid="], {encoding:"utf8"}); console.log("capture available"); } catch(e) { console.error(e.code || "capture failed"); process.exit(3); }']);
  if (probe.code !== 0 || probe.error) {
    receipt.status = 'unavailable'; receipt.reason = 'synchronous subprocess capture unavailable';
    receipt.preflight = { code: probe.code, error: probe.error, detail: probe.stderr.trim().slice(0, 100) };
    process.exitCode = 2;
  } else {
    check('fixture git initialized', run('git', ['init', '-q']).code === 0);
    mkdirSync(join(repo, '.claude'));
    writeFileSync(join(repo, '.claude', 'proof.json'), JSON.stringify({ supervisor: false, checks: [{ name: 'fixture', run: 'node fixture-check.mjs', timeout: 4, cache: false }] }));
    writeFileSync(join(repo, 'fixture-check.mjs'), 'import {readFileSync} from "node:fs"; process.exit(readFileSync("source.txt", "utf8").includes("BUG") ? 1 : 0);\n');
    writeFileSync(join(repo, 'source.txt'), 'initial\n');
    check('fixture files staged', run('git', ['add', '.']).code === 0);
    check('fixture initial commit', run('git', ['-c', 'commit.gpgsign=false', 'commit', '-qm', 'test: initialize Codex protocol fixture']).code === 0);
    const previous = process.env.PROOF_INSTALLS_DIR;
    process.env.PROOF_INSTALLS_DIR = env.PROOF_INSTALLS_DIR;
    try { install('codex', { project: repo, data }); installed = true; }
    finally { if (previous === undefined) delete process.env.PROOF_INSTALLS_DIR; else process.env.PROOF_INSTALLS_DIR = previous; }
    check('project hooks installed', existsSync(join(repo, '.codex', 'hooks.json')));
    check('session start accepted', hook('session-start.mjs', { hook_event_name: 'SessionStart', source: 'startup' }).code === 0);
    hook('gate.mjs', { hook_event_name: 'UserPromptSubmit', prompt: 'Validate the fixture.' }, ['--prompt']);
    writeFileSync(join(repo, 'source.txt'), 'BUG\n');
    const failed = hook('gate.mjs', { hook_event_name: 'Stop', turn_id: 'fixture-turn', stop_hook_active: false });
    check('failing check blocks completion', /"decision":"block"/.test(failed.stdout));
    const denied = hook('gate.mjs', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git commit -am fixture' } }, ['--commit']);
    check('failing check blocks commit permission', denied.code === 2 && /commit blocked/.test(denied.stderr));
    writeFileSync(join(repo, 'source.txt'), 'fixed\n');
    const passed = hook('gate.mjs', { hook_event_name: 'Stop', turn_id: 'fixture-turn', stop_hook_active: true });
    check('fixed check permits completion', passed.code === 0 && !/"decision":"block"/.test(passed.stdout) && /proof ✓/.test(passed.stdout));
    const allowed = hook('gate.mjs', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git commit -am fixture' } }, ['--commit']);
    check('fixed check permits commit command', allowed.code === 0);
    receipt.status = 'passed';
    receipt.events = 'data/events/codex/codex-protocol.jsonl'; receipt.ledger = 'ledger.jsonl';
  }
} catch (error) {
  receipt.status = 'failed'; receipt.reason = String(error.message).slice(0, 160); process.exitCode = 1;
} finally {
  if (installed) {
    const previous = process.env.PROOF_INSTALLS_DIR;
    process.env.PROOF_INSTALLS_DIR = env.PROOF_INSTALLS_DIR;
    try {
      uninstall('codex', { project: repo, data });
      const removed = !existsSync(join(repo, '.codex')) && !existsSync(join(repo, '.agents'));
      receipt.checks.push({ name: 'installed project hooks and skills removed', ok: removed });
      if (!removed) { receipt.status = 'failed'; process.exitCode = 1; }
    } catch { receipt.status = 'failed'; receipt.reason = 'fixture uninstall failed'; process.exitCode = 1; }
    finally { if (previous === undefined) delete process.env.PROOF_INSTALLS_DIR; else process.env.PROOF_INSTALLS_DIR = previous; }
  }
  writeFileSync(join(out, 'validation.json'), `${JSON.stringify(receipt, null, 2)}\n`);
  console.log(JSON.stringify(receipt));
}
