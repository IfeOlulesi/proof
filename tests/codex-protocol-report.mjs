#!/usr/bin/env node
// Publish only projected facts from a successful scripted execution of the real hooks.
import { readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateReport } from '../plugins/proof/scripts/report.mjs';

export function exportProtocolReport(directory, { now = Date.now() } = {}) {
  const out = realpathSync(directory), validation = join(out, 'validation.json');
  if (statSync(validation).size > 64 * 1024) throw new Error('Protocol receipt exceeds its size limit');
  const receipt = JSON.parse(readFileSync(validation, 'utf8'));
  if (receipt.version !== 1 || receipt.source !== 'scripted Codex hook protocol' || receipt.liveClient !== false || receipt.status !== 'passed'
      || !Array.isArray(receipt.checks) || !receipt.checks.length || !receipt.checks.every(c => c.ok === true)) {
    throw new Error('Only a passed scripted hook protocol can produce a verification report');
  }
  let created = false;
  const report = join(out, 'report.html');
  try {
    const result = generateReport({ logs: join(out, 'data'), session: 'codex-protocol', agent: 'codex', project: join(out, 'project'),
      ledger: join(out, 'ledger.jsonl'), out: report, fixture: true, now });
    created = true;
    const { snapshot } = result;
    const check = status => snapshot.nodes.some(n => n.kind === 'check' && n.status === status);
    const gate = status => snapshot.nodes.some(n => n.kind === 'gate' && n.status === status);
    if (!check('failed') || !check('passed') || !gate('commitBlocked') || !gate('commitAllowed')
        || !snapshot.links.some(l => l.relationship === 'changed-code') || snapshot.completeness.partial) {
      throw new Error('Protocol records do not establish a complete failure-to-pass sequence on changed code');
    }
    writeFileSync(join(out, 'snapshot.json'), `${JSON.stringify(snapshot, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    return result;
  } catch (error) {
    if (created) unlinkSync(report);
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw new Error('usage: node tests/codex-protocol-report.mjs <protocol-output-directory>');
    const result = exportProtocolReport(process.argv[2]);
    console.log(`Verified scripted hook report: ${result.snapshot.nodes.length} projected records. No authenticated model run is claimed.`);
  } catch (error) { console.error(`Protocol report: ${error.message}`); process.exitCode = 1; }
}
