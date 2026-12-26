//! The status item and what AppKit knows, as the window's code sees them.
//! Created and used on the main thread only.

use rm_protocol::snapshot::IndicatorState;

/// A choice in the status item's menu.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    OpenWindow,
    HideWindow,
    WriteObservations,
    Measure(u64),
    ToggleCycling,
    Quit,
}

/// The menu, top to bottom, below the state's line. `None` is a separator.
pub const MENU: [Option<(Action, &str)>; 9] = [
    Some((Action::OpenWindow, "Open Window")),
    Some((Action::HideWindow, "Hide Window")),
    None,
    Some((Action::WriteObservations, "Write Down What Is Observed")),
    Some((Action::Measure(60), "Measure Idle Cost for 1 Minute")),
    Some((Action::Measure(600), "Measure Idle Cost for 10 Minutes")),
    Some((Action::ToggleCycling, "Stop or Resume Changing State")),
    None,
    Some((Action::Quit, "Quit Evaluation")),
];

impl Action {
    /// What the menu item is called inside the program.
    pub fn id(self) -> String {
        match self {
            Action::OpenWindow => "open".into(),
            Action::HideWindow => "hide".into(),
            Action::WriteObservations => "observations".into(),
            Action::Measure(seconds) => format!("measure-{seconds}"),
            Action::ToggleCycling => "cycling".into(),
            Action::Quit => "quit".into(),
        }
    }

    pub fn from_id(id: &str) -> Option<Action> {
        MENU.iter().flatten().map(|(action, _)| *action).find(|action| action.id() == id)
    }
}

/// What AppKit says, as words for the record. `None` where it was not asked or does not say.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Seen {
    /// Displays attached.
    pub displays: Option<usize>,
    /// "Displays have separate Spaces".
    pub separate_spaces: Option<bool>,
    /// The app's effective appearance, by AppKit's name.
    pub app_appearance: Option<String>,
    /// The status item's: what the menu bar it sits in looks like.
    pub item_appearance: Option<String>,
    /// `accessory` is what keeps the app out of the Dock.
    pub activation_policy: Option<String>,
    /// Where the status item is on screen: what to cut a screenshot to.
    pub item_rect: Option<String>,
}

impl Seen {
    pub fn lines(&self) -> Vec<String> {
        fn said<T: ToString>(value: &Option<T>) -> String {
            value.as_ref().map(ToString::to_string).unwrap_or_else(|| "not reported".into())
        }
        vec![
            format!("displays attached: {}", said(&self.displays)),
            format!("displays have separate Spaces: {}", said(&self.separate_spaces)),
            format!("appearance of the app: {}", said(&self.app_appearance)),
            format!("appearance of the menu bar item: {}", said(&self.item_appearance)),
            format!("activation policy: {}", said(&self.activation_policy)),
            format!("the item on screen (x, y, width, height in pixels): {}", said(&self.item_rect)),
        ]
    }
}

pub trait Shell {
    /// Draws the state on the status item: its glyph, the first line of its menu, its spoken title, and a word beside it if asked.
    fn show(&mut self, state: IndicatorState, text: &str, word: Option<&str>) -> Result<(), String>;
    fn seen(&self) -> Seen;
    /// What draws the status item, for the record.
    fn describe(&self) -> String;
}

/// Where there is no menu bar: the window's code still runs.
pub struct NoShell;

impl Shell for NoShell {
    fn show(&mut self, _state: IndicatorState, _text: &str, _word: Option<&str>) -> Result<(), String> {
        Ok(())
    }
    fn seen(&self) -> Seen {
        Seen::default()
    }
    fn describe(&self) -> String {
        "none: this system has no status item in this evaluation".into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_menu_item_has_its_own_id_that_reads_back() {
        let actions: Vec<Action> = MENU.iter().flatten().map(|(action, _)| *action).collect();
        assert_eq!(actions.len(), 7);
        for action in &actions {
            assert_eq!(Action::from_id(&action.id()), Some(*action));
        }
        assert_eq!(Action::from_id("measure-600"), Some(Action::Measure(600)));
        assert_eq!(Action::from_id("measure-7"), None);
        assert_eq!(Action::from_id("state"), None);
        // Open and quit are there, by name.
        assert!(MENU.iter().flatten().any(|(action, label)| *action == Action::OpenWindow && *label == "Open Window"));
        assert!(MENU.iter().flatten().any(|(action, label)| *action == Action::Quit && label.starts_with("Quit")));
    }

    #[test]
    fn what_was_not_reported_is_said_to_be_so() {
        let lines = Seen { displays: Some(2), separate_spaces: Some(true), ..Seen::default() }.lines();
        assert_eq!(lines[0], "displays attached: 2");
        assert_eq!(lines[1], "displays have separate Spaces: true");
        assert_eq!(lines[2], "appearance of the app: not reported");
    }
}
