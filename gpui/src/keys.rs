//! What each screen's keys do: the one table that both the list `?` shows and the line at the bottom are made from.
//!
//! A row names actions, not keys. The keys come from `keymap()`, so a key is written once (there) and its meaning
//! once per screen (here): bind another key to an action and both the list and the bottom line show it.

use crate::comment_box::{Newline, Paste};
use crate::*;
use gpui::Keystroke;

/// What is on screen, as far as its keys go.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Screen {
    Board,
    /// An Issue as a document. `from_decision`: Esc and i go back to the decision view, not to the board.
    Issue { from_decision: bool },
    Log,
    Decision(Card),
}

/// The card in the decision view: which of the view's keys do something on it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Card {
    pub backlog: bool,
    /// Not a card to decide or approve (`Decision::note_only`).
    pub note_only: bool,
    /// It shows a report: the checklist, Details, Learning route.
    pub report: bool,
    pub pr: bool,
}

/// One row: the actions, what they do on this screen, and the word for them in the bottom line (None: only `?` lists
/// them).
pub struct Row {
    actions: Vec<Box<dyn gpui::Action>>,
    pub does: &'static str,
    short: Option<&'static str>,
}

macro_rules! row {
    ([$($action:expr),+], $does:expr) => { Row { actions: vec![$(Box::new($action)),+], does: $does, short: None } };
    ([$($action:expr),+], $does:expr, $short:expr) => {
        Row { actions: vec![$(Box::new($action)),+], does: $does, short: Some($short) }
    };
}

impl Row {
    /// The row's keys as people read them, each action's first key first: j k ↓ ↑.
    pub fn keys(&self, bound: &[KeyBinding]) -> Vec<String> {
        let each: Vec<Vec<String>> = self.actions.iter().map(|a| keys_of(a.as_ref(), bound)).collect();
        let longest = each.iter().map(Vec::len).max().unwrap_or(0);
        let mut keys: Vec<String> = vec![];
        for key in (0..longest).flat_map(|nth| each.iter().filter_map(move |k| k.get(nth))) {
            if !keys.contains(key) {
                keys.push(key.clone()); // ctrl-q is bound twice where secondary is ctrl
            }
        }
        keys
    }

    /// The row in the bottom line: each action's first key, and the short word.
    fn hint(&self, bound: &[KeyBinding]) -> Option<String> {
        let first: Vec<String> = self.actions.iter().filter_map(|a| keys_of(a.as_ref(), bound).into_iter().next()).collect();
        self.short.map(|word| format!("{} {word}", first.join("/")))
    }
}

