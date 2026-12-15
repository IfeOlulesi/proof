#!/usr/bin/env node
// proof:cite check — is every reference real, and is it the work the text says it is?
// Usage: node check-citations.mjs [file ...]     Exit 0 pass, 1 fail.
// With no files: every tracked or new .bib .tex .md .markdown .qmd .rmd .rst .txt .typ file in the repo.
//
// Each identifier is looked up where it's registered, never trusted on sight:
//   DOI    Crossref, then DataCite, then the DOI handle server (which knows every DOI, but not its title)
//   arXiv  the arXiv API
//   ISBN   its check digit, then Open Library, then Google Books
//   link   fetched; it must answer with a status below 400
// In a BibTeX entry, a references section or a thebibliography list, the record must also be the work the reference
// describes: its title must match, and in BibTeX its year (within one) and an author too. A real DOI pasted under the
// wrong paper fails. Every BibTeX entry, \bibitem and reference-list item needs something to check.
// Some sites refuse automated requests. A link the user has opened and vouches for goes in .claude/citations-allow.txt
// (one URL, DOI, arXiv ID, ISBN or BibTeX key per line, # for comments); proof asks the user before that file changes.
// Network: only the identifiers and links are sent, to the services above and to the cited sites. Lookups that
// succeeded are cached in proof's data folder (30 days for identifiers, a day for links); failures never are.
// PROOF_CITE_DEBUG=1 prints each lookup, its status and how long it took.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { dataDir, git, gitRoot } from '../../../scripts/lib.mjs';

const VERSION = '1';
const UA = `proof-citation-check/${VERSION} (+https://github.com/IfeOlulesi/proof${process.env.PROOF_CITE_MAILTO ? `; mailto:${process.env.PROOF_CITE_MAILTO}` : ''})`;
const EXT = /\.(bib|tex|md|markdown|qmd|rmd|rst|txt|typ)$/i;
const ALLOW_FILE = '.claude/citations-allow.txt';
const cwd = process.cwd();
const root = gitRoot(cwd) || cwd;

// ---------------------------------------------------------------------------------------------------------------------
// Files

