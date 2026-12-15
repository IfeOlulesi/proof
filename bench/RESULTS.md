# Citations check: benchmark

`bench/cite.mjs` measures the [citations check](../plugins/proof/skills/cite/SKILL.md) on real records. It needs the network, so it isn't part of `tests/run.sh`.

```bash
node bench/cite.mjs --n 80                     # a fresh random sample
node bench/cite.mjs --n 80 --save set.json     # keep the sample, to compare a later version on the same records
node bench/cite.mjs --from set.json --md out.md
```

Each run takes random journal articles, book chapters and conference papers from Crossref, recent arXiv preprints (cs.LG) and books from Open Library. It writes them as a BibTeX file and a Markdown reference list, then adds the errors a writer or a model makes:

- an invented DOI on a real publisher's prefix
- a real DOI under another paper's title
- the right DOI with the year four years off, or with an author who isn't on the paper (BibTeX)
- an invented arXiv ID
- an ISBN with a wrong check digit
- a link to a page that doesn't exist
- a reference with nothing to look up

A planted error counts as caught when the check fails on its line. A real reference counts as a false alarm when the check fails on its line.

## Results, 11 December 2026

Five samples: 291 distinct real records (276 DOIs, 10 arXiv preprints, 5 books), 34 of them with titles in Arabic, Cyrillic, Chinese or other non-Latin scripts. The DOIs differ in every sample; the arXiv and Open Library queries returned the same 10 preprints and 5 books each time. Sample 5 was drawn after the last change to the check, so the check was never tuned on it.

| Planted error | BibTeX | Markdown |
|---|---|---|
| Invented DOI | 35 of 35 | 35 of 35 |
| Real DOI, another paper's title | 35 of 35 | 35 of 35 |
| Wrong year | 35 of 35 | |
| Author not on the paper | 35 of 35 | |
| Invented arXiv ID | 5 of 5 | 5 of 5 |
| ISBN with a wrong check digit | 5 of 5 | 5 of 5 |
| Dead link | 5 of 5 | 5 of 5 |
| Nothing to look up | 5 of 5 | 5 of 5 |
| **Caught** | | **250 of 250** |

| Real references | BibTeX | Markdown |
|---|---|---|
| Journal articles | 0 of 154 | 0 of 154 |
| Conference papers | 0 of 81 | 0 of 81 |
| Book chapters | 0 of 41 | 0 of 41 |
| arXiv preprints | 0 of 50 | 0 of 50 |
| Books (ISBN) | 0 of 25 | 0 of 25 |
| **Wrongly flagged** | | **0 of 702** |

Time per sample, about 200 references in two files, on a cloud machine:

| Run | Time |
|---|---|
| First run, empty cache | 3.9 to 7.9 s |
| Same files again (the planted errors are looked up again; failures are never cached) | 1.2 to 3.2 s |
| Errors fixed, cache warm: what the gate re-runs after a reply | 0.05 to 0.06 s |

## What the benchmark changed

Earlier versions of the check failed on three things the benchmark found, each now covered by a test in `tests/cite.sh`:

- A book cited by its main title was flagged because Open Library's record adds a subtitle and edition notes ("Elementary Statistics: A Step by Step Approach/With Student Solutions Manual"). The check now also compares the main title.
- A real DOI under an Arabic title passed, because titles were reduced to Latin letters and an Arabic title had nothing left to compare. Titles and author names are now compared in any script (Chinese and Japanese character by character), against every title the record lists, including the original-language one.
- A real article was flagged because Crossref stores its title with markup and no spaces ("An&lt;i&gt;In Vitro&lt;/i&gt;Synergistic"), and the reference had copied it as "AnIn VitroSynergistic". Titles with markup are now read both ways.

A real IEEE reference list copied out of a PDF (23 entries) found two more, also now tested: a line starting with a year ("2023. [Online]. Available: ...") was read as a new entry, and a DOI or link broken at the end of a line was checked in pieces. On that list the check now resolves every DOI, arXiv ID and link it has. For the 8 entries with nothing to look up, it named the DOI Crossref holds for 6 of them, and each of those 6 resolves and matches its entry's title.

## What it doesn't measure

- Whether a cited work supports the sentence that cites it. No lookup can tell.
- References with no identifier that the check can't see as references: a citation in running prose outside a references section, a BibTeX entry or a `thebibliography` list.
- Sites that refuse automated requests. The check fails on them by design until the user vouches for the link in `.claude/citations-allow.txt`; the benchmark's dead link is on GitHub, which answers.
- A wider spread of arXiv preprints and books: the samples repeat the same 15.
