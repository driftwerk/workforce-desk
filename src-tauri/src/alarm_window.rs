//! The alarm's own window (`alarm`): frameless, always on top, on every
//! Space, and never taking focus as it shows; it stands where the alarm's
//! position says on the main window's monitor, and its page
//! (`src/alarms/AlarmWindow.tsx`) shows what rings. It goes with the main
//! window.

use serde::Deserialize;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Runtime};

use crate::frame::{self, Rect};

/// The window's label: its capability names it.
pub const LABEL: &str = "alarm";

const WIDTH: f64 = 380.0;
/// Room left between the window and its monitor's edges.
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

/// The work area of the main window's monitor, else the primary one's.
fn work<R: Runtime>(app: &AppHandle<R>) -> Option<Rect> {
    let main = app
        .get_webview_window("main")
        .and_then(|w| w.current_monitor().ok().flatten());
    frame::screens(Ok(main.into_iter().collect()), Ok(None))
        .first()
        .or(frame::primary(&frame::screens(
            app.available_monitors(),
            app.primary_monitor(),
        )))
        .map(|s| s.work)
}

/// Puts the window, `height` tall, at `position`: made hidden when it isn't
/// open (its page shows it, `desk_ready`), else moved and sized. Never on
/// the main thread (see `windows`).
pub fn show<R: Runtime>(app: &AppHandle<R>, position: Position, height: f64) -> tauri::Result<()> {
    let at = work(app).map(|w| place(w, WIDTH, height, position));
    if let Some(window) = app.get_webview_window(LABEL) {
        if let Some(r) = at {
            window.set_size(LogicalSize::new(r.width, r.height))?;
            window.set_position(LogicalPosition::new(r.x, r.y))?;
        }
        return Ok(());
    }
    crate::windows::make(app, LABEL, |builder| {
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
            None => builder.inner_size(WIDTH, height),
        }
    })?;
    tracing::info!(placed = ?at, "alarm window made");
    Ok(())
}

/// Takes the window away, if it's open.
pub fn close<R: Runtime>(app: &AppHandle<R>) {
    if let Some(w) = app.get_webview_window(LABEL) {
        crate::windows::unmake(&w);
    }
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