let files = process.argv.slice(2).filter(a => !a.startsWith('--'));
const fails = [], notes = [];
if (files.length) {
  for (const f of files) if (!existsSync(f)) fails.push(`${f}: not found`);
  files = files.filter(f => existsSync(f) && EXT.test(f));
} else {
  const list = git(['ls-files', '-co', '--exclude-standard'], root);
  files = (list ? list.split('\n') : []).filter(f => EXT.test(f) && !/(^|\/)(node_modules|\.git)\//.test(f)).map(f => join(root, f));
  files = files.filter(f => existsSync(f));
}
const show = f => relative(cwd, resolve(f)) || f;

// ---------------------------------------------------------------------------------------------------------------------
// Allowlist: what the user has checked by hand.

const allowed = new Set();
try {
  for (const l of readFileSync(join(root, ALLOW_FILE), 'utf8').split('\n')) {
    const s = l.replace(/#.*$/, '').trim();
    if (s) allowed.add(s.toLowerCase().replace(/\/$/, ''));
  }
} catch {}
const isAllowed = (...keys) => keys.some(k => k && allowed.has(String(k).toLowerCase().replace(/\/$/, '')));
const allowedUsed = new Set();   // what the allowlist actually let through, once each

// ---------------------------------------------------------------------------------------------------------------------
// Finding identifiers

const RX = {
  doi: /\b(10\.\d{4,9}\/[^\s"'<>{}\\|^`]+)/gi,
  arxiv: /(?:\barXiv:\s*|arxiv\.org\/(?:abs|pdf)\/)((?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?)/gi,
  isbn: /\bISBN(?:-1[03])?:?\s*((?:97[89][-\s]?)?(?:\d[-\s]?){9}[\dXx])(?![\dXx])/g,
  url: /\bhttps?:\/\/[^\s<>"'{}|\\^`\]]+/gi,
};
const PLACEHOLDER = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|(.+\.)?example\.(com|org|net)|.+\.(test|local|invalid|example|localhost))$/i;

// Trailing punctuation belongs to the sentence, and a closing bracket only to the identifier when it opened one.
function trimEnd(s) {
  for (;;) {
    const t = s.replace(/[.,;:!?'"*_]+$/, '');
    const last = t.slice(-1), open = { ')': '(', ']': '[', '}': '{', '>': '<' }[last];
    if (open && t.split(open).length <= t.split(last).length - 1) { s = t.slice(0, -1); continue; }
    if (t === s) return s;
    s = t;
  }
}
const normDoi = d => { try { d = decodeURIComponent(d); } catch {} return trimEnd(d).toLowerCase(); };
const normIsbn = s => s.replace(/[-\s]/g, '').toUpperCase();

// All identifiers in a piece of text, with their offsets. DOI and arXiv links count as their identifier, not as links.
function findIds(text) {
  const out = [];
  for (const m of text.matchAll(RX.arxiv)) out.push({ kind: 'arxiv', id: m[1].replace(/v\d+$/, ''), raw: m[0], at: m.index, end: m.index + m[0].length });
  for (const m of text.matchAll(RX.doi)) {
    const raw = trimEnd(m[1]);
    out.push({ kind: 'doi', id: normDoi(raw), raw, at: m.index, end: m.index + raw.length });
  }
  for (const m of text.matchAll(RX.isbn)) out.push({ kind: 'isbn', id: normIsbn(m[1]), raw: m[0], at: m.index, end: m.index + m[0].length });
  for (const m of text.matchAll(RX.url)) {
    const raw = trimEnd(m[0]);
    let host;
    try { host = new URL(raw).hostname; } catch { continue; }
    if (/(^|\.)doi\.org$/i.test(host) && /\/10\./.test(raw)) continue;          // found as a DOI
    if (/(^|\.)arxiv\.org$/i.test(host) && /\/(abs|pdf)\//.test(raw)) continue;   // found as an arXiv ID
    if (PLACEHOLDER.test(host)) continue;
    if (/\b10\.\d{4,9}\//.test(raw)) continue;                                  // a publisher link with a DOI in it: the DOI is checked
    out.push({ kind: 'url', id: raw, raw, at: m.index, end: m.index + raw.length });
  }
  return out.sort((a, b) => a.at - b.at);
}

// ---------------------------------------------------------------------------------------------------------------------
// Comparing a reference with the record

const STOP = new Set(('a an and are as at be by for from has have in into is it its of on or that the their this to was ' +
  'were with without via using use based towards toward new study analysis approach between over under than vs versus ' +
  'der die das und von zur des les la le et en de du').split(' '));
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
function words(s) {
  return String(s || '')
    .replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;|&#\d+;/gi, ' ')
    .replace(/\\[a-zA-Z]+\*?/g, ' ').replace(/[{}$]/g, '')
    .normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    // Chinese and Japanese aren't written with spaces: each character counts as a word.
    .flatMap(w => (CJK.test(w) ? [...w] : [w]))
    .filter(w => (w.length >= 3 || CJK.test(w)) && !STOP.has(w));
}
// Share of the record's title words that the reference text contains.
function recall(title, text) {
  const t = [...new Set(words(title))], have = new Set(words(text));
  return t.length < 2 ? null : t.filter(w => have.has(w)).length / t.length;
}
// Overlap of two titles (both directions count).
function dice(a, b) {
  const x = new Set(words(a)), y = new Set(words(b));
  if (x.size < 2 || y.size < 2) return null;
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  return (2 * n) / (x.size + y.size);
}
// A record's title without its subtitle or edition notes ("Elementary Statistics: A Step by Step Approach/With
// Student Solutions Manual"): references often cite only the main title, so it counts as a match too.
const mainTitle = t => String(t || '').split(/\s*[:?\/]\s*|\s+[-\u2013\u2014]\s+|\.\s+/)[0];
// The best match over every title the record gives (original language, translated, short) and their main titles.
const best = (f, res, other) => {
  // Markup in a title ("An<i>In Vitro</i>Synergistic") reads as a word break or as nothing, depending on who copied it.
  const all = [...new Set([res.title, ...(res.titles || [])].filter(Boolean).flatMap(t => [t, t.replace(/<[^>]+>/g, '')]))];
  const scores = all.flatMap(t => [f(t, other), words(mainTitle(t)).length >= 2 ? f(mainTitle(t), other) : null]).filter(x => x !== null);
  return scores.length ? Math.max(...scores) : null;
};
const cut = (s, n = 90) => { s = String(s).replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };

// ---------------------------------------------------------------------------------------------------------------------
// HTTP, with fixtures for the test suite (PROOF_CITE_FIXTURES: a JSON map of URL to {status, body}).

const FIX = process.env.PROOF_CITE_FIXTURES ? JSON.parse(readFileSync(process.env.PROOF_CITE_FIXTURES, 'utf8')) : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function get(url, { accept = '*/*', body = true } = {}) {
  if (FIX) {
    const f = FIX[url] ?? Object.entries(FIX).find(([k]) => k.endsWith('*') && url.startsWith(k.slice(0, -1)))?.[1];
    if (!f) return { error: 'no such host (offline fixture)' };
    if (f.error) return { error: f.error };
    return { status: f.status ?? 200, text: typeof f.body === 'string' ? f.body : JSON.stringify(f.body ?? '') };
  }
  let last;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const t0 = Date.now();
      const r = await fetch(url, { headers: { 'user-agent': UA, accept }, redirect: 'follow', signal: AbortSignal.timeout(20000) });
      if (process.env.PROOF_CITE_DEBUG) console.error(`[cite] ${r.status} ${Date.now() - t0} ms ${url}`);
      if ((r.status === 429 || r.status >= 500) && attempt === 0) {
        r.body?.cancel().catch(() => {});
        await sleep(Math.min(5000, 1000 * (Number(r.headers.get('retry-after')) || 1.5)));
        continue;
      }
      const text = body ? await r.text() : (r.body?.cancel().catch(() => {}), '');
      return { status: r.status, text };
    } catch (e) {
      last = e.cause?.code || e.name === 'TimeoutError' && 'timed out after 20 s' || e.message;
      if (attempt === 0) await sleep(1000);
    }
  }
  return { error: String(last) };
}
const json = s => { try { return JSON.parse(s); } catch { return null; } };

// ---------------------------------------------------------------------------------------------------------------------
// Resolvers. Each returns { ok: true, title, authors, years, where } or { ok: false, why }.

const yearsOf = (...dates) => [...new Set(dates.map(d => d?.['date-parts']?.[0]?.[0]).filter(Boolean).map(Number))];

async function resolveDoi(doi) {
  const enc = encodeURIComponent(doi).replace(/%2F/gi, '/');
  const cr = await get(`https://api.crossref.org/works/${enc}`, { accept: 'application/json' });
  if (cr.status === 200) {
    const m = json(cr.text)?.message || {};
    return { ok: true, where: 'Crossref', title: m.title?.[0] || null, titles: [...(m.title || []), ...(m['original-title'] || []), ...(m['short-title'] || [])],
      authors: (m.author || []).map(a => a.family || a.name).filter(Boolean),
      years: yearsOf(m.issued, m['published-print'], m['published-online'], m.published) };
  }
  const dc = await get(`https://api.datacite.org/dois/${enc}`, { accept: 'application/vnd.api+json' });
  if (dc.status === 200) {
    const a = json(dc.text)?.data?.attributes || {};
    return { ok: true, where: 'DataCite', title: a.titles?.[0]?.title || null, titles: (a.titles || []).map(t => t.title),
      authors: (a.creators || []).map(c => c.familyName || c.name).filter(Boolean),
      years: a.publicationYear ? [Number(a.publicationYear)] : [] };
  }
  const h = await get(`https://doi.org/api/handles/${enc}`, { accept: 'application/json' });
  const hj = json(h.text || ''), code = hj?.responseCode;
  if (code === 1) {
    // Registered, with no metadata we can read: the page it points to must still be there.
    const target = hj.values?.find(v => v.type === 'URL')?.data?.value;
    const t = target ? await resolveUrl(target) : { ok: true };
    if (!t.ok && /^(dead link|unreachable)/.test(t.why)) return { ok: false, why: `registered, but it points to ${target}: ${t.why}` };
    return { ok: true, where: 'doi.org', title: null, authors: [], years: [] };
  }
  if (code === 100 || h.status === 404) return { ok: false, why: 'this DOI is not registered (doi.org has no record of it)' };
  return { ok: false, why: `couldn't confirm it: doi.org ${h.error || `answered HTTP ${h.status}`}` };
}

function parseArxiv(xml) {
  const out = new Map();
  for (const e of xml.split('<entry>').slice(1)) {
    const id = /<id>\s*https?:\/\/arxiv\.org\/abs\/([^<\s]+?)(?:v\d+)?\s*<\/id>/i.exec(e)?.[1];
    if (!id) continue;   // an error entry
    const tag = t => new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`, 'i').exec(e)?.[1]?.replace(/\s+/g, ' ').trim();
    const authors = [...e.matchAll(/<name>([^<]+)<\/name>/g)].map(m => m[1].trim().split(/\s+/).pop());
    const year = Number((tag('published') || '').slice(0, 4));
    out.set(id.toLowerCase(), { ok: true, where: 'arXiv', title: tag('title') || null, authors, years: year ? [year] : [] });
  }
  return out;
}
async function resolveArxiv(ids) {
  const res = new Map();
  const query = async list => get(`https://export.arxiv.org/api/query?id_list=${list.join(',')}&max_results=${list.length}`, { accept: 'application/atom+xml' });
  const take = (r, list) => {
    if (r.error || r.status !== 200) return false;
    const found = parseArxiv(r.text);
    if (/arxiv\.org\/api\/errors/.test(r.text) && list.length > 1) return false;   // one bad ID spoils a batch
    for (const id of list) res.set(id, found.get(id.toLowerCase()) || { ok: false, why: 'arXiv has no paper with this ID' });
    return true;
  };
  for (let i = 0; i < ids.length; i += 50) {
    const list = ids.slice(i, i + 50);
    if (take(await query(list), list)) continue;
    for (const id of list) {   // one at a time, at the pace arXiv asks for
      const r = await query([id]);
      if (!take(r, [id])) res.set(id, { ok: false, why: `couldn't confirm it: arXiv ${r.error || `answered HTTP ${r.status}`}` });
      if (!FIX) await sleep(3000);
    }
  }
  return res;
}

function isbnValid(s) {
  if (/^\d{9}[\dX]$/.test(s)) return [...s].reduce((t, c, i) => t + (10 - i) * (c === 'X' ? 10 : +c), 0) % 11 === 0;
  if (/^\d{13}$/.test(s)) return [...s].reduce((t, c, i) => t + (i % 2 ? 3 : 1) * +c, 0) % 10 === 0;
  return false;
}
async function resolveIsbn(isbn) {
  if (!isbnValid(isbn)) return { ok: false, why: 'not a valid ISBN (its check digit is wrong)' };
  const ol = await get(`https://openlibrary.org/isbn/${isbn}.json`, { accept: 'application/json' });
  if (ol.status === 200) {
    const b = json(ol.text) || {};
    const y = Number(/\b(1[5-9]|20)\d{2}\b/.exec(b.publish_date || '')?.[0]);
    return { ok: true, where: 'Open Library', title: [b.title, b.subtitle].filter(Boolean).join(': ') || null, authors: [], years: y ? [y] : [] };
  }
  const gb = await get(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}`, { accept: 'application/json' });
  const v = json(gb.text || '')?.items?.[0]?.volumeInfo;
  if (gb.status === 200 && v) {
    return { ok: true, where: 'Google Books', title: [v.title, v.subtitle].filter(Boolean).join(': ') || null,
      authors: (v.authors || []).map(a => a.split(/\s+/).pop()), years: v.publishedDate ? [Number(v.publishedDate.slice(0, 4))] : [] };
  }
  if (ol.status === 404 && gb.status === 200) return { ok: false, why: 'no book with this ISBN in Open Library or Google Books' };
  return { ok: false, why: `couldn't confirm it: ${ol.error || gb.error || `Open Library answered HTTP ${ol.status}`}` };
}

async function resolveUrl(url) {
  const r = await get(url, { accept: 'text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.8', body: false });
  if (r.error) return { ok: false, why: `unreachable (${r.error})` };
  if (r.status < 400) return { ok: true, where: `HTTP ${r.status}` };
  if (r.status === 404 || r.status === 410) return { ok: false, why: `dead link (HTTP ${r.status})` };
  if ([401, 403, 429, 999].includes(r.status)) {
    return { ok: false, why: `the site refused an automated check (HTTP ${r.status}). Cite its DOI instead if it has one; otherwise ask the user to open it and, if it's right, add it to ${ALLOW_FILE}.` };
  }
  return { ok: false, why: `the site answered HTTP ${r.status}` };
}

// ---------------------------------------------------------------------------------------------------------------------
// Cache of lookups that succeeded.

const CACHE_ON = process.env.PROOF_CITE_CACHE !== '0' && !FIX;
const cachePath = join(dataDir(), 'citations-cache.json');
let cache = {};
if (CACHE_ON) try { cache = JSON.parse(readFileSync(cachePath, 'utf8')); } catch {}
const TTL = { doi: 30, arxiv: 30, isbn: 30, url: 1 };
const cached = key => {
  const c = cache[key];
  return c && Date.now() - c.t < TTL[key.split(':')[0]] * 864e5 ? c.r : null;
};

// ---------------------------------------------------------------------------------------------------------------------
// Reading each file into references: { file, line, ids, text (what to compare with), strict (bib), bibTitle, ... }.

const refs = [];       // every place an identifier appears
const unlinked = [];   // reference-list entries with nothing to look up: { at, text }
const lineOf = (text, at) => text.slice(0, at).split('\n').length;

function parseBib(text) {
  const entries = [];
  let i = 0;
  while ((i = text.indexOf('@', i)) !== -1) {
    const m = /^@\s*([a-zA-Z]+)\s*([{(])/.exec(text.slice(i));
    if (!m) { i++; continue; }
    const type = m[1].toLowerCase(), close = m[2] === '{' ? '}' : ')';
    let j = i + m[0].length, depth = 1;
    const start = j;
    for (; j < text.length && depth; j++) {
      if (text[j] === '{' || (close === ')' && text[j] === '(')) depth++;
      else if (text[j] === '}' || (close === ')' && text[j] === ')')) depth--;
    }
    const at = i;
    i = j;
    if (['comment', 'string', 'preamble'].includes(type)) continue;
    const bodyText = text.slice(start, j - 1);
    const comma = bodyText.indexOf(',');
    const key = (comma === -1 ? bodyText : bodyText.slice(0, comma)).trim();
    const fields = {};
    let k = comma + 1;
    const body = bodyText;
    while (comma !== -1 && k < body.length) {
      const f = /^\s*([\w:.-]+)\s*=\s*/.exec(body.slice(k));
      if (!f) break;
      k += f[0].length;
      let val = '';
      for (;;) {   // value parts joined with #
        const c = body[k];
        if (c === '{') {
          let d = 1, s = k + 1;
          for (k++; k < body.length && d; k++) { if (body[k] === '{') d++; else if (body[k] === '}') d--; }
          val += body.slice(s, k - 1);
        } else if (c === '"') {
          let d = 0, s = k + 1;
          for (k++; k < body.length; k++) { if (body[k] === '{') d++; else if (body[k] === '}') d--; else if (body[k] === '"' && !d) break; }
          val += body.slice(s, k); k++;
        } else {
          const w = /^[^,#\s}]+/.exec(body.slice(k))?.[0] || '';
          val += w; k += w.length;
        }
        const h = /^\s*#\s*/.exec(body.slice(k));
        if (!h) break;
        k += h[0].length;
      }
      fields[f[1].toLowerCase()] = val.replace(/\s+/g, ' ').trim();
      const c = /^\s*,?/.exec(body.slice(k));
      k += c[0].length;
    }
    entries.push({ type, key, fields, line: lineOf(text, at) });
  }
  return entries;
}

function firstAuthor(author) {
  const a = (author || '').split(/\s+and\s+/i)[0]?.replace(/[{}]/g, '').trim();
  if (!a) return null;
  const last = a.includes(',') ? a.split(',')[0] : a.split(/\s+/).pop();
  return words(last).join(' ') || null;
}

function readBib(file, text) {
  for (const e of parseBib(text)) {
    const F = e.fields;
    const ids = [];
    if (F.doi) ids.push({ kind: 'doi', id: normDoi(F.doi.replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '')) });
    const eprintArxiv = /arxiv/i.test(`${F.archiveprefix || ''} ${F.eprinttype || ''}`) || /^\d{4}\.\d{4,5}(v\d+)?$/.test(F.eprint || '');
    if (F.eprint && eprintArxiv) ids.push({ kind: 'arxiv', id: F.eprint.replace(/^arxiv:\s*/i, '').replace(/v\d+$/, '') });
    if (F.isbn) for (const s of F.isbn.split(/[,;]|\s+and\s+/)) if (s.trim()) ids.push({ kind: 'isbn', id: normIsbn(s.trim()) });
    for (const field of ['url', 'howpublished', 'note', 'journal', 'booktitle']) {
      for (const x of findIds(F[field] || '')) if (!ids.some(y => y.kind === x.kind && y.id === x.id)) ids.push(x);
    }
    if (isAllowed(e.key)) { allowedUsed.add(`key:${e.key}`); continue; }
    if (!ids.length) {
      fails.push(`${show(file)}:${e.line} @${e.type}{${e.key}} has no DOI, arXiv ID, ISBN or URL to check it against`);
      continue;
    }
    for (const x of ids) refs.push({ file, line: e.line, ...x, label: `@${e.type}{${e.key}}`, bib: { title: F.title, year: F.year || F.date?.slice(0, 4), author: F.author || F.editor } });
  }
}

const HEADING_REFS = /^(references?|bibliography|works cited|literature cited|cited works|citations|sources|further reading)\b/i;
// A list item: "- ", "12. ", "3) " or "[7] ". Up to three digits, so a line that starts with a year ("2023. [Online].")
// is the rest of an entry, not a new one.
const LIST = /^\s*(?:[-*+]|\d{1,3}[.)]|\[\d+\])\s+/;

// Text copied from a PDF breaks links, DOIs and words at the end of a line ("https://doi.org/10." then
// "1080/01639625.2025.2453821"; "cor-" then "pus"). Join them back, keeping a map to the original offsets so lines
// are still reported where they are in the file.
const URL_TAIL = /(?:https?:\/\/|\b10\.\d{0,9})\S*[\/.\-_=?&]$/;
const URL_MORE = /^[a-z0-9%~][\w%~.\/\-=?&#]*$/;
function unwrap(text) {
  let out = '';
  const map = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') {
      const before = out.slice(out.lastIndexOf('\n') + 1).split(/\s+/).pop() || '';
      let j = i + 1;
      while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j++;
      const next = /^\S+/.exec(text.slice(j))?.[0] || '';
      const nextWord = next.replace(/[.,;:)\]]+$/, '');
      if ((URL_TAIL.test(before) && URL_MORE.test(nextWord) && /[\/\-.\d]/.test(nextWord))) { i = j - 1; continue; }
      if (/\p{Ll}-$/u.test(before) && /^\p{Ll}/u.test(next) && !/^https?:/.test(before)) {
        out = out.slice(0, -1); map.pop(); i = j - 1; continue;
      }
    }
    out += text[i];
    map.push(i);
  }
  map.push(text.length);
  return { text: out, map };
}

function readText(file, text) {
  const md = /\.(md|markdown|qmd|rmd)$/i.test(file), tex = /\.tex$/i.test(file);
  let lines = text.split('\n');
  // Blank out what isn't prose: fenced code (Markdown) and comments (LaTeX), keeping line numbers.
  if (md) {
    let fence = null;
    lines = lines.map(l => {
      const f = /^\s*(```|~~~)/.exec(l)?.[1];
      if (fence) { if (f === fence) fence = null; return ''; }
      if (f) { fence = f; return ''; }
      return l;
    });
  }
  if (tex) lines = lines.map(l => l.replace(/(^|[^\\])%.*$/, '$1'));

  // Blocks: paragraphs, list items and \bibitems; headings stand alone. A block in a references section (or a
  // thebibliography list) is a reference.
  const blocks = [];
  let cur = null, refsLevel = null, inBib = false;
  const flush = () => { if (cur) blocks.push(cur); cur = null; };
  lines.forEach((l, i) => {
    const h = md ? /^(#{1,6})\s+(.*)$/.exec(l) : tex ? /^\s*\\((?:sub)*)section\*?\{([^}]*)\}/.exec(l) : null;
    if (tex && /\\begin\{thebibliography\}/.test(l)) { flush(); inBib = true; return; }
    if (tex && /\\end\{thebibliography\}/.test(l)) { flush(); inBib = false; return; }
    if (h) {
      flush();
      const level = md ? h[1].length : h[1].length / 3 + 1, title = h[2].replace(/[*_`]/g, '').trim();
      if (refsLevel !== null && level <= refsLevel) refsLevel = null;
      if (HEADING_REFS.test(title)) refsLevel = level;
      return;
    }
    if (!l.trim()) { flush(); return; }
    if (cur && (LIST.test(l) || /\\bibitem\b/.test(l))) flush();
    if (!cur) cur = { start: i, text: '', ref: refsLevel !== null || inBib, item: LIST.test(l) || /\\bibitem\b/.test(l) };
    cur.text += `${l}\n`;
  });
  flush();

  for (const b of blocks) {
    const u = unwrap(b.text);
    const orig = b.text;
    b.text = u.text;
    const ids = findIds(b.text);
    const plain = b.text.replace(RX.url, ' ');
    const looksLikeRef = b.ref && (b.item || /\b(1[89]|20)\d{2}\b/.test(plain)) && words(plain).length >= 3;
    if (!ids.length) {
      if (looksLikeRef && !/^\s*\\(begin|end)\b/.test(b.text)) unlinked.push({ at: `${show(file)}:${b.start + 1}`, text: b.text });
      continue;
    }
    const scholarly = ids.filter(x => x.kind !== 'url');
    let prev = 0;
    for (const x of ids) {
      const line = b.start + lineOf(orig, u.map[x.at]);
      // What the identifier is cited as: in a reference list, the text before it back to the previous identifier,
      // or the whole entry when it carries only one.
      let context = null;
      if (b.ref && x.kind !== 'url') {
        context = scholarly.length === 1 ? b.text : b.text.slice(prev, x.at);
        for (const y of ids) context = context.split(y.raw).join(' ');
      }
      if (x.kind !== 'url') prev = x.end;
      refs.push({ file, line, kind: x.kind, id: x.id, label: x.raw, context, entry: b.ref ? b.text : null });
    }
  }
}

for (const f of files) {
  let text;
  try { text = readFileSync(f, 'utf8'); } catch (e) { fails.push(`${show(f)}: can't read (${e.code || e.message})`); continue; }
  if (/\.bib$/i.test(f)) readBib(f, text);
  else readText(f, text);
}

// ---------------------------------------------------------------------------------------------------------------------
// Resolve every distinct identifier once.

const todo = new Map();   // key -> {kind, id}
for (const r of refs) {
  const allow = isAllowed(r.id, r.kind === 'doi' && `https://doi.org/${r.id}`, r.kind === 'arxiv' && `arXiv:${r.id}`);
  if (allow) { r.allowed = true; allowedUsed.add(`${r.kind}:${r.id}`); continue; }
  todo.set(`${r.kind}:${r.id}`, { kind: r.kind, id: r.id });
}
const results = new Map();
const pending = [];
for (const [key, t] of todo) {
  const c = cached(key);
  if (c) results.set(key, c);
  else if (t.kind !== 'arxiv') pending.push([key, t]);
}
// Up to six lookups at once, two per host, so no service sees a burst.
const perHost = new Map();
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) await fn(items[i++]); }));
}
await pool(pending, 6, async ([key, t]) => {
  const host = t.kind === 'url' ? (() => { try { return new URL(t.id).hostname; } catch { return t.id; } })() : t.kind;
  while ((perHost.get(host) || 0) >= 2) await sleep(50);
  perHost.set(host, (perHost.get(host) || 0) + 1);
  try {
    results.set(key, t.kind === 'doi' ? await resolveDoi(t.id) : t.kind === 'isbn' ? await resolveIsbn(t.id) : await resolveUrl(t.id));
  } finally { perHost.set(host, perHost.get(host) - 1); }
});
const arxivIds = [...todo.values()].filter(t => t.kind === 'arxiv' && !results.has(`arxiv:${t.id}`)).map(t => t.id).sort();
if (arxivIds.length) for (const [id, r] of await resolveArxiv(arxivIds)) results.set(`arxiv:${id}`, r);

