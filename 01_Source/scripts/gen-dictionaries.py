#!/usr/bin/env python3
"""
Unified dictionary generator for Programming IME.

Regenerates:
- pinyin-syllables.txt  — from Unicode Unihan kMandarin (Unicode License)
- english-words.txt     — from WordNet 3.1 lemmas (Princeton License) + self-curated function/programming words

Other dictionary files (pinyin-phrases.txt, japanese-words.txt, romaji-kana.txt) are
kept as-is with attribution documented in THIRD_PARTY_NOTICES.md.

Usage:
    python scripts/gen-dictionaries.py

Inputs (downloaded separately, not committed):
- Unihan.zip from https://www.unicode.org/Public/zipped/latest/Unihan.zip
  Extract Unihan_Readings.txt to data/Unihan_Readings.txt
- wordnet-db from https://github.com/moos/wordnet-db
  Extract dict/index.{noun,verb,adj,adv,sense} and LICENSE to data/wordnet-db/
  (index.sense carries the tag counts, which give the order of the words)

Outputs written to crates/pime-core/src/cjk/ (relative to repo root).
"""

import os
import re
import sys
import zipfile
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).parent.parent
CJK_DIR = REPO_ROOT / "crates" / "pime-core" / "src" / "cjk"
DATA_DIR = REPO_ROOT / "data"

# ──────────────────────────────────────────────────────────────────────
# Tone stripping for pinyin
TONE = {
    'ā': 'a', 'á': 'a', 'ǎ': 'a', 'à': 'a',
    'ē': 'e', 'é': 'e', 'ě': 'e', 'è': 'e', 'ê': 'e',
    'ī': 'i', 'í': 'i', 'ǐ': 'i', 'ì': 'i',
    'ō': 'o', 'ó': 'o', 'ǒ': 'o', 'ò': 'o',
    'ū': 'u', 'ú': 'u', 'ǔ': 'u', 'ù': 'u',
    'ǖ': 'v', 'ǘ': 'v', 'ǚ': 'v', 'ǜ': 'v', 'ü': 'v',
}

def strip_tone(s: str) -> str:
    return ''.join(TONE.get(c, c) for c in s)

# ──────────────────────────────────────────────────────────────────────
# Self-curated function words + programming vocabulary (factual, no 3rd-party rights)
FUNCTION_WORDS = [
    "the", "of", "and", "to", "a", "in", "that", "is", "was", "it", "for", "on", "with",
    "as", "at", "be", "this", "have", "from", "or", "one", "had", "by", "word", "but",
    "not", "what", "all", "were", "we", "when", "your", "can", "said", "there", "use",
    "an", "each", "which", "she", "do", "how", "their", "if", "will", "up", "other",
    "about", "out", "many", "then", "them", "these", "so", "some", "her", "would",
    "make", "like", "him", "into", "time", "has", "look", "two", "more", "write",
    "go", "see", "number", "no", "way", "could", "people", "my", "than", "first",
    "water", "been", "call", "who", "its", "now", "find", "long", "down", "day",
    "did", "get", "come", "made", "may", "part", "over", "new", "sound", "take",
    "only", "little", "work", "know", "place", "year", "live", "me", "back", "give",
    "most", "very", "after", "thing", "our", "just", "name", "good", "sentence",
    "man", "think", "say", "great", "where", "help", "through", "much", "before",
    "line", "right", "too", "means", "old", "any", "same", "tell", "boy", "follow",
    "came", "want", "show", "also", "around", "form", "three", "small", "set",
    "put", "end", "does", "another", "well", "large", "must", "big", "even",
    "such", "because", "turn", "here", "why", "ask", "went", "men", "read",
    "need", "land", "different", "home", "us", "move", "try", "kind", "hand",
    "picture", "again", "change", "off", "play", "spell", "air", "away", "animal",
    "house", "point", "page", "letter", "mother", "answer", "found", "study",
    "still", "learn", "should", "america", "world", "high", "every", "near",
    "add", "food", "between", "own", "below", "country", "plant", "last", "school",
    "father", "keep", "tree", "never", "start", "city", "earth", "eye", "light",
    "thought", "head", "under", "story", "saw", "left", "don't", "few", "while",
    "along", "might", "close", "something", "seem", "next", "hard", "open",
    "example", "begin", "life", "always", "those", "both", "paper", "together",
    "got", "group", "often", "run"
]

