#!/usr/bin/env node
// Explicit session -> existing parser -> shared projection -> static, offline HTML.
import { closeSync, lstatSync, openSync, readSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EVIDENCE_LIMITS, buildEvidence, readEvidenceLedger } from './evidence.mjs';
import { EventSession, Session } from './timeline.mjs';
import renderer from './evidence-report.cjs';

const AGENTS = new Set(['claude', 'codex', 'opencode', 'gemini', 'cursor', 'grok', 'antigravity']);
const USAGE = 'usage: node report.mjs --logs <file-or-directory> --session <exact-id> --project <root> --out <new.html> [--agent codex] [--ledger file] [--screenshot local.png] [--fixture]';
export function parseReportArgs(args) {
  if (!args.length) throw new Error(USAGE);
  const out = { agent: 'codex', screenshots: [] };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--fixture') { if (out.fixture) throw new Error('Duplicate --fixture'); out.fixture = true; continue; }
    const key = args[i].replace(/^--/, '');
    if (!['logs', 'session', 'project', 'out', 'agent', 'ledger', 'screenshot'].includes(key) || !args[i].startsWith('--')) throw new Error(`Unknown argument: ${args[i]}`);
    const value = args[++i];
    if (!value || value.startsWith('--')) throw new Error(`Missing value for --${key}`);
    if (key === 'screenshot') out.screenshots.push(value);
    else { if (Object.hasOwn(out, key) && key !== 'agent') throw new Error(`Duplicate --${key}`); if (key === 'agent' && out.agentSet) throw new Error('Duplicate --agent'); out[key] = value; if (key === 'agent') out.agentSet = true; }
  }
  for (const name of ['logs', 'session', 'project', 'out']) if (!out[name]) throw new Error(`--${name} is required. ${USAGE}`);
  delete out.agentSet;
  return out;
}

function loadSelected({ logs, session, project, agent }) {
  if (!/^[\w.-]{1,200}$/.test(session || '')) throw new Error('Invalid session ID; use the exact ID, never a path or prefix');
  if (!AGENTS.has(agent)) throw new Error('Unknown agent');
  let file = resolve(logs);
  if (lstatSync(file).isDirectory()) {
    const candidates = [join(file, 'events', agent, `${session}.jsonl`), join(file, agent, `${session}.jsonl`), join(file, `${session}.jsonl`)];
    const found = candidates.filter(p => { try { return lstatSync(p).isFile(); } catch { return false; } });
    if (found.length !== 1) throw new Error('Session selection is missing or ambiguous; select one exact log file');
    file = found[0];
  }
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Session log must be a regular file');
  const bytes = Math.min(stat.size, EVIDENCE_LIMITS.logBytes), start = stat.size - bytes;
  let fd, text;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(bytes), length = readSync(fd, buf, 0, bytes, start);
    text = buf.subarray(0, length).toString('utf8');
    if (start > 0) {
      const prev = Buffer.alloc(1); readSync(fd, prev, 0, 1, start - 1);
      if (prev[0] !== 10) text = text.includes('\n') ? text.slice(text.indexOf('\n') + 1) : '';
    }
  } finally { if (fd !== undefined) closeSync(fd); }
  const s = agent === 'claude' ? new Session(file, { id: session }) : new EventSession(file);
  s.id = session; s.harness = agent;
  let matched = 0, malformed = 0, cwd = null;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let r;
    try { r = JSON.parse(line); } catch { malformed++; continue; }
    if (!r || typeof r !== 'object') { malformed++; continue; }
    if (typeof r.cwd === 'string') cwd = resolve(r.cwd);
    if (cwd !== resolve(project)) continue;
    if (agent !== 'claude' && (r.v !== 1 || r.session !== session || r.agent !== agent || !Number.isFinite(r.t))) continue;
    if (agent === 'claude' && r.sessionId !== session) continue;
    try { s.feed(r); matched++; } catch { malformed++; }
  }
  if (!matched) throw new Error('No records match the selected session, agent and project scope');
  return { session: s, truncated: start > 0, malformed };
}

function screenshot(path) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Screenshot must be a regular file, not a symlink');
  if (stat.size > 2 * 2 ** 20) throw new Error('Screenshot size limit is 2 MiB');
  let fd, data;
  try {
    fd = openSync(path, 'r');
    const buf = Buffer.alloc(2 * 2 ** 20 + 1), length = readSync(fd, buf, 0, buf.length, 0);
    if (length > 2 * 2 ** 20) throw new Error('Screenshot size limit is 2 MiB');
    data = buf.subarray(0, length);
  } finally { if (fd !== undefined) closeSync(fd); }
  let mime, width = 0, height = 0;
  if (data.length >= 24 && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && data.toString('ascii', 12, 16) === 'IHDR') {
    mime = 'png'; width = data.readUInt32BE(16); height = data.readUInt32BE(20);
  } else if (data[0] === 255 && data[1] === 216) {
    mime = 'jpeg';
    for (let i = 2; i + 9 < data.length;) {
      if (data[i] !== 255) break;
      const marker = data[i + 1], length = data.readUInt16BE(i + 2);
      if (length < 2 || i + 2 + length > data.length) break;
      if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker)) { height = data.readUInt16BE(i + 5); width = data.readUInt16BE(i + 7); break; }
      i += length + 2;
    }
  }
  if (!mime || !width || !height) throw new Error('Screenshot must have a valid PNG or JPEG raster header');
  if (width * height > 20e6) throw new Error('Screenshot pixel limit is 20 million');
  return { data: `data:image/${mime};base64,${data.toString('base64')}` };
}

export function generateReport(options) {
  for (const key of ['logs', 'session', 'project', 'out']) if (!options[key]) throw new Error(`--${key} is required`);
  const selected = loadSelected({ ...options, agent: options.agent || 'codex' });
  const ledger = readEvidenceLedger(options.ledger);
  const input = { ...ledger, logTruncated: selected.truncated, sessionMalformed: selected.malformed, fixture: options.fixture === true };
  const snapshot = buildEvidence(selected.session, { root: options.project, ledger: ledger.entries, input, now: options.now ?? Date.now() });
  const images = options.screenshots || [];
  if (!Array.isArray(images) || images.length > 4) throw new Error('Screenshot count limit is 4');
  const html = renderer.renderEvidenceReport(snapshot, images.map(screenshot));
  if (Buffer.byteLength(html) > 12 * 2 ** 20) throw new Error('Report size limit is 12 MiB');
  writeFileSync(options.out, html, { flag: 'wx', mode: 0o600 });
  return { snapshot, html, output: options.out };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--help')) console.log(USAGE);
  else try {
    const result = generateReport(parseReportArgs(process.argv.slice(2)));
    console.log(`Wrote offline evidence report (${result.snapshot.nodes.length} nodes; ${result.snapshot.completeness.partial ? 'partial' : 'available'} evidence). Review selected screenshot pixels before sharing.`);
  } catch (error) { console.error(`proof report: ${error.message}`); process.exitCode = 2; }
}
