import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportProtocolReport } from './codex-protocol-report.mjs';

const fixture = () => {
  const out = realpathSync(mkdtempSync(join(tmpdir(), 'proof-protocol-report-'))), root = join(out, 'project');
  mkdirSync(join(root, '.git'), { recursive: true });
  const events = join(out, 'data', 'events', 'codex'); mkdirSync(events, { recursive: true });
  const session = 'codex-protocol', at = 1797206411000;
  const rows = readFileSync(new URL('fixtures/evidence/events/codex/scripted-codex-example.jsonl', import.meta.url), 'utf8').trim().split('\n').map(JSON.parse)
    .map(r => ({ ...r, session, cwd: root }));
  writeFileSync(join(events, `${session}.jsonl`), rows.map(JSON.stringify).join('\n') + '\n');
  const ledger = readFileSync(new URL('fixtures/evidence/ledger.jsonl', import.meta.url), 'utf8').trim().split('\n').map(JSON.parse)
    .map(r => ({ ...r, session, root, treeMeta: { ...r.treeMeta, scope: root } }));
  ledger.push(...['commitBlocked', 'commitAllowed'].map((outcome, i) => ({ ...ledger[i], t: ledger[i].t + 1, mode: 'commit', outcome, checks: [] })));
  const saveLedger = () => writeFileSync(join(out, 'ledger.jsonl'), ledger.map(JSON.stringify).join('\n') + '\n');
  saveLedger();
  const receipt = { version: 1, source: 'scripted Codex hook protocol', liveClient: false, status: 'passed', checks: [{ name: 'hook assertions', ok: true }] };
  const saveReceipt = () => writeFileSync(join(out, 'validation.json'), JSON.stringify(receipt));
  saveReceipt();
  return { out, root, at, ledger, receipt, saveLedger, saveReceipt, clean: () => rmSync(out, { recursive: true, force: true }) };
};

test('protocol export preserves the exact projected snapshot and fixture disclosure without raw records', () => {
  const f = fixture();
  try {
    const result = exportProtocolReport(f.out, { now: f.at });
    assert.deepEqual(JSON.parse(readFileSync(join(f.out, 'snapshot.json'))), result.snapshot);
    assert.equal(readFileSync(join(f.out, 'report.html'), 'utf8'), result.html);
    assert.match(result.html, /Scripted fixture/);
    assert.doesNotMatch(result.html, /npm test|src\/example\.js/);
    assert.ok(!result.html.includes(f.root));
    assert.ok(result.snapshot.links.some(l => l.relationship === 'changed-code'));
  } finally { f.clean(); }
});

test('unavailable, failed, or live-client receipts cannot publish protocol evidence', () => {
  const f = fixture();
  try {
    for (const patch of [{ status: 'unavailable' }, { status: 'failed' }, { status: 'passed', liveClient: true }]) {
      Object.assign(f.receipt, patch); f.saveReceipt();
      assert.throws(() => exportProtocolReport(f.out), /Only a passed scripted hook protocol/);
      assert.equal(existsSync(join(f.out, 'report.html')), false);
    }
  } finally { f.clean(); }
});

test('a claimed success with missing or incompatible evidence produces no report', () => {
  for (const variant of ['missing-failure', 'incompatible', 'missing-ledger']) {
    const f = fixture();
    try {
      if (variant === 'missing-failure') f.ledger[0].checks = [];
      if (variant === 'incompatible') delete f.ledger[0].treeMeta;
      f.saveLedger();
      if (variant === 'missing-ledger') rmSync(join(f.out, 'ledger.jsonl'));
      assert.throws(() => exportProtocolReport(f.out, { now: f.at }), /complete failure-to-pass/);
      assert.equal(existsSync(join(f.out, 'report.html')), false);
      assert.equal(existsSync(join(f.out, 'snapshot.json')), false);
    } finally { f.clean(); }
  }
});

test('protocol export never overwrites an existing report or snapshot', () => {
  for (const filename of ['report.html', 'snapshot.json']) {
    const f = fixture();
    try {
      writeFileSync(join(f.out, filename), 'existing');
      assert.throws(() => exportProtocolReport(f.out, { now: f.at }), /EEXIST/);
      assert.equal(readFileSync(join(f.out, filename), 'utf8'), 'existing');
      if (filename === 'snapshot.json') assert.equal(existsSync(join(f.out, 'report.html')), false);
    } finally { f.clean(); }
  }
});

test('a temporary-directory symlink preserves the physical project scope', () => {
  const f = fixture(), alias = `${f.out}-alias`;
  try {
    symlinkSync(f.out, alias, 'dir');
    const result = exportProtocolReport(alias, { now: f.at });
    assert.ok(result.snapshot.links.some(l => l.relationship === 'changed-code'));
    assert.equal(result.snapshot.completeness.partial, false);
  } finally { rmSync(alias, { force: true }); f.clean(); }
});
