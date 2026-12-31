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

# Words of software work (self-curated). The WordNet concordances are texts of the 1960s: "server" and "password" were
# never counted there, and some words are missing. They are ranked as if they had been counted TECH_COUNT times.
TECH_COUNT = 60
TECH_WORDS = """
access account admin algorithm align alias allocate android api app append archive argument assembly assert asset
attachment attribute audio audit authentication authorization avatar backend backlog backup bandwidth banner barcode
batch benchmark beta binary bitmap blob blog bookmark boot bootstrap bot branch breakpoint broadcast browser buffer bug
build bundle button byte cache calendar canvas capture certificate changelog channel charset chart chat checkbox
checkout checksum child chip chunk cipher client clipboard cloud cluster codec column command comment commit
compatibility compile compiler component compress concurrency config configuration configure connect connection
connector console constant constraint constructor container content context controller cookie coroutine counter crash
credential cron cryptography csv cursor custom daemon dashboard data database dataset datetime deadlock debugger declare
decode decoder decrypt default delete delimiter dependency deploy deployment deprecated descriptor deserialize desktop
destructor developer device diff digest directory disable disconnect disk dispatch document domain download driver
dropdown duplicate dynamic edit editor email embed emoji emulator enable encode encoder encoding encrypt encryption
endpoint engine entity entry environment error escape evaluate event exception execute executable expire expression
extension fallback feature feedback fetch field file filename filesystem filter firewall firmware flag folder font
footer fork format formatter fragment framework frontend gateway generator github global graph graphics grid handle
handler hardware header heap hostname html http hyperlink icon identifier ignore image implementation increment infinite
inherit init initialize inline input insert install installer instance integration interactive interface internet
interpreter interrupt invalid invoke iterate iterator javascript job json kernel keyboard keyword label lambda laptop
latency launch layer layout legacy library lifecycle link linter linux listener load loader local locale localhost lock
log logger login logo logout macro mailbox mainframe malware manifest mapping markdown matrix memory menu merge message
metadata metrics microphone microservice middleware migrate migration mobile mock modal model modem modify monitor
monorepo mouse multimedia multiple mutex namespace native navigate navigation nested network node notebook notification
null object offline offset online opensource operator optimize optional output overflow override overwrite package packet
page pagination panel parameter parent parse parser partition password paste patch path pattern payload performance
permission pipeline pixel placeholder platform playlist plugin podcast pointer policy polling pool popup port portable
postgres prefix preview primary print printer private process processor production profile program programmer programming
project properties property protocol prototype provider proxy public publish push python query queue random
readme readonly realtime reboot rebase recursion recursive redirect redo refactor reference refresh regex register
registry release reload remote remove rename render replace repository request reset resize resolution resolve resource
response responsive restart restore retry reusable revert rollback root route router runtime rust sandbox save scalable
schedule scheduler schema scope screen screenshot script scroll scrollbar search security select selector semaphore
sensor serialize server session setting setup shell shortcut sidebar signature simulator singleton smartphone snapshot
snippet socket software sort source spam spreadsheet sprint sprite sql stack standalone startup state statement static
status storage stream stylesheet submit subclass submodule subscribe subscription subprocess suffix supervisor sync
synchronize syntax system tab tablet tag task template terminal test text theme thread throughput thumbnail timeline
timeout timer timestamp timezone toggle token toolbar toolchain toolkit tooltip touchscreen trace transaction transform
trigger troubleshoot tuple tutorial typescript undefined undo unicode uninstall unique unit unzip update upgrade upload
uptime url usage user username utility validate validation validator value vector verify version video viewport virtual
virus vulnerability warning webcam webhook webpage website wheel whitespace widget width wifi wiki window windows wizard
workflow workspace workstation wrapper xml yaml zip
""".split()

# ──────────────────────────────────────────────────────────────────────
# The inflected forms. WordNet lists the base forms only ("message", not "messages"), so the regular forms of the words
# that the concordances really use are built by the spelling rules, and the irregular ones are written down.
FORM_MIN_COUNT = 3  # a rarer base form gets no forms: a form that nobody types only fills the window
FORM_WEIGHTS = {'plural': 0.35, 'third': 0.2, 'ing': 0.3, 'past': 0.35}