# WordNet holds nouns, verbs, adjectives and adverbs only: the prepositions, conjunctions, pronouns, determiners and
# auxiliaries have to be written down (closed classes of the language, self-curated).
CLOSED_CLASS_WORDS = [
    # prepositions
    "across", "against", "along", "among", "amongst", "around", "behind", "beneath", "beside", "besides", "beyond",
    "concerning", "despite", "during", "except", "inside", "onto", "outside", "per", "regarding", "since",
    "throughout", "till", "toward", "towards", "underneath", "unlike", "until", "upon", "via", "within", "without",
    # conjunctions
    "although", "nor", "once", "than", "though", "unless", "whenever", "whereas", "wherever", "whether", "yet",
    # pronouns and determiners
    "anybody", "anyone", "anything", "either", "everybody", "everyone", "everything", "he", "hers", "herself",
    "himself", "his", "i", "itself", "mine", "myself", "neither", "nobody", "nothing", "ours", "ourselves",
    "several", "somebody", "someone", "theirs", "themselves", "they", "those", "whatever", "whichever", "whoever",
    "whom", "whose", "you", "yours", "yourself", "yourselves",
    # auxiliaries
    "am", "are", "been", "being", "cannot", "does", "doing", "having", "ought", "shall",
]

PROGRAMMING_WORDS = [
    "computer", "software", "code", "function", "variable", "class", "object",
    "method", "string", "integer", "boolean", "array", "list", "dict", "map",
    "set", "module", "import", "export", "return", "async", "await", "promise",
    "callback", "interface", "struct", "enum", "trait", "impl", "pub", "crate",
    "mod", "use", "let", "mut", "const", "fn", "if", "else", "match", "loop",
    "while", "for", "break", "continue", "type", "ref", "box", "vec", "option",
    "result", "ok", "err", "some", "none", "self", "super", "crate", "extern",
    "unsafe", "async", "await", "move", "copy", "clone", "drop", "deref", "derefmut",
    "index", "indexmut", "add", "sub", "mul", "div", "rem", "neg", "not", "bitand",
    "bitor", "bitxor", "shl", "shr", "eq", "partialeq", "ord", "partialord",
    "hash", "debug", "display", "default", "from", "into", "tryfrom", "tryinto",
    "asref", "asmut", "borrow", "borrowmut", "deref", "derefmut", "index", "indexmut",
]

# ──────────────────────────────────────────────────────────────────────
# kMandarin gives one reading per character. These characters are common under a second reading as well, and that
# is the reading the user types (self-maintained, standard readings).
EXTRA_READINGS = {
    'di': '地', 'shi': '似', 'shui': '谁', 'zai': '仔', 'tuo': '拓', 'ke': '咳',
    'chui': '椎', 'bei': '陂', 'ga': '伽', 'fan': '蕃',
    # its readings are ń and ńg, which are no syllable of the table: the user types `en`
    'en': '嗯',
}
# The order of the characters is global; under these syllables another character is the common one.
FIRST_CHARACTER = {'de': '的', 'en': '嗯'}

def apply_reading_fixes(syl):
    """Add the second readings, in place (`syl`: syllable -> set of characters)."""
    for s, chars in EXTRA_READINGS.items():
        syl.setdefault(s, set()).update(chars)

def write_syllables(syl, old_order, out_path: Path):
    rank = {c: i for i, c in enumerate(old_order)}
    all_chars = set().union(*syl.values())

    def order_chars(s):
        first = FIRST_CHARACTER.get(s)
        return sorted(syl[s], key=lambda c: (c != first, rank.get(c, len(rank)), c))

    global_order = [c for c in old_order if c in all_chars] + sorted(all_chars - set(old_order))
    lines = [f"{s}:{''.join(order_chars(s))}" for s in sorted(syl)]
    lines.append(f"chars:{''.join(global_order)}")
    with open(out_path, 'w', encoding='utf-8', newline='\n') as f:
        f.write('\n'.join(lines) + '\n')
    return global_order

