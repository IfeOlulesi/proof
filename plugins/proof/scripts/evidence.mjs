// One read-only, shareable projection for the dashboard and offline reports.
// Raw hook records, prompts, commands, names and filesystem paths never cross this boundary.
import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { ledgerPath } from './ledger.mjs';

export const EVIDENCE_LIMITS = Object.freeze({ ledgerBytes: 4 * 2 ** 20, records: 1000, nodes: 300, logBytes: 8 * 2 ** 20 });
const hash = value => createHash('sha256').update(String(value)).digest('hex').slice(0, 20);
const finite = value => typeof value === 'number' && Number.isFinite(value);
const pathOf = value => typeof value === 'string' && value ? resolve(value) : null;
const AGENTS = new Set(['claude', 'codex', 'opencode', 'gemini', 'cursor', 'grok', 'antigravity']);
const CATEGORIES = new Set(['test', 'edit', 'read', 'build', 'git', 'shell', 'plan', 'fidelity', 'subagent', 'web', 'typecheck']);
const OUTCOMES = new Set(['pass', 'fail', 'block', 'gaveUp', 'askedUser', 'commitAllowed', 'commitBlocked', 'clean']);

// Evidence belongs to the working tree that ran the check. Unlike mailbox routing,
// a linked worktree must not resolve to the main checkout's common Git directory.
function projectRoot(cwd) {
  const start = pathOf(cwd);
  if (!start) return null;
  for (let dir = start;; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir; // directory in a checkout, file in a linked worktree
    if (dirname(dir) === dir) return start;
  }
}

// The tail is bounded before allocation. A clipped first line is omitted, not parsed as a complete record.
export function readEvidenceLedger(path = ledgerPath(), { maxBytes = EVIDENCE_LIMITS.ledgerBytes } = {}) {
  const out = { entries: [], truncated: false, malformed: 0, missing: false };
  let fd;
  try {
    const size = statSync(path).size;
    const bytes = Math.min(size, Math.max(1, Math.min(EVIDENCE_LIMITS.ledgerBytes, Math.floor(maxBytes) || EVIDENCE_LIMITS.ledgerBytes)));
    const start = size - bytes;
    fd = openSync(path, 'r');
    const buf = Buffer.alloc(bytes);
    const length = readSync(fd, buf, 0, bytes, start);
    let text = buf.subarray(0, length).toString('utf8');
    out.truncated = start > 0;
    if (start > 0) {
      const before = Buffer.alloc(1);
      readSync(fd, before, 0, 1, start - 1);
      if (before[0] !== 10) text = text.includes('\n') ? text.slice(text.indexOf('\n') + 1) : '';
    }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        if (!row || row.v !== 1 || !finite(row.t)) { out.malformed++; continue; }
        out.entries.push(row);
      } catch { out.malformed++; }
    }
  } catch { out.missing = true; }
  finally { if (fd !== undefined) closeSync(fd); }
  return out;
}

function fingerprint(row, root) {
  if (typeof row.tree === 'string' && /^edits:\d+$/.test(row.tree)) return { kind: 'edit-count', provenance: 'inferred' };
  const m = row.treeMeta;
  if (m?.kind !== 'content' || m.algorithm !== 'git-write-tree-v1' || pathOf(m.scope) !== root || typeof row.tree !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(row.tree)) return { kind: 'unknown', provenance: 'unavailable' };
  return { kind: 'content', algorithm: `git-write-tree-v1-${row.tree.length === 40 ? 'sha1' : 'sha256'}`, scope: hash(root), value: row.tree, provenance: 'recorded' };
}

function checkStatus(check) {
  if (check.notRun === true) return 'not-run';
  if (check.timedOut === true) return 'timed-out';
  if (check.killed === true) return 'interrupted';
  if (check.cached === true && check.ok === true) return 'cached';
  return check.ok === true ? 'passed' : check.ok === false ? 'failed' : 'unknown';
}

