//! IME end-to-end and multi-agent concurrent-input tests (mock host, REAL engine).
//!
//! These drive `TipController` with an in-memory document (`MemDoc`), the public recording
//! candidate panel (`pime_tsf::ui::RecordingUi`) and the production in-process predictor
//! (`pime_core::input::LocalPredictor`) — the same engine the shipped DLL links, with the
//! dictionaries of the core (the pinyin, the kana, the English words).
//! No COM, no real Windows: everything here runs on any host, in CI, every time.
//!
//! Two questions are answered:
//! 1. E2E: does the product behave as a complete input method through a whole
//!    user journey (activate → type → candidates → explicit composition →
//!    select/commit → passthrough), including the three languages of the product
//!    (zh-CN pinyin, ja-JP romaji/kana, en-US code) and the fail-closed paths (secure
//!    fields, host refusal, commit failure, panics, focus loss, deactivate)?
//! 2. Multi-agent: can N agents input AT THE SAME TIME — interleaved keystroke
//!    streams and truly parallel threads — with per-agent isolation of document,
//!    candidates, composition and commits, and with one agent's fault or panic
//!    contained so the others keep working?
//!
//! The mock host implements the REAL `HostText` trait (the same one the COM glue
//! implements with edit sessions); the key harness mirrors the controller's own
//! contract (OnTestKeyDown then OnKeyDown only when eaten, then key-up).

use std::sync::{Arc, Barrier, Mutex};
use std::thread;

use pime_core::candidate::{Candidate, Validation};
use pime_core::input::{CoreFault, LocalPredictor, PredictPort, PredictRequest, State};
use pime_core::pack::render_plain;
use pime_tsf::controller::{HostError, HostText, KeyInput, TipConfig, TipController};
use pime_tsf::keymap::{vk, Modifiers};
use pime_tsf::ui::{Anchor, RecordingUi};

const NONE: Modifiers = Modifiers {
    shift: false,
    ctrl: false,
    alt: false,
    win: false,
};

const ANCHOR: Anchor = Anchor {
    x: 10,
    y: 20,
    line_height: 16,
};

// ── mock host: an in-memory document with a caret at the end ─────────────────
// Implements the real HostText trait. `insert_text` is an inherent harness helper
// (the application inserting a character the IME did not eat), NOT a trait method.

#[derive(Default)]
struct MemDoc {
    doc: String,
    composing: bool,
    /// Where the composition of the text service starts in the document (it holds the text from there to the end).
    composition_at: Option<usize>,
    secure: bool,
    begins: usize,
    ends: usize,
    later_ends: usize,
    commits: Vec<(String, String)>,
    refuse_begin: bool,
    refuse_commit: bool,
    refuse_end: bool,
    panic_commit: bool,
    mismatch: bool,
}

impl MemDoc {
    /// The application inserts a character the IME passed through.
    fn insert_text(&mut self, text: &str) {
        self.doc.push_str(text);
    }
}

impl HostText for MemDoc {
    fn is_secure_field(&mut self) -> bool {
        self.secure
    }
    fn caret_anchor(&mut self) -> Option<Anchor> {
        Some(ANCHOR)
    }
    fn begin_composition(&mut self) -> Result<(), HostError> {
        if self.composing {
            return Ok(());
        }
        self.begins += 1;
        if self.refuse_begin {
            return Err(HostError::Refused);
        }
        self.composing = true;
        // The composition opens at the caret (the end of the document): the text typed before it stays outside
        // and the text written into the composition replaces it from here on.
        self.composition_at = Some(self.doc.len());
        Ok(())
    }
    fn write_composition(&mut self, text: &str) -> Result<(), HostError> {
        if !self.composing && self.begin_composition().is_err() {
            return Err(HostError::Refused);
        }
        if let Some(start) = self.composition_at {
            self.doc.truncate(start);
        }
        self.composition_at = Some(self.doc.len());
        self.doc.push_str(text);
        Ok(())
    }
    fn write_char(&mut self, text: &str) -> Result<(), HostError> {
        if self.refuse_commit {
            return Err(HostError::Refused);
        }
        self.doc.push_str(text);
        Ok(())
    }
    fn end_composition(&mut self) -> Result<(), HostError> {
        self.ends += 1;
        if self.refuse_end {
            return Err(HostError::Refused); // the composition stays open in the document
        }
        self.composing = false;
        self.composition_at = None;
        Ok(())
    }
    fn end_composition_later(&mut self) -> Result<(), HostError> {
        self.later_ends += 1;
        self.composing = false;
        Ok(())
    }
    fn commit(&mut self, typed: &str, text: &str) -> Result<(), HostError> {
        if self.panic_commit {
            panic!("MemDoc: injected host panic on commit");
        }
        if self.refuse_commit {
            return Err(HostError::Refused);
        }
        if self.mismatch || !self.doc.ends_with(typed) {
            return Err(HostError::Mismatch);
        }
        // The composition holds the typed text: the candidate replaces it.
        if let Some(start) = self.composition_at.take() {
            self.doc.truncate(start);
            self.composing = false;
        } else {
            self.doc.truncate(self.doc.len() - typed.len());
        }
        self.doc.push_str(text);
        self.commits.push((typed.to_string(), text.to_string()));
        Ok(())
    }
}