# Pinyin syllables from Unihan
def gen_pinyin_syllables(readings_path: Path, old_path: Path, out_path: Path):
    syl = {}
    with open(readings_path, encoding='utf-8') as f:
        for line in f:
            if line.startswith('#'):
                continue
            parts = line.rstrip('\n').split('\t')
            if len(parts) < 3 or parts[1] != 'kMandarin':
                continue
            ch = chr(int(parts[0][2:], 16))
            reading = parts[2].split()[0]
            s = strip_tone(reading).lower()
            if not re.fullmatch(r'[a-zv]+', s):
                continue
            syl.setdefault(s, set()).add(ch)

    old_order = []
    with open(old_path, encoding='utf-8') as f:
        for line in f:
            if line.startswith('chars:'):
                old_order = list(line.rstrip('\n').split(':', 1)[1])

    apply_reading_fixes(syl)
    global_order = write_syllables(syl, old_order, out_path)

    assert '你' in syl.get('ni', set()), 'ni must contain 你'
    assert '中' in syl.get('zhong', set()), 'zhong must contain 中'
    print(f"pinyin-syllables: {len(syl)} syllables, {len(global_order)} chars, 中 rank={global_order.index('中')}")

# ──────────────────────────────────────────────────────────────────────
# English words from WordNet + curated
def extract_lemmas(path: Path):
    lemmas = set()
    with open(path, encoding='utf-8') as f:
        for line in f:
            if line.startswith('  '):
                continue
            lemma = line.split(' ', 1)[0].strip().lower()
            if '_' in lemma or '-' in lemma or not re.fullmatch(r'[a-z]+', lemma):
                continue
            if len(lemma) >= 2:
                lemmas.add(lemma)
    return lemmas

def sense_counts(path: Path):
    """How often every word was tagged in the WordNet concordances (the last field of index.sense), all senses."""
    counts = {}
    with open(path, encoding='utf-8') as f:
        for line in f:
            fields = line.split()
            if len(fields) != 4:
                continue
            lemma = fields[0].split('%', 1)[0].lower()
            counts[lemma] = counts.get(lemma, 0) + int(fields[3])
    return counts

def gen_english(words_dir: Path, out_path: Path):
    # without the counts the list would be alphabetical, and the common words would fall out of the window
    counts = sense_counts(words_dir / "index.sense")
    all_lemmas = set()
    for pos in ('noun', 'verb', 'adj', 'adv'):
        idx = words_dir / f"index.{pos}"
        if idx.exists():
            all_lemmas.update(extract_lemmas(idx))
        else:
            print(f"WARNING: {idx} not found, skipping")

    seen = set()
    lines = []
    for w in FUNCTION_WORDS:
        if w not in seen:
            lines.append(w)
            seen.add(w)
    for w in PROGRAMMING_WORDS + CLOSED_CLASS_WORDS:
        if w not in seen:
            lines.append(w)
            seen.add(w)
    for w in sorted(all_lemmas, key=lambda w: (-counts.get(w, 0), w)):
        if w not in seen:
            lines.append(w)
            seen.add(w)

    with open(out_path, 'w', encoding='utf-8', newline='\n') as f:
        f.write('\n'.join(lines) + '\n')

    assert 'computer' in seen, 'computer must be present'
    print(f"english-words: {len(lines)} words (func={len(FUNCTION_WORDS)}, wn={len(all_lemmas)})")

# ──────────────────────────────────────────────────────────────────────
def main():
    DATA_DIR.mkdir(exist_ok=True)
    CJK_DIR.mkdir(parents=True, exist_ok=True)

    # 1. pinyin-syllables
    unihan_readings = DATA_DIR / "Unihan_Readings.txt"
    old_syllables = CJK_DIR / "pinyin-syllables.txt"
    if unihan_readings.exists():
        gen_pinyin_syllables(unihan_readings, old_syllables, CJK_DIR / "pinyin-syllables.txt")
    else:
        print(f"SKIP: {unihan_readings} not found — run download step first")

    # 2. english-words
    wn_dir = DATA_DIR / "wordnet-db" / "dict"
    if wn_dir.exists():
        gen_english(wn_dir, CJK_DIR / "english-words.txt")
    else:
        print(f"SKIP: {wn_dir} not found — run download step first")

    print("Done. Other files (pinyin-phrases, japanese-words, romaji-kana) kept as-is.")

if __name__ == '__main__':
    main()
