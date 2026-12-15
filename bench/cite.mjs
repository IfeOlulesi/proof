#!/usr/bin/env node
// Benchmark for the citations check (plugins/proof/skills/cite). Not part of the test suite: it needs the network.
//
//   node bench/cite.mjs [--n 40] [--save data.json | --from data.json] [--md RESULTS.md]
//
// 1. Collects real records: random journal articles, book chapters and conference papers from Crossref, recent arXiv
//    preprints and books with ISBNs from Open Library (or reads a set saved earlier with --save, so runs compare).
// 2. Writes them as a BibTeX file and a Markdown reference list, then plants the errors a writer (or a model) makes:
//    an invented DOI, a real DOI under another paper's title, a wrong year, an author who isn't on the paper, an
//    invented arXiv ID, an ISBN with a wrong check digit, a dead link and a reference with nothing to look up.
// 3. Runs the check twice, with an empty cache and then a warm one, and scores each reference by its line:
//    a planted error must fail (caught), a real reference must pass (a fail is a false alarm).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CHECK = join(HERE, '..', 'plugins', 'proof', 'skills', 'cite', 'scripts', 'check-citations.mjs');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > -1 ? process.argv[i + 1] : d; };
const N = Number(arg('--n', 40));
const UA = 'proof-citation-bench (+https://github.com/IfeOlulesi/proof)';
const get = async (url, type = 'json') => {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(60000) });
      if (r.ok) return type === 'json' ? r.json() : r.text();
    } catch {}
    await new Promise(r => setTimeout(r, 2000));
  }
  throw new Error(`couldn't fetch ${url}`);
};
const clean = s => String(s || '').replace(/<[^>]+>/g, '').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();

// ---- 1. real records ------------------------------------------------------------------------------------------------

async function collect() {
  const works = [];
  for (const [type, n] of [['journal-article', Math.ceil(N / 2)], ['book-chapter', Math.ceil(N / 4)], ['proceedings-article', Math.ceil(N / 4)]]) {
    const j = await get(`https://api.crossref.org/works?sample=${n}&filter=type:${type}`).catch(() => null);
    for (const it of j?.message?.items || []) {
      const title = clean(it.title?.[0]), a = (it.author || []).filter(x => x.family);
      const year = it.issued?.['date-parts']?.[0]?.[0];
      if (title.split(' ').length < 3 || !a.length || !year) continue;
      works.push({ kind: 'doi', type, id: it.DOI, title, authors: a.slice(0, 3).map(x => [x.family, x.given || '']), year });
    }
  }
  const ax = await get('https://export.arxiv.org/api/query?search_query=cat:cs.LG&sortBy=submittedDate&max_results=10', 'text');
  for (const e of ax.split('<entry>').slice(1)) {
    const id = /<id>https?:\/\/arxiv\.org\/abs\/([^<]+?)(?:v\d+)?<\/id>/.exec(e)?.[1];
    const title = clean(/<title>([\s\S]*?)<\/title>/.exec(e)?.[1]);
    const names = [...e.matchAll(/<name>([^<]+)<\/name>/g)].map(m => m[1].trim().split(/\s+/));
    const year = Number(/<published>(\d{4})/.exec(e)?.[1]);
    if (id && title && names.length) works.push({ kind: 'arxiv', type: 'preprint', id, title, authors: names.slice(0, 3).map(n => [n.at(-1), n.slice(0, -1).join(' ')]), year });
  }
  const ol = await get('https://openlibrary.org/search.json?q=statistics&fields=title,isbn,author_name,first_publish_year&limit=40');
  let books = 0;
  for (const d of ol.docs || []) {
    const isbn = (d.isbn || []).find(x => /^97[89]\d{10}$/.test(x));
    if (!isbn || books >= 5) continue;
    // Only ISBNs Open Library resolves directly, so a miss in the benchmark is the check's, not the catalogue's.
    const ok = await fetch(`https://openlibrary.org/isbn/${isbn}.json`, { headers: { 'user-agent': UA } }).then(r => r.ok).catch(() => false);
    if (!ok) continue;
    books++;
    works.push({ kind: 'isbn', type: 'book', id: isbn, title: clean(d.title), authors: [[String(d.author_name?.[0] || 'Anon').split(/\s+/).at(-1), '']], year: d.first_publish_year });
  }
  return works;
}

// ---- 2. the files, with planted errors -----------------------------------------------------------------------------

const rnd = n => Math.random().toString(36).slice(2, 2 + n);
function badIsbn(isbn) { const d = (Number(isbn.at(-1)) + 3) % 10; return isbn.slice(0, -1) + d; }   // wrong check digit