// ── one agent = one controller over its own document, panel and engine ───────

struct Agent<P: PredictPort = LocalPredictor> {
    ctl: TipController<RecordingUi, MemDoc, P>,
    clock: u64,
    seq: u32,
}

fn code_of(c: char) -> u32 {
    match c {
        'a'..='z' => 0x41 + (c as u32 - 'a' as u32),
        'A'..='Z' => c as u32,
        '0'..='9' => 0x30 + (c as u32 - '0' as u32),
        ' ' => vk::SPACE,
        _ => 0xBC,
    }
}

impl Agent<LocalPredictor> {
    fn new(seed: &str, language: &str) -> Agent<LocalPredictor> {
        Self::with_predictor(seed, language, LocalPredictor)
    }
}

impl<P: PredictPort> Agent<P> {
    fn with_predictor(seed: &str, language: &str, predictor: P) -> Agent<P> {
        let host = MemDoc {
            doc: seed.to_string(),
            ..MemDoc::default()
        };
        // The language of the product names the engine profile exactly the way the text service derives it.
        let config = TipConfig {
            language: pime_core::imeswitch::profile_of(language).to_string(),
            ..TipConfig::default()
        };
        let mut ctl = TipController::new(RecordingUi::default(), host, predictor, config);
        ctl.activate(false);
        Agent {
            ctl,
            clock: 1000,
            seq: 0,
        }
    }

    /// One physical key press (down + up), Contract style. The application inserts the
    /// character when the IME did not eat the key. Returns whether the key was eaten.
    fn press(&mut self, code: u32, ch: Option<char>, mods: Modifiers) -> bool {
        self.seq += 1;
        let lparam = ((code as isize) << 16) | self.seq as isize;
        self.clock += 20; // outside the 15 ms same-event dedup window
        let down = KeyInput {
            code,
            lparam,
            ch,
            mods,
            now_ms: self.clock,
        };
        let eaten = self.ctl.on_test_key_down(down) && self.ctl.on_key_down(down);
        if !eaten
            && let Some(c) = ch
            && !c.is_control()
        {
            self.ctl.host_mut().insert_text(&c.to_string());
        }
        self.clock += 1;
        let up = KeyInput {
            code,
            lparam,
            ch,
            mods,
            now_ms: self.clock,
        };
        self.ctl.on_test_key_up(up);
        self.ctl.on_key_up(up);
        eaten
    }

    fn plain(&mut self, code: u32) -> bool {
        self.press(code, None, NONE)
    }

    fn digit(&mut self, d: char) -> bool {
        self.press(code_of(d), Some(d), NONE)
    }

    fn type_text(&mut self, text: &str) {
        for c in text.chars() {
            self.press(code_of(c), Some(c), NONE);
        }
    }

    fn chord(&mut self) -> bool {
        self.press(
            vk::SPACE,
            None,
            Modifiers {
                ctrl: true,
                alt: true,
                ..NONE
            },
        )
    }

    /// The text Enter would commit right now: the highlighted insertable candidate,
    /// rendered plain. Computed from the REAL engine's candidate list.
    fn expected_commit(&self) -> Option<String> {
        let cands = self.ctl.machine().candidates();
        let sel = self.ctl.machine().selected();
        let c: &Candidate = cands.get(sel)?;
        if matches!(c.validation, Validation::Invalid | Validation::ContextMissing) {
            return None;
        }
        c.text.as_ref().map(|t| render_plain(t, ""))
    }
}

