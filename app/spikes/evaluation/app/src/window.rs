//! The app itself: an `eframe` window that starts hidden, hides instead of
//! closing, and goes on handling what arrives — menu choices, state changes
//! from a background thread, the ends of measurements — whether or not the
//! window is shown. Everything it notices goes to the journal.

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::{Duration, Instant};

use eframe::egui;
use eval_native::Usage;
use rm_protocol::snapshot::IndicatorState;

use crate::demo::{self, STATES};
use crate::journal::{self, Journal};
use crate::observe::{Counters, Measurement, Reopening, SleepWatch};
use crate::options::{Options, Renderer};
use crate::shell::{Action, Seen, Shell};

/// What reaches the main thread from elsewhere.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Event {
    /// A menu item was chosen.
    Chosen(Action),
    /// The background thread asks for the next state; `sent` is when it asked.
    NextState {
        index: usize,
        sent: Instant,
    },
    /// The clocks say the Mac slept for this many milliseconds.
    Slept(u64),
    MeasureDone,
    /// A moment after the window was opened by itself: write down how it stands.
    LookAtWindow,
    ReopenDone,
}

/// Delivers an event to the main thread after a delay, and wakes it.
pub type After = Box<dyn Fn(u64, Event)>;

pub struct Parts {
    pub shell: Box<dyn Shell>,
    pub events: Receiver<Event>,
    pub after: After,
    pub journal: Journal,
    pub options: Options,
    pub cycling: Arc<AtomicBool>,
    /// Milliseconds on a clock that stops while the Mac sleeps.
    pub awake_ms: Box<dyn Fn() -> u64>,
    pub usage: Box<dyn Fn() -> Option<Usage>>,
}

pub struct Spike {
    parts: Parts,
    pub counters: Counters,
    pub shown: bool,
    pub quitting: bool,
    pub state: IndicatorState,
    measurement: Option<Measurement>,
    reopening: Reopening,
    seen: Seen,
    /// A control for the keyboard and the screen reader to operate (E-07); it changes nothing else.
    limit: u8,
    word_beside_glyph: bool,
}

fn yes_no(value: bool) -> &'static str {
    if value { "yes" } else { "no" }
}

/// What can be said about where the program is, from its path alone (E-13).
pub fn about_path(executable: &Path) -> Vec<String> {
    let path = executable.to_string_lossy();
    vec![
        format!("this program: {path}"),
        format!("inside an app bundle: {}", yes_no(path.contains(".app/Contents/MacOS/"))),
        format!("path is a translocated copy (contains /AppTranslocation/): {}", yes_no(path.contains("/AppTranslocation/"))),
        format!("path is on a mounted volume (starts with /Volumes/): {}", yes_no(path.starts_with("/Volumes/"))),
        format!("path is under an Applications folder: {}", yes_no(path.contains("/Applications/"))),
    ]
}

impl Spike {
    pub fn new(parts: Parts) -> Self {
        let (state, word) = (parts.options.state, parts.options.title);
        Self {
            parts,
            counters: Counters::default(),
            shown: false,
            quitting: false,
            state,
            measurement: None,
            reopening: Reopening::default(),
            seen: Seen::default(),
            limit: 2,
            word_beside_glyph: word,
        }
    }

    fn note(&self, line: impl AsRef<str>) {
        self.parts.journal.note(line);
    }

    fn setting(&self) -> String {
        format!(
            "window {}, {}",
            if self.shown { "shown" } else { "hidden" },
            if self.parts.cycling.load(Ordering::Relaxed) { "changing state by itself" } else { "not changing state" }
        )
    }

    fn draw_state(&mut self) {
        let word = self.word_beside_glyph.then(|| demo::short(self.state));
        if let Err(problem) = self.parts.shell.show(self.state, demo::text(self.state), word) {
            self.note(format!("the status item could not be updated: {problem}"));
        }
    }

