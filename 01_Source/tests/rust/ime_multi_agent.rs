//! Multi-agent concurrent input at the core protocol level (protocol 0.3).
//!
//! "Agents" here are independent clients of ONE core: editor bridges, AI workers,
//! or several IME contexts multiplexed over the same engine. Each opens its own
//! session; the questions answered with mocks (in-memory dispatch, no pipes, no
//! editor) are:
//!
//! 1. N agents interleaving requests on one core stay isolated: snapshots,
//!    excerpts and settings never leak across sessions.
//! 2. The session table honours its documented bound: the 17th agent evicts the
//!    least-recently-used session, which then answers NO_SESSION.
//! 3. Truly parallel threads on independent cores (the in-process TSF model:
//!    one engine instance per application) never interfere.
//! 4. Interleaved `predict` requests return exactly what a solo run returns —
//!    no cache cross-talk between agents typing different prefixes.
//!
//! Note on this core (v0.3.5, cjk.rs pinyin + three-language packs): `predict` is
//! stateless at the protocol level (the candidate engine is the shared process-wide
//! [`pime_core::predict::engine`], the deterministic cjk/LocalPredictor path), so
//! a `session` field on a predict request is accepted and ignored; the interleaved
//! predict test still proves that concurrent use of the shared engine does not
//! cross-talk.

mod common;

use common::*;
use pime_core::json::{parse, Json};
use pime_core::protocol::Core;
use std::sync::{Arc, Barrier};
use std::thread;

/// Drive one request with an explicit session and id, as a real client would.
fn ask(core: &mut Core, session: &str, id: i64, body: &str) -> Json {
    let mut req = parse(body, big_limits()).expect("request JSON");
    if let Json::Obj(o) = &mut req {
        o.push(("id".to_string(), Json::int(id)));
        if !session.is_empty() {
            o.push(("session".to_string(), Json::str(session)));
        }
    }
    let line = req.to_json_string();
    parse(&core.handle_line(&line), big_limits()).expect("reply JSON")
}

fn open_agent(core: &mut Core, seed: u8) -> String {
    let r = ask(
        core,
        "",
        seed as i64,
        &format!(
            r#"{{"op":"session.open","locale":"en-US","entropy":"{}","settings":{{}}}}"#,
            entropy(seed)
        ),
    );
    assert!(is_ok(&r), "agent {seed} opens a session: {r:?}");
    s(&r, "session").to_string()
}

fn snapshot(core: &mut Core, session: &str, agent: usize) -> String {
    let text = format!("fn agent{agent}() {{ let marker = {agent}; }}\n");
    let r = ask(
        core,
        session,
        100 + agent as i64,
        &format!(
            r#"{{"op":"ctx.snapshot","uri":"file:///w/agent{agent}.rs","version":1,"text":{},"languageId":"rust","selection":{{"start":{{"line":0,"character":0}},"end":{{"line":0,"character":0}}}},"isDirty":true,"fileName":"agent{agent}.rs"}}"#,
            q(&text)
        ),
    );
    assert!(is_ok(&r), "agent {agent} snapshot: {r:?}");
    // ctx.snapshot replies with a meta OBJECT; the id lives at snapshot.snapshot_id
    s(r.get("snapshot").expect("snapshot meta"), "snapshot_id").to_string()
}

#[test]
fn eight_agents_interleaved_on_one_core_stay_isolated() {
    let mut core = Core::new();
    let sessions: Vec<String> = (0..8).map(|i| open_agent(&mut core, i as u8)).collect();
    // every session id is unique
    let mut sorted = sessions.clone();
    sorted.sort();
    sorted.dedup();
    assert_eq!(sorted.len(), 8, "eight distinct session ids");
    let snaps: Vec<String> = sessions
        .iter()
        .enumerate()
        .map(|(i, s)| snapshot(&mut core, s, i))
        .collect();

    // interleaved rounds: each agent reads its own excerpt and predicts, round-robin
    for round in 0..3 {
        for (i, sess) in sessions.iter().enumerate() {
            let ex = ask(
                &mut core,
                sess,
                200 + round * 10 + i as i64,
                &format!(
                    r#"{{"op":"ctx.excerpt","snapshot_id":"{}","cursor":0,"before":200,"after":200}}"#,
                    snaps[i]
                ),
            );
            assert!(is_ok(&ex), "agent {i} round {round} excerpt: {ex:?}");
            let text = s(ex.get("excerpt").unwrap(), "text");
            assert!(
                text.contains(&format!("agent{i}")),
                "agent {i} reads ONLY its own document, got: {text:?}"
            );
            // isolation: no OTHER agent's marker may appear in this excerpt
            for j in 0..8 {
                if j != i {
                    assert!(
                        !text.contains(&format!("agent{j}")),
                        "agent {i} saw agent {j}'s marker in its own excerpt: {text:?}"
                    );
                }
            }
            let pr = ask(
                &mut core,
                sess,
                300 + round * 10 + i as i64,
                r#"{"op":"predict","language":"rust","prefix":"fnm","limit":2}"#,
            );
            assert!(is_ok(&pr), "agent {i} predict: {pr:?}");
            assert!(
                pr.get("candidates").and_then(Json::as_array).is_some(),
                "agent {i} predict must answer with candidates: {pr:?}"
            );
        }
    }

    // cross-access: agent i must NOT be able to read agent j's snapshot
    for (i, sess) in sessions.iter().enumerate() {
        let j = (i + 1) % 8;
        let cross = ask(
            &mut core,
            sess,
            900 + i as i64,
            &format!(
                r#"{{"op":"ctx.excerpt","snapshot_id":"{}","cursor":0}}"#,
                snaps[j]
            ),
        );
        assert!(
            !is_ok(&cross),
            "agent {i} read agent {j}'s snapshot — isolation broken: {cross:?}"
        );
    }
}

