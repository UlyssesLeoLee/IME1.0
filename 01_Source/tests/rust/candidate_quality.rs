//! The quality of the candidates (QUALITY_WBS Q3.4): does the word the user means come first?
//!
//! The dictionaries are ordered tables, so an edit of a table can move every common word out of the window while
//! every "is it in the list" test stays green - that is what happened when the English list became alphabetical.
//! This suite counts the hits at rank 1 and in the first five and refuses to go below the recorded baseline.

use pime_core::cjk::{english_candidates, japanese_candidates, pinyin_candidates};

const CASES: &str = include_str!("../fixtures/quality/candidate-quality.tsv");

/// (cases, hits at rank 1, hits in the first five)
fn measure(suite: &str, candidates: fn(&str) -> Vec<String>) -> (usize, usize, usize) {
    let (mut total, mut top1, mut top5) = (0, 0, 0);
    let mut missed = Vec::new();
    let mut later = Vec::new();
    for line in CASES.lines().filter(|l| !l.starts_with('#')) {
        let mut fields = line.trim_end().split('\t');
        let (Some(name), Some(typed), Some(want)) = (fields.next(), fields.next(), fields.next())
        else {
            panic!("a case has three fields: {line:?}");
        };
        if name != suite {
            continue;
        }
        total += 1;
        match candidates(typed).iter().position(|c| c == want) {
            Some(0) => {
                top1 += 1;
                top5 += 1;
            }
            Some(rank) if rank < 5 => {
                top5 += 1;
                later.push(format!("{typed}>{want}"));
            }
            _ => missed.push(format!("{typed}>{want}")),
        }
    }
    println!(
        "quality {suite}: top1 {top1}/{total}, top5 {top5}/{total}\n  rank 2-5: {later:?}\n  not in the first five: {missed:?}"
    );
    (total, top1, top5)
}

fn check(suite: &str, candidates: fn(&str) -> Vec<String>, baseline: (usize, usize, usize)) {
    let got = measure(suite, candidates);
    assert_eq!(
        got.0, baseline.0,
        "{suite}: the set changed, measure the baseline again"
    );
    assert!(
        got.1 >= baseline.1 && got.2 >= baseline.2,
        "{suite}: (cases, top1, top5) is {got:?}, the baseline is {baseline:?}"
    );
}

// The baselines of the Chinese and the Japanese are the values of the dictionaries of commit af83cea (before the
// replacement of the word lists). Those of the English are the values since the inflected forms and the words of
// software work were added (Q3.6); af83cea had (185, 314) in "en", (37, 96) in "en-forms" and (14, 35) in "en-tech".

#[test]
fn english_words() {
    check("en", english_candidates, (373, 215, 342));
}

#[test]
fn english_inflected_forms() {
    check("en-forms", english_candidates, (123, 45, 121));
}

#[test]
fn english_words_of_software_work() {
    check("en-tech", english_candidates, (90, 35, 79));
}

#[test]
fn chinese_words() {
    check("zh", pinyin_candidates, (58, 54, 56));
}

#[test]
fn japanese_words() {
    check("ja", japanese_candidates, (24, 20, 20));
}