/// The screen's rows, in the order they are listed.
pub fn rows(screen: Screen) -> Vec<Row> {
    let mut rows = match screen {
        Screen::Board => vec![
            row!([SelectNext, SelectPrev], "Next / previous card", "move"),
            row!([PageDown, PageUp], "A page down / up"),
            row!([Top, Bottom], "First / last card"),
            row!([OpenIssue], "Open the card: decide (In review, Blocked, wait for merge), approve (Backlog) or write a note (the rest)", "open"),
            row!([ToggleIssue], "Read the card's Issue", "issue"),
            row!([OpenLog], "Read the run's log", "log"),
            row!([FilterOrFiles], "EVENTS: only this card's / all"),
            row!([OpenBrowser], "Open the PR (or the Issue) in the browser"),
            row!([Reload], "Reload now"),
            row!([Back], "Close this list (the board has no screen to go back to)"),
        ],
        Screen::Issue { from_decision } => {
            let mut rows = scrolling();
            rows.push(row!([OpenBrowser], "Open the PR (or the Issue) in the browser", "browser"));
            rows.push(row!([OpenLog], "Read the run's log (Esc there goes to the board)"));
            rows.push(if from_decision {
                row!([ToggleIssue, Back], "Back to the decision", "back")
            } else {
                row!([Back], "Back to the board", "back")
            });
            rows
        }
        Screen::Log => vec![
            row!([SelectNext, SelectPrev], "Next / previous line", "line"),
            row!([PageDown, PageUp], "A page down / up"),
            row!([Top, Bottom], "Top / bottom", "top/bottom"),
            row!([OpenLog], "Read the log again, from the top"),
            row!([OpenBrowser], "Open the PR (or the Issue) in the browser"),
            row!([Back], "Back to the board", "back"),
        ],
        Screen::Decision(card) => {
            let mut rows = vec![];
            // the buttons name a, s, m and e already, so the bottom line leaves them out
            if card.backlog {
                rows.push(row!([Approve], "Approve (Ready): the card may run now; asks first"));
            } else if !card.note_only {
                rows.push(row!([Approve], "Approve: the PR joins the merge queue; asks first"));
                rows.push(row!([SendBack], "Send back with the box's text; asks first"));
            }
            rows.push(row!([Note], "Note: post the box's text on the Issue"));
            rows.push(row!([EditComment], "Write in the comment box (Esc leaves it)"));
            if !card.note_only {
                rows.push(row!([Confirm, OpenIssue], "Yes, when an action asks (Esc: no)"));
            }
            if card.report {
                rows.push(row!([NextItem, PrevItem], "Next / previous checklist item", "item"));
                rows.push(row!([ToggleTick], "Tick or untick the item"));
                rows.push(row!([FoldDetails], "Open / close Details"));
                rows.push(row!([FoldRoute], "Open / close Learning route"));
            }
            rows.push(row!([FoldComments], "Open / close the comments", "comments"));
            if card.pr {
                rows.push(row!([FilterOrFiles], "Open / close the PR's changed files"));
            }
            rows.push(row!([ToggleIssue], "Read the Issue (the Goal)", "Goal"));
            rows.push(if card.pr {
                row!([OpenBrowser], "Open the PR in the browser")
            } else {
                row!([OpenBrowser], "Open the Issue in the browser")
            });
            rows.push(row!([OpenLog], "Read the run's log (Esc there goes to the board)"));
            rows.push(row!([Reload], "Read the comments from GitHub again"));
            rows.extend(scrolling().into_iter().map(|r| Row { short: None, ..r }));
            rows.push(row!([Back], "Back to the board", "back"));
            rows
        }
    };
    rows.push(row!([ShowKeys], "Open / close this list"));
    rows.push(row!([Quit], "Quit"));
    rows.push(row!([CloseWindow], "Close the window (quits too)"));
    rows
}

fn scrolling() -> Vec<Row> {
    vec![
        row!([SelectNext, SelectPrev], "Scroll down / up", "scroll"),
        row!([PageDown, PageUp], "A page down / up"),
        row!([Top, Bottom], "Top / bottom"),
    ]
}

/// The bottom line of a screen: its few most used keys, then the key that lists them all.
pub fn footer(screen: Screen) -> String {
    let bound = keymap();
    let mut hints: Vec<String> = rows(screen).iter().filter_map(|r| r.hint(&bound)).collect();
    hints.extend(row!([ShowKeys], "", "keys").hint(&bound));
    hints.join(" · ")
}

/// The bottom line while the comment box has focus. No `?` here: it is a letter in the box.
pub fn typing_footer() -> String {
    let bound = keymap();
    [row!([LeaveBox], "", "leave the box (the text stays)"), row!([Newline], "", "new line"), row!([Paste], "", "paste")]
        .iter().filter_map(|r| r.hint(&bound)).collect::<Vec<_>>().join(" · ")
}

fn keys_of(action: &dyn gpui::Action, bound: &[KeyBinding]) -> Vec<String> {
    bound.iter().filter(|b| b.action().partial_eq(action))
        .map(|b| b.keystrokes().iter().map(|k| label(k.inner())).collect::<Vec<_>>().join(" "))
        .collect()
}

