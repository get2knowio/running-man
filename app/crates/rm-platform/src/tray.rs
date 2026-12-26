//! Interface 4: The status item and its menu. Only the shape: the implementation belongs
//! to the interface and is written after the evaluation on a real Mac.

use std::sync::mpsc::Receiver;

use rm_protocol::snapshot::IndicatorState;

/// Plain data built by a pure function from a snapshot; the tray only renders it.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct MenuModel {
    pub status_lines: Vec<String>,
    /// `Some(true)`: offer Pause. `Some(false)`: offer Resume. `None`: neither.
    pub offer_pause: Option<bool>,
    pub dashboard_enabled: bool,
    pub offer_start_worker: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MenuAction {
    Pause,
    Resume,
    OpenDashboard,
    OpenWindow,
    Quit,
    StartWorker,
}

/// Created and used on the main thread only.
pub trait Tray {
    fn set_indicator(&mut self, state: IndicatorState, accessibility_title: &str, short_text: Option<&str>);
    fn set_menu(&mut self, model: &MenuModel);
    /// Menu choices, delivered on the interface's event loop.
    fn events(&self) -> Receiver<MenuAction>;
}
