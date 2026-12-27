//! What the app counts and measures about itself, as plain arithmetic on
//! figures handed in — so that it is the same code under test and on the Mac.

use eval_native::Usage;
use rm_protocol::recovery::SLEEP_THRESHOLD_MS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Counters {
    /// Times the app's logic ran: every wake of the main thread that reached the app.
    pub logic: u64,
    /// Times the window's contents were built and painted.
    pub ui: u64,
    pub opened: u32,
    pub closed: u32,
    pub menu_choices: u32,
    pub state_changes: u32,
}

/// Hundredths of a percent of one core: processor microseconds over elapsed milliseconds.
pub fn share_of_one_core(cpu_us: u64, elapsed_ms: u64) -> u64 {
    cpu_us * 10 / elapsed_ms.max(1)
}

fn per_second(count: u64, elapsed_ms: u64) -> String {
    let hundredths = count * 100_000 / elapsed_ms.max(1);
    format!("{}.{:02}", hundredths / 100, hundredths % 100)
}

/// One measurement of what the app costs over a period (E-08).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Measurement {
    began_ms: u64,
    usage: Option<Usage>,
    counters: Counters,
    /// What the app was doing: window shown or hidden, cycling or not.
    setting: String,
}

impl Measurement {
    pub fn begin(awake_ms: u64, usage: Option<Usage>, counters: Counters, setting: String) -> Self {
        Self { began_ms: awake_ms, usage, counters, setting }
    }

    pub fn finish(&self, awake_ms: u64, usage: Option<Usage>, counters: Counters) -> Vec<String> {
        let elapsed = awake_ms.saturating_sub(self.began_ms);
        let mut lines = vec![format!("MEASURED over {}.{} s — {}", elapsed / 1000, elapsed % 1000 / 100, self.setting)];
        match (self.usage, usage) {
            (Some(before), Some(after)) => {
                let used = after.since(&before);
                let share = share_of_one_core(used.cpu_us, elapsed);
                lines.push(format!("  processor time: {} ms = {}.{:02} % of one core", used.cpu_us / 1000, share / 100, share % 100));
                lines.push(format!(
                    "  gave up the processor {} times ({} a second); had it taken away {} times",
                    used.voluntary_switches,
                    per_second(used.voluntary_switches, elapsed),
                    used.involuntary_switches
                ));
                lines.push(format!("  largest resident size so far: {} KiB", after.max_rss_kib));
            }
            _ => lines.push("  processor time: not available on this system".into()),
        }
        let (logic, ui) = (counters.logic - self.counters.logic, counters.ui - self.counters.ui);
        lines.push(format!(
            "  the app's logic ran {logic} times ({} a second); the window was painted {ui} times",
            per_second(logic, elapsed)
        ));
        lines.push(format!("  state changes shown meanwhile: {}", counters.state_changes - self.counters.state_changes));
        lines
    }
}

/// The comparison the engine makes, for the app's own record: the wall clock
/// running more than 30 s ahead of the awake clock between two looks is a sleep.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SleepWatch {
    wall_ms: u64,
    awake_ms: u64,
}

impl SleepWatch {
    pub fn new(wall_ms: u64, awake_ms: u64) -> Self {
        Self { wall_ms, awake_ms }
    }

    /// How long the Mac slept since the last look, if it did.
    pub fn look(&mut self, wall_ms: u64, awake_ms: u64) -> Option<u64> {
        let apart = wall_ms.saturating_sub(self.wall_ms).saturating_sub(awake_ms.saturating_sub(self.awake_ms));
        (self.wall_ms, self.awake_ms) = (wall_ms, awake_ms);
        (apart > SLEEP_THRESHOLD_MS).then_some(apart)
    }
}

/// Opening the window by itself, some number of times (E-03).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Reopening {
    pub looked: u32,
    pub in_front: u32,
}

impl Reopening {
    /// One look at the window a moment after it was opened. `None` where the system does not say.
    pub fn record(&mut self, focused: Option<bool>, occluded: Option<bool>) -> String {
        self.looked += 1;
        if focused == Some(true) {
            self.in_front += 1;
        }
        let said = |value: Option<bool>| match value {
            Some(true) => "yes",
            Some(false) => "no",
            None => "not reported",
        };
        format!(
            "window opened, look {}: has the keyboard focus: {}; covered or not on screen: {}",
            self.looked,
            said(focused),
            said(occluded)
        )
    }

    pub fn summary(&self) -> String {
        format!("OPENED {} times; had the keyboard focus a moment later: {} of {}", self.looked, self.in_front, self.looked)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_measurement_reports_differences_over_the_period() {
        let before = Usage { cpu_us: 1_000_000, max_rss_kib: 40_000, voluntary_switches: 100, involuntary_switches: 10 };
        let after = Usage { cpu_us: 1_420_000, max_rss_kib: 48_500, voluntary_switches: 310, involuntary_switches: 12 };
        let counted = Counters { logic: 7, ui: 3, state_changes: 2, ..Counters::default() };
        let measurement = Measurement::begin(5_000, Some(before), counted, "window hidden, not cycling".into());
        let later = Counters { logic: 9, ui: 3, state_changes: 2, ..Counters::default() };
        assert_eq!(
            measurement.finish(605_000, Some(after), later),
            [
                "MEASURED over 600.0 s — window hidden, not cycling",
                "  processor time: 420 ms = 0.07 % of one core",
                "  gave up the processor 210 times (0.35 a second); had it taken away 2 times",
                "  largest resident size so far: 48500 KiB",
                "  the app's logic ran 2 times (0.00 a second); the window was painted 0 times",
                "  state changes shown meanwhile: 0",
            ]
        );
        // One whole core for the whole time is 100 %.
        assert_eq!(share_of_one_core(600_000_000, 600_000), 10_000);
        assert_eq!(measurement.finish(605_000, None, later)[1], "  processor time: not available on this system");
    }

    #[test]
    fn the_wall_clock_running_alone_is_a_sleep_and_is_said_once() {
        let mut watch = SleepWatch::new(1_000_000, 0);
        assert_eq!(watch.look(1_005_000, 5_000), None);
        // Two minutes pass that the awake clock did not see.
        assert_eq!(watch.look(1_130_000, 10_000), Some(120_000));
        assert_eq!(watch.look(1_135_000, 15_000), None);
        // Thirty seconds or less is not one.
        assert_eq!(watch.look(1_170_000, 20_000), None);
        // A wall clock set backwards is not one either.
        assert_eq!(watch.look(1_000_000, 25_000), None);
    }

    #[test]
    fn each_opening_is_written_down_and_counted() {
        let mut reopening = Reopening::default();
        assert_eq!(
            reopening.record(Some(true), Some(false)),
            "window opened, look 1: has the keyboard focus: yes; covered or not on screen: no"
        );
        reopening.record(Some(false), None);
        reopening.record(None, Some(true));
        assert_eq!(reopening.summary(), "OPENED 3 times; had the keyboard focus a moment later: 1 of 3");
    }
}