function build(works) {
  const dois = works.filter(w => w.kind === 'doi');
  const cases = works.map(w => ({ ...w, planted: null }));   // the real ones
  const pick = i => dois[i % dois.length];
  const k = Math.max(3, Math.round(dois.length / 8));
  for (let i = 0; i < k; i++) {
    const a = pick(i), b = pick(i + 1 + Math.floor(dois.length / 2));
    cases.push({ ...a, id: `${a.id.split('/')[0]}/proof-bench-${rnd(10)}`, planted: 'invented DOI' });
    if (a.id !== b.id) cases.push({ ...a, id: b.id, planted: 'real DOI, another paper\'s title' });
    cases.push({ ...a, year: a.year - 4, planted: 'wrong year', bibOnly: true });
    cases.push({ ...a, authors: [['Okonkwo', 'Adaeze'], ...a.authors.slice(1)], planted: 'author not on the paper', bibOnly: true });
  }
  cases.push({ kind: 'arxiv', type: 'preprint', id: `2998.${String(10000 + Math.floor(Math.random() * 89999))}`, title: 'Scaling sparse attention to very long documents', authors: [['Ng', 'A.']], year: 2025, planted: 'invented arXiv ID' });
  const book = works.find(w => w.kind === 'isbn');
  if (book) cases.push({ ...book, id: badIsbn(book.id), planted: 'ISBN with a wrong check digit' });
  cases.push({ kind: 'url', type: 'web', id: `https://github.com/IfeOlulesi/proof/blob/main/no-such-file-${rnd(8)}.md`, title: 'Project notes on evaluation', authors: [['Bello', 'T.']], year: 2024, planted: 'dead link' });
  cases.push({ kind: 'none', type: 'none', id: '', title: 'A survey we remember but cannot find', authors: [['Adeyemi', 'K.']], year: 2021, planted: 'nothing to look up' });

  const ident = c => c.kind === 'doi' ? `https://doi.org/${c.id}` : c.kind === 'arxiv' ? `arXiv:${c.id}` : c.kind === 'isbn' ? `ISBN ${c.id}` : c.id;
  const md = ['# Benchmark paper', '', '## References', ''], bib = [];
  cases.forEach((c, i) => {
    const who = c.authors.map(([f, g]) => `${f}, ${(g || ' ')[0]}.`).join(', ');
    if (!c.bibOnly) { c.mdLine = md.length + 1; md.push(`- ${who} (${c.year}). ${c.title}. ${ident(c)}`.trim()); }
    const f = [`  title = {${c.title}}`, `  author = {${c.authors.map(([fam, g]) => `${fam}, ${g}`).join(' and ')}}`, `  year = {${c.year}}`];
    if (c.kind === 'doi') f.push(`  doi = {${c.id}}`);
    if (c.kind === 'arxiv') f.push(`  eprint = {${c.id}}`, '  archivePrefix = {arXiv}');
    if (c.kind === 'isbn') f.push(`  isbn = {${c.id}}`);
    if (c.kind === 'url') f.push(`  url = {${c.id}}`);
    c.bibLine = bib.join('\n').split('\n').length + (bib.length ? 1 : 0);
    bib.push(`@${c.kind === 'isbn' ? 'book' : 'article'}{ref${i},\n${f.join(',\n')}\n}`);
  });
  return { cases, md: `${md.join('\n')}\n`, bib: `${bib.join('\n')}\n` };
}

// ---- 3. run and score ----------------------------------------------------------------------------------------------

function run(dir, data) {
  const t0 = process.hrtime.bigint();
  let out = '';
  try { out = execFileSync('node', [CHECK, 'refs.md', 'refs.bib'], { cwd: dir, encoding: 'utf8', env: { ...process.env, PROOF_DATA_DIR: data } }); }
  catch (e) { out = e.stdout || ''; }
  return { out, s: Number(process.hrtime.bigint() - t0) / 1e9 };
}
function score(cases, out) {
  const failed = new Set([...out.matchAll(/^FAIL (refs\.(?:md|bib)):(\d+)/gm)].map(m => `${m[1]}:${m[2]}`));
  const rows = [];
  for (const c of cases) for (const [file, line] of [['refs.md', c.mdLine], ['refs.bib', c.bibLine]]) {
    if (!line) continue;
    rows.push({ planted: c.planted, kind: c.kind, type: c.type, file, flagged: failed.has(`${file}:${line}`), c });
  }
  return rows;
}