// ── E2E: the whole journey of a normal user, on the shipping default config ──

#[test]
fn e2e_default_journey_type_candidates_chord_commit_then_type_again() {
    let mut a = Agent::new("", "en-US");
    // 1. typing code: every character reaches the document (nothing is swallowed)
    a.type_text("fn");
    assert_eq!(a.ctl.host().doc, "fn");
    assert!(a.ctl.host().commits.is_empty());
    assert_eq!(a.ctl.host().begins, 0, "no composition before the explicit chord");
    // 2. the real engine produced candidates and the panel shows them
    assert!(a.ctl.ui().visible, "candidates are displayed");
    assert!(
        !a.ctl.machine().candidates().is_empty(),
        "real engine candidates for `fn`"
    );
    let expected = a.expected_commit().expect("an insertable candidate is highlighted");
    // 3. Ctrl+Alt+Space opens the explicit composition over the typed prefix
    assert!(a.chord(), "the chord is eaten");
    assert!(a.ctl.host().composing);
    assert_eq!(a.ctl.host().begins, 1);
    assert_eq!(a.ctl.host().doc, "fn", "the chord itself writes nothing");
    assert_eq!(a.ctl.machine().state(), State::Composing);
    // 4. Enter commits the highlighted candidate. The explicit composition holds the text typed AFTER the chord:
    //    the prefix typed before it stays in the document and the candidate lands after it (the range of that text
    //    cannot be found by reading the document — the same contract the controller unit tests pin).
    assert!(a.plain(vk::RETURN), "Enter is eaten inside the composition");
    assert_eq!(a.ctl.host().commits.len(), 1);
    assert_eq!(a.ctl.host().commits[0].0, "fn");
    assert_eq!(a.ctl.host().commits[0].1, expected);
    assert_eq!(a.ctl.host().doc, format!("fn{expected}"));
    assert!(!a.ctl.host().composing);
    assert!(!a.ctl.ui().visible, "the panel closed with the composition");
    assert_eq!(a.ctl.machine().state(), State::Observing);
    // 5. afterwards ordinary typing passes through again
    a.type_text(";");
    assert_eq!(a.ctl.host().doc, format!("fn{expected};"));
}

#[test]
fn e2e_the_candidate_rows_are_labelled_and_never_leave_the_detail_empty() {
    let mut a = Agent::new("", "en-US");
    a.type_text("fn");
    let (view, anchor) = a.ctl.ui().last.clone().expect("a window was shown");
    assert_eq!(anchor, ANCHOR, "the window is placed at the caret");
    assert!(!view.rows.is_empty());
    for (i, row) in view.rows.iter().enumerate() {
        assert_eq!(row.label, (i + 1).to_string(), "labels run 1..=page size");
        assert!(!row.text.is_empty(), "a row never shows empty text");
        assert!(!row.detail.is_empty(), "the detail (source · validation) is never empty");
    }
    assert_eq!(
        view.rows.len(),
        a.ctl.machine().page_items().len(),
        "exactly one page of the real candidate list is shown"
    );
}

#[test]
fn e2e_a_whole_line_of_code_is_never_swallowed_by_default() {
    let mut a = Agent::new("", "en-US");
    let line = "let x = 42;";
    a.type_text(line);
    assert_eq!(a.ctl.host().doc, line, "not one character was eaten or rewritten");
    assert!(a.ctl.host().commits.is_empty());
    assert_eq!(a.ctl.host().begins, 0);
    assert!(!a.ctl.host().composing);
}

#[test]
fn e2e_esc_cancels_the_composition_and_writes_nothing() {
    let mut a = Agent::new("", "en-US");
    a.type_text("fn");
    assert!(a.chord());
    assert!(a.plain(vk::ESCAPE));
    assert_eq!(a.ctl.host().doc, "fn");
    assert!(a.ctl.host().commits.is_empty());
    assert!(!a.ctl.host().composing && !a.ctl.ui().visible);
    assert_ne!(a.ctl.machine().state(), State::Composing);
}

