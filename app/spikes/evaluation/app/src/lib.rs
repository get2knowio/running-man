//! The evaluation gate's throw-away menu bar app (specs/007-worker-menu-bar-app,
//! evidence/library-evaluation.md, items E-01 to E-08 and E-13).
//!
//! An `egui` window (through `eframe`) and a status item with a native menu
//! (through `tray-icon`), run as an accessory app. It shows no real state: it
//! cycles the eight indicator states, and writes down what it observes — its
//! own path, the activation policy, displays, appearance, how long each
//! change took to reach the main thread, how often it ran while idle and what
//! that cost — so that a result can be read rather than judged by eye.
//!
//! Everything that needs AppKit is behind [`shell::Shell`]; its macOS
//! implementation is under `src/mac/`. The rest is the same code everywhere
//! and is tested where the tests run. None of it has been observed on a Mac
//! by its authors.

pub mod demo;
pub mod glyphs;
pub mod journal;
pub mod observe;
pub mod options;
pub mod shell;
pub mod window;

#[cfg(target_os = "macos")]
pub mod mac;