export function buildEvidence(session, { ledger = [], root: project = projectRoot(session?.cwd), now = Date.now(), maxNodes = EVIDENCE_LIMITS.nodes, input = {} } = {}) {
  const root = pathOf(project), agent = session?.harness || 'claude';
  const scope = hash(`${agent}\0${session?.id}\0${root}`);
  const capturedAt = finite(now) ? now : Date.now();
  const nodes = [], sources = [], links = [], reasons = new Set();
  const add = (node, facts, kind, record) => {
    const source = `source-${node.id}`;
    nodes.push({ ...node, source });
    sources.push({ id: source, kind, record, facts });
  };
  const out = { version: 1, capturedAt, origin: input.fixture === true ? 'scripted-fixture' : 'imported-records', session: { id: `session-${scope}`, project: `project-${hash(root)}`, agent: AGENTS.has(agent) ? agent : 'unknown' },
    nodes, links, sources, completeness: { partial: false, reasons: [], omitted: 0 }, telemetry: { status: 'unavailable', tokens: null, modelTime: null } };
  if (input.truncated) reasons.add('ledger-byte-limit');
  if (input.malformed) reasons.add('malformed-ledger-records');
  if (input.missing) reasons.add('ledger-unavailable');
  if (input.logTruncated) reasons.add('session-byte-limit');
  if (input.sessionMalformed) reasons.add('malformed-session-records');
  if (!root || !session?.id) reasons.add('identity-unavailable');
  const inWindow = t => finite(t) && t <= capturedAt && (!finite(session?.start) || t >= session.start);
  const rootCache = new Map();
  const sameRoot = cwd => {
    if (!root) return false;
    if (!rootCache.has(cwd)) rootCache.set(cwd, projectRoot(cwd));
    return rootCache.get(cwd) === root;
  };
  const seen = new Set(), aliases = new Map(), previous = new Map();
  const entries = Array.isArray(ledger) ? ledger : [];
  if (entries.length > EVIDENCE_LIMITS.records) reasons.add('ledger-record-limit');
  const ordered = entries.slice(-EVIDENCE_LIMITS.records).map((row, i) => ({ row, record: entries.length - Math.min(entries.length, EVIDENCE_LIMITS.records) + i + 1 }))
    .filter(({ row }) => row && row.v === 1 && session?.id && row.session === session.id && (row.agent || 'claude') === agent && sameRoot(row.root) && inWindow(row.t))
    .sort((a, b) => a.row.t - b.row.t || a.record - b.record);
  for (const { row, record } of ordered) {
    const key = hash(JSON.stringify(row));
    if (seen.has(key)) continue;
    seen.add(key);
    const state = fingerprint(row, root);
    const outcome = OUTCOMES.has(row.outcome) ? row.outcome : 'unknown';
    const mode = ['stop', 'commit', 'background', 'run', 'manual'].includes(row.mode) ? row.mode : 'unknown';
    const gate = { id: `gate-${scope}-${key}`, t: row.t, kind: 'gate', label: mode === 'commit' ? 'Commit gate' : 'Check gate', status: outcome,
      duration: finite(row.ms) && row.ms >= 0 ? { ms: row.ms, provenance: 'measured' } : null };
    add(gate, { mode, outcome, codeState: state }, 'ledger', record);
    if (outcome === 'clean' || outcome === 'gaveUp' || outcome === 'askedUser') previous.clear();
    for (const [i, check] of (Array.isArray(row.checks) ? row.checks : []).entries()) {
      if (!check || typeof check.name !== 'string') { reasons.add('malformed-check-records'); continue; }
      if (!aliases.has(check.name)) aliases.set(check.name, `Check ${aliases.size + 1}`);
      const status = checkStatus(check);
      const node = { id: `check-${scope}-${key}-${i}`, t: row.t, kind: 'check', label: aliases.get(check.name), status, codeState: state,
        duration: finite(check.ms) && check.ms >= 0 ? { ms: check.ms, provenance: 'measured' } : null };
      const prev = previous.get(check.name);
      if (status === 'passed' && prev) {
        const comparable = state.kind === 'content' && prev.state.kind === 'content' && state.algorithm === prev.state.algorithm && state.scope === prev.state.scope;
        const relationship = comparable ? state.value === prev.state.value ? 'possible-flake' : 'changed-code' : 'unknown';
        node.comparison = { previous: prev.id, relationship };
        if (comparable) links.push({ from: prev.id, to: node.id, relationship, provenance: 'recorded-code-state' });
      }
      if (status === 'failed' && check.machineMemory !== true && !['gaveUp', 'askedUser'].includes(outcome)) previous.set(check.name, { id: node.id, state });
      else previous.delete(check.name);
      add(node, { status, codeState: state, duration: node.duration }, 'ledger', record);
    }
  }
  for (const [i, tool] of (session?.tools || []).entries()) {
    if (!inWindow(tool.start)) continue;
    if (!sameRoot(tool.cwd)) { reasons.add('unscoped-tools'); continue; }
    const ended = finite(tool.end) && tool.end >= tool.start && tool.end <= capturedAt && sameRoot(tool.endCwd ?? tool.cwd);
    const duration = ended ? { ms: tool.end - tool.start, provenance: tool.endEvidence === 'tool-id' ? 'measured' : 'inferred' } : null;
    const node = { id: `tool-${scope}-${hash(tool.id ?? i)}`, t: tool.start, kind: 'tool', label: CATEGORIES.has(tool.cat) ? `${tool.cat} tool` : 'Tool',
      status: !ended ? 'incomplete' : tool.ok === true ? 'passed' : tool.ok === false ? 'failed' : 'completed-unknown', duration };
    add(node, { status: node.status, duration }, 'session-tool', i + 1);
  }
  for (const [i, commit] of (session?.commits || []).entries()) {
    if (!inWindow(commit.t) || !/^[a-f0-9]{7,64}$/.test(commit.sha || '')) continue;
    if (!sameRoot(commit.cwd)) { reasons.add('unscoped-commits'); continue; }
    const node = { id: `commit-${scope}-${commit.sha}`, t: commit.t, kind: 'commit', label: 'Commit record observed', status: 'recorded', sha: commit.sha };
    if (nodes.some(n => n.id === node.id)) continue;
    add(node, { sha: commit.sha, provenance: 'transcript-commit-record' }, 'session-commit', i + 1);
  }
  nodes.sort((a, b) => a.t - b.t || a.id.localeCompare(b.id));
  const cap = Math.max(1, Math.min(EVIDENCE_LIMITS.nodes, Math.floor(maxNodes) || EVIDENCE_LIMITS.nodes));
  if (nodes.length > cap) { out.completeness.omitted = nodes.length - cap; nodes.splice(0, nodes.length - cap); reasons.add('node-limit'); }
  const ids = new Set(nodes.map(n => n.id)), sourceIds = new Set(nodes.map(n => n.source));
  for (const node of nodes) if (node.comparison && !ids.has(node.comparison.previous)) node.comparison = { previous: null, relationship: 'unknown' };
  out.links = links.filter(l => ids.has(l.from) && ids.has(l.to));
  for (let i = 1; i < nodes.length; i++) if (nodes[i - 1].t < nodes[i].t) out.links.push({ from: nodes[i - 1].id, to: nodes[i].id, relationship: 'observed-order', provenance: 'timestamps' });
  out.sources = sources.filter(s => sourceIds.has(s.id));
  if (!nodes.length) reasons.add('no-recorded-evidence');
  out.completeness.reasons = [...reasons].sort();
  out.completeness.partial = reasons.size > 0;
  return out;
}