#[test]
fn e2e_secure_field_never_collects_and_never_shows() {
    let mut a = Agent::new("", "en-US");
    a.ctl.host_mut().secure = true;
    a.type_text("fn");
    assert_eq!(a.ctl.host().doc, "fn", "everything passed through");
    assert_eq!(a.ctl.ui().shows, 0, "no candidate window over a password field");
    assert!(a.ctl.machine().candidates().is_empty());
    assert!(!a.chord(), "the chord is not ours in a secure field");
    assert_eq!(a.ctl.host().begins, 0);
}

#[test]
fn e2e_activation_inside_a_password_box_is_inert() {
    let host = MemDoc {
        secure: true,
        ..MemDoc::default()
    };
    let mut ctl = TipController::new(RecordingUi::default(), host, LocalPredictor, TipConfig::default());
    ctl.activate(true); // the activation context itself is password
    let mut a = Agent {
        ctl,
        clock: 1000,
        seq: 0,
    };
    a.type_text("fn");
    assert_eq!(a.ctl.host().doc, "fn");
    assert_eq!(a.ctl.ui().shows, 0);
    assert!(!a.chord());
}

#[test]
fn e2e_focus_change_mid_composition_leaves_nothing_behind() {
    let mut a = Agent::new("", "en-US");
    a.type_text("fn");
    assert!(a.chord());
    a.ctl.focus_changed();
    assert!(!a.ctl.host().composing, "the composition was ended");
    assert!(!a.ctl.ui().visible, "the panel was hidden");
    assert_eq!(a.ctl.host().doc, "fn", "nothing was committed or lost");
    assert!(a.ctl.host().commits.is_empty());
    assert_ne!(a.ctl.machine().state(), State::Composing);
    assert!(a.ctl.host().ends >= 1);
}

#[test]
fn e2e_deactivate_mid_composition_leaves_nothing_behind() {
    let mut a = Agent::new("", "en-US");
    a.type_text("fn");
    assert!(a.chord());
    a.ctl.deactivate();
    assert!(!a.ctl.host().composing);
    assert!(!a.ctl.ui().visible);
    assert_eq!(a.ctl.host().doc, "fn");
    assert!(a.ctl.host().commits.is_empty());
}

#[test]
fn e2e_a_host_refusing_the_composition_stays_in_plain_candidate_mode() {
    let mut a = Agent::new("", "en-US");
    a.type_text("fn");
    a.ctl.host_mut().refuse_begin = true;
    // the chord is the host's when no composition is possible: nothing was written, nothing degraded
    assert!(!a.chord(), "the chord passes through when the host refuses the composition");
    assert!(!a.ctl.host().composing);
    assert_eq!(a.ctl.host().doc, "fn");
    assert!(a.ctl.host().commits.is_empty());
    assert!(!a.ctl.is_degraded(), "a refused composition is not a host failure");
    assert!(a.ctl.ui().visible, "the suggestions stay on screen");
    // typing keeps reaching the application, and the digits stay the application's too
    a.type_text("x");
    assert_eq!(a.ctl.host().doc, "fnx");
    assert!(!a.digit('1'));
    assert_eq!(a.ctl.host().doc, "fnx1");
    // once the host grants compositions again, the focus move clears the refusal; new candidates make the chord ours
    a.ctl.host_mut().refuse_begin = false;
    a.ctl.focus_changed();
    a.type_text("fn");
    assert!(a.chord(), "the chord is ours again after the focus moved");
    assert!(a.ctl.host().composing);
}

#[test]
fn e2e_commit_failure_hands_the_key_back_and_degrades() {
    let mut a = Agent::new("", "en-US");
    a.type_text("fn");
    assert!(a.chord());
    a.ctl.host_mut().refuse_commit = true;
    let eaten = a.plain(vk::RETURN);
    assert_eq!(a.ctl.host().doc, "fn", "the document is untouched");
    assert!(a.ctl.host().commits.is_empty());
    assert!(!eaten || a.ctl.is_degraded(), "the key went back or the service degraded");
    assert!(a.ctl.is_degraded(), "a failed host op degrades to passthrough");
}

