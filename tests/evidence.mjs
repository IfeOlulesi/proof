import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildEvidence, readEvidenceLedger } from '../plugins/proof/scripts/evidence.mjs';
import { EventSession, Session } from '../plugins/proof/scripts/timeline.mjs';
import { board, renderPage } from '../plugins/proof/scripts/dashboard.mjs';

const root = '/private/secret-project';
const session = (extra = {}) => ({ id: 'session-secret', harness: 'codex', cwd: root, start: 1000, end: 4000, tools: [], commits: [], ...extra });
const row = (t, ok, tree = 'a'.repeat(40), extra = {}) => ({ v: 1, t, agent: 'codex', session: 'session-secret', root, mode: 'stop', outcome: ok ? 'pass' : 'block', tree,
  treeMeta: { kind: 'content', algorithm: 'git-write-tree-v1', scope: root }, ms: 21, checks: [{ name: 'private-token-sk-SECRET', ok }], ...extra });
const checks = snapshot => snapshot.nodes.filter(n => n.kind === 'check');

test('same-scope failure and pass on comparable changed content have source-backed comparison', () => {
  const out = buildEvidence(session(), { ledger: [row(1100, false), row(2100, true, 'b'.repeat(40))], now: 5000 });
  assert.equal(checks(out).length, 2);
  assert.equal(checks(out)[1].comparison.relationship, 'changed-code');
  assert.ok(out.links.some(l => l.relationship === 'changed-code'));
  for (const node of out.nodes) assert.ok(out.sources.some(source => source.id === node.source));
  assert.equal(out.telemetry.status, 'unavailable');
});

test('equal content is a possible flake, never proven causal recovery', () => {
  const out = buildEvidence(session(), { ledger: [row(1100, false), row(2100, true)] });
  assert.equal(checks(out)[1].comparison.relationship, 'possible-flake');
  assert.ok(!JSON.stringify(out).includes('caused'));
});

test('legacy, transcript, algorithm and scope differences cannot establish content comparisons', () => {
  const variants = [
    [row(1100, false, 'edits:3', { treeMeta: undefined }), row(2100, true, 'edits:3', { treeMeta: undefined })],
    [row(1100, false, 'edits:3', { treeMeta: undefined }), row(2100, true, 'edits:4', { treeMeta: undefined })],
    [row(1100, false, 'edits:3', { treeMeta: undefined }), row(2100, true)],
    [row(1100, false, 'a'.repeat(40), { treeMeta: undefined }), row(2100, true)],
    [row(1100, false, 'a'.repeat(40), { treeMeta: { kind: 'content', algorithm: 'other', scope: root } }), row(2100, true)],
    [row(1100, false, 'a'.repeat(40), { treeMeta: { kind: 'content', algorithm: 'git-write-tree-v1', scope: '/other' } }), row(2100, true)],
  ];
  for (const ledger of variants) {
    const out = buildEvidence(session(), { ledger });
    assert.equal(checks(out)[1].comparison.relationship, 'unknown');
    assert.ok(!out.links.some(l => l.relationship === 'changed-code' || l.relationship === 'possible-flake'));
  }
});

test('agent, project and session boundaries, timestamps and duplicate rows are respected', () => {
  const valid = row(1100, false);
  const ledger = [valid, valid, row(1200, true, undefined, { agent: 'claude' }), row(1300, true, undefined, { session: 'other' }), row(1400, true, undefined, { root: '/other' }), row(9000, true)];
  const out = buildEvidence(session(), { ledger, now: 5000 });
  assert.equal(checks(out).length, 1);
  assert.equal(out.capturedAt, 5000);
  assert.deepEqual(buildEvidence(session(), { ledger, now: 5000 }), out);
});

test('cached, skipped, interrupted, missing and unknown outcomes remain distinct', () => {
  const ledger = [row(1100, true, undefined, { checks: [{ name: 'test', ok: true, cached: true }] }),
    row(1200, false, undefined, { checks: [{ name: 'test', ok: false, notRun: true }] }),
    row(1300, false, undefined, { checks: [{ name: 'test', ok: false, timedOut: true }] }),
    row(1400, false, undefined, { checks: [{ name: 'test', ok: false, killed: true }] }),
    row(1500, false, undefined, { checks: [{ name: 'test' }] })];
  const out = buildEvidence(session(), { ledger });
  assert.deepEqual(checks(out).map(n => n.status), ['cached', 'not-run', 'timed-out', 'interrupted', 'unknown']);
  assert.ok(checks(out).every(n => !n.comparison));
});

