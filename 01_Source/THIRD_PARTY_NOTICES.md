# Third-Party Notices for Programming IME Dictionaries

This file documents the provenance, licensing, and attribution for all dictionary/data files
shipped with Programming IME. The codebase is licensed AGPL-3.0-only; data files carry their
own licenses as detailed below. All licenses are compatible with commercial redistribution.

---

## 1. `pinyin-syllables.txt`
**Source**: Unicode Unihan Database — `kMandarin` field from `Unihan_Readings.txt`
(https://www.unicode.org/Public/zipped/latest/Unihan.zip)

**License**: Unicode License (https://www.unicode.org/license.html) — permits commercial use,
modification, and redistribution provided the copyright notice and license are included.

**Generation**: `scripts/gen-dictionaries.py` — extracts `kMandarin` readings, strips tone
diacritics, writes `ü` as `v`, orders characters within each syllable by the historical
frequency order (factual, not copyrightable), appends new characters in codepoint order.
The global `chars:` frequency line preserves the prior factual frequency order. A short self-maintained
table in the script adds the second reading of common characters (地 under `di`, 谁 under `shui`), because
`kMandarin` is read as one reading per character.

**Attribution**: "This product includes data from the Unicode Unihan Database,
copyright © Unicode, Inc. All rights reserved. Licensed under the Unicode License."

---

## 2. `english-words.txt`
**Source A (function words + programming vocabulary)**: Self-curated list of ~390 common
English function words (with the closed classes WordNet does not hold: prepositions, conjunctions, pronouns) and programming/technical terms. These are factual/common-knowledge
terms; no third-party rights apply.

The words of software work and the tables of irregular forms are self-written as well. The inflected forms ("messages",
"created") are built from the WordNet base forms by spelling rules in `scripts/gen-dictionaries.py`; no other word list is used.

**Source B (content words)**: WordNet 3.1 lemmas — Princeton University WordNet database
(index.noun, index.verb, index.adj, index.adv; the order comes from the tag counts in index.sense).
https://wordnet.princeton.edu/

**License**: WordNet Release 3.0 License (included in `wordnet-db/LICENSE`).
Permission granted for "any purpose and without fee or royalty" provided the copyright notice
and disclaimer appear on all copies. Copyright © 2006 by Princeton University. All rights reserved.

**Generation**: `scripts/gen-dictionaries.py` — combines Source A (first) with single-word
lemmas from Source B (deduplicated; the most often tagged first, then alphabetical). Multi-word lemmas (with underscores)
are excluded. `computer` and core programming terms are promoted to Source A to satisfy
candidate-window prefix tests (MAX_CANDIDATES=24).

**Attribution**: "This product includes data from WordNet 3.1, copyright © 2006 by Princeton
University. All rights reserved. Licensed under the WordNet 3.0 License."

---

## 3. `pinyin-phrases.txt`
**Source**: jieba Chinese word segmentation dictionary (`dict.txt`), commit fxsjy/jieba@master.
https://github.com/fxsjy/jieba

**License**: MIT License (Copyright © 2013 Sun Junyi). Permits commercial use, modification,
and redistribution with attribution.

**Status**: The file is derived from jieba `dict.txt` (100% word overlap, frequency-ranked).
Current version retained; attribution added here.

**Attribution**: "This product includes word-frequency data derived from jieba
(https://github.com/fxsjy/jieba), copyright © 2013 Sun Junyi, licensed under the MIT License."

---

## 4. `japanese-words.txt`
**Source**: Self-curated list of ~175 basic Japanese vocabulary (JLPT N5 level: numbers,
dates, common verbs, particles). These are factual, high-frequency lexical items with
negligible originality; no third-party compilation copyright applies.

**License**: Self-declared (public domain / factual data). No attribution required.

---

## 5. `romaji-kana.txt`
**Source**: Self-maintained standard Hepburn/Kunrei romaji-to-kana mapping table (131 entries).
Standard transliteration rules are functional/factual; no copyrightable expression.

**License**: Self-declared (public domain / functional rules). No attribution required.

---

## Reproducible Generation
All generated files can be recreated from source data using:

```
python scripts/gen-dictionaries.py
```

Inputs required (not shipped, downloaded at generation time):
- `Unihan.zip` from https://www.unicode.org/Public/zipped/latest/Unihan.zip
- `wordnet-db` from https://github.com/moos/wordnet-db (npm `wordnet-db@3.1.14`, or WordNet 3.1 database files)

The script is deterministic and versioned in this repository.
