#!/usr/bin/env bash
# The citations check (skills/cite): every DOI, arXiv ID, ISBN and link resolves, and is the work the reference names.
# Offline: every lookup is answered from a fixture (PROOF_CITE_FIXTURES); anything not in it fails as unreachable.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
C="$P/skills/cite/scripts/check-citations.mjs"
export PROOF_CITE_FIXTURES="$T/fixtures.json"
cat > "$PROOF_CITE_FIXTURES" <<'JSON'
{
  "https://api.crossref.org/works/10.1038/nature14539": { "body": { "message": { "title": ["Deep learning"],
    "author": [{ "family": "LeCun" }, { "family": "Bengio" }, { "family": "Hinton" }], "issued": { "date-parts": [[2015, 5, 27]] } } } },
  "https://api.crossref.org/works/10.1038/fake1": { "status": 404, "body": "Resource not found." },
  "https://api.datacite.org/dois/10.1038/fake1": { "status": 404, "body": {} },
  "https://doi.org/api/handles/10.1038/fake1": { "status": 404, "body": { "responseCode": 100 } },
  "https://api.crossref.org/works/10.5281/zenodo.1": { "status": 404, "body": "Resource not found." },
  "https://api.datacite.org/dois/10.5281/zenodo.1": { "body": { "data": { "attributes": { "titles": [{ "title": "Ocean temperature records" }],
    "creators": [{ "familyName": "Ade" }], "publicationYear": 2020 } } } },
  "https://api.crossref.org/works/10.9999/gone": { "status": 404, "body": "" },
  "https://api.datacite.org/dois/10.9999/gone": { "status": 404, "body": {} },
  "https://doi.org/api/handles/10.9999/gone": { "body": { "responseCode": 1, "values": [{ "type": "URL", "data": { "value": "https://old.host/x" } }] } },
  "https://old.host/x": { "status": 404 },
  "https://export.arxiv.org/api/query?id_list=1706.03762,2999.00001&max_results=2": { "body":
    "<feed><entry><id>http://arxiv.org/abs/1706.03762v7</id><published>2017-06-12T17:57:34Z</published><title>Attention Is All You Need</title><author><name>Ashish Vaswani</name></author></entry></feed>" },
  "https://export.arxiv.org/api/query?id_list=1706.03762&max_results=1": { "body":
    "<feed><entry><id>http://arxiv.org/abs/1706.03762v7</id><published>2017-06-12T17:57:34Z</published><title>Attention Is All You Need</title><author><name>Ashish Vaswani</name></author></entry></feed>" },
  "https://openlibrary.org/isbn/9780262035613.json": { "body": { "title": "Deep Learning", "publish_date": "2016" } },
  "https://openlibrary.org/isbn/9780075610496.json": { "body": { "title": "Elementary Statistics: A Step by Step Approach/With Student Solutions Manual" } },
  "https://api.crossref.org/works/10.1000/ru1": { "body": { "message": {
    "title": ["Демографические изменения в Республике Корея", "Demographic Changes in the Republic of Korea"],
    "author": [{ "family": "Мурадьянц" }, { "family": "Мосейчук" }], "issued": { "date-parts": [[2023]] } } } },
  "https://api.crossref.org/works/10.1000/zh1": { "body": { "message": { "title": ["深度学习在医学影像中的应用"],
    "author": [{ "family": "王" }], "issued": { "date-parts": [[2020]] } } } },
  "https://api.crossref.org/works/10.1000/tags": { "body": { "message": { "title": ["An<i>In Vitro</i>Synergistic Interaction of Thyme Oil and Antibiotics"],
    "author": [{ "family": "Ilić" }], "issued": { "date-parts": [[2014]] } } } },
  "https://api.crossref.org/works/10.1080/01639625.2025.2453821": { "body": { "message": { "title": ["An anatomy of \u2018pig butchering scams\u2019: Chinese victims\u2019 and police officers\u2019 perspectives"],
    "author": [{ "family": "Han" }], "issued": { "date-parts": [[2025]] } } } },
  "https://news.site/2023/7/27/ai-openai-data-privacy": { "status": 403 },
  "https://api.crossref.org/works?query.bibliographic=D.%20Nadeau*": { "body": { "message": { "items": [
    { "DOI": "10.1075/bct.19.03nad", "title": ["A survey of named entity recognition and classification"], "issued": { "date-parts": [[2009]] } } ] } } },
  "https://api.crossref.org/works?query.bibliographic=M.%20Honnibal*": { "body": { "message": { "items": [
    { "DOI": "10.9999/other", "title": ["Something else about parsing entirely"], "issued": { "date-parts": [[2017]] } } ] } } },
  "https://good.org/page": { "status": 200 },
  "https://good.org/gone": { "status": 404 },
  "https://blocked.org/p": { "status": 403 }
}
JSON