if (CACHE_ON) {
  let dirty = false;
  for (const [key, r] of results) if (r.ok && !cache[key]) { cache[key] = { t: Date.now(), r }; dirty = true; }
  if (dirty) try { mkdirSync(dirname(cachePath), { recursive: true }); writeFileSync(cachePath, JSON.stringify(cache)); } catch {}
}

// ---------------------------------------------------------------------------------------------------------------------
// A reference with nothing to look up still fails, but where Crossref holds a work whose title the reference gives in
// full (and a year within one, if it names a year), the message names its DOI, so the fix is to add it, then re-run.

async function suggest(text) {
  const q = text.replace(RX.url, ' ').replace(/^\s*(?:[-*+]|\d{1,3}[.)]|\[\d+\])\s+/, '').replace(/\\[a-zA-Z]+\*?(\{[^}]*\})?/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, 300);
  if (words(q).length < 4) return null;
  const r = await get(`https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(q)}&rows=3&select=DOI,title,issued`, { accept: 'application/json' });
  const items = r.status === 200 ? json(r.text)?.message?.items || [] : [];
  const year = Number(/\b(1[89]|20)\d{2}\b/.exec(q)?.[0]);
  for (const it of items) {
    const title = it.title?.[0];
    if (!title || words(title).length < 3) continue;
    const res = { title, titles: it.title };
    const s = best(recall, res, q);
    const y = it.issued?.['date-parts']?.[0]?.[0];
    if (s !== null && s >= 0.9 && (!year || !y || Math.abs(y - year) <= 1)) return { doi: it.DOI, title, year: y };
  }
  return null;
}
const hint = m => (m ? ` Crossref has a close match: "${cut(m.title, 80)}"${m.year ? ` (${m.year})` : ''}, https://doi.org/${m.doi}. If that's this work, add its DOI.` : '');
await pool(unlinked, 4, async u => {
  const m = await suggest(u.text);
  fails.push(`${u.at} reference has no DOI, arXiv ID, ISBN or link to check — "${cut(u.text, 70)}".${hint(m)}`);
});
const refusedHints = new Map();
await pool(refs.filter(r => r.kind === 'url' && r.entry && /refused/.test(results.get(`url:${r.id}`)?.why || '')), 4, async r => {
  const m = await suggest(r.entry);
  if (m && !refs.some(o => o.kind === 'doi' && o.id === m.doi.toLowerCase())) refusedHints.set(r, m);   // not one cited already
});

