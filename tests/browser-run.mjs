#!/usr/bin/env node
// An isolated loopback server and a bounded browser suite. Never reuses a developer's server.
// Install the pinned Playwright version used in .github/workflows/test.yml first.
import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream, mkdirSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import http from 'node:http';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const artifacts = resolve(process.env.PROOF_BROWSER_ARTIFACTS || join(root, '.proof', 'browser-artifacts'));
mkdirSync(artifacts, { recursive: true });
const types = { '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.js': 'text/javascript', '.mjs': 'text/javascript', '.cjs': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const server = http.createServer(async (req, res) => {
  try {
    const path = resolve(root, `.${decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname)}`);
    const rel = relative(root, path);
    if (rel.startsWith('..') || isAbsolute(rel)) { res.writeHead(403).end(); return; }
    if (!(await stat(path)).isFile()) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': types[extname(path)] || 'application/octet-stream', 'cache-control': 'no-store' });
    const stream = createReadStream(path);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  } catch { res.writeHead(404).end(); }
});

let child, log;
try {
  await new Promise((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done); });
  const base = `http://127.0.0.1:${server.address().port}`;
  console.log(`Browser fixture server ready: ${base}`);
  log = createWriteStream(join(artifacts, 'browser.log'));
  child = spawn(process.execPath, [resolve(root, 'tests/dashboard-page.mjs'), base], { cwd: root,
    env: { ...process.env, PROOF_BROWSER_ARTIFACTS: artifacts }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', data => { process.stdout.write(data); log.write(data); });
  child.stderr.on('data', data => { process.stderr.write(data); log.write(data); });
  const terminate = signal => child.kill(signal);
  process.once('SIGINT', terminate);
  process.once('SIGTERM', terminate);
  const deadline = setTimeout(() => { console.error('Browser suite exceeded its 8-minute limit'); child.kill('SIGTERM'); }, 8 * 60e3);
  const hardDeadline = setTimeout(() => child.kill('SIGKILL'), 8 * 60e3 + 5000);
  try {
    process.exitCode = await new Promise((done, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => done(code ?? (signal ? 1 : 0)));
    });
  } finally {
    clearTimeout(deadline); clearTimeout(hardDeadline);
    process.removeListener('SIGINT', terminate); process.removeListener('SIGTERM', terminate);
  }
} catch (error) {
  console.error(`Browser suite could not start: ${error.message}`);
  writeFileSync(join(artifacts, 'runner-error.txt'), `${error.message}\n`);
  process.exitCode = 1;
} finally {
  if (child && child.exitCode == null) child.kill('SIGTERM');
  if (log) await new Promise(done => log.end(done));
  server.closeAllConnections();
  await new Promise(done => server.close(done));
}
