// Shared helpers for the proof hooks. Node built-ins only.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

// Files that define the checks. A session that loosens one (see checkTamper in gate.mjs) must ask the user.
export const PROTECTED = [
  '.claude/proof.json',
  '.claude/settings.json',
  'fidelity/extract-inventory.mjs',
  'fidelity/verify-screen.mjs',
  'fidelity/verify-screen.sh',
  '.claude/citations-allow.txt',
];
// Of those, the ones whose creation already loosens a check: every entry in the citations allowlist is a reference
// the citations check no longer looks up.
export const PROTECTED_ON_CREATE = ['.claude/settings.json', '.claude/citations-allow.txt'];

export const sha = s => createHash('sha256').update(s).digest('hex');

export function fileHash(p) {
  try { return sha(readFileSync(p)); } catch { return null; }
}

export function protectedSnapshot(base) {
  return Object.fromEntries(PROTECTED.map(p => [p, fileHash(join(base, p))]));
}

export function readStdin() {
  try { const s = readFileSync(0, 'utf8'); return s.trim() ? JSON.parse(s) : {}; } catch { return {}; }
}

export function git(args, cwd, env) {
  try { return execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return null; }
}

export const gitRoot = cwd => git(['rev-parse', '--show-toplevel'], cwd);

// A shell command with the text no shell runs blanked to spaces: quoted strings, heredoc bodies and comments (a PR body,
// a commit message, a file written with cat <<EOF), so a `git commit` or `git merge` written in them isn't taken for
// one. It fails closed: text stays when a shell could run it, i.e. when it holds $( or a backtick, sits on a line that
// hands text to a shell (bash -c '…', /bin/sh -c, eval, source, echo '…' | sh, bash <<EOF), or never closes. Every
// character keeps its index, so a position found in the result is the same position in the command.
const RUNS_SHELL = /(?:^|[\s;&|(`])(?:(?:\S*\/)?(?:ba|z|k|da)?sh|eval|xargs|source|\.)(?=\s|$)/;
const RUNS_CODE = /\$\(|`/;
export function shellCode(cmd) {
  if (typeof cmd !== 'string') return cmd;
  const blank = t => t.replace(/[^\n]/g, ' ');
  const lineEnd = k => { const e = cmd.indexOf('\n', k); return e < 0 ? cmd.length : e; };
  let out = '', i = 0, docs = [];
  while (i < cmd.length) {
    const c = cmd[i];
    if (c === '\\') { out += cmd.slice(i, i + 2); i += 2; continue; }
    // $((…)) is arithmetic: its << is a shift, not a heredoc.
    if (cmd.startsWith('$((', i)) { const e = cmd.indexOf('))', i), k = e < 0 ? cmd.length : e + 2; out += cmd.slice(i, k); i = k; continue; }
    // A # that starts a word comments out the rest of the line, quotes and all.
    if (c === '#' && (i === 0 || /[\s;&|(]/.test(cmd[i - 1]))) { const e = lineEnd(i); out += blank(cmd.slice(i, e)); i = e; continue; }
    if (c === "'" || c === '"') {
      const escapes = c === '"' || cmd[i - 1] === '$';   // "…" and $'…' take backslash escapes; '…' doesn't
      let j = i + 1;
      while (j < cmd.length && cmd[j] !== c) j += escapes && cmd[j] === '\\' ? 2 : 1;
      if (j >= cmd.length) { out += cmd.slice(i); break; }
      const body = cmd.slice(i + 1, j);
      const runs = (c === '"' && RUNS_CODE.test(body)) || RUNS_SHELL.test(out.slice(out.lastIndexOf('\n') + 1) + cmd.slice(j + 1, lineEnd(j + 1)));
      out += c + (runs ? body : blank(body)) + c;
      i = j + 1; continue;
    }
    const h = c === '<' && /^<<(-?)[ \t]*(['"]?)([\w.-]+)\2/.exec(cmd.slice(i));
    if (h) {
      docs.push({ tag: h[3], strip: !!h[1], quoted: !!h[2], shell: RUNS_SHELL.test(cmd.slice(cmd.lastIndexOf('\n', i) + 1, lineEnd(i))) });
      out += h[0]; i += h[0].length; continue;
    }
    out += c; i++;
    if (c !== '\n' || !docs.length) continue;
    // The heredocs opened on the line just ended: their bodies follow, each up to its own end tag. An unquoted tag
    // expands $(…) and backticks in the body; a body with no end tag stays as it is.
    for (const d of docs) {
      let body = '', closed = false;
      while (i < cmd.length && !closed) {
        const e = lineEnd(i), line = cmd.slice(i, e), next = cmd.slice(i, Math.min(e + 1, cmd.length));
        i = Math.min(e + 1, cmd.length);
        if ((d.strip ? line.replace(/^\t+/, '') : line) === d.tag) {
          const keep = d.shell || (!d.quoted && RUNS_CODE.test(body));
          out += (keep ? body : blank(body)) + next; closed = true;
        } else body += next;
      }
      if (!closed) out += body;
    }
    docs = [];
  }
  return out;
}

// Content fingerprint of the working tree: tracked and untracked files, minus ignored ones and .proof/.
// Built in a throwaway copy of the index, so the real index is never touched. Null when it can't be computed,
// in which case nothing is cached.
export function treeFingerprint(root) {
  let dir;
  try {
    dir = mkdtempSync(join(tmpdir(), 'proof-idx-'));
    const idx = join(dir, 'index');
    const real = git(['rev-parse', '--git-path', 'index'], root);
    const realAbs = real && (isAbsolute(real) ? real : join(root, real));
    if (realAbs && existsSync(realAbs)) {
      // Keep the index's own mtime on the copy: git compares file mtimes against it to catch "racily clean" files
      // (edited in the same second the index was written). A fresh mtime would hide those edits.
      const s = statSync(realAbs);
      copyFileSync(realAbs, idx);
      utimesSync(idx, s.atime, s.mtime);
    }
    const env = { ...process.env, GIT_INDEX_FILE: idx };
    execFileSync('git', ['add', '-A', '--', '.', ':(exclude).proof'], { cwd: root, env, stdio: 'ignore' });
    return git(['write-tree'], root, env) || null;
  } catch { return null; }
  finally { if (dir) try { rmSync(dir, { recursive: true, force: true }); } catch {} }
}

// Plugin data lives outside projects: per-session state and the cache of passing checks.
// Session state is keyed by session *and* repo, so a session that moves to another repo never reuses the
// first repo's starting point.
export const dataDir = () => process.env.PROOF_DATA_DIR || process.env.CLAUDE_PLUGIN_DATA || join(tmpdir(), 'proof-plugin');
const sessionPath = (id, base) =>
  join(dataDir(), 'sessions', `${String(id || 'none').replace(/[^\w.-]/g, '_')}-${sha(String(base || '')).slice(0, 12)}.json`);

export function loadState(id, base) {
  try { return JSON.parse(readFileSync(sessionPath(id, base), 'utf8')); } catch { return null; }
}

export function saveState(id, base, st) {
  try { mkdirSync(join(dataDir(), 'sessions'), { recursive: true }); writeFileSync(sessionPath(id, base), JSON.stringify(st)); } catch {}
}

export function cacheGet(key, ttlMs) {
  if (!key) return null;
  try {
    const j = JSON.parse(readFileSync(join(dataDir(), 'cache', `${key}.json`), 'utf8'));
    return Date.now() - j.at < ttlMs ? j : null;
  } catch { return null; }
}

export function cachePut(key, value) {
  if (!key) return;
  try {
    mkdirSync(join(dataDir(), 'cache'), { recursive: true });
    writeFileSync(join(dataDir(), 'cache', `${key}.json`), JSON.stringify({ ...value, at: Date.now() }));
  } catch {}
}

export function pruneData(days = 14) {
  const cutoff = Date.now() - days * 864e5;
  for (const sub of ['sessions', 'cache']) {
    try {
      for (const f of readdirSync(join(dataDir(), sub))) {
        const p = join(dataDir(), sub, f);
        if (statSync(p).mtimeMs < cutoff) unlinkSync(p);
      }
    } catch {}
  }
}

export function loadConfig(base) {
  const path = join(base, '.claude', 'proof.json');
  if (!existsSync(path)) return { path, config: null };
  try { return { path, config: JSON.parse(readFileSync(path, 'utf8')) }; }
  catch (e) { return { path, config: null, error: e.message }; }
}
