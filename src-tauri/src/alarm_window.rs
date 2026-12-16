//! The alarms' own windows (`alarm-…`): frameless, always on top, on every
//! Space, and never taking focus as they show. Each stands at one position
//! on one screen, and its page (`src/alarms/AlarmWindow.tsx`) shows what
//! rings there. They go with the main window.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Runtime, WebviewWindow};

use crate::frame::{self, Rect, Screen};

/// What each alarm window's label starts with: their capability names it.
pub const PREFIX: &str = "alarm-";

/// Room left between a window and its monitor's edges.
const MARGIN: f64 = 24.0;

/// Where on its monitor the window stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Position {
    Center,
    TopLeft,
    Top,
    #[default]
    TopRight,
    BottomLeft,
    Bottom,
    BottomRight,
}

impl Position {
    /// The position named `name`; top right for one this Desk doesn't know.
    pub fn named(name: &str) -> Self {
        serde_json::from_value(name.into()).unwrap_or_default()
    }
}

/// The window's frame on `work`, `width` by `height` (each no more than fits
/// within the margins), at `position`.
pub fn place(work: Rect, width: f64, height: f64, position: Position) -> Rect {
    let width = width.min(work.width - 2.0 * MARGIN);
    let height = height.min(work.height - 2.0 * MARGIN);
    let (left, centre, right) = (
        work.x + MARGIN,
        work.x + (work.width - width) / 2.0,
        work.x + work.width - width - MARGIN,
    );
    let (top, middle, bottom) = (
        work.y + MARGIN,
        work.y + (work.height - height) / 2.0,
        work.y + work.height - height - MARGIN,
    );
    let (x, y) = match position {
        Position::Center => (centre, middle),
        Position::TopLeft => (left, top),
        Position::Top => (centre, top),
        Position::TopRight => (right, top),
        Position::BottomLeft => (left, bottom),
        Position::Bottom => (centre, bottom),
        Position::BottomRight => (right, bottom),
    };
    Rect {
        x,
        y,
        width,
        height,
    }
}

/// The screens an alarm may show on, by id, and which of them Desk's main
/// window and the pointer are on.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Screens {
    pub screens: Vec<String>,
    pub desk: Option<String>,
    pub active: Option<String>,
}

fn screen<R: Runtime>(app: &AppHandle<R>, monitor: Option<tauri::Monitor>) -> Option<Screen> {
    frame::screens(Ok(monitor.into_iter().collect()), app.primary_monitor())
        .into_iter()
        .next()
}

/// The screens now: each one's id, the main window's and the pointer's.
pub fn screens<R: Runtime>(app: &AppHandle<R>) -> Screens {
    let all = frame::screens(app.available_monitors(), app.primary_monitor());
    let desk = app
        .get_webview_window("main")
        .and_then(|w| w.current_monitor().ok().flatten());
    let active = app
        .cursor_position()
        .ok()
        .and_then(|at| app.monitor_from_point(at.x, at.y).ok().flatten());
    Screens {
        screens: all.into_iter().map(|s| s.id).collect(),
        desk: screen(app, desk).map(|s| s.id),
        active: screen(app, active).map(|s| s.id),
    }
}

/// The work area of the screen `id`, else the main window's, else the
/// primary one's.
fn work<R: Runtime>(app: &AppHandle<R>, id: &str) -> Option<Rect> {
    let all = frame::screens(app.available_monitors(), app.primary_monitor());
    let desk = app
        .get_webview_window("main")
        .and_then(|w| w.current_monitor().ok().flatten());
    all.iter()
        .find(|s| s.id == id)
        .cloned()
        .or_else(|| screen(app, desk))
        .or_else(|| frame::primary(&all).cloned())
        .map(|s| s.work)
}

/// Where and how one alarm window shows.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    pub label: String,
    pub position: String,
    pub screen: String,
    pub width: f64,
    pub height: f64,
    pub over_full_screen: bool,
}

