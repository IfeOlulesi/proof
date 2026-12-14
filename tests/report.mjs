import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateReport, parseReportArgs } from '../plugins/proof/scripts/report.mjs';
import renderer from '../plugins/proof/scripts/evidence-report.cjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZfsAAAAASUVORK5CYII=', 'base64');
const fixture = () => {
  const dir = mkdtempSync(join(tmpdir(), 'proof-report-'));
  const events = join(dir, 'events', 'codex'); mkdirSync(events, { recursive: true });
  const root = '/private/project-secret', id = 'session-private';
  const common = { v: 1, agent: 'codex', session: id, cwd: root };
  const rows = [
    { ...common, t: 1000, kind: 'sessionStart' },
    { ...common, t: 1010, kind: 'userPrompt', prompt: 'do not export this secret prompt' },
    { ...common, t: 1100, kind: 'toolStart', tool: { id: 't1', name: 'shell', raw: 'Bash', summary: 'npm test --token=secret' } },
    { ...common, t: 1200, kind: 'toolEnd', tool: { id: 't1', name: 'shell', raw: 'Bash' }, ok: false },
    { ...common, t: 1300, kind: 'turnEnd' },
    { ...common, t: 1400, kind: 'gate', outcome: 'block', mode: 'stop', checks: [{ name: 'private test name', ok: false }], ms: 20 },
  ];
  writeFileSync(join(events, `${id}.jsonl`), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  const ledger = join(dir, 'ledger.jsonl');
  const gate = (t, ok, tree) => ({ v: 1, t, agent: 'codex', session: id, root, mode: 'stop', outcome: ok ? 'pass' : 'block', tree,
    treeMeta: { kind: 'content', algorithm: 'git-write-tree-v1', scope: root }, checks: [{ name: 'private test name', ok, ms: 10 }] });
  writeFileSync(ledger, [gate(1400, false, 'a'.repeat(40)), gate(1500, true, 'b'.repeat(40))].map(r => JSON.stringify(r)).join('\n') + '\n');
  return { dir, options: { logs: dir, session: id, project: root, agent: 'codex', ledger, out: join(dir, 'report.html'), now: 2000 } };
};

test('explicit session exports one offline report with projected source facts, never raw logs', () => {
  const { dir, options } = fixture();
  try {
    const { snapshot } = generateReport(options);
    const html = readFileSync(options.out, 'utf8');
    assert.match(html, /Evidence report/);
    assert.match(html, /changed-code/);
    assert.match(html, /script-src 'none'/);
    assert.match(html, /connect-src 'none'/);
    assert.ok(!/<script\b|https?:\/\//i.test(html));
    for (const secret of ['project-secret', 'session-private', 'secret prompt', '--token', 'private test name']) assert.ok(!html.includes(secret), secret);
    for (const source of snapshot.sources) assert.ok(html.includes(source.id));
    assert.match(html, /Imported source records/);
    assert.match(html, /Commit records: unavailable/);
    assert.throws(() => generateReport(options), /exist/i);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('report CLI requires explicit selection, project scope, input and output', () => {
  assert.throws(() => parseReportArgs([]), /usage/i);
  assert.throws(() => parseReportArgs(['--logs', 'x', '--out', 'y']), /session/i);
  assert.throws(() => parseReportArgs(['--unknown', 'x']), /unknown/i);
  const args = ['--logs', 'x', '--session', 's1', '--project', '/app', '--out', 'y', '--screenshot', 'a.png', '--screenshot', 'b.png'];
  assert.deepEqual(parseReportArgs(args).screenshots, ['a.png', 'b.png']);
  assert.throws(() => parseReportArgs([...args, '--session', 's2']), /duplicate/i);
});

test('missing, mismatched and traversal-like session selection fail without output', () => {
  const { dir, options } = fixture();
  try {
    assert.throws(() => generateReport({ ...options, session: '../session-private' }), /session/i);
    assert.throws(() => generateReport({ ...options, session: 'missing' }), /session|ENOENT/i);
    assert.throws(() => generateReport({ ...options, project: '/other' }), /scope|records/i);
    const file = join(dir, 'events/codex/session-private.jsonl');
    assert.throws(() => generateReport({ ...options, logs: file, session: 'wrong' }), /scope|records|session/i);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('only explicitly selected, bounded raster screenshots are embedded', () => {
  const { dir, options } = fixture();
  try {
    const image = join(dir, 'private-screen.png'); writeFileSync(image, png);
    const { html } = generateReport({ ...options, screenshots: [image] });
    assert.match(html, /data:image\/png;base64,/);
    assert.ok(!html.includes('private-screen'));
    const svg = join(dir, 'screen.svg'); writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>');
    assert.throws(() => generateReport({ ...options, out: join(dir, 'bad.html'), screenshots: [svg] }), /PNG|JPEG|raster|format/i);
    const huge = join(dir, 'huge.png'); writeFileSync(huge, Buffer.alloc(2 * 2 ** 20 + 1));
    assert.throws(() => generateReport({ ...options, out: join(dir, 'huge.html'), screenshots: [huge] }), /size|limit|large/i);
    const link = join(dir, 'link.png'); symlinkSync(image, link);
    assert.throws(() => generateReport({ ...options, out: join(dir, 'link.html'), screenshots: [link] }), /symlink|regular/i);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('renderer escapes imported display text, limits fields and refuses external attachments', () => {
  const snap = { version: 1, capturedAt: 1, session: { id: 'session-1', agent: 'codex', project: 'project-1', prompt: 'private raw prompt' },
    nodes: [{ id: 'node-1', source: 'source-1', t: 1, kind: 'check', label: '<script>alert(1)</script>', status: 'failed', out: 'secret command output' }],
    links: [], sources: [{ id: 'source-1', kind: 'ledger', record: 1, facts: { status: 'failed', secret: 'private credential' } }],
    completeness: { partial: true, reasons: ['ledger-unavailable'] }, telemetry: { status: 'unavailable' } };
  const html = renderer.renderEvidenceReport(snap);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  for (const secret of ['private raw prompt', 'secret command output', 'private credential']) assert.ok(!html.includes(secret));
  assert.match(html, /Partial evidence/);
  assert.throws(() => renderer.renderEvidenceReport(snap, [{ data: 'https://example.test/image.png' }]), /attachment/i);
});

test('scripted fixture reports explicitly disclose that no client or model run occurred', () => {
  const { dir, options } = fixture();
  try {
    const args = parseReportArgs(['--logs', options.logs, '--session', options.session, '--project', options.project, '--out', options.out, '--fixture']);
    assert.equal(args.fixture, true);
    assert.match(generateReport({ ...options, fixture: true }).html, /Scripted fixture/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('four valid screenshots at the individual size limit fit the report budget', () => {
  const { dir, options } = fixture();
  try {
    const bytes = Buffer.alloc(2 * 2 ** 20); png.copy(bytes);
    const screenshots = Array.from({ length: 4 }, (_, i) => { const path = join(dir, `screen-${i}.png`); writeFileSync(path, bytes); return path; });
    const { html } = generateReport({ ...options, screenshots });
    assert.equal((html.match(/data:image\/png;base64,/g) || []).length, 4);
    assert.ok(Buffer.byteLength(html) < 12 * 2 ** 20);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
