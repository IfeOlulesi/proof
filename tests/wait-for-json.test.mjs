import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { waitForJSON } from './wait-for-json.mjs';

test('a detached result can arrive after the foreground command has completed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'proof-json-wait-')), file = join(dir, 'peak.json');
  const timer = setTimeout(() => writeFileSync(file, '{"run":{"mb":300}}'), 20);
  try { assert.deepEqual(await waitForJSON(file, { timeoutMs: 1000, intervalMs: 5 }), { run: { mb: 300 } }); }
  finally { clearTimeout(timer); rmSync(dir, { recursive: true, force: true }); }
});

test('an existing earlier run or an incomplete write cannot satisfy the required record', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'proof-json-wait-')), file = join(dir, 'peak.json');
  writeFileSync(file, '{"earlier":{"mb":300}}');
  const partial = setTimeout(() => writeFileSync(file, '{"workers":'), 10);
  const finished = setTimeout(() => writeFileSync(file, '{"workers":{"w":3,"mb":400}}'), 30);
  try { assert.deepEqual(await waitForJSON(file, { key: 'workers', timeoutMs: 1000, intervalMs: 5 }), { workers: { w: 3, mb: 400 } }); }
  finally { clearTimeout(partial); clearTimeout(finished); rmSync(dir, { recursive: true, force: true }); }
});

test('missing results and missing required keys fail at the bounded deadline', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'proof-json-wait-')), file = join(dir, 'peak.json');
  try {
    await assert.rejects(waitForJSON(file, { timeoutMs: 25, intervalMs: 5 }), /Timed out/);
    writeFileSync(file, '{"earlier":{}}');
    await assert.rejects(waitForJSON(file, { key: 'missing', timeoutMs: 25, intervalMs: 5 }), /required key/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('filesystem errors other than an absent in-flight result remain visible', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'proof-json-wait-'));
  try { await assert.rejects(waitForJSON(dir), { code: 'EISDIR' }); }
  finally { rmSync(dir, { recursive: true, force: true }); }
});
