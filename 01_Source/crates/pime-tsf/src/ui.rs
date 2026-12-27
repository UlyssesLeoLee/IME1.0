//! The contract between the text input processor (`tip`) and any candidate-window implementation (`popup`).
//! Pure data, one trait and the panic guard: no Windows API here, so the TIP logic is testable with [`RecordingUi`].
//!
//! Rules (design DD-02 / SRS NFR accessibility): a row is described by text (source, validation), never by colour
//! alone; the window never steals focus and never changes the host's text; the host is only changed by the TIP through
//! an edit session.

/// One visible candidate row.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CandidateRow {
    /// The key that picks it on this page: "1".."9".
    pub label: String,
    /// The text that would be inserted (single line preview; the TIP truncates very long snippets).
    pub text: String,
    /// Short description in words: source and validation, e.g. "rule · valid". Never empty.
    pub detail: String,
}

/// What the user (a click in our own window) or the host (a UI element that draws the list itself) asks the text
/// service to do with the candidate list.
///
/// The host asks through `ITfCandidateListUIElementBehavior` (`SetSelection`, `Finalize`, `Abort`); without that
/// interface a host that draws the list has no way to tell the text service what the user picked, and the click does
/// nothing. The user asks through a click in the native window.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ListAction {
    /// Move the highlight to this row of the current page (the host selected it; nothing is written).
    Select(usize),
    /// Take this row of the current page (the user clicked it): it is written to the document.
    Take(usize),
    /// Take the highlighted candidate (the host confirmed the selection).
    Finalize,
    /// Drop the list without taking anything (the host cancelled it).
    Abort,
}

/// How a window or a host hands an action to the text service. The sink runs on the thread that owns the candidate
/// window (the host's own thread), so it must not block and must not unwind into the host.
pub type ActionSink = std::rc::Rc<dyn Fn(ListAction)>;

/// A sink that drops every action: for the parts of the code that have no text service to talk to (the demo).
pub fn no_sink() -> ActionSink {
    std::rc::Rc::new(|_| {})
}

/// What the window shows right now (exactly one page).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CandidateView {
    pub rows: Vec<CandidateRow>,
    /// Index of the highlighted row within `rows`.
    pub selected_in_page: usize,
    /// Zero-based page and total page count (page_count >= 1).
    pub page: usize,
    pub page_count: usize,
}

/// Where the caret is, in screen coordinates (device pixels). The window is placed below `y + line_height`
/// and flipped above the caret when it would leave the monitor work area.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Anchor {
    pub x: i32,
    pub y: i32,
    pub line_height: i32,
}

/// Run a callback so that a panic cannot unwind out of it: it answers `fallback` instead. Every COM method of the text
/// service and the popup's window procedure go through this, because a panic that unwinds out of a COM method or an
/// `extern "system"` frame takes the host application down with it. Plain `std`, so the popup demo can share this file.
pub(crate) fn guard<T>(fallback: T, f: impl FnOnce() -> T) -> T {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)).unwrap_or(fallback)
}

pub trait CandidateUi {
    /// Show or update the window. Must not take focus. Returns whether the list is VISIBLE to the user afterwards:
    /// false when it could not be drawn (no window, no monitor, no font, nothing to lay out) or when the implementation
    /// cannot tell. The caller treats false like a hidden window: nothing may be eaten behind a list nobody sees.
    fn show(&mut self, view: &CandidateView, anchor: Anchor) -> bool;
    /// Hide it (idempotent).
    fn hide(&mut self);
    /// Whether the list is visible to the user RIGHT NOW. It can change without a `show` or `hide`: a host that draws the
    /// list itself may hand it back (`ITfUIElement::Show(TRUE)`) to a popup that then cannot be drawn. The controller asks
    /// before it eats a key.
    fn is_visible(&self) -> bool;
    /// An action the user or the host asked for, waiting to be applied. `None` when there is none. The controller asks
    /// on every key event and after every `show`: an action that arrived while the text service was busy (a host that
    /// calls back into the element from inside `UpdateUIElement`) waits here instead of being lost.
    fn take_action(&mut self) -> Option<ListAction> {
        None
    }
}

/// Test double: remembers what it was asked to show.
#[derive(Default, Debug)]
pub struct RecordingUi {
    pub last: Option<(CandidateView, Anchor)>,
    pub visible: bool,
    pub shows: usize,
    pub hides: usize,
    /// Set by a test: `show` records the request but reports "not visible", like a popup that could not be drawn.
    pub refuse: bool,
}

impl CandidateUi for RecordingUi {
    fn show(&mut self, view: &CandidateView, anchor: Anchor) -> bool {
        self.last = Some((view.clone(), anchor));
        self.visible = !self.refuse;
        self.shows += 1;
        self.visible
    }

    fn hide(&mut self) {
        self.visible = false;
        self.hides += 1;
    }

