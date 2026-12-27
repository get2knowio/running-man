//! macOS: the status item through `tray-icon` (an `NSStatusItem` with an
//! `NSMenu`), the accessory activation policy, and what AppKit says about
//! displays and appearance.
//!
//! Type-checked from Linux for `aarch64-apple-darwin`; compiled and run for
//! the first time on a Mac by CI and by the evaluation itself. Whether any of
//! it behaves as intended is what the evaluation is for.

use std::sync::Arc;
use std::sync::mpsc::Sender;

use eframe::egui;
use objc2::MainThreadMarker;
use objc2_app_kit::{NSAccessibility, NSAppearanceCustomization, NSApplication, NSApplicationActivationPolicy, NSScreen};
use objc2_foundation::NSString;
use rm_protocol::snapshot::IndicatorState;
use tray_icon::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, TrayIcon, TrayIconBuilder};
use winit::platform::macos::{ActivationPolicy, EventLoopBuilderExtMacOS};

use crate::glyphs;
use crate::options::Options;
use crate::shell::{Action, MENU, Seen, Shell};
use crate::window::Event;

/// No Dock icon and no place in the application switcher, also when run outside a bundle.
/// In a bundle, `LSUIElement` in `Info.plist` says the same from the first instant.
pub fn accessory(native: &mut eframe::NativeOptions) {
    native.event_loop_builder = Some(Box::new(|builder| {
        builder.with_activation_policy(ActivationPolicy::Accessory);
    }));
}

fn icon(state: IndicatorState) -> Result<Icon, String> {
    Icon::from_rgba_with_scale(glyphs::rgba(state, glyphs::SIZE), glyphs::SIZE, glyphs::SIZE, glyphs::SCALE)
        .map_err(|error| format!("the glyph was refused: {error}"))
}

pub struct MacShell {
    tray: TrayIcon,
    /// The first line of the menu: the state in words.
    state_line: MenuItem,
    mtm: MainThreadMarker,
}

/// Makes the status item. Called on the main thread once the event loop runs, as `tray-icon` requires.
pub fn shell(ctx: &egui::Context, events: Sender<Event>, options: &Options) -> Result<Box<dyn Shell>, String> {
    let mtm = MainThreadMarker::new().ok_or("the status item must be made on the main thread")?;
    let failed = |error: tray_icon::menu::Error| format!("the menu could not be built: {error}");

    let menu = Menu::new();
    let state_line = MenuItem::with_id("state", "Starting…", false, None);
    menu.append(&state_line).map_err(failed)?;
    menu.append(&PredefinedMenuItem::separator()).map_err(failed)?;
    for entry in MENU {
        match entry {
            Some((action, label)) => menu.append(&MenuItem::with_id(action.id(), label, true, None)).map_err(failed)?,
            None => menu.append(&PredefinedMenuItem::separator()).map_err(failed)?,
        }
    }

    // Menu choices arrive on the main thread's run loop; they are handed to the app's logic, which is woken.
    let ctx = ctx.clone();
    MenuEvent::set_event_handler(Some(Arc::new(move |event: MenuEvent| {
        if let Some(action) = Action::from_id(event.id().as_ref()) {
            let _ = events.send(Event::Chosen(action));
            ctx.request_repaint();
        }
    })));

    let tray = TrayIconBuilder::new()
        .with_menu(Box::new(menu))
        .with_icon_templated(icon(options.state)?)
        .with_tooltip("Running Man evaluation")
        .build()
        .map_err(|error| format!("the status item could not be made: {error}"))?;
    Ok(Box::new(MacShell { tray, state_line, mtm }))
}

impl Shell for MacShell {
    fn show(&mut self, state: IndicatorState, text: &str, word: Option<&str>) -> Result<(), String> {
        self.tray.set_icon_templated(Some(icon(state)?)).map_err(|error| format!("set_icon: {error}"))?;
        self.tray.set_title(word);
        self.tray.set_tooltip(Some(text)).map_err(|error| format!("set_tooltip: {error}"))?;
        self.state_line.set_text(text);
        // What a screen reader says for the item: the state in words, not "image".
        if let Some(button) = self.tray.ns_status_item().and_then(|item| item.button(self.mtm)) {
            button.setAccessibilityTitle(Some(&NSString::from_str(text)));
        }
        Ok(())
    }

    fn seen(&self) -> Seen {
        let application = NSApplication::sharedApplication(self.mtm);
        let policy = application.activationPolicy();
        let policy = if policy == NSApplicationActivationPolicy::Accessory {
            "accessory".to_string()
        } else if policy == NSApplicationActivationPolicy::Regular {
            "regular".to_string()
        } else if policy == NSApplicationActivationPolicy::Prohibited {
            "prohibited".to_string()
        } else {
            format!("{}", policy.0)
        };
        let button = self.tray.ns_status_item().and_then(|item| item.button(self.mtm));
        Seen {
            displays: Some(NSScreen::screens(self.mtm).count()),
            separate_spaces: Some(NSScreen::screensHaveSeparateSpaces(self.mtm)),
            app_appearance: Some(application.effectiveAppearance().name().to_string()),
            item_appearance: button.map(|button| button.effectiveAppearance().name().to_string()),
            activation_policy: Some(policy),
            item_rect: self
                .tray
                .rect()
                .map(|rect| format!("{:.0}, {:.0}, {}, {}", rect.position.x, rect.position.y, rect.size.width, rect.size.height)),
        }
    }

    fn describe(&self) -> String {
        "tray-icon: an NSStatusItem with an NSMenu, the glyph a template image".into()
    }
}
