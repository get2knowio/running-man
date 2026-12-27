//! The command line of the evaluation app.

use rm_protocol::snapshot::IndicatorState;

use crate::demo;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Renderer {
    Glow,
    Wgpu,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Options {
    pub renderer: Renderer,
    /// Seconds between states; `None` shows one state and never changes it.
    pub cycle_seconds: Option<u64>,
    /// The state shown when not cycling.
    pub state: IndicatorState,
    /// A word beside the glyph.
    pub title: bool,
    /// Start with the window open.
    pub show: bool,
    /// Measure what the app costs for this many seconds, starting at once.
    pub measure_seconds: Option<u64>,
    /// Open and close the window this many times by itself, and write down each.
    pub reopen: u32,
    /// Quit when the measurement, or the opening and closing, is done.
    pub quit_after: bool,
    /// Do not write the file, only standard output.
    pub no_log_file: bool,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            renderer: Renderer::Glow,
            cycle_seconds: Some(5),
            state: IndicatorState::Idle,
            title: false,
            show: false,
            measure_seconds: None,
            reopen: 0,
            quit_after: false,
            no_log_file: false,
        }
    }
}

pub const USAGE: &str = "\
Usage: eval-app [options]     (the evaluation gate's menu bar app; shows no real state)

  --renderer glow|wgpu     the window's renderer (wgpu only in a build made with --features wgpu)
  --cycle <seconds>        change state this often (default 5)
  --no-cycle               show one state and do nothing by itself: for measuring idle cost
  --state <name>           the state to show with --no-cycle: idle, busy, draining, held,
                           starting, out_of_contact, needs_you, not_running
  --title                  a word beside the glyph
  --show                   start with the window open
  --measure <seconds>      measure processor time, wake-ups and memory for that long, from the start
  --reopen <n>             open and close the window n times, writing down each
  --quit-after             quit when --measure or --reopen is done
  --no-log-file            print only; do not write ~/.running-man-evaluation/eval-app.log";

fn number(name: &str, value: Option<&String>) -> Result<u64, String> {
    match value.and_then(|text| text.parse::<u64>().ok()) {
        Some(number) if number >= 1 => Ok(number),
        _ => Err(format!("{name} takes a whole number of at least 1.")),
    }
}

pub fn parse(arguments: &[String]) -> Result<Options, String> {
    let mut options = Options::default();
    let mut rest = arguments.iter();
    while let Some(argument) = rest.next() {
        match argument.as_str() {
            "--renderer" => {
                options.renderer = match rest.next().map(String::as_str) {
                    Some("glow") => Renderer::Glow,
                    Some("wgpu") => Renderer::Wgpu,
                    _ => return Err("--renderer takes glow or wgpu.".into()),
                }
            }
            "--cycle" => options.cycle_seconds = Some(number("--cycle", rest.next())?),
            "--no-cycle" => options.cycle_seconds = None,
            "--state" => {
                options.state = rest
                    .next()
                    .and_then(|name| demo::from_name(name))
                    .ok_or_else(|| "--state takes the name of one of the eight states.".to_string())?;
                options.cycle_seconds = None;
            }
            "--title" => options.title = true,
            "--show" => options.show = true,
            "--measure" => options.measure_seconds = Some(number("--measure", rest.next())?),
            "--reopen" => options.reopen = number("--reopen", rest.next())? as u32,
            "--quit-after" => options.quit_after = true,
            "--no-log-file" => options.no_log_file = true,
            // What the Finder adds when it opens an app.
            other if other.starts_with("-psn_") => {}
            other => return Err(format!("Unknown option `{other}`.")),
        }
    }
    Ok(options)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(line: &str) -> Vec<String> {
        line.split_whitespace().map(String::from).collect()
    }

    #[test]
    fn by_default_it_cycles_every_five_seconds_with_the_window_closed() {
        assert_eq!(parse(&[]), Ok(Options::default()));
        let options = Options::default();
        assert_eq!((options.cycle_seconds, options.show, options.renderer), (Some(5), false, Renderer::Glow));
    }

    #[test]
    fn every_option_is_read() {
        let options =
            parse(&words("--renderer wgpu --no-cycle --title --show --measure 600 --reopen 20 --quit-after --no-log-file -psn_0_1"))
                .expect("parses");
        assert_eq!(
            options,
            Options {
                renderer: Renderer::Wgpu,
                cycle_seconds: None,
                state: IndicatorState::Idle,
                title: true,
                show: true,
                measure_seconds: Some(600),
                reopen: 20,
                quit_after: true,
                no_log_file: true,
            }
        );
        // Naming a state holds it.
        let held = parse(&words("--cycle 2 --state needs_you")).expect("parses");
        assert_eq!((held.state, held.cycle_seconds), (IndicatorState::NeedsYou, None));
        assert_eq!(parse(&words("--cycle 2")).expect("parses").cycle_seconds, Some(2));
    }

    #[test]
    fn what_cannot_be_read_is_said() {
        for line in ["--renderer metal", "--cycle 0", "--measure", "--state asleep", "--reopen x", "--frobnicate"] {
            assert!(parse(&words(line)).is_err(), "{line}");
        }
    }
}