/// A key as people read it: `escape` is Esc, `shift-g` is G, `cmd-q` is Cmd-Q.
fn label(k: &Keystroke) -> String {
    let m = &k.modifiers;
    let letter = k.key.chars().count() == 1;
    let held = m.control || m.alt || m.platform;
    let mut out = String::new();
    for (on, name) in [(m.control, "Ctrl-"), (m.alt, "Alt-"),
                       (m.platform, if cfg!(target_os = "macos") { "Cmd-" } else { "Super-" }),
                       (m.shift && (held || !letter), "Shift-")] {
        if on {
            out.push_str(name);
        }
    }
    out.push_str(&match k.key.as_str() {
        "up" => "↑".into(),
        "down" => "↓".into(),
        "space" => "Space".into(),
        "enter" => "Enter".into(),
        "escape" => "Esc".into(),
        "pageup" => "PgUp".into(),
        "pagedown" => "PgDn".into(),
        key if letter && (held || m.shift) => key.to_uppercase(),
        key => key.to_string(),
    });
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn screens() -> Vec<Screen> {
        let mut all = vec![Screen::Board, Screen::Log, Screen::Issue { from_decision: false }, Screen::Issue { from_decision: true }];
        for (backlog, note_only) in [(false, false), (true, false), (false, true)] {
            for (report, pr) in [(false, false), (false, true), (true, false), (true, true)] {
                if !(note_only && report) { // a card not to decide shows no report
                    all.push(Screen::Decision(Card { backlog, note_only, report, pr }));
                }
            }
        }
        all
    }

    fn row_with<'a>(rows: &'a [Row], bound: &[KeyBinding], key: &str) -> Option<&'a Row> {
        rows.iter().find(|r| r.keys(bound).iter().any(|k| k == key))
    }

    #[test]
    fn every_screen_lists_esc_q_and_the_list_itself() {
        let bound = keymap();
        for s in screens() {
            let rows = rows(s);
            for (key, action) in [("Esc", &Back as &dyn gpui::Action), ("q", &Quit), ("?", &ShowKeys)] {
                let row = row_with(&rows, &bound, key).unwrap_or_else(|| panic!("{s:?} has no {key}"));
                assert!(row.actions.iter().any(|a| a.partial_eq(action)), "{s:?}: {key}");
            }
        }
    }

    #[test]
    fn a_screen_lists_each_key_once_and_only_bound_ones() {
        let bound = keymap();
        for s in screens() {
            let mut seen = BTreeSet::new();
            for row in rows(s) {
                assert!(!row.does.is_empty());
                for a in &row.actions {
                    assert!(!keys_of(a.as_ref(), &bound).is_empty(), "{s:?}: {} has no key", a.name());
                }
                for key in row.keys(&bound) {
                    assert!(seen.insert(key.clone()), "{s:?} lists {key} twice");
                }
            }
        }
    }

    #[test]
    fn every_key_of_the_board_is_listed_on_some_screen() {
        let listed: Vec<Row> = screens().into_iter().flat_map(rows).collect();
        // LeaveBox and the box's own keys work in the comment box only, which types ? instead
        let in_the_box = gpui::KeyBindingContextPredicate::parse(comment_box::CONTEXT).unwrap();
        for b in keymap().iter().filter(|b| b.predicate().is_none_or(|p| *p != in_the_box)) {
            assert!(listed.iter().any(|r| r.actions.iter().any(|a| a.partial_eq(b.action()))), "{} is not listed", b.action().name());
        }
    }

    #[test]
    fn the_bottom_line_has_three_or_four_keys_and_the_list() {
        for s in screens() {
            let line = footer(s);
            let hints: Vec<&str> = line.split(" · ").collect();
            assert!((4..=5).contains(&hints.len()), "{s:?}: {line}");
            assert_eq!(hints.last(), Some(&"? keys"));
            assert!(line.chars().count() <= 60, "too long for one line at 440pt: {line}");
        }
        assert_eq!(footer(Screen::Board), "j/k move · Enter open · i issue · l log · ? keys");
        assert!(!typing_footer().contains('?')); // a letter there
    }

    #[test]
    fn a_card_lists_only_the_actions_that_apply_to_it() {
        let bound = keymap();
        let has = |card, key| row_with(&rows(Screen::Decision(card)), &bound, key).is_some();
        let review = Card { backlog: false, note_only: false, report: true, pr: true };
        let backlog = Card { backlog: true, report: false, pr: false, ..review };
        let note = Card { note_only: true, report: false, ..review };
        assert!(["a", "s", "m", "x", "f"].iter().all(|k| has(review, k)));
        assert!(has(backlog, "a") && has(backlog, "m") && !has(backlog, "s") && !has(backlog, "x") && !has(backlog, "f"));
        assert!(has(note, "m") && !has(note, "a") && !has(note, "s") && !has(note, "y"));
    }

    #[test]
    fn keys_read_as_people_write_them() {
        let read = |k: &str| label(&Keystroke::parse(k).unwrap());
        for (key, shown) in [("j", "j"), ("shift-g", "G"), ("escape", "Esc"), ("pagedown", "PgDn"), ("?", "?"),
                             ("ctrl-q", "Ctrl-Q"), ("shift-enter", "Shift-Enter")] {
            assert_eq!(read(key), shown);
        }
        assert_eq!(rows(Screen::Board)[0].keys(&keymap()), ["j", "k", "↓", "↑"]);
    }
}