# base form -> plural
IRREGULAR_PLURALS = dict(pair.split(':') for pair in """
child:children foot:feet tooth:teeth goose:geese mouse:mice ox:oxen person:people leaf:leaves life:lives knife:knives
wife:wives half:halves shelf:shelves wolf:wolves self:selves thief:thieves loaf:loaves calf:calves elf:elves
hero:heroes potato:potatoes tomato:tomatoes echo:echoes veto:vetoes analysis:analyses basis:bases crisis:crises
thesis:theses hypothesis:hypotheses parenthesis:parentheses synthesis:syntheses diagnosis:diagnoses emphasis:emphases
axis:axes criterion:criteria phenomenon:phenomena index:indexes matrix:matrices vertex:vertices appendix:appendices
gas:gases lens:lenses alias:aliases bias:biases canvas:canvases quiz:quizzes housewife:housewives nucleus:nuclei stimulus:stimuli radius:radii
""".split())
# nouns that are not counted, or are the same (or already) in the plural
NO_PLURAL = set("""
information software hardware advice equipment furniture knowledge evidence luggage baggage music news money traffic
weather homework housework progress research sheep fish deer aircraft series species means people police cattle rice
bread butter milk water oxygen hydrogen nitrogen carbon helium gold silver mankind courage happiness sadness darkness
patience violence wealth health safety gravity electricity literature poetry machinery scenery clothing laughter
anger luck fun wisdom ignorance peace chaos spam malware firmware freeware middleware bandwidth concurrency latency
data metadata audio multimedia internet android linux javascript typescript html http json xml yaml css sql
authentication authorization cryptography encryption sunlight tonight tomorrow yesterday america men women children feet teeth something anything nothing everything someone anyone everyone nobody
""".split())
NOT_MEN = {'human', 'german', 'roman', 'norman', 'ottoman', 'talisman', 'shaman', 'caiman'}

# base form -> past tense, past participle (one word where they are the same)
IRREGULAR_VERBS = {}
for entry in """
be:was,were,been become:became begin:began,begun bend:bent bet:bet bind:bound bite:bit,bitten bleed:bled
blow:blew,blown break:broke,broken breed:bred bring:brought build:built burst:burst buy:bought cast:cast catch:caught
choose:chose,chosen cling:clung come:came cost:cost creep:crept cut:cut deal:dealt dig:dug do:did,done draw:drew,drawn
drink:drank,drunk drive:drove,driven eat:ate,eaten fall:fell,fallen feed:fed feel:felt fight:fought find:found
flee:fled fling:flung fly:flew,flown forbid:forbade,forbidden forget:forgot,forgotten forgive:forgave,forgiven
freeze:froze,frozen get:got,gotten give:gave,given go:went,gone grind:ground grow:grew,grown hang:hung have:had
hear:heard hide:hid,hidden hit:hit hold:held hurt:hurt keep:kept know:knew,known lay:laid lead:led leave:left lend:lent
let:let lose:lost make:made mean:meant meet:met override:overrode,overridden overwrite:overwrote,overwritten pay:paid
put:put quit:quit read:read rebuild:rebuilt ride:rode,ridden ring:rang,rung rise:rose,risen run:ran say:said
see:saw,seen seek:sought sell:sold send:sent set:set shake:shook,shaken shed:shed shine:shone shoot:shot show:showed,shown
shrink:shrank,shrunk shut:shut sing:sang,sung sink:sank,sunk sit:sat sleep:slept slide:slid speak:spoke,spoken
spend:spent spin:spun split:split spread:spread spring:sprang,sprung stand:stood steal:stole,stolen stick:stuck
sting:stung strike:struck string:strung strive:strove,striven swear:swore,sworn sweep:swept swim:swam,swum swing:swung
take:took,taken teach:taught tear:tore,torn tell:told think:thought throw:threw,thrown thrust:thrust
undergo:underwent,undergone understand:understood undertake:undertook,undertaken undo:undid,undone uphold:upheld
upset:upset wake:woke,woken wear:wore,worn weave:wove,woven weep:wept win:won wind:wound withdraw:withdrew,withdrawn
withhold:withheld withstand:withstood wring:wrung write:wrote,written arise:arose,arisen awake:awoke,awoken
bear:bore,borne beat:beat,beaten overcome:overcame befall:befell,befallen behold:beheld beset:beset bethink:bethought
broadcast:broadcast forecast:forecast foresee:foresaw,foreseen input:input mislead:misled mistake:mistook,mistaken
misunderstand:misunderstood offset:offset output:output overhear:overheard overrun:overran overtake:overtook,overtaken
overthrow:overthrew,overthrown repay:repaid reread:reread troubleshoot:troubleshot underwrite:underwrote,underwritten
rewrite:rewrote,rewritten reset:reset
""".split():
    base, past = entry.split(':')
    IRREGULAR_VERBS[base] = past.split(',')