const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(1)}%` : 'n/a');
const works = arg('--from') ? JSON.parse(readFileSync(arg('--from'), 'utf8')) : await collect();
if (arg('--save')) writeFileSync(arg('--save'), JSON.stringify(works, null, 1));
const { cases, md, bib } = build(works);
const dir = mkdtempSync(join(os.tmpdir(), 'proof-cite-bench-'));
writeFileSync(join(dir, 'refs.md'), md);
writeFileSync(join(dir, 'refs.bib'), bib);
execFileSync('git', ['init', '-q'], { cwd: dir });
const data = mkdtempSync(join(os.tmpdir(), 'proof-cite-bench-data-'));
const cold = run(dir, data), warm = run(dir, data);
// What the gate re-runs after a reply: the same document with every error fixed, its lookups already cached.
const cleanDir = mkdtempSync(join(os.tmpdir(), 'proof-cite-bench-clean-'));
const fixedSet = build(works.map(w => ({ ...w })));
const realOnly = fixedSet.cases.filter(c => !c.planted);
writeFileSync(join(cleanDir, 'refs.md'), fixedSet.md.split('\n').filter((l, i) => !fixedSet.cases.some(c => c.planted && c.mdLine === i + 1)).join('\n'));
writeFileSync(join(cleanDir, 'refs.bib'), fixedSet.bib.split(/\n(?=@)/).filter((e, i) => !fixedSet.cases[i].planted).join('\n'));
execFileSync('git', ['init', '-q'], { cwd: cleanDir });
const tidy = run(cleanDir, data);
const rows = score(cases, cold.out);

const real = rows.filter(r => !r.planted), bad = rows.filter(r => r.planted);
const lines = [];
const say = s => { lines.push(s); console.log(s); };
const ids = new Set(cases.filter(c => c.kind !== 'none').map(c => `${c.kind}:${c.id}`)).size;
say(`Benchmark: ${works.length} real records (${['doi', 'arxiv', 'isbn'].map(k => `${works.filter(w => w.kind === k).length} ${k}`).join(', ')}), ${new Set(bad.map(r => r.c)).size} planted errors; ${rows.length} references in two files (BibTeX and Markdown), ${ids} distinct identifiers.`);
say('');
say('| Planted error | Format | Caught |');
say('|---|---|---|');
const kinds = [...new Set(bad.map(r => r.planted))];
for (const k of kinds) for (const f of ['refs.bib', 'refs.md']) {
  const g = bad.filter(r => r.planted === k && r.file === f);
  if (g.length) say(`| ${k} | ${f === 'refs.bib' ? 'BibTeX' : 'Markdown'} | ${g.filter(r => r.flagged).length} of ${g.length} |`);
}
say(`| **All planted errors** | | **${bad.filter(r => r.flagged).length} of ${bad.length} (${pct(bad.filter(r => r.flagged).length, bad.length)})** |`);
say('');
say('| Real references | Format | Wrongly flagged |');
say('|---|---|---|');
for (const t of [...new Set(real.map(r => r.type))]) for (const f of ['refs.bib', 'refs.md']) {
  const g = real.filter(r => r.type === t && r.file === f);
  if (g.length) say(`| ${t} | ${f === 'refs.bib' ? 'BibTeX' : 'Markdown'} | ${g.filter(r => r.flagged).length} of ${g.length} |`);
}
say(`| **All real references** | | **${real.filter(r => r.flagged).length} of ${real.length} (${pct(real.filter(r => r.flagged).length, real.length)})** |`);
say('');
say('| Run | References | Time |');
say('|---|---|---|');
say(`| First run, empty cache | ${rows.length} | ${cold.s.toFixed(1)} s |`);
say(`| Second run, same files (the ${bad.length} failures are looked up again) | ${rows.length} | ${warm.s.toFixed(1)} s |`);
say(`| Errors fixed, cache warm (the gate's re-run after a reply) | ${realOnly.length * 2} | ${tidy.s.toFixed(2)} s (${/^PASS/m.test(tidy.out) ? 'pass' : 'FAIL'}) |`);
const missed = bad.filter(r => !r.flagged), alarms = real.filter(r => r.flagged);
if (missed.length || alarms.length) {
  say('');
  for (const r of missed) say(`- missed: ${r.planted} (${r.file}, ${r.c.kind} ${r.c.id})`);
  for (const r of alarms) {
    const line = r.file === 'refs.md' ? r.c.mdLine : r.c.bibLine;
    say(`- false alarm: ${r.file}:${line} ${cold.out.split('\n').find(l => l.startsWith(`FAIL ${r.file}:${line} `))?.slice(5) || ''}`);
  }
}
if (arg('--md')) writeFileSync(arg('--md'), `${lines.join('\n')}\n`);