test('gate permission never produces a commit, recorded commit is separately scoped', () => {
  const ledger = [row(1100, true, undefined, { mode: 'commit', outcome: 'commitAllowed' })];
  assert.equal(buildEvidence(session(), { ledger }).nodes.filter(n => n.kind === 'commit').length, 0);
  const out = buildEvidence(session({ commits: [{ t: 2500, sha: 'c'.repeat(40), cwd: root, msg: 'private prompt' }, { t: 2501, sha: 'd'.repeat(40), cwd: '/other' }] }), { ledger });
  assert.equal(out.nodes.filter(n => n.kind === 'commit').length, 1);
  assert.ok(!JSON.stringify(out).includes('private prompt'));
});

test('tool duration needs scoped end evidence; unmatched end remains unavailable', () => {
  const out = buildEvidence(session({ tools: [
    { id: 't1', cwd: root, start: 1100, end: 1200, ok: true, cat: 'test', endEvidence: 'tool-id', cmd: 'secret command' },
    { id: 't2', cwd: root, start: 1300, end: null, cat: 'edit' },
    { id: 't3', cwd: '/other', start: 1400, end: 1500, ok: true, cat: 'test' },
  ] }), { ledger: [] });
  const tools = out.nodes.filter(n => n.kind === 'tool');
  assert.equal(tools.length, 2);
  assert.equal(tools[0].duration.ms, 100);
  assert.equal(tools[0].duration.provenance, 'measured');
  assert.equal(tools[1].duration, null);
  assert.equal(tools[1].status, 'incomplete');
});

test('private raw fields and identifiers never enter the shareable snapshot', () => {
  const out = buildEvidence(session({ title: 'private prompt', model: 'model-secret' }), { ledger: [row(1100, false, undefined, { branch: 'branch-secret', out: 'credential-secret' })] });
  const json = JSON.stringify(out);
  for (const secret of [root, 'session-secret', 'private-token', 'private prompt', 'branch-secret', 'credential-secret', 'model-secret']) assert.ok(!json.includes(secret), secret);
});

test('node truncation is explicit and has no dangling source/graph links', () => {
  const out = buildEvidence(session(), { ledger: [row(1100, false), row(2100, true)], maxNodes: 2 });
  assert.equal(out.nodes.length, 2);
  assert.equal(out.completeness.partial, true);
  assert.ok(out.completeness.reasons.includes('node-limit'));
  assert.ok(out.links.every(l => out.nodes.some(n => n.id === l.from) && out.nodes.some(n => n.id === l.to)));
});