/// Puts the window `shown` says where it says: made hidden when it isn't
/// open (its page shows it, `desk_ready`), else moved and sized. Never on
/// the main thread (see `windows`).
pub fn show<R: Runtime>(app: &AppHandle<R>, shown: &Shown) -> tauri::Result<()> {
    let position = Position::named(&shown.position);
    let at = work(app, &shown.screen).map(|w| place(w, shown.width, shown.height, position));
    let window = match app.get_webview_window(&shown.label) {
        Some(window) => {
            if let Some(r) = at {
                window.set_size(LogicalSize::new(r.width, r.height))?;
                window.set_position(LogicalPosition::new(r.x, r.y))?;
            }
            window
        }
        None => {
            crate::windows::make(app, &shown.label, |builder| {
                let builder = builder
                    .title("Alarm")
                    .visible(false)
                    .decorations(false)
                    .always_on_top(true)
                    .skip_taskbar(true)
                    .visible_on_all_workspaces(true)
                    .focused(false)
                    .accept_first_mouse(true)
                    .resizable(false)
                    .closable(false)
                    .minimizable(false)
                    .maximizable(false);
                match at {
                    Some(r) => builder.position(r.x, r.y).inner_size(r.width, r.height),
                    None => builder.inner_size(shown.width, shown.height),
                }
            })?;
            tracing::info!(label = shown.label, placed = ?at, "alarm window made");
            match app.get_webview_window(&shown.label) {
                Some(window) => window,
                None => return Ok(()),
            }
        }
    };
    over_full_screen(&window, shown.over_full_screen)
}

/// Lets `window` show over an app in full screen, or not: on macOS it
/// joins full-screen Spaces as their auxiliary, above the menu bar.
#[cfg(target_os = "macos")]
fn over_full_screen<R: Runtime>(window: &WebviewWindow<R>, over: bool) -> tauri::Result<()> {
    use objc2::msg_send;
    use objc2::runtime::AnyObject;
    /// `NSWindowCollectionBehaviorFullScreenAuxiliary`.
    const AUXILIARY: usize = 1 << 8;
    /// `NSStatusWindowLevel`.
    const OVER: isize = 25;
    /// `NSFloatingWindowLevel`, as always on top sets it.
    const FLOATING: isize = 3;
    let on = window.clone();
    window.run_on_main_thread(move || {
        let Ok(ns) = on.ns_window() else { return };
        let ns = ns.cast::<AnyObject>();
        // SAFETY: `ns` is this window's live NSWindow, used on the main thread.
        unsafe {
            let behaviour: usize = msg_send![ns, collectionBehavior];
            let behaviour = if over {
                behaviour | AUXILIARY
            } else {
                behaviour & !AUXILIARY
            };
            let () = msg_send![ns, setCollectionBehavior: behaviour];
            let () = msg_send![ns, setLevel: if over { OVER } else { FLOATING }];
        }
    })
}

/// Elsewhere an always-on-top window shows over a full-screen app already.
#[cfg(not(target_os = "macos"))]
fn over_full_screen<R: Runtime>(_window: &WebviewWindow<R>, _over: bool) -> tauri::Result<()> {
    Ok(())
}

/// Whether `label` is an alarm window's.
pub fn is_alarm(label: &str) -> bool {
    label.starts_with(PREFIX)
}

/// Takes away each alarm window not in `keep`.
pub fn close_others<R: Runtime>(app: &AppHandle<R>, keep: &[String]) {
    app.webview_windows()
        .into_iter()
        .filter(|(label, _)| is_alarm(label) && !keep.contains(label))
        .for_each(|(_, w)| crate::windows::unmake(&w));
}

#[cfg(test)]
mod tests {
    use super::*;

    const WORK: Rect = Rect {
        x: 0.0,
        y: 25.0,
        width: 1440.0,
        height: 875.0,
    };

    fn at(position: Position) -> (f64, f64) {
        let r = place(WORK, 380.0, 200.0, position);
        assert_eq!((r.width, r.height), (380.0, 200.0));
        (r.x, r.y)
    }

    #[test]
    fn it_stands_where_its_position_says() {
        assert_eq!(at(Position::TopLeft), (24.0, 49.0));
        assert_eq!(at(Position::Top), (530.0, 49.0));
        assert_eq!(at(Position::TopRight), (1036.0, 49.0));
        assert_eq!(at(Position::Center), (530.0, 362.5));
        assert_eq!(at(Position::BottomLeft), (24.0, 676.0));
        assert_eq!(at(Position::Bottom), (530.0, 676.0));
        assert_eq!(at(Position::BottomRight), (1036.0, 676.0));
    }

    #[test]
    fn it_never_outgrows_its_monitor() {
        let r = place(WORK, 2000.0, 2000.0, Position::BottomRight);
        assert_eq!(
            r,
            Rect {
                x: 24.0,
                y: 49.0,
                width: 1392.0,
                height: 827.0
            }
        );
    }

    #[test]
    fn positions_are_named_as_desk_names_them() {
        assert_eq!(Position::named("bottom_left"), Position::BottomLeft);
        assert_eq!(Position::named("center"), Position::Center);
        assert_eq!(Position::named("somewhere"), Position::TopRight);
    }
}