    fn is_visible(&self) -> bool {
        self.visible
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn view(rows: usize) -> CandidateView {
        CandidateView {
            rows: (0..rows)
                .map(|i| CandidateRow {
                    label: (i + 1).to_string(),
                    text: format!("row {i}"),
                    detail: "rule · valid".to_string(),
                })
                .collect(),
            selected_in_page: 0,
            page: 0,
            page_count: 1,
        }
    }

    const ANCHOR: Anchor = Anchor {
        x: 100,
        y: 200,
        line_height: 18,
    };

    /// The recording double remembers exactly the view and the anchor it was asked to show, and reports the list as
    /// visible — this is what the controller reads back to know the user can see the candidates.
    #[test]
    fn the_recording_double_remembers_what_it_was_asked_to_show() {
        let mut ui = RecordingUi::default();
        let view = view(3);
        assert!(ui.show(&view, ANCHOR), "a drawable list is visible");
        assert_eq!(ui.last, Some((view.clone(), ANCHOR)));
        assert!(ui.is_visible());
        assert_eq!(ui.shows, 1);
        assert_eq!(ui.hides, 0);
    }

    /// A window that cannot be drawn (refuse) reports "not visible": the caller must treat it like a hidden window
    /// and may not eat a key behind a list nobody sees. The request itself is still recorded.
    #[test]
    fn a_window_that_cannot_be_drawn_reports_not_visible_but_records_the_request() {
        let mut ui = RecordingUi {
            refuse: true,
            ..RecordingUi::default()
        };
        let view = view(2);
        assert!(!ui.show(&view, ANCHOR));
        assert_eq!(ui.last, Some((view, ANCHOR)), "the request is recorded either way");
        assert!(!ui.is_visible());
    }

    /// Hiding is idempotent: the controller calls it after `show` failed, after focus loss and after deactivation, and
    /// each call must count (the transcript uses the counters as evidence of the window lifecycle).
    #[test]
    fn hiding_is_idempotent_and_every_hide_is_counted() {
        let mut ui = RecordingUi::default();
        ui.show(&view(1), ANCHOR);
        ui.hide();
        ui.hide();
        assert!(!ui.is_visible());
        assert_eq!(ui.hides, 2);
    }

    /// A fresh list has no action waiting: `take_action` must not invent one (the controller treats `Some` as a user
    /// or host request that writes text).
    #[test]
    fn a_fresh_list_has_no_action_waiting() {
        let mut ui = RecordingUi::default();
        assert_eq!(ui.take_action(), None);
        ui.show(&view(1), ANCHOR);
        assert_eq!(ui.take_action(), None, "showing the list is not an action");
    }

    /// A window implementation can queue actions that arrive while the text service is busy (a host that calls back
    /// from inside `UpdateUIElement`); the contract says they wait here instead of being lost.
    #[test]
    fn a_window_can_hand_back_actions_that_arrived_while_the_service_was_busy() {
        struct QueueUi {
            pending: Vec<ListAction>,
        }
        impl CandidateUi for QueueUi {
            fn show(&mut self, _: &CandidateView, _: Anchor) -> bool {
                self.pending.push(ListAction::Finalize);
                true
            }
            fn hide(&mut self) {}
            fn is_visible(&self) -> bool {
                true
            }
            fn take_action(&mut self) -> Option<ListAction> {
                if self.pending.is_empty() {
                    None
                } else {
                    Some(self.pending.remove(0))
                }
            }
        }
        let mut ui = QueueUi {
            pending: vec![ListAction::Select(1), ListAction::Take(0), ListAction::Abort],
        };
        assert_eq!(ui.take_action(), Some(ListAction::Select(1)));
        assert_eq!(ui.take_action(), Some(ListAction::Take(0)));
        assert_eq!(ui.take_action(), Some(ListAction::Abort));
        assert_eq!(ui.take_action(), None);
    }

    /// The guard passes the value of the callback through; a panic inside it answers the fallback instead of
    /// unwinding (a panic that leaves the module would cross a COM or `extern "system"` frame and kill the host).
    #[test]
    fn the_guard_passes_values_through_and_turns_a_panic_into_the_fallback() {
        assert_eq!(guard(0, || 7), 7);
        assert!(!guard(false, || panic!("host frame panicked (test)")));
        let got = guard(Some(view(1)), || Some(view(2)));
        assert_eq!(got, Some(view(2)));
        assert_eq!(
            guard(Some(view(1)), || -> Option<CandidateView> { panic!("again (test)") }),
            Some(view(1))
        );
        // the guard stays usable after a panic
        assert_eq!(guard(3, || 4), 4);
    }

    /// The sink that drops every action accepts each action of the protocol and never unwinds.
    #[test]
    fn the_no_sink_drops_every_action_without_unwinding() {
        let sink = no_sink();
        for action in [
            ListAction::Select(0),
            ListAction::Take(0),
            ListAction::Finalize,
            ListAction::Abort,
        ] {
            sink(action);
        }
    }
}