// ---------------------------------------------------------------------------------------------------------------------
// Judge each reference.

const NAME = { doi: 'DOI', arxiv: 'arXiv', isbn: 'ISBN', url: 'link' };
const counts = { doi: new Set(), arxiv: new Set(), isbn: new Set(), url: new Set() };
let matched = 0;
for (const r of refs) {
  if (r.allowed) continue;
  const res = results.get(`${r.kind}:${r.id}`);
  const at = `${show(r.file)}:${r.line}`, what = `${NAME[r.kind]} ${r.kind === 'url' ? r.id : r.id}`;
  if (!res || !res.ok) { fails.push(`${at} ${what}: ${res?.why || 'not checked'}${hint(refusedHints.get(r))}`); continue; }
  counts[r.kind].add(r.id);
  if (r.kind === 'url') continue;
  const on = `${res.where} has "${cut(res.title || '', 80)}"`;

  if (r.bib) {   // BibTeX: the entry must be this work
    let bad = false;
    if (res.title && r.bib.title) {
      const s = best(dice, res, r.bib.title);
      if (s !== null && s < (r.kind === 'isbn' ? 0.4 : 0.5)) { fails.push(`${at} ${r.label} ${what}: the title doesn't match — ${on}, the entry says "${cut(r.bib.title, 80)}"`); bad = true; }
    }
    const y = Number(/\d{4}/.exec(r.bib.year || '')?.[0]);
    if (!bad && y && res.years?.length && r.kind !== 'isbn' && !res.years.some(ry => Math.abs(ry - y) <= 1)) {
      fails.push(`${at} ${r.label} ${what}: the year doesn't match — ${res.where} has ${res.years.join(' or ')}, the entry says ${y}`); bad = true;
    }
    const fa = firstAuthor(r.bib.author);
    if (!bad && fa && res.authors?.length && r.kind !== 'isbn') {
      const theirs = res.authors.map(a => words(a).join(' '));
      if (!theirs.some(a => a && (a === fa || a.endsWith(` ${fa}`) || fa.endsWith(` ${a}`)))) {
        fails.push(`${at} ${r.label} ${what}: ${cut(r.bib.author.split(/\s+and\s+/i)[0], 40)} isn't an author on record — ${res.where} lists ${cut(res.authors.slice(0, 4).join(', '), 60)}${res.authors.length > 4 ? ' …' : ''}`); bad = true;
      }
    }
    if (!bad && res.title && r.bib.title) matched++;
    if (!res.title) notes.push(`${at} ${what} is registered, but ${res.where} gives no title, so the title wasn't compared`);
    continue;
  }

  if (r.context !== null && r.context !== undefined) {   // an entry in a reference list
    const s = res.title ? best(recall, res, r.context) : null;
    if (s === null || words(r.context).length < 3) {
      if (!res.title) notes.push(`${at} ${what} is registered, but ${res.where} gives no title, so the title wasn't compared`);
      continue;
    }
    if (s < 0.6) fails.push(`${at} ${what}: it's a different work — ${on}, but the reference reads "${cut(r.context, 80)}"`);
    else matched++;
  }
}