# auxiliaries of the concordances are no verbs that take -ing and -ed
NO_VERB_FORMS = {'can', 'may', 'must', 'shall', 'will', 'ought'}
# verbs of more than one syllable that double the last letter (the stress is on the last syllable)
DOUBLING_VERBS = set("""
abet abhor admit allot begin commit compel concur confer control debug defer deter dispel embed emit equip excel expel
forbid forget format handicap incur infer kidnap occur omit outrun overlap patrol permit prefer program propel rebel
recur refer regret remit repel reset rerun submit transfer transmit unplug unzip upset beset enrol fulfil imbed input offset output overrun rebut sidestep worship zigzag
""".split())
# comparative and superlative of the common short adjectives
COMPARED = dict(pair.split(':') for pair in """
good:better,best bad:worse,worst far:farther,farthest large:larger,largest small:smaller,smallest big:bigger,biggest
great:greater,greatest high:higher,highest low:lower,lowest long:longer,longest short:shorter,shortest
old:older,oldest new:newer,newest young:younger,youngest early:earlier,earliest late:later,latest easy:easier,easiest
hard:harder,hardest fast:faster,fastest slow:slower,slowest strong:stronger,strongest weak:weaker,weakest
simple:simpler,simplest clear:clearer,clearest close:closer,closest near:nearer,nearest deep:deeper,deepest
wide:wider,widest narrow:narrower,narrowest heavy:heavier,heaviest light:lighter,lightest cheap:cheaper,cheapest
rich:richer,richest poor:poorer,poorest hot:hotter,hottest cold:colder,coldest warm:warmer,warmest cool:cooler,coolest
clean:cleaner,cleanest safe:safer,safest smart:smarter,smartest thin:thinner,thinnest thick:thicker,thickest
tall:taller,tallest quick:quicker,quickest quiet:quieter,quietest happy:happier,happiest busy:busier,busiest
nice:nicer,nicest fine:finer,finest full:fuller,fullest bright:brighter,brightest dark:darker,darkest soft:softer,softest
""".split())

VOWELS = 'aeiou'

def with_s(word):
    """The plural of a noun and the third person of a verb: they are spelled the same way."""
    if word.endswith('z') and word[-2:] != 'zz':
        return word + 'zes' if len(word) == 4 else word + 'es'
    if word.endswith(('s', 'x', 'ch', 'sh', 'z')):
        return word + 'es'
    if word.endswith('y') and word[-2] not in VOWELS:
        return word[:-1] + 'ies'
    return word + 's'

def doubles(word):
    return word in DOUBLING_VERBS or re.fullmatch(r'(qu|[^aeiou])*[aeiou][^aeiouwxy]', word) is not None

def with_ing(word):
    if word.endswith('ie'):
        return word[:-2] + 'ying'
    if word.endswith('e') and word[-2:] not in ('ee', 'oe', 'ye') and word not in ('be', 'singe'):
        return word[:-1] + 'ing'
    return word + (word[-1] if doubles(word) else '') + 'ing'

def with_ed(word):
    if word.endswith('e'):
        return word + 'd'
    if word.endswith('y') and word[-2] not in VOWELS:
        return word[:-1] + 'ied'
    return word + (word[-1] if doubles(word) else '') + 'ed'

def plural_of(noun):
    """The plural, or None if there is none that anybody would type."""
    if noun in IRREGULAR_PLURALS:
        return IRREGULAR_PLURALS[noun]
    if noun.endswith('sis'):
        return noun[:-2] + 'es'
    if noun in NO_PLURAL or noun.endswith('ness') or (noun.endswith('s') and not noun.endswith(('ss', 'us'))):
        return None
    if noun.endswith('man') and noun not in NOT_MEN:
        return noun[:-3] + 'men'
    return with_s(noun)

def inflected_forms(noun_counts, verb_counts, words):
    """word form -> score, for the base forms in `words`."""
    scores = {}
    def add(form, score):
        scores[form] = max(scores.get(form, 0), score)

    for word, count in noun_counts.items():
        if word in words and len(word) >= 3 and count >= FORM_MIN_COUNT:
            plural = plural_of(word)
            if plural:
                add(plural, count * FORM_WEIGHTS['plural'])
    for word, count in verb_counts.items():
        if word not in words or count < FORM_MIN_COUNT or word in NO_VERB_FORMS:
            continue
        irregular = IRREGULAR_VERBS.get(word)
        if len(word) < 3 and not irregular:
            continue
        if word not in ('be', 'have'):  # is, has: function words
            add('goes' if word == 'go' else 'does' if word == 'do' else with_s(word), count * FORM_WEIGHTS['third'])
        add(with_ing(word), count * FORM_WEIGHTS['ing'])
        for past in irregular or [with_ed(word)]:
            add(past, count * FORM_WEIGHTS['past'])
    return scores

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

