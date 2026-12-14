// The guard's detached watcher may still be saving its result after the command exits.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

export async function waitForJSON(file, { key = null, timeoutMs = 10000, intervalMs = 50 } = {}) {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    try {
      const value = JSON.parse(readFileSync(file, 'utf8'));
      if (value && typeof value === 'object' && (key === null || Object.hasOwn(value, key))) return value;
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new Error(`Timed out waiting for a complete JSON record${key === null ? '' : ' with the required key'}`);
    await delay(Math.min(intervalMs, remaining));
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length < 3 || process.argv.length > 4) throw new Error('usage: node tests/wait-for-json.mjs <file> [required-key]');
    await waitForJSON(process.argv[2], { key: process.argv[3] ?? null });
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