test('bounded ledger reader exposes missing, malformed, oversized, and truncated data', () => {
  const dir = mkdtempSync(join(tmpdir(), 'proof-evidence-'));
  try {
    assert.equal(readEvidenceLedger(join(dir, 'missing')).missing, true);
    const file = join(dir, 'ledger.jsonl');
    writeFileSync(file, JSON.stringify(row(1100, false)) + '\nnot-json\n' + JSON.stringify(row(2100, true)) + '\n');
    const all = readEvidenceLedger(file);
    assert.equal(all.entries.length, 2);
    assert.equal(all.malformed, 1);
    const tail = readEvidenceLedger(file, { maxBytes: Buffer.byteLength(JSON.stringify(row(2100, true))) + 2 });
    assert.equal(tail.truncated, true);
    assert.equal(tail.entries.length, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('real hook-session parsing retains tool scope and exact versus inferred end matching', () => {
  const s = new EventSession('/tmp/events/codex/session-secret.jsonl');
  const feed = (t, kind, tool, cwd = root) => s.feed({ v: 1, t, kind, cwd, tool });
  feed(1000, 'toolStart', { id: 't1', name: 'shell', raw: 'Bash', summary: 'npm test' });
  feed(1100, 'toolEnd', { id: 't1', name: 'shell', raw: 'Bash' });
  feed(1200, 'toolStart', { id: 't2', name: 'edit', raw: 'Edit' });
  feed(1300, 'toolEnd', { name: 'edit', raw: 'Edit' });
  feed(1400, 'toolStart', { id: 'other', name: 'shell', raw: 'Bash' }, '/other');
  feed(1500, 'toolEnd', { id: 'other', name: 'shell', raw: 'Bash' }, '/other');
  assert.equal(s.tools[0].cwd, root);
  assert.equal(s.tools[0].endEvidence, 'tool-id');
  assert.equal(s.tools[1].endEvidence, 'inferred');
  const out = buildEvidence(s, { root, now: 2000 });
  const tools = out.nodes.filter(n => n.kind === 'tool');
  assert.equal(tools.length, 2);
  assert.deepEqual(tools.map(n => n.duration.provenance), ['measured', 'inferred']);
});

test('dashboard and offline consumers receive exactly the shared snapshot facts', () => {
  const path = new URL('fixtures/evidence/events/codex/scripted-codex-example.jsonl', import.meta.url);
  const s = new EventSession(path.pathname);
  for (const line of readFileSync(path, 'utf8').trim().split('\n')) s.feed(JSON.parse(line));
  const ledger = readFileSync(new URL('fixtures/evidence/ledger.jsonl', import.meta.url), 'utf8').trim().split('\n').map(JSON.parse);
  const now = 1797206411000;
  const expected = buildEvidence(s, { root: '/fixture/project', ledger, now });
  const data = board([s], { now, live: false, evidenceLedger: { entries: ledger } });
  assert.deepEqual(data.sessions[0].evidence, expected);
  const html = renderPage(data);
  assert.ok(html.includes('proofEvidenceReport'));
  assert.ok(!/<script[^>]+src=/.test(html), 'a replay must embed its renderer');
});

test('equal timestamps never create a strict observed-order link', () => {
  const out = buildEvidence(session(), { ledger: [row(1100, false), row(2100, true)] });
  const byId = new Map(out.nodes.map(n => [n.id, n]));
  assert.ok(out.links.filter(l => l.relationship === 'observed-order').every(l => byId.get(l.from).t < byId.get(l.to).t));
});

test('a session with no project scope stays visible with unavailable evidence', () => {
  const s = new EventSession('/tmp/events/codex/no-project.jsonl');
  s.feed({ v: 1, t: 1000, kind: 'sessionStart' });
  const data = board([s], { now: 2000, evidenceLedger: { entries: [] } });
  assert.equal(data.sessions.length, 1);
  assert.ok(data.sessions[0].evidence.completeness.reasons.includes('identity-unavailable'));
});

test('a linked worktree and its subdirectories retain their own evidence scope', () => {
  const dir = mkdtempSync(join(tmpdir(), 'proof-worktree-'));
  try {
    const worktree = join(dir, 'worktree'), cwd = join(worktree, 'src');
    mkdirSync(cwd, { recursive: true });
    writeFileSync(join(worktree, '.git'), `gitdir: ${join(dir, 'main/.git/worktrees/example')}\n`);
    const s = new EventSession('/tmp/events/codex/session-secret.jsonl');
    s.feed({ v: 1, t: 1000, kind: 'toolStart', cwd, tool: { id: 't1', name: 'shell', raw: 'Bash' } });
    const entry = row(1100, true, undefined, { root: worktree, treeMeta: { kind: 'content', algorithm: 'git-write-tree-v1', scope: worktree } });
    const data = board([s], { now: 2000, evidenceLedger: { entries: [entry] } });
    assert.equal(checks(data.sessions[0].evidence).length, 1);
    assert.equal(data.sessions[0].evidence.nodes.filter(n => n.kind === 'tool').length, 1);
    assert.equal(checks(data.sessions[0].evidence)[0].codeState.kind, 'content');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('commit output from an explicit different-directory command is not attached to the starting project', () => {
  for (const [command, expected] of [['git commit -m update', 1], ['git -C /other commit -m update', 0], ['cd /other && git commit -m update', 0]]) {
    const s = new Session('/tmp/commit-scope.jsonl', { id: 'commit-scope' });
    s.feed({ type: 'assistant', timestamp: new Date(1000).toISOString(), cwd: root, message: { id: 'm1', content: [{ type: 'tool_use', id: 'c1', name: 'Bash', input: { command } }] } });
    s.feed({ type: 'user', timestamp: new Date(1100).toISOString(), cwd: root, message: { content: [{ type: 'tool_result', tool_use_id: 'c1', content: '[main abcdef1] update' }] } });
    assert.equal(s.commits.length, 1, 'preserve the original transcript record');
    const out = buildEvidence(s, { now: 2000 });
    assert.equal(out.nodes.filter(n => n.kind === 'commit').length, expected, command);
    if (!expected) assert.ok(out.completeness.reasons.includes('unscoped-commits'));
  }
});
