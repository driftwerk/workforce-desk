//! The talking head's own window (`face`): frameless, always on top, on
//! every Space, and never taking focus from Desk's other windows; its page
//! moves and sizes it (`src/face/FaceWindow.tsx`), and it goes with the main
//! window. Its frame is kept per monitor arrangement
//! under `window.face.<arrangement>` by the same `frame::Tracker` the main
//! window uses, and is never put out of reach.

use std::collections::BTreeMap;
use std::sync::Arc;

use tauri::{AppHandle, Runtime};

use crate::frame::{self, Rect, Screen, Tracker};
use crate::state::{Entry, StateStore};

/// The window's label: its capability names it.
pub const LABEL: &str = "face";

const DEFAULT: (f64, f64) = (184.0, 212.0);
const MIN: (f64, f64) = (96.0, 110.0);
/// Room left between a new face and its monitor's corner.
const MARGIN: f64 = 24.0;

/// Where the window goes: its kept frame, else the primary monitor's
/// bottom right corner.
pub fn rect(kept: &BTreeMap<String, Entry>, screens: &[Screen]) -> Option<Rect> {
    match frame::choose(LABEL, kept, screens) {
        Some(saved) => frame::place(Some(&saved), screens, DEFAULT, MIN).map(|p| p.rect),
        None => frame::primary(screens).map(|s| Rect {
            x: s.work.x + s.work.width - DEFAULT.0 - MARGIN,
            y: s.work.y + s.work.height - DEFAULT.1 - MARGIN,
            width: DEFAULT.0,
            height: DEFAULT.1,
        }),
    }
}

/// Makes the window, hidden, where it was; its page shows it (`desk_ready`).
/// Never on the main thread (see `windows`).
pub fn open<R: Runtime>(app: &AppHandle<R>, store: Arc<StateStore>) -> tauri::Result<Arc<Tracker>> {
    let screens = frame::screens(app.available_monitors(), app.primary_monitor());
    let at = rect(&store.all(), &screens);
    let window = crate::windows::make(app, LABEL, |builder| {
        let builder = builder
            .title("Talking head")
            .visible(false)
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .visible_on_all_workspaces(true)
            .focusable(false)
            .focused(false)
            .accept_first_mouse(true)
            .closable(false)
            .minimizable(false)
            .maximizable(false)
            .min_inner_size(MIN.0, MIN.1);
        match at {
            Some(r) => builder.position(r.x, r.y).inner_size(r.width, r.height),
            None => builder.inner_size(DEFAULT.0, DEFAULT.1),
        }
    })?;
    let tracker = Tracker::keep(&window, store, &screens, false, false);
    tracing::info!(placed = ?at, "face window made");
    Ok(tracker)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::frame::SavedFrame;
    use serde_json::json;

    fn screen(id: &str, x: f64, primary: bool) -> Screen {
        let frame = Rect {
            x,
            y: 0.0,
            width: 1512.0,
            height: 982.0,
        };
        Screen {
            id: id.into(),
            frame,
            work: Rect {
                y: 25.0,
                height: 957.0,
                ..frame
            },
            primary,
        }
    }

    fn kept(
        screens: &[Screen],
        on: &str,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
    ) -> BTreeMap<String, Entry> {
        let saved = SavedFrame {
            monitors: frame::arrangement(screens),
            monitor: on.into(),
            origin: [screens.iter().find(|s| s.id == on).unwrap().work.x, 25.0],
            x,
            y,
            width,
            height,
            maximized: false,
            fullscreen: false,
            saved_at: 1,
        };
        BTreeMap::from([(
            frame::key(LABEL, screens),
            Entry {
                value: json!(saved),
                updated_at: None,
                dirty: false,
            },
        )])
    }

    #[test]
    fn a_new_face_sits_in_the_primary_monitors_bottom_right_corner() {
        let screens = [
            screen("Side:1x1@1", -1512.0, false),
            screen("Built-in:3024x1964@2", 0.0, true),
        ];
        assert_eq!(
            rect(&BTreeMap::new(), &screens),
            Some(Rect {
                x: 1512.0 - 184.0 - 24.0,
                y: 25.0 + 957.0 - 212.0 - 24.0,
                width: 184.0,
                height: 212.0,
            })
        );
        assert_eq!(rect(&BTreeMap::new(), &[]), None);
    }

    #[test]
    fn a_face_goes_back_where_it_was_as_big_as_it_was() {
        let screens = [
            screen("Built-in:3024x1964@2", 0.0, true),
            screen("Studio:5120x2880@2", 1512.0, false),
        ];
        let big = kept(&screens, "Studio:5120x2880@2", 100.0, 40.0, 1200.0, 900.0);
        assert_eq!(
            rect(&big, &screens),
            Some(Rect {
                x: 1612.0,
                y: 65.0,
                width: 1200.0,
                height: 900.0,
            })
        );
    }

    #[test]
    fn a_face_whose_monitor_is_gone_comes_back_within_reach() {
        let both = [
            screen("Built-in:3024x1964@2", 0.0, true),
            screen("Studio:5120x2880@2", 1512.0, false),
        ];
        let saved = kept(&both, "Studio:5120x2880@2", 1300.0, 40.0, 300.0, 340.0);
        let alone = [screen("Built-in:3024x1964@2", 0.0, true)];
        let r = rect(&saved, &alone).unwrap();
        assert!(frame::reachable(&r, &alone), "{r:?}");
        assert_eq!((r.width, r.height), (300.0, 340.0));
    }
}