#[test]
fn e2e_a_panicking_host_is_contained_and_the_service_degrades() {
    let mut a = Agent::new("", "en-US");
    a.type_text("fn");
    assert!(a.chord());
    a.ctl.host_mut().panic_commit = true;
    // must NOT unwind out of the controller: a panic in a host callback is contained
    let _ = a.plain(vk::RETURN);
    assert_eq!(a.ctl.host().doc, "fn");
    assert!(a.ctl.is_degraded(), "contained panic degrades to passthrough");
    a.ctl.host_mut().panic_commit = false;
    a.ctl.focus_changed();
    assert!(!a.ctl.is_degraded());
}

// ── the three languages of the product, on the REAL dictionaries ────────────

/// The Chinese profile is answered by the pinyin dictionary of the core: typing pinyin shows Chinese, and the commit
/// writes the Chinese word (the explicit composition sits at the caret, so the candidate lands after the pinyin).
#[test]
fn e2e_the_chinese_profile_types_pinyin_and_commits_chinese() {
    let mut a = Agent::new("", "zh-CN");
    a.type_text("nihao");
    assert_eq!(a.ctl.host().doc, "nihao", "the pinyin reached the document");
    let texts: Vec<String> = a
        .ctl
        .machine()
        .candidates()
        .iter()
        .filter_map(|c| c.text.as_ref().map(|t| render_plain(t, "")))
        .collect();
    assert!(
        texts.contains(&"你好".to_string()),
        "the pinyin dictionary of the product answers with Chinese: {texts:?}"
    );
    let expected = a.expected_commit().expect("an insertable candidate is highlighted");
    assert!(a.chord(), "the chord is eaten over Chinese candidates");
    assert!(a.plain(vk::RETURN), "Enter commits");
    assert_eq!(a.ctl.host().commits.len(), 1);
    assert_eq!(a.ctl.host().commits[0].0, "nihao");
    assert_eq!(a.ctl.host().commits[0].1, expected);
    // the explicit composition is opened at the caret: the candidate lands after the typed pinyin
    assert_eq!(a.ctl.host().doc, format!("nihao{expected}"));
}

/// The Japanese profile is answered by the kana dictionary of the core: romaji in, Japanese out.
#[test]
fn e2e_the_japanese_profile_types_romaji_and_commits_japanese() {
    let mut a = Agent::new("", "ja-JP");
    a.type_text("nihon");
    assert_eq!(a.ctl.host().doc, "nihon");
    let texts: Vec<String> = a
        .ctl
        .machine()
        .candidates()
        .iter()
        .filter_map(|c| c.text.as_ref().map(|t| render_plain(t, "")))
        .collect();
    assert!(
        texts.contains(&"日本".to_string()),
        "the romaji of the product gives the Japanese word: {texts:?}"
    );
    let expected = a.expected_commit().expect("an insertable candidate is highlighted");
    assert!(a.chord());
    assert!(a.plain(vk::RETURN));
    assert_eq!(a.ctl.host().commits.len(), 1);
    assert_eq!(a.ctl.host().commits[0].0, "nihon");
    assert_eq!(a.ctl.host().commits[0].1, expected);
    assert_eq!(a.ctl.host().doc, format!("nihon{expected}"));
}

/// Inside the composition the PageUp/PageDown keys walk the pages of the real candidate list, and a digit takes the
/// row of the current page (page-relative selection).
#[test]
fn e2e_paging_walks_the_real_pages_and_a_digit_takes_a_page_relative_row() {
    let mut a = Agent::new("", "zh-CN");
    a.type_text("ni");
    assert!(
        !a.ctl.machine().candidates().is_empty(),
        "the pinyin `ni` has real candidates"
    );
    let page_count = a.ctl.machine().page_count();
    assert!(
        page_count >= 2,
        "`ni` fills more than one page of the real dictionary (page size 9)"
    );
    assert!(a.chord());
    // PageDown walks forward: page 1 of {page_count}
    assert!(a.plain(vk::NEXT), "PageDown belongs to the candidate list");
    assert_eq!(a.ctl.machine().page(), 1);
    // a digit picks within the page that is showing: row 2 of page 1
    let row_one = a
        .ctl
        .machine()
        .page_items()
        .get(1)
        .and_then(|c| c.text.as_ref())
        .map(|t| render_plain(t, ""))
        .expect("page 1 has a second row");
    assert!(a.digit('2'), "the digit is eaten inside the composition");
    assert_eq!(a.ctl.host().commits.len(), 1);
    assert_eq!(a.ctl.host().commits[0].0, "ni");
    assert_eq!(a.ctl.host().commits[0].1, row_one);
    // the explicit composition sits at the caret: the candidate lands after the typed pinyin
    assert_eq!(a.ctl.host().doc, format!("ni{row_one}"));
}