#[test]
fn seventeenth_agent_evicts_the_least_recently_used_session() {
    let mut core = Core::new();
    let sessions: Vec<String> = (0..17).map(|i| open_agent(&mut core, i as u8)).collect();
    // keep sessions 1..16 recently used with a session-scoped op (a snapshot each)
    let mut snaps: Vec<String> = Vec::new();
    for (i, sess) in sessions.iter().enumerate().skip(1) {
        snaps.push(snapshot(&mut core, sess, i));
    }
    // session 0 is now the least recently used — it must have been evicted
    let oldest = &sessions[0];
    let r = ask(
        &mut core,
        oldest,
        1100,
        r#"{"op":"ctx.excerpt","snapshot_id":"whatever","cursor":0}"#,
    );
    assert!(!is_ok(&r), "the evicted session must not answer: {r:?}");
    assert_eq!(err_code(&r), "NO_SESSION", "documented eviction code");
    // the newest agent still works on its own snapshot
    let newest = sessions.last().unwrap();
    let r = ask(
        &mut core,
        newest,
        1101,
        &format!(
            r#"{{"op":"ctx.excerpt","snapshot_id":"{}","cursor":0}}"#,
            snaps.last().unwrap()
        ),
    );
    assert!(is_ok(&r), "the newest session survives: {r:?}");
}

#[test]
fn parallel_threads_on_independent_cores_complete_full_journeys() {
    // true concurrency: all four engines start at the same moment
    let barrier = Arc::new(Barrier::new(4));
    let handles: Vec<_> = (0..4)
        .map(|i| {
            let barrier = Arc::clone(&barrier);
            thread::spawn(move || {
                // the in-process TSF model: each application owns its engine instance
                let mut core = Core::new();
                let session = open_agent(&mut core, i as u8);
                let snap = snapshot(&mut core, &session, i);
                barrier.wait();
                let ex = ask(
                    &mut core,
                    &session,
                    1,
                    &format!(
                        r#"{{"op":"ctx.excerpt","snapshot_id":"{snap}","cursor":5,"before":2,"after":8}}"#
                    ),
                );
                assert!(is_ok(&ex), "thread {i} excerpt: {ex:?}");
                assert!(s(ex.get("excerpt").unwrap(), "text").contains(&format!("agent{i}")));
                let pr = ask(
                    &mut core,
                    &session,
                    2,
                    r#"{"op":"predict","language":"rust","prefix":"fnm","limit":2}"#,
                );
                assert!(is_ok(&pr), "thread {i} predict: {pr:?}");
                let close = ask(&mut core, &session, 3, r#"{"op":"session.close"}"#);
                assert!(is_ok(&close), "thread {i} close: {close:?}");
                i
            })
        })
        .collect();
    let mut done: Vec<usize> = handles
        .into_iter()
        .map(|h| h.join().expect("agent thread"))
        .collect();
    done.sort();
    assert_eq!(done, vec![0, 1, 2, 3], "all four parallel agents finished");
}

#[test]
fn interleaved_predict_matches_solo_runs_no_cache_crosstalk() {
    let prefixes = ["fnm", "let", "pri", "for"];
    // solo reference answers
    let mut reference = Core::new();
    let solo: Vec<String> = prefixes
        .iter()
        .map(|p| {
            let r = ask(
                &mut reference,
                "",
                1,
                &format!(r#"{{"op":"predict","language":"rust","prefix":"{p}","limit":3}}"#),
            );
            assert!(is_ok(&r), "solo predict {p}: {r:?}");
            r.get("candidates").cloned().unwrap_or(Json::Null).to_json_string()
        })
        .collect();
    // interleaved on one core, four agents round-robin, three rounds
    let mut core = Core::new();
    let sessions: Vec<String> = (0..4).map(|i| open_agent(&mut core, i as u8)).collect();
    for round in 0..3 {
        for (i, p) in prefixes.iter().enumerate() {
            let r = ask(
                &mut core,
                &sessions[i],
                10 + round * 4 + i as i64,
                &format!(r#"{{"op":"predict","language":"rust","prefix":"{p}","limit":3}}"#),
            );
            assert!(is_ok(&r), "interleaved predict {p}: {r:?}");
            let got = r.get("candidates").cloned().unwrap_or(Json::Null).to_json_string();
            assert_eq!(got, solo[i], "agent {i} prefix {p}: interleaved answer differs from solo");
        }
    }
}