def sense_counts(path: Path, pos=None):
    """How often every word was tagged in the WordNet concordances (the last field of index.sense): all senses, or
    those of one part of speech (1 noun, 2 verb)."""
    counts = {}
    with open(path, encoding='utf-8') as f:
        for line in f:
            fields = line.split()
            if len(fields) != 4:
                continue
            lemma, sense = fields[0].lower().split('%', 1)
            if pos is not None and sense[0] != pos:
                continue
            counts[lemma] = counts.get(lemma, 0) + int(fields[3])
    return counts

# Short forms people do type, although they are not spelled like a word.
SHORT_FORMS = set("""
cd cli cpu crt db dbms dna dsl dvd ftp gb gbit ghz gps hz jr kb kbit khz lcd llm mb mbit mhz mpeg mr mrs ms nlp nth pc pm px rna sgml tb tcp tv vcr
vs wlan www xmas dhow
""".split())

def onset(word):
    """The consonants a word starts with ("string" -> "str"); a leading y counts as a vowel."""
    return re.match(r'[^aeiouy]*', word).group()

# The lower-case spelling of the numerals up to 399, and the two misprints of WordNet; "mix" and "mild" need an m.
ROMAN_NUMERAL = re.compile(r'(?=...)(c{0,3}(xc|xl|l?x{0,3})(ix|iv|v?i{0,3})|ilxx?x?)')

def is_noise(word, tagged_onsets):
    """WordNet holds acronyms and Roman numerals in lower case ("fnma", "cxxxv"), and its index does not tell them
    apart from words. They came up for prefixes that are no English at all: "fnm" is the prefix of the Rust main
    function, and where that is not allowed no candidate may appear (ST-008). Such an entry starts with consonants no
    word of the tagged texts starts with, and has no vowel or only a few letters ("mnemonic" and "svelte" stay)."""
    if ROMAN_NUMERAL.fullmatch(word) and word not in SHORT_FORMS:
        return True
    return (word not in SHORT_FORMS and onset(word) not in tagged_onsets
            and (len(word) <= 4 or not re.search('[aeiouy]', word)))

def gen_english(words_dir: Path, out_path: Path):
    # without the counts the list would be alphabetical, and the common words would fall out of the window
    counts = sense_counts(words_dir / "index.sense")
    nouns = sense_counts(words_dir / "index.sense", '1')
    verbs = sense_counts(words_dir / "index.sense", '2')
    # what the tagged texts really hold, before the curated words get a count of their own
    tagged = {w for w, count in counts.items() if count > 0}
    kept = tagged | set(TECH_WORDS)
    tagged_onsets = {onset(w) for w in tagged if re.fullmatch('[a-z]{4,}', w) and re.search('[aeiouy]', w)}
    all_lemmas = set()
    for pos in ('noun', 'verb', 'adj', 'adv'):
        idx = words_dir / f"index.{pos}"
        if idx.exists():
            all_lemmas.update(extract_lemmas(idx))
        else:
            print(f"WARNING: {idx} not found, skipping")

    for w in TECH_WORDS:
        counts[w] = max(counts.get(w, 0), TECH_COUNT)
        # its forms as well, as far as WordNet knows it as a noun or as a verb
        for of_pos in (nouns, verbs):
            if w in of_pos:
                of_pos[w] = max(of_pos[w], TECH_COUNT)
    all_lemmas.update(TECH_WORDS)
    forms = inflected_forms(nouns, verbs, all_lemmas)
    for base, compared in COMPARED.items():
        for form in compared.split(','):
            forms[form] = max(forms.get(form, 0), counts.get(base, 0) * 0.2)
    for form, score in forms.items():
        counts[form] = max(counts.get(form, 0), score)
    all_lemmas.update(forms)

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
        if w not in seen and (w in kept or not is_noise(w, tagged_onsets)):
            lines.append(w)
            seen.add(w)

    with open(out_path, 'w', encoding='utf-8', newline='\n') as f:
        f.write('\n'.join(lines) + '\n')

    assert 'computer' in seen, 'computer must be present'
    print(f"english-words: {len(lines)} words (func={len(FUNCTION_WORDS)}, tech={len(TECH_WORDS)}, forms={len(forms)})")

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