#[test]
fn e2e_the_three_languages_run_side_by_side_with_isolated_state() {
    let mut zh = Agent::new("// zh\n", "zh-CN");
    let mut en = Agent::new("// en\n", "en-US");
    let mut ja = Agent::new("// ja\n", "ja-JP");
    zh.type_text("ni");
    en.type_text("fn");
    ja.type_text("ni");
    // each agent has its own candidates from its own engine after the first word
    assert!(!zh.ctl.machine().candidates().is_empty(), "the pinyin has candidates");
    assert!(!en.ctl.machine().candidates().is_empty(), "the code has candidates");
    assert!(!ja.ctl.machine().candidates().is_empty(), "the romaji has candidates");
    // the Chinese candidates are Chinese
    let zh_texts: Vec<String> = zh
        .ctl
        .machine()
        .candidates()
        .iter()
        .filter_map(|c| c.text.as_ref().map(|t| render_plain(t, "")))
        .collect();
    assert!(zh_texts.iter().any(|t| t.chars().any(|c| c as u32 > 0x2E80)));
    // two more rounds of interleaved typing: every character reaches its own document
    for _ in 0..2 {
        zh.type_text("ni");
        en.type_text("fn");
        ja.type_text("ni");
    }
    assert!(zh.ctl.host().doc.starts_with("// zh\n"));
    assert_eq!(zh.ctl.host().doc, "// zh\nninini", "the Chinese agent saw only its own text");
    assert_eq!(en.ctl.host().doc, "// en\nfnfnfn");
    assert_eq!(ja.ctl.host().doc, "// ja\nninini");
}

// ── multi-agent: N agents inputting at the same time ─────────────────────────

const SEEDS: [&str; 4] = ["// agent0\n", "// agent1\n", "// agent2\n", "// agent3\n"];

#[test]
fn multi_agent_interleaved_keystrokes_stay_isolated() {
    let mut agents: Vec<Agent> = SEEDS.iter().map(|s| Agent::new(s, "en-US")).collect();
    // round-robin: one character per agent per turn — four concurrent input streams
    for ch in ['f', 'n'] {
        for a in agents.iter_mut() {
            a.press(code_of(ch), Some(ch), NONE); // auto-inserts when not eaten
        }
    }
    for (i, a) in agents.iter().enumerate() {
        assert_eq!(a.ctl.host().doc, format!("{}fn", SEEDS[i]), "agent {i} saw only its own text");
        assert!(a.ctl.ui().visible, "agent {i} has its own candidate panel");
    }
    // each agent opens its own composition and commits — interleaved again
    for a in agents.iter_mut() {
        assert!(a.chord());
    }
    for (i, a) in agents.iter().enumerate() {
        assert!(a.ctl.host().composing, "agent {i} composing");
        assert_eq!(a.ctl.host().begins, 1);
        assert_eq!(a.ctl.host().doc, format!("{}fn", SEEDS[i]));
    }
    let expected: Vec<String> = agents.iter().map(|a| a.expected_commit().unwrap()).collect();
    for a in agents.iter_mut() {
        assert!(a.plain(vk::RETURN));
    }
    for (i, a) in agents.iter().enumerate() {
        assert_eq!(a.ctl.host().commits.len(), 1, "agent {i}: exactly one commit");
        assert_eq!(a.ctl.host().doc, format!("{}fn{}", SEEDS[i], expected[i]));
        assert!(!a.ctl.host().composing && !a.ctl.ui().visible);
        for (j, other_seed) in SEEDS.iter().enumerate() {
            if j != i {
                assert!(!a.ctl.host().doc.contains(other_seed), "no cross-talk into agent {i}");
            }
        }
    }
}

/// What an agent leaves behind: its number, its document, its commits and its compositions.
type Journey = (usize, String, usize, usize);