// ---------------------------------------------------------------------------------------------------------------------

for (const n of notes) console.log(`note ${n}`);
// In file and line order.
const pos = f => { const m = /^(.*?):(\d+)\b/.exec(f); return m ? [m[1], +m[2]] : [f, 0]; };
fails.sort((a, b) => { const [fa, la] = pos(a), [fb, lb] = pos(b); return fa < fb ? -1 : fa > fb ? 1 : la - lb; });
for (const f of fails) console.log(`FAIL ${f}`);
const parts = [['DOI', 'DOIs', counts.doi.size], ['arXiv ID', 'arXiv IDs', counts.arxiv.size], ['ISBN', 'ISBNs', counts.isbn.size], ['link', 'links', counts.url.size]]
  .filter(p => p[2]).map(([one, many, n]) => `${n} ${n === 1 ? one : many}`);
const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
const allowNote = allowedUsed.size ? `; ${allowedUsed.size} vouched for in ${ALLOW_FILE}` : '';
if (fails.length) console.log(`\n${fails.length} problem(s). Fix the reference, never the check: find the real record (search by title at doi.org or the publisher) or remove the citation.`);
else if (!refs.length && !allowedUsed.size) console.log(`PASS citations: no references found in ${files.length} file(s).`);
else console.log(`PASS citations: ${list || 'nothing'} resolve${parts.length === 1 && /^1 /.test(list) ? 's' : ''}; ${matched} title(s) match the record${allowNote}.`);
process.exit(fails.length ? 1 : 0);