    /// Once, when the app has been created.
    pub fn start(&mut self, ctx: &egui::Context) {
        self.note(format!("status item drawn by: {}", self.parts.shell.describe()));
        self.draw_state();
        self.note(format!("state `{}` ({}): {}", demo::name(self.state), demo::shape(self.state), demo::text(self.state)));
        self.look();
        self.note(format!("started with the window hidden; {}", self.setting()));
        if self.parts.options.show {
            self.open(ctx, "the --show option");
        } else {
            // `eframe` shows its window once it has painted a first frame, whatever the builder said.
            // This command is applied right after that, so the window does not stay.
            ctx.send_viewport_cmd(egui::ViewportCommand::Visible(false));
        }
        if let Some(seconds) = self.parts.options.measure_seconds {
            self.begin_measurement(seconds);
        }
        let times = self.parts.options.reopen;
        for round in 0..u64::from(times) {
            let at = 1000 + round * 2000;
            (self.parts.after)(at, Event::Chosen(Action::OpenWindow));
            (self.parts.after)(at + 700, Event::LookAtWindow);
            (self.parts.after)(at + 1000, Event::Chosen(Action::HideWindow));
        }
        if times > 0 {
            (self.parts.after)(1000 + u64::from(times) * 2000, Event::ReopenDone);
        }
    }

    fn open(&mut self, ctx: &egui::Context, by: &str) {
        ctx.send_viewport_cmd(egui::ViewportCommand::Visible(true));
        ctx.send_viewport_cmd(egui::ViewportCommand::Focus);
        self.shown = true;
        self.counters.opened += 1;
        self.note(format!("window opened by {by} (opened {} times so far)", self.counters.opened));
    }

    fn hide(&mut self, ctx: &egui::Context, by: &str) {
        ctx.send_viewport_cmd(egui::ViewportCommand::Visible(false));
        self.shown = false;
        self.counters.closed += 1;
        self.note(format!("window hidden by {by} (hidden {} times so far); the app goes on", self.counters.closed));
    }

    fn quit(&mut self, ctx: &egui::Context, why: &str) {
        self.quitting = true;
        self.note(format!("quitting: {why}"));
        ctx.send_viewport_cmd(egui::ViewportCommand::Close);
    }

    fn begin_measurement(&mut self, seconds: u64) {
        let setting = self.setting();
        self.note(format!("measuring for {seconds} s — {setting}. Leave the app alone until MEASURED appears."));
        self.measurement = Some(Measurement::begin((self.parts.awake_ms)(), (self.parts.usage)(), self.counters, setting));
        (self.parts.after)(seconds * 1000, Event::MeasureDone);
    }

    /// Writes down what AppKit says wherever it differs from the last look.
    fn look(&mut self) {
        let now = self.parts.shell.seen();
        if now != self.seen {
            for (line, before) in now.lines().iter().zip(self.seen.lines()) {
                if *line != before {
                    self.note(line);
                }
            }
            self.seen = now;
        }
    }

    fn write_observations(&mut self) {
        self.note("OBSERVED NOW:");
        for line in self.parts.shell.seen().lines() {
            self.note(format!("  {line}"));
        }
        let counters = self.counters;
        self.note(format!("  {}; state `{}`", self.setting(), demo::name(self.state)));
        self.note(format!(
            "  window opened {} times, hidden {} times; menu choices received {}; state changes shown {}",
            counters.opened, counters.closed, counters.menu_choices, counters.state_changes
        ));
        self.note(format!("  the app's logic has run {} times; the window has been painted {} times", counters.logic, counters.ui));
        if let Some(usage) = (self.parts.usage)() {
            self.note(format!("  processor time so far: {} ms; largest resident size: {} KiB", usage.cpu_us / 1000, usage.max_rss_kib));
        }
    }