#[test]
fn multi_agent_truly_parallel_threads_each_complete_a_full_journey() {
    let barrier = Arc::new(Barrier::new(SEEDS.len()));
    let results: Arc<Mutex<Vec<Journey>>> = Arc::new(Mutex::new(Vec::new()));
    let handles: Vec<_> = SEEDS
        .iter()
        .enumerate()
        .map(|(i, seed)| {
            let (barrier, results) = (Arc::clone(&barrier), Arc::clone(&results));
            let seed = seed.to_string();
            thread::spawn(move || {
                let mut a = Agent::new(&seed, "en-US");
                barrier.wait(); // all agents start typing at the same instant
                a.type_text("fn");
                let expected = a.expected_commit().expect("candidates");
                assert!(a.chord(), "agent {i}: chord");
                assert!(a.plain(vk::RETURN), "agent {i}: commit");
                a.type_text(";");
                let host = a.ctl.host();
                assert_eq!(host.doc, format!("{seed}fn{expected};"));
                assert_eq!(host.commits.len(), 1);
                assert_eq!(host.begins, 1);
                results
                    .lock()
                    .unwrap()
                    .push((i, host.doc.clone(), host.commits.len(), host.begins));
            })
        })
        .collect();
    for h in handles {
        h.join().expect("an agent thread panicked — isolation or Send violated");
    }
    let mut r = results.lock().unwrap();
    r.sort();
    assert_eq!(r.len(), SEEDS.len(), "every agent finished");
    for (i, doc, commits, begins) in r.iter() {
        assert!(doc.starts_with(SEEDS[*i]), "agent {i} kept its own document");
        assert_eq!((*commits, *begins), (1, 1));
    }
}

/// A predictor that always faults — one agent's engine is down.
struct FaultPort;

impl PredictPort for FaultPort {
    fn predict(&mut self, _r: &PredictRequest) -> Result<Vec<Candidate>, CoreFault> {
        Err(CoreFault::Disconnected)
    }
}

#[test]
fn multi_agent_one_faulted_engine_does_not_stop_the_others() {
    // agent 0 runs on a faulted predictor; agents 1..3 on the real engine
    let mut broken = Agent::with_predictor(SEEDS[0], "en-US", FaultPort);
    let mut healthy: Vec<Agent> = SEEDS[1..].iter().map(|s| Agent::new(s, "en-US")).collect();
    for ch in ['f', 'n'] {
        broken.press(code_of(ch), Some(ch), NONE);
        for a in healthy.iter_mut() {
            a.press(code_of(ch), Some(ch), NONE);
        }
    }
    // the broken agent passes everything through and shows nothing
    assert_eq!(broken.ctl.host().doc, format!("{}fn", SEEDS[0]));
    assert_eq!(broken.ctl.ui().shows, 0, "a faulted engine shows no candidates");
    assert!(broken.ctl.host().commits.is_empty());
    // the healthy agents complete their journeys normally
    for (k, a) in healthy.iter_mut().enumerate() {
        let expected = a.expected_commit().unwrap();
        assert!(a.chord());
        assert!(a.plain(vk::RETURN));
        assert_eq!(a.ctl.host().doc, format!("{}fn{}", SEEDS[k + 1], expected));
        assert_eq!(a.ctl.host().commits.len(), 1);
    }
}

#[test]
fn multi_agent_one_panicking_host_is_contained_from_the_other_agents() {
    let mut agents: Vec<Agent> = SEEDS.iter().map(|s| Agent::new(s, "en-US")).collect();
    agents[0].ctl.host_mut().panic_commit = true;
    for a in agents.iter_mut() {
        a.type_text("fn");
        assert!(a.chord());
    }
    // agent 0's commit panics inside the host callback — must be contained
    let _ = agents[0].plain(vk::RETURN);
    assert!(agents[0].ctl.is_degraded());
    assert_eq!(agents[0].ctl.host().doc, format!("{}fn", SEEDS[0]));
    // the other three are untouched and commit normally
    for (i, a) in agents.iter_mut().enumerate().skip(1) {
        let expected = a.expected_commit().unwrap();
        assert!(a.plain(vk::RETURN), "agent {i} still commits");
        assert_eq!(a.ctl.host().doc, format!("{}fn{}", SEEDS[i], expected));
        assert!(!a.ctl.is_degraded(), "agent {i} never degraded");
    }
}
