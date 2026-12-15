---
name: cite
description: Academic and research writing with references (papers, theses, literature reviews, reports, grant proposals, BibTeX files). Every DOI, arXiv ID, ISBN and link is looked up where it's registered, and must be the work the reference names, before the writing is called done. Use whenever you add, edit or check citations.
---

# Cite: references that are real

A citation written from memory can look right and point nowhere, or point to a real paper that isn't the one named. Here every reference is looked up before the work is done, and the check below decides done.

## Steps

1. **Find each work in the record, never from memory.** Search by title and author: Crossref (`https://api.crossref.org/works?query.bibliographic=<title and first author>&rows=3`), arXiv, the publisher's page or a library catalogue. Copy the title, authors, year, venue and DOI from that record. Don't write a DOI, page range, volume or author list you haven't just read there.
2. **Give every reference something checkable.** A DOI where the work has one, an arXiv ID for a preprint, an ISBN for a book, and a link only when none of those exists. A reference with none of them fails the check.
3. **Cite only what you've read.** Attribute a finding to a source only if you read it in that source (its abstract at least). If you couldn't open the work, say so to the user rather than describing what it probably says.
4. **Run the check** (below) and fix every `FAIL` by finding the right record. If there isn't one, remove the citation and tell the user which one and why. A wrong year or author on a real DOI is usually a different paper by the same group: look it up again.
5. **A site that refuses automated requests** (HTTP 401, 403 or 429) can't be checked by script. Cite its DOI if it has one. Otherwise ask the user to open the link; only they add it to `.claude/citations-allow.txt`. Don't edit that file yourself: proof treats it like `.claude/proof.json` and stops to ask.
6. **Report** how many references the check resolved and matched, anything you removed, and anything that's still the user's call.

## What the check can't prove

It proves each reference exists and is the work its entry names. It can't tell whether the work supports the sentence that cites it. That part rests on step 3, so say it in your report.

## Check

`node "${CLAUDE_SKILL_DIR}/scripts/check-citations.mjs" [file ...]`

With no files it reads every `.bib`, `.tex`, `.md`, `.qmd`, `.rmd`, `.rst`, `.txt` and `.typ` file in the repo. Reference lists copied from a PDF work as they are: entries over several lines, and links and DOIs broken at a line end. It fails when:
- a DOI isn't registered, or is registered but its page is gone
- an arXiv ID or ISBN has no record (an ISBN with a wrong check digit fails without a lookup)
- a link is dead, unreachable or refuses the check
- in a BibTeX entry, a references section or a `thebibliography` list, the record's title doesn't match the reference; in BibTeX, the year (within one) and an author must match too
- a BibTeX entry, `\bibitem` or reference-list item has nothing to look up (when Crossref has a work with the same title and year, the message gives its DOI to add)

Lookups go to Crossref, DataCite, doi.org, arXiv, Open Library, Google Books and the cited sites. Only identifiers and links are sent. Successful lookups are cached for 30 days (a day for links); failures are always checked again.

To make the completion gate enforce it, add to `.claude/proof.json`:
`{"name": "citations", "run": "node \"$CLAUDE_PLUGIN_ROOT/skills/cite/scripts/check-citations.mjs\"", "fast": "node \"$CLAUDE_PLUGIN_ROOT/skills/cite/scripts/check-citations.mjs\" {files}", "when": ["*.{bib,tex,md,markdown,qmd,rmd,rst,txt,typ}"]}`

## Done when

The check passes, every citation was taken from a record you opened, and the user knows about anything removed or left for them to decide.