cat > paper.md <<'MD'
# Intro

Transformers (arXiv:1706.03762) changed how we model language; code at https://good.org/page.

```
curl https://good.org/gone   # in a code block: not a citation
```

## References

- LeCun, Y. (2015). Deep learning. Nature. https://doi.org/10.1038/nature14539
- Smith, J. (2021). Quantum gradient methods for protein folding. Nature. https://doi.org/10.1038/nature14539
- Doe, A. (2020). A paper that was never written. doi:10.1038/fake1
- Ade, B. (2020). Ocean temperature records. doi:10.5281/zenodo.1
- Old, C. (2010). A record whose page is gone. doi:10.9999/gone
- Brown, K. (2019). A report with nothing to look up.
- A page (2020). https://good.org/gone
- A blocked page (2020). https://blocked.org/p
- Goodfellow, I. (2016). Deep Learning. MIT Press. ISBN 978-0262035613
- Typo, T. (2016). A book. ISBN 978-0262035614
- Nobody, N. (2029). A preprint from the future. arXiv:2999.00001
- LeCun, Y. (2015). Deep learning. https://onlinelibrary.wiley.com/doi/10.1038/nature14539
- Bluman, A. (1992). Elementary Statistics. ISBN 9780075610496

# Appendix

Not a reference list, so this line from 2019 needs no identifier.
MD
cat > refs.bib <<'BIB'
@article{lecun2015,
  title = {Deep {L}earning},
  author = {LeCun, Yann and Bengio, Yoshua},
  journal = "Nature", year = 2015, doi = {https://doi.org/10.1038/nature14539}
}
@comment{ @article{ignored, title = {x}} }
@article{wrongyear, title = {Deep learning}, author = {LeCun, Yann}, year = {2009}, doi = {10.1038/nature14539}}
@article{wrongauthor, title = {Deep learning}, author = {Okafor, Chidi}, year = {2015}, doi = {10.1038/nature14539}}
@article{wrongtitle, title = {Gradient descent for protein folding}, author = {LeCun, Yann}, year = {2015}, doi = {10.1038/nature14539}}
@misc{vaswani, title = {Attention is all you need}, author = {Vaswani, Ashish}, year = 2017, eprint = {1706.03762}, archivePrefix = {arXiv}}
@book{nolink, title = {A Book}, author = {X, Y}, year = 2001}
@article{ruEnglish, title = {Demographic changes in the Republic of Korea}, author = {Мурадьянц, В.А.}, year = 2023, doi = {10.1000/ru1}}
@article{ruRussian, title = {Демографические изменения в Республике Корея}, author = {Мурадьянц, В.А.}, year = 2023, doi = {10.1000/ru1}}
@article{arabicWrong, title = {تمرينات مصاحبة لمكمل الميلاتونين في الإجهاد التأكسدي}, author = {مرعيد, مريم}, year = 2023, doi = {10.1000/ru1}}
@article{tagsGlued, title = {AnIn VitroSynergistic Interaction of Thyme Oil and Antibiotics}, author = {Ilic, B.}, year = 2014, doi = {10.1000/tags}}
@article{tagsSpaced, title = {An In Vitro Synergistic Interaction of Thyme Oil and Antibiotics}, author = {Ilić, B.}, year = 2014, doi = {10.1000/tags}}
@article{zhRight, title = {深度学习在医学影像中的应用}, author = {王, 伟}, year = 2020, doi = {10.1000/zh1}}
@article{zhWrong, title = {量子计算的新算法}, author = {王, 伟}, year = 2020, doi = {10.1000/zh1}}
BIB
cat > thesis.tex <<'TEX'
\section{Method}
We follow \cite{v}. % https://good.org/gone in a comment is not a citation
\begin{thebibliography}{9}
\bibitem{v} A. Vaswani et al. Attention is all you need. arXiv:1706.03762, 2017.
\bibitem{lit} J. Doe. Something with nothing to check. 2019.
\end{thebibliography}
TEX

# An IEEE list copied out of a PDF: entries run over several lines, a line can start with a year, and links and DOIs
# break at the end of a line.
cat > ieee.md <<'MD'
## References

[8] B. Han and M. B., "An anatomy of 'pig butchering scams': Chinese victims' and police officers' perspectives,"
Deviant Behavior, pp. 1-19, 2025. [Online]. Available: https://doi.org/10.
1080/01639625.2025.2453821
[9] D. Nadeau and S. Sekine, "A survey of named entity recognition and
classification," in Named Entities. John Benjamins, 2009, pp. 3-28.
[10] M. Honnibal and I. Montani, "spaCy 2: Natural language understanding
with Bloom embeddings," 2017, to appear.
[14] S. Morrison, "The tricky truth about how generative AI uses your data,"
2023. [Online]. Available: https://news.site/2023/7/27/
ai-openai-data-privacy
[23] A. Vaswani et al., "Attention is all you need,"
2023. [Online]. Available: https://arxiv.org/abs/1706.03762
MD

echo "== a paper with real, fake and mismatched references"
out=$(node "$C" 2>&1); code=$?
has() { grep -qF -- "$1" <<<"$out"; }
expect "fails overall" "[ $code -eq 1 ]"
expect "a real DOI under its own title passes" "! has 'paper.md:11 '"
expect "a real DOI under another paper's title fails" "has 'paper.md:12 DOI 10.1038/nature14539: it' && has 'different work'"
expect "an unregistered DOI fails" "has 'paper.md:13 DOI 10.1038/fake1: this DOI is not registered'"
expect "a DataCite DOI is looked up there and passes" "! has 'paper.md:14 '"
expect "a DOI whose page is gone fails" "has 'paper.md:15 DOI 10.9999/gone: registered, but it points to https://old.host/x: dead link (HTTP 404)'"
expect "a reference with nothing to look up fails" "has 'paper.md:16 reference has no DOI'"
expect "a dead link fails" "has 'paper.md:17 link https://good.org/gone: dead link (HTTP 404)'"
expect "a site that refuses the check fails, and says who decides" "has 'paper.md:18 link https://blocked.org/p: the site refused' && has 'citations-allow.txt'"
expect "a real ISBN passes" "! has 'paper.md:19 '"
expect "an ISBN with a wrong check digit fails" "has 'paper.md:20 ISBN 9780262035614: not a valid ISBN'"
expect "an arXiv ID with no paper fails" "has 'paper.md:21 arXiv 2999.00001: arXiv has no paper'"
expect "a publisher link carrying a DOI is checked as the DOI, not fetched" "! has 'paper.md:22 ' && ! has 'wiley'"
expect "a reference giving only the main title matches a record with a subtitle" "! has 'paper.md:23 '"
expect "an inline arXiv mention in prose is looked up, without a title match" "! has 'paper.md:3 '"
expect "links in a Markdown code block are skipped" "! has 'paper.md:6 '"
expect "text outside a references section needs no identifier" "! has 'paper.md:27'"
expect "BibTeX: a matching entry passes (DOI given as a URL, braces in the title)" "! has '{lecun2015}'"
expect "BibTeX: @comment is skipped" "! has 'ignored'"
expect "BibTeX: wrong year fails" "has '@article{wrongyear} DOI 10.1038/nature14539: the year doesn' && has 'Crossref has 2015, the entry says 2009'"
expect "BibTeX: an author not on record fails" "has '@article{wrongauthor}' && has 'Okafor, Chidi isn'"
expect "BibTeX: a real DOI under another title fails" "has '@article{wrongtitle} DOI 10.1038/nature14539: the title doesn'"
expect "BibTeX: an arXiv eprint passes" "! has '{vaswani}'"
expect "any script: a record in Russian matches its English title, and a Cyrillic author" "! has '{ruEnglish}' && ! has '{ruRussian}'"
expect "any script: an Arabic title under that DOI fails" "has '@article{arabicWrong} DOI 10.1000/ru1: the title doesn'"
expect "any script: Chinese titles are compared character by character" "! has '{zhRight}' && has '@article{zhWrong} DOI 10.1000/zh1: the title doesn'"
expect "a title with markup matches however it was copied (and Ilic matches Ilić)" "! has '{tagsGlued}' && ! has '{tagsSpaced}'"
expect "BibTeX: an entry with nothing to check fails" "has '@book{nolink} has no DOI'"
expect "LaTeX: a \\bibitem that resolves passes" "! has 'thesis.tex:4 '"
expect "LaTeX: a \\bibitem with nothing to check fails" "has 'thesis.tex:5 reference has no DOI'"
expect "LaTeX: links in comments are skipped" "! has 'thesis.tex:2 '"
expect "failures come in file and line order" "[ \"\$(grep '^FAIL' <<<\"\$out\" | cut -d' ' -f2 | cut -d: -f1 | uniq | tr '\n' ' ')\" = 'ieee.md paper.md refs.bib thesis.tex ' ]"

echo "== a reference list copied from a PDF (IEEE style)"
expect "a DOI broken across two lines is joined and passes" "! has 'ieee.md:3 ' && ! has 'ieee.md:4 ' && ! has 'ieee.md:5 '"
expect "a link broken across two lines is checked whole" "has 'ieee.md:11 link https://news.site/2023/7/27/ai-openai-data-privacy:'"
expect "a line starting with a year belongs to the entry above, so [23]'s arXiv ID matches its title" "! has 'ieee.md:14 '"
expect "an entry with nothing to look up names the DOI Crossref has for it" "has 'ieee.md:6 reference has no DOI' && has 'https://doi.org/10.1075/bct.19.03nad. If that'"
expect "and names none when Crossref's best guess is a different title" "has 'ieee.md:8 reference has no DOI' && ! has '10.9999/other'"

echo "== one file at a time (the gate's per-reply run)"
out=$(node "$C" thesis.tex 2>&1)
expect "only that file is read" "! grep -q 'paper.md' <<<\"\$out\" && grep -q 'thesis.tex:5' <<<\"\$out\""
out=$(node "$C" missing.md 2>&1); code=$?
expect "a file that isn't there fails" "[ $code -eq 1 ] && grep -q 'missing.md: not found' <<<\"\$out\""

echo "== fixed: the bad references corrected or removed, the blocked page vouched for by the user"
grep -vE 'Smith, J\.|Doe, A\.|Old, C\.|Brown, K\.|A page \(2020\)|Typo, T\.|Nobody, N\.' paper.md > "$T/p" && cp "$T/p" paper.md
grep -vE 'wrongyear|wrongauthor|wrongtitle|nolink|arabicWrong|zhWrong' refs.bib > "$T/b" && cp "$T/b" refs.bib
grep -v 'bibitem{lit}' thesis.tex > "$T/t" && cp "$T/t" thesis.tex
out=$(node "$C" 2>&1); code=$?
expect "the refused page still fails until the user vouches for it" "[ $code -eq 1 ] && grep -q 'blocked.org' <<<\"\$out\""
rm ieee.md
mkdir -p .claude && printf '# opened by hand on 11 Dec\nhttps://blocked.org/p\n' > .claude/citations-allow.txt
out=$(node "$C" 2>&1); code=$?
expect "passes" "[ $code -eq 0 ]"
expect "and says what it checked and what the user vouched for" "grep -q 'PASS citations: 5 DOIs, 1 arXiv ID, 2 ISBNs and 1 link resolve' <<<\"\$out\" && grep -q '1 vouched for in .claude/citations-allow.txt' <<<\"\$out\""

echo "== nothing to check"
mkdir -p "$T/empty" && cd "$T/empty" && git init -q && echo '# Notes' > notes.md
out=$(node "$C" 2>&1); code=$?
expect "a repo with no references passes" "[ $code -eq 0 ] && grep -q 'no references found' <<<\"\$out\""

finish
