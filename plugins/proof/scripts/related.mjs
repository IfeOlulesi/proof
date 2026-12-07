#!/usr/bin/env node
// proof — runs only the tests related to the changed files, for runners without a related-tests mode of their own.
//   node related.mjs --tests '<glob>' [--exclude '<glob>'] --run '<cmd>' --full '<cmd>' [--names] -- <changed files…>
// A test file is related when it changed itself, is named after a changed file (test_foo.py, foo.test.ts, foo.sh for
// foo.mjs), or mentions a changed file's name (an import, a path). `--run` gets the related test files appended
// (`--names`: as bare names without folder or extension, for runners that take suite names). When nothing is found
// the `--full` command runs instead, so a change is never left unchecked.
// The gate passes the changed files as `{files}`; run from the repo root. Node stdlib only.
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, extname, join, relative, resolve } from 'node:path';

const args = process.argv.slice(2);
const opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const sep = args.indexOf('--');
const changed = (sep >= 0 ? args.slice(sep + 1) : []).map(f => relative(process.cwd(), resolve(f)));
const testsGlob = opt('--tests'), run = opt('--run'), full = opt('--full');
if (!testsGlob || !run || !full) { console.error('usage: related.mjs --tests <glob> --run <cmd> --full <cmd> [--names] -- <files…>'); process.exit(2); }

const exclude = opt('--exclude');
const tests = walk('.').filter(f => globRe(testsGlob).test(f) && !(exclude && globRe(exclude).test(f)));
const stem = f => basename(f, extname(f)).replace(/\.(test|spec)$/, '').replace(/^test_|_test$/, '');
const picked = new Set();
for (const t of tests) {
  if (changed.includes(t)) { picked.add(t); continue; }
  const ts = stem(t);
  if (changed.some(f => stem(f) === ts)) { picked.add(t); continue; }
  let text = '';
  try { text = readFileSync(t, 'utf8'); } catch {}
  if (changed.some(f => mentions(text, basename(f)) || imports(text, stem(f)))) picked.add(t);
}

const list = [...picked].sort().map(t => (args.includes('--names') ? basename(t, extname(t)) : t));
const cmd = list.length ? `${run} ${list.map(shq).join(' ')}` : full;
console.error(list.length ? `proof related: ${list.join(', ')}` : 'proof related: no related tests found, running the full command');
process.exit(spawnSync('sh', ['-c', cmd], { stdio: 'inherit' }).status ?? 1);

function mentions(text, name) {
  return new RegExp(`(^|[^\\w.-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\w-])`, 'm').test(text);
}
// An import of the module by its bare name: `from foo import`, `import foo`, `require('./foo')`, `from '../lib/foo'`.
function imports(text, name) {
  if (!/^[\w-]+$/.test(name)) return false;
  return new RegExp(`\\b(from|import)\\s+([\\w.]+\\.)?${name}\\b|['"\`](\\.{1,2}/|[\\w@-]+/)[\\w./@-]*\\b${name}(\\.\\w+)?['"\`]|['"\`]\\./${name}['"\`]`, 'm').test(text);
}
function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = dir === '.' ? e.name : join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.isFile()) out.push(p);
  }
  return out;
}
function globRe(g) {
  const alts = g.match(/\{([^}]*)\}/);
  if (alts) return new RegExp(alts[1].split(',').map(a => globRe(g.replace(alts[0], a)).source).join('|'));
  const re = g.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '\0').replace(/\*\*/g, '\x01').replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]').replace(/\0/g, '(.*/)?').replace(/\x01/g, '.*');
  return new RegExp(`^${re}$`);
}
function shq(s) { return `'${s.replace(/'/g, `'\\''`)}'`; }