    pub fn handle(&mut self, ctx: &egui::Context, event: Event) {
        match event {
            Event::Chosen(action) => {
                // The ones the app sends itself while opening and closing are not the person's.
                self.counters.menu_choices += 1;
                match action {
                    Action::OpenWindow => self.open(ctx, "a menu choice or the app itself"),
                    Action::HideWindow => self.hide(ctx, "a menu choice or the app itself"),
                    Action::WriteObservations => self.write_observations(),
                    Action::Measure(seconds) => self.begin_measurement(seconds),
                    Action::ToggleCycling => {
                        let cycling = !self.parts.cycling.load(Ordering::Relaxed);
                        self.parts.cycling.store(cycling, Ordering::Relaxed);
                        self.note(format!("menu: changing state by itself is now {}", if cycling { "on" } else { "off" }));
                    }
                    Action::Quit => self.quit(ctx, "chosen in the menu"),
                }
            }
            Event::NextState { index, sent } => {
                self.state = STATES[index % STATES.len()];
                self.draw_state();
                self.counters.state_changes += 1;
                self.note(format!(
                    "state {} of {} `{}` ({}) drawn {} ms after the background thread asked; window {}",
                    index % STATES.len() + 1,
                    STATES.len(),
                    demo::name(self.state),
                    demo::shape(self.state),
                    sent.elapsed().as_millis(),
                    if self.shown { "shown" } else { "hidden" }
                ));
            }
            Event::Slept(ms) => self
                .note(format!("WOKE: the clocks say this Mac slept about {} s; this line was written by the app after waking", ms / 1000)),
            Event::MeasureDone => {
                if let Some(measurement) = self.measurement.take() {
                    for line in measurement.finish((self.parts.awake_ms)(), (self.parts.usage)(), self.counters) {
                        self.note(line);
                    }
                }
                if self.parts.options.quit_after && self.parts.options.reopen == 0 {
                    self.quit(ctx, "the measurement is done (--quit-after)");
                }
            }
            Event::LookAtWindow => {
                let (focused, occluded) = ctx.input(|input| (input.viewport().focused, input.viewport().occluded));
                let line = self.reopening.record(focused, occluded);
                self.note(line);
            }
            Event::ReopenDone => {
                self.note(self.reopening.summary());
                if self.parts.options.quit_after && self.measurement.is_none() {
                    self.quit(ctx, "the opening and closing is done (--quit-after)");
                }
            }
        }
    }

    /// Every time the main thread reaches the app, with or without a window on screen.
    pub fn run_logic(&mut self, ctx: &egui::Context, close_requested: bool) {
        self.counters.logic += 1;
        if close_requested && !self.quitting {
            // The close button hides the window; the process and the status item live on.
            ctx.send_viewport_cmd(egui::ViewportCommand::CancelClose);
            self.hide(ctx, "its close button");
        }
        while let Ok(event) = self.parts.events.try_recv() {
            self.handle(ctx, event);
        }
        self.look();
    }

    fn paint(&mut self, ui: &mut egui::Ui) {
        self.counters.ui += 1;
        ui.heading("Running Man — evaluation");
        ui.label("This window shows no real state. It exists to be opened, closed, read aloud and measured.");
        ui.separator();
        ui.horizontal(|ui| {
            // Colour is the third way the state is told, never the only one.
            let colour = match self.state {
                IndicatorState::Idle | IndicatorState::Busy => egui::Color32::from_rgb(0x2e, 0x9e, 0x4f),
                IndicatorState::NeedsYou | IndicatorState::NotRunning => egui::Color32::from_rgb(0xc6, 0x3d, 0x2f),
                _ => egui::Color32::from_rgb(0xb5, 0x89, 0x00),
            };
            ui.colored_label(colour, "●");
            ui.strong(demo::short(self.state));
        });
        ui.label(format!("{} (glyph: {})", demo::text(self.state), demo::shape(self.state)));
        ui.separator();
        let before = self.limit;
        ui.add(egui::Slider::new(&mut self.limit, 1..=8).text("Local maximum (does nothing here)"));
        if self.limit != before {
            self.note(format!("window: the slider was moved from {before} to {}", self.limit));
        }
        if ui.checkbox(&mut self.word_beside_glyph, "Show a word beside the glyph in the menu bar").changed() {
            self.note(format!("window: word beside the glyph {}", if self.word_beside_glyph { "on" } else { "off" }));
            self.draw_state();
        }
        ui.horizontal(|ui| {
            if ui.button("Write down what is observed").clicked() {
                self.write_observations();
            }
            if ui.button("Measure idle cost for 1 minute").clicked() {
                self.begin_measurement(60);
            }
            if ui.button("Hide this window").clicked() {
                self.hide(ui.ctx(), "its Hide button");
            }
        });
        ui.separator();
        ui.label(format!(
            "Opened {} times, hidden {} times. Logic has run {} times, the window painted {} times.",
            self.counters.opened, self.counters.closed, self.counters.logic, self.counters.ui
        ));
        ui.label("Latest observations (all of them are in ~/.running-man-evaluation/eval-app.log):");
        egui::ScrollArea::vertical().stick_to_bottom(true).show(ui, |ui| {
            for line in self.parts.journal.recent(12) {
                ui.monospace(line);
            }
        });
    }
}

