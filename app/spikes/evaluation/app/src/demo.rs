//! What the evaluation shows: the eight indicator states in turn, with sample
//! words from the design's table. No engine is involved.

use rm_protocol::snapshot::IndicatorState;

pub const STATES: [IndicatorState; 8] = [
    IndicatorState::Idle,
    IndicatorState::Busy,
    IndicatorState::Draining,
    IndicatorState::Held,
    IndicatorState::Starting,
    IndicatorState::OutOfContact,
    IndicatorState::NeedsYou,
    IndicatorState::NotRunning,
];

/// As the snapshot spells it.
pub fn name(state: IndicatorState) -> &'static str {
    match state {
        IndicatorState::NotRunning => "not_running",
        IndicatorState::NeedsYou => "needs_you",
        IndicatorState::OutOfContact => "out_of_contact",
        IndicatorState::Starting => "starting",
        IndicatorState::Draining => "draining",
        IndicatorState::Held => "held",
        IndicatorState::Busy => "busy",
        IndicatorState::Idle => "idle",
    }
}

pub fn from_name(name_given: &str) -> Option<IndicatorState> {
    STATES.into_iter().find(|state| name(*state) == name_given)
}

/// The first line of the menu, and what a screen reader is given for the item.
pub fn text(state: IndicatorState) -> &'static str {
    match state {
        IndicatorState::NotRunning => "Worker not running",
        IndicatorState::NeedsYou => "Needs you: the container engine is not answering",
        IndicatorState::OutOfContact => "Out of contact since 09:15",
        IndicatorState::Starting => "Starting…",
        IndicatorState::Draining => "Draining: 1 left (paused on this Mac)",
        IndicatorState::Held => "Paused on this Mac",
        IndicatorState::Busy => "Busy: 1 job",
        IndicatorState::Idle => "Idle: 2 runners ready",
    }
}

/// One word, for beside the glyph when asked for.
pub fn short(state: IndicatorState) -> &'static str {
    match state {
        IndicatorState::NotRunning => "Off",
        IndicatorState::NeedsYou => "Needs you",
        IndicatorState::OutOfContact => "No contact",
        IndicatorState::Starting => "Starting",
        IndicatorState::Draining => "Draining",
        IndicatorState::Held => "Paused",
        IndicatorState::Busy => "Busy",
        IndicatorState::Idle => "Idle",
    }
}

/// The glyph in words: what a person compares a screenshot with.
pub fn shape(state: IndicatorState) -> &'static str {
    match state {
        IndicatorState::NotRunning => "circle with a diagonal stroke",
        IndicatorState::NeedsYou => "triangle with an exclamation mark",
        IndicatorState::OutOfContact => "circle broken in two",
        IndicatorState::Starting => "three dots",
        IndicatorState::Draining => "circle with a down arrow",
        IndicatorState::Held => "two vertical bars",
        IndicatorState::Busy => "filled circle with a play triangle cut out",
        IndicatorState::Idle => "open circle",
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use super::*;

    #[test]
    fn eight_states_each_with_its_own_words_and_shape() {
        assert_eq!(STATES.iter().map(|state| name(*state)).collect::<HashSet<_>>().len(), 8);
        assert_eq!(STATES.iter().map(|state| text(*state)).collect::<HashSet<_>>().len(), 8);
        assert_eq!(STATES.iter().map(|state| short(*state)).collect::<HashSet<_>>().len(), 8);
        assert_eq!(STATES.iter().map(|state| shape(*state)).collect::<HashSet<_>>().len(), 8);
        for state in STATES {
            assert!(text(state).chars().count() <= 80);
            assert_eq!(from_name(name(state)), Some(state));
            // The name is the snapshot's own spelling.
            assert_eq!(serde_json_name(state), name(state));
        }
        assert_eq!(from_name("asleep"), None);
    }

    fn serde_json_name(state: IndicatorState) -> String {
        // `IndicatorState` serialises as a bare string; its `Debug` form is the same word in another case.
        let debug = format!("{state:?}");
        let mut snake = String::new();
        for (index, letter) in debug.chars().enumerate() {
            if letter.is_uppercase() && index > 0 {
                snake.push('_');
            }
            snake.extend(letter.to_lowercase());
        }
        snake
    }
}