impl eframe::App for Spike {
    fn logic(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        let close_requested = ctx.input(|input| input.viewport().close_requested());
        self.run_logic(ctx, close_requested);
    }

    fn ui(&mut self, ui: &mut egui::Ui, _frame: &mut eframe::Frame) {
        egui::CentralPanel::default().show(ui, |ui| self.paint(ui));
    }
}

/// Makes the status item, on the main thread, once the event loop is running.
pub type MakeShell = Box<dyn FnOnce(&egui::Context, Sender<Event>, &Options) -> Result<Box<dyn Shell>, String>>;

/// Runs the app until it quits. `prepare` may adjust how the event loop is built (the accessory policy on macOS).
pub fn run(
    options: Options,
    executable: &Path,
    home: &Path,
    make_shell: MakeShell,
    prepare: impl FnOnce(&mut eframe::NativeOptions),
) -> Result<(), String> {
    let log = (!options.no_log_file).then(|| journal::default_path(home));
    let journal = Journal::open(log.as_deref(), true);
    journal.note(format!("eval-app started, pid {}, options: {options:?}", std::process::id()));
    for line in about_path(executable) {
        journal.note(line);
    }
    let renderer = match options.renderer {
        Renderer::Glow => eframe::Renderer::Glow,
        #[cfg(feature = "wgpu")]
        Renderer::Wgpu => eframe::Renderer::Wgpu,
        #[cfg(not(feature = "wgpu"))]
        Renderer::Wgpu => return Err("This build has no wgpu renderer. Build with `cargo build --release --features wgpu`.".into()),
    };
    journal.note(format!("renderer: {:?}", options.renderer));
    let mut native = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default().with_title("Running Man evaluation").with_inner_size([520.0, 480.0]).with_visible(false),
        renderer,
        ..Default::default()
    };
    prepare(&mut native);

    let created = journal.clone();
    let result = eframe::run_native(
        "Running Man evaluation",
        native,
        Box::new(move |creation| {
            let ctx = creation.egui_ctx.clone();
            let (sender, events) = channel::<Event>();
            let shell = make_shell(&ctx, sender.clone(), &options)?;
            let started = Instant::now();
            let cycling = Arc::new(AtomicBool::new(options.cycle_seconds.is_some()));

            // The only thing that runs by itself: asks for the next state, and compares the clocks.
            // With --no-cycle there is no such thread, and nothing wakes the app but the system and the person.
            if let Some(seconds) = options.cycle_seconds {
                let (ctx, sender, cycling) = (ctx.clone(), sender.clone(), cycling.clone());
                std::thread::spawn(move || {
                    let mut watch = SleepWatch::new(journal::wall_ms(), 0);
                    let mut index = 0;
                    loop {
                        std::thread::sleep(Duration::from_secs(seconds));
                        if let Some(slept) = watch.look(journal::wall_ms(), started.elapsed().as_millis() as u64) {
                            let _ = sender.send(Event::Slept(slept));
                        }
                        if cycling.load(Ordering::Relaxed) {
                            index += 1;
                            let _ = sender.send(Event::NextState { index, sent: Instant::now() });
                        }
                        ctx.request_repaint();
                    }
                });
            }
            let after: After = {
                let ctx = ctx.clone();
                Box::new(move |ms, event| {
                    let (ctx, sender) = (ctx.clone(), sender.clone());
                    std::thread::spawn(move || {
                        std::thread::sleep(Duration::from_millis(ms));
                        let _ = sender.send(event);
                        ctx.request_repaint();
                    });
                })
            };
            let mut spike = Spike::new(Parts {
                shell,
                events,
                after,
                journal: created,
                options,
                cycling,
                awake_ms: Box::new(move || started.elapsed().as_millis() as u64),
                usage: Box::new(eval_native::own_usage),
            });
            spike.start(&ctx);
            Ok(Box::new(spike))
        }),
    );
    journal.note("eval-app ended");
    result.map_err(|error| format!("The window could not be run: {error}"))
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::rc::Rc;

    use super::*;
    use crate::shell::NoShell;

    type Shown = Rc<RefCell<Vec<(IndicatorState, String, Option<String>)>>>;

    struct Recording(Shown, Rc<RefCell<Seen>>);

    impl Shell for Recording {
        fn show(&mut self, state: IndicatorState, text: &str, word: Option<&str>) -> Result<(), String> {
            self.0.borrow_mut().push((state, text.to_string(), word.map(String::from)));
            Ok(())
        }
        fn seen(&self) -> Seen {
            self.1.borrow().clone()
        }
        fn describe(&self) -> String {
            "a recording".into()
        }
    }

    struct Bench {
        spike: Spike,
        ctx: egui::Context,
        journal: Journal,
        sender: Sender<Event>,
        scheduled: Rc<RefCell<Vec<(u64, Event)>>>,
        shown: Shown,
        seen: Rc<RefCell<Seen>>,
        clock: Rc<RefCell<u64>>,
        usage: Rc<RefCell<Usage>>,
        cycling: Arc<AtomicBool>,
    }

    fn bench(options: Options) -> Bench {
        let (sender, events) = channel();
        let journal = Journal::open(None, false);
        let scheduled: Rc<RefCell<Vec<(u64, Event)>>> = Rc::default();
        let (shown, seen): (Shown, Rc<RefCell<Seen>>) = (Rc::default(), Rc::default());
        let (clock, usage) = (Rc::new(RefCell::new(0u64)), Rc::new(RefCell::new(Usage::default())));
        let cycling = Arc::new(AtomicBool::new(options.cycle_seconds.is_some()));
        let spike = Spike::new(Parts {
            shell: Box::new(Recording(shown.clone(), seen.clone())),
            events,
            after: {
                let scheduled = scheduled.clone();
                Box::new(move |ms, event| scheduled.borrow_mut().push((ms, event)))
            },
            journal: journal.clone(),
            options,
            cycling: cycling.clone(),
            awake_ms: {
                let clock = clock.clone();
                Box::new(move || *clock.borrow())
            },
            usage: {
                let usage = usage.clone();
                Box::new(move || Some(*usage.borrow()))
            },
        });
        Bench { spike, ctx: egui::Context::default(), journal, sender, scheduled, shown, seen, clock, usage, cycling }
    }

    /// What the app has asked of its window since the last look.
    fn commands(ctx: &egui::Context) -> Vec<egui::ViewportCommand> {
        let mut output = ctx.run_ui(egui::RawInput::default(), |_| {});
        // No renderer here to hand the font texture to.
        output.textures_delta.clear();
        let all = output.viewport_output.get(&egui::ViewportId::ROOT).map(|viewport| viewport.commands.clone()).unwrap_or_default();
        // The toolkit adds its own theme command on its first pass; that one is not the app's.
        all.into_iter().filter(|command| !matches!(command, egui::ViewportCommand::SetTheme(_))).collect()
    }

    fn said(bench: &Bench) -> String {
        bench
            .journal
            .recent(200)
            .iter()
            .map(|line| line.split_once(' ').map(|(_, rest)| rest).unwrap_or(line))
            .collect::<Vec<_>>()
            .join("\n")
    }

    #[test]
    fn it_starts_hidden_draws_the_first_state_and_writes_down_what_appkit_says() {
        let mut bench = bench(Options::default());
        *bench.seen.borrow_mut() =
            Seen { displays: Some(2), separate_spaces: Some(true), activation_policy: Some("accessory".into()), ..Seen::default() };
        bench.spike.start(&bench.ctx);
        assert!(!bench.spike.shown);
        assert_eq!(*bench.shown.borrow(), [(IndicatorState::Idle, "Idle: 2 runners ready".to_string(), None)]);
        let said = said(&bench);
        assert!(said.contains("state `idle` (open circle): Idle: 2 runners ready"), "{said}");
        assert!(said.contains("displays attached: 2"), "{said}");
        assert!(said.contains("activation policy: accessory"), "{said}");
        assert!(said.contains("started with the window hidden; window hidden, changing state by itself"), "{said}");
        assert!(bench.scheduled.borrow().is_empty());
        // The window is told to hide, whatever the toolkit does with its first frame.
        assert_eq!(commands(&bench.ctx), [egui::ViewportCommand::Visible(false)]);
    }

    #[test]
    fn with_show_it_starts_with_the_window_open_and_in_front() {
        let mut bench = bench(Options { show: true, ..Options::default() });
        bench.spike.start(&bench.ctx);
        assert!(bench.spike.shown);
        assert_eq!(commands(&bench.ctx), [egui::ViewportCommand::Visible(true), egui::ViewportCommand::Focus]);
        // The close button then hides it, and says so to the toolkit.
        bench.spike.run_logic(&bench.ctx, true);
        assert_eq!(commands(&bench.ctx), [egui::ViewportCommand::CancelClose, egui::ViewportCommand::Visible(false)]);
    }

    #[test]
    fn a_state_change_from_the_background_is_drawn_while_the_window_is_hidden() {
        let mut bench = bench(Options { title: true, ..Options::default() });
        bench.spike.start(&bench.ctx);
        bench.sender.send(Event::NextState { index: 3, sent: Instant::now() }).expect("sent");
        bench.sender.send(Event::NextState { index: 9, sent: Instant::now() }).expect("sent");
        bench.spike.run_logic(&bench.ctx, false);
        let shown = bench.shown.borrow();
        assert_eq!(shown[1], (IndicatorState::Held, "Paused on this Mac".to_string(), Some("Paused".to_string())));
        // Past the eighth it starts again.
        assert_eq!(shown[2].0, IndicatorState::Busy);
        assert_eq!((bench.spike.counters.state_changes, bench.spike.counters.logic, bench.spike.counters.ui), (2, 1, 0));
        let said = said(&bench);
        assert!(said.contains("state 4 of 8 `held` (two vertical bars) drawn "), "{said}");
        assert!(said.contains("ms after the background thread asked; window hidden"), "{said}");
    }

    #[test]
    fn closing_the_window_hides_it_and_the_app_goes_on_until_quit_is_chosen() {
        let mut bench = bench(Options::default());
        bench.spike.start(&bench.ctx);
        bench.spike.handle(&bench.ctx, Event::Chosen(Action::OpenWindow));
        assert!(bench.spike.shown);
        // The close button: cancelled, hidden, still running.
        bench.spike.run_logic(&bench.ctx, true);
        assert!(!bench.spike.shown && !bench.spike.quitting);
        assert!(said(&bench).contains("window hidden by its close button (hidden 1 times so far); the app goes on"));
        // And again, twenty times.
        for _ in 0..20 {
            bench.spike.handle(&bench.ctx, Event::Chosen(Action::OpenWindow));
            bench.spike.run_logic(&bench.ctx, true);
        }
        assert_eq!((bench.spike.counters.opened, bench.spike.counters.closed), (21, 21));
        // Quit is the one thing that lets a close through.
        bench.spike.handle(&bench.ctx, Event::Chosen(Action::Quit));
        assert!(bench.spike.quitting);
        bench.spike.run_logic(&bench.ctx, true);
        assert_eq!(bench.spike.counters.closed, 21, "not turned into a hide");
    }

    #[test]
    fn a_change_in_displays_or_appearance_is_written_down_once() {
        let mut bench = bench(Options::default());
        *bench.seen.borrow_mut() = Seen { displays: Some(1), item_appearance: Some("NSAppearanceNameAqua".into()), ..Seen::default() };
        bench.spike.start(&bench.ctx);
        let before = bench.journal.recent(200).len();
        bench.spike.run_logic(&bench.ctx, false);
        assert_eq!(bench.journal.recent(200).len(), before, "nothing changed, nothing written");
        *bench.seen.borrow_mut() = Seen { displays: Some(2), item_appearance: Some("NSAppearanceNameDarkAqua".into()), ..Seen::default() };
        bench.spike.run_logic(&bench.ctx, false);
        bench.spike.run_logic(&bench.ctx, false);
        let said = said(&bench);
        assert_eq!(said.matches("displays attached: 2").count(), 1, "{said}");
        assert_eq!(said.matches("appearance of the menu bar item: NSAppearanceNameDarkAqua").count(), 1, "{said}");
    }

    #[test]
    fn a_measurement_runs_for_the_time_asked_and_reports_differences() {
        let mut bench = bench(Options { cycle_seconds: None, measure_seconds: Some(600), quit_after: true, ..Options::default() });
        *bench.usage.borrow_mut() = Usage { cpu_us: 900_000, max_rss_kib: 41_000, voluntary_switches: 50, involuntary_switches: 5 };
        bench.spike.start(&bench.ctx);
        assert_eq!(*bench.scheduled.borrow(), [(600_000, Event::MeasureDone)]);
        assert!(said(&bench).contains("measuring for 600 s — window hidden, not changing state."));
        *bench.clock.borrow_mut() = 600_000;
        *bench.usage.borrow_mut() = Usage { cpu_us: 960_000, max_rss_kib: 41_200, voluntary_switches: 62, involuntary_switches: 5 };
        bench.sender.send(Event::MeasureDone).expect("sent");
        bench.spike.run_logic(&bench.ctx, false);
        let said = said(&bench);
        assert!(said.contains("MEASURED over 600.0 s — window hidden, not changing state"), "{said}");
        assert!(said.contains("processor time: 60 ms = 0.01 % of one core"), "{said}");
        assert!(said.contains("the app's logic ran 1 times (0.00 a second); the window was painted 0 times"), "{said}");
        assert!(bench.spike.quitting, "--quit-after");
    }

    #[test]
    fn opening_and_closing_by_itself_is_scheduled_looked_at_and_summed_up() {
        let mut bench = bench(Options { reopen: 3, quit_after: true, ..Options::default() });
        bench.spike.start(&bench.ctx);
        let scheduled = bench.scheduled.borrow().clone();
        assert_eq!(scheduled.len(), 10);
        assert_eq!(scheduled[0], (1000, Event::Chosen(Action::OpenWindow)));
        assert_eq!(scheduled[1], (1700, Event::LookAtWindow));
        assert_eq!(scheduled[2], (2000, Event::Chosen(Action::HideWindow)));
        assert_eq!(scheduled[9], (7000, Event::ReopenDone));
        for (_, event) in scheduled {
            bench.spike.handle(&bench.ctx, event);
        }
        assert_eq!((bench.spike.counters.opened, bench.spike.counters.closed), (3, 3));
        let said = said(&bench);
        // A context with no window says nothing about focus; that is written down as such.
        assert!(said.contains("window opened, look 3: has the keyboard focus: not reported"), "{said}");
        assert!(said.contains("OPENED 3 times; had the keyboard focus a moment later: 0 of 3"), "{said}");
        assert!(bench.spike.quitting);
    }

    #[test]
    fn the_menu_can_stop_the_changing_and_ask_for_the_observations() {
        let mut bench = bench(Options::default());
        bench.spike.start(&bench.ctx);
        bench.spike.handle(&bench.ctx, Event::Chosen(Action::ToggleCycling));
        assert!(!bench.cycling.load(Ordering::Relaxed));
        bench.spike.handle(&bench.ctx, Event::Chosen(Action::WriteObservations));
        bench.spike.handle(&bench.ctx, Event::Slept(121_000));
        let said = said(&bench);
        assert!(said.contains("menu: changing state by itself is now off"), "{said}");
        assert!(said.contains("OBSERVED NOW:") && said.contains("menu choices received 2"), "{said}");
        assert!(said.contains("WOKE: the clocks say this Mac slept about 121 s"), "{said}");
    }

    #[test]
    fn the_path_says_where_the_program_runs_from() {
        let translocated =
            about_path(Path::new("/private/var/folders/ab/T/AppTranslocation/1234/d/Evaluation.app/Contents/MacOS/eval-app"));
        assert_eq!(translocated[1], "inside an app bundle: yes");
        assert_eq!(translocated[2], "path is a translocated copy (contains /AppTranslocation/): yes");
        let installed = about_path(Path::new("/Applications/Evaluation.app/Contents/MacOS/eval-app"));
        assert_eq!(installed[2], "path is a translocated copy (contains /AppTranslocation/): no");
        assert_eq!(installed[4], "path is under an Applications folder: yes");
        assert_eq!(
            about_path(Path::new("/Volumes/Evaluation/Evaluation.app/Contents/MacOS/eval-app"))[3],
            "path is on a mounted volume (starts with /Volumes/): yes"
        );
        assert_eq!(about_path(Path::new("/Users/x/rm/target/release/eval-app"))[1], "inside an app bundle: no");
        let _ = NoShell.describe();
    }
}
