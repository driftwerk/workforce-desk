//! The alarms' own windows (`alarm-…`): frameless and clear but for what
//! they show (opaque on Linux without a compositor), taking clicks on their
//! cards alone, always on top, on every Space, and never taking focus as
//! they show. Each stands at one position on one screen, and its page
//! (`src/alarms/AlarmWindow.tsx`) shows what rings there. They go with the
//! main window.

#[cfg(not(target_os = "linux"))]
use std::{
    collections::{BTreeMap, HashMap},
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
    thread,
    time::Duration,
};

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

/// The screens an alarm may show on, by key, and which of them Desk's main
/// window and the pointer are on.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Screens {
    pub screens: Vec<String>,
    pub desk: Option<String>,
    pub active: Option<String>,
}

/// One screen's key: its id and where it stands, as two of the same
/// monitor share an id.
pub fn key(screen: &Screen) -> String {
    format!("{}+{}+{}", screen.id, screen.frame.x, screen.frame.y)
}

/// The screen among `all` holding the point (`x`, `y`), in points.
pub fn holding(all: &[Screen], x: f64, y: f64) -> Option<&Screen> {
    all.iter().find(|s| s.frame.contains(x, y))
}

/// `monitor`, as one of `all`.
fn among(all: &[Screen], monitor: tauri::Monitor) -> Option<Screen> {
    let one = frame::screens(Ok(vec![monitor]), Ok(None)).pop()?;
    all.iter().find(|s| key(s) == key(&one)).cloned()
}

/// The screen the pointer is on. On macOS it comes in the primary
/// screen's pixels, elsewhere in the pixels of the monitor it is on.
fn pointed<R: Runtime>(app: &AppHandle<R>, all: &[Screen]) -> Option<Screen> {
    let at = app.cursor_position().ok()?;
    if cfg!(target_os = "macos") {
        let scale = app.primary_monitor().ok()??.scale_factor();
        return holding(all, at.x / scale, at.y / scale).cloned();
    }
    let monitor = app.available_monitors().ok()?.into_iter().find(|m| {
        let (p, s) = (m.position(), m.size());
        let (x, y) = (f64::from(p.x), f64::from(p.y));
        (x..x + f64::from(s.width)).contains(&at.x) && (y..y + f64::from(s.height)).contains(&at.y)
    })?;
    among(all, monitor)
}

/// The screen the main window is on.
fn desk<R: Runtime>(app: &AppHandle<R>, all: &[Screen]) -> Option<Screen> {
    among(
        all,
        app.get_webview_window("main")?.current_monitor().ok()??,
    )
}

/// The screens now: each one's key, the main window's and the pointer's.
pub fn screens<R: Runtime>(app: &AppHandle<R>) -> Screens {
    let all = frame::screens(app.available_monitors(), app.primary_monitor());
    Screens {
        screens: all.iter().map(key).collect(),
        desk: desk(app, &all).as_ref().map(key),
        active: pointed(app, &all).as_ref().map(key),
    }
}

/// The work area of the screen `key`, else the main window's, else the
/// primary one's.
fn work<R: Runtime>(app: &AppHandle<R>, screen: &str) -> Option<Rect> {
    let all = frame::screens(app.available_monitors(), app.primary_monitor());
    all.iter()
        .find(|s| key(s) == screen)
        .cloned()
        .or_else(|| desk(app, &all))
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
            let clear = can_clear(app);
            let window = crate::windows::make(app, &shown.label, |builder| {
                let builder = builder
                    .title("Alarm")
                    .visible(false)
                    .decorations(false)
                    .transparent(clear)
                    .shadow(!clear)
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
            window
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

/// Whether `window` is an alarm's, drawn clear but for what its page
/// paints. On Linux, on the main thread.
pub fn is_clear<R: Runtime>(window: &WebviewWindow<R>) -> bool {
    is_alarm(window.label()) && drawn_clear(window)
}

/// Whether a window made now can be clear: macOS and Windows draw one so.
#[cfg(not(target_os = "linux"))]
fn can_clear<R: Runtime>(_app: &AppHandle<R>) -> bool {
    true
}

#[cfg(not(target_os = "linux"))]
fn drawn_clear<R: Runtime>(_window: &WebviewWindow<R>) -> bool {
    true
}

/// Whether a window made now can be clear: on Linux only where a
/// compositor draws through one, else it shows black. GDK answers on the
/// main thread, which this waits for.
#[cfg(target_os = "linux")]
fn can_clear<R: Runtime>(app: &AppHandle<R>) -> bool {
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(
            gtk::gdk::Screen::default()
                .is_some_and(|s| s.is_composited() && s.rgba_visual().is_some()),
        );
    })
    .is_ok()
        && rx.recv().unwrap_or(false)
}

/// Whether `window` was made clear and a compositor still draws through it.
#[cfg(target_os = "linux")]
fn drawn_clear<R: Runtime>(window: &WebviewWindow<R>) -> bool {
    use gtk::prelude::WidgetExt;
    window.gtk_window().is_ok_and(|w| {
        w.visual().is_some_and(|v| v.depth() == 32) && w.screen().is_some_and(|s| s.is_composited())
    })
}

/// One card on an alarm window's page, in CSS pixels from its top left.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct Card {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub radius: f64,
}

impl Card {
    /// From where to where across the card is at height `y`, its rounded
    /// corners left out; none above or below it.
    fn span(&self, y: f64) -> Option<(f64, f64)> {
        let (top, bottom) = (self.y, self.y + self.height);
        if !(top..=bottom).contains(&y) {
            return None;
        }
        let r = self.radius.min(self.width.min(self.height) / 2.0).max(0.0);
        let dy = (top + r - y).max(y - (bottom - r)).max(0.0);
        let inset = r - (r * r - dy * dy).sqrt();
        Some((self.x + inset, self.x + self.width - inset))
    }

    /// Whether the point (`x`, `y`) is on the card.
    #[cfg(any(not(target_os = "linux"), test))]
    fn holds(&self, x: f64, y: f64) -> bool {
        self.span(y).is_some_and(|(l, r)| (l..=r).contains(&x))
    }

    /// The card as whole pixels, a row of them at a time, on a page
    /// `height` tall: `[x, y, width, height]`.
    #[cfg(any(target_os = "linux", test))]
    fn rows(&self, height: i32) -> impl Iterator<Item = [i32; 4]> + '_ {
        let top = (self.y.floor() as i32).max(0);
        let bottom = ((self.y + self.height).ceil() as i32).min(height);
        (top..bottom).filter_map(move |y| {
            let (l, r) = self.span(f64::from(y) + 0.5)?;
            let (l, r) = (l.round() as i32, r.round() as i32);
            (r > l).then_some([l, y, r - l, 1])
        })
    }
}

/// No page is taller than this, in CSS pixels.
#[cfg(target_os = "linux")]
const TALLEST: i32 = 1 << 14;

/// Lets a clear alarm `window` take clicks on its `cards` alone, the rest
/// going through to what is behind it; an opaque one takes them all. On
/// Linux its input shape, on the main thread.
#[cfg(target_os = "linux")]
pub fn take_clicks_on<R: Runtime>(window: &WebviewWindow<R>, cards: &[Card]) {
    use gtk::cairo::{RectangleInt, Region};
    use gtk::prelude::WidgetExt;
    let Ok(toplevel) = window.gtk_window() else {
        return;
    };
    let shape = is_clear(window).then(|| {
        let rows: Vec<_> = cards
            .iter()
            .flat_map(|c| c.rows(TALLEST))
            .map(|[x, y, w, h]| RectangleInt::new(x, y, w, h))
            .collect();
        Region::create_rectangles(&rows)
    });
    toplevel.input_shape_combine_region(shape.as_ref());
}

/// How often a clear alarm window looks where the pointer is.
#[cfg(not(target_os = "linux"))]
const TICK: Duration = Duration::from_millis(50);

/// Where a window's page stands: its top left in pixels at `scale`, and
/// the scale the pointer's position comes in (on macOS the primary
/// screen's, elsewhere the window's own).
#[cfg(any(not(target_os = "linux"), test))]
#[derive(Debug, Clone, Copy, PartialEq)]
struct Frame {
    origin: tauri::PhysicalPosition<i32>,
    scale: f64,
    pointer_scale: f64,
}

#[cfg(not(target_os = "linux"))]
fn frame_of<R: Runtime>(window: &WebviewWindow<R>) -> Option<Frame> {
    let scale = window.scale_factor().ok()?;
    Some(Frame {
        origin: window.inner_position().ok()?,
        scale,
        pointer_scale: if cfg!(target_os = "macos") {
            window.primary_monitor().ok()??.scale_factor()
        } else {
            scale
        },
    })
}

/// One clear alarm window watched: a number of its own, its cards and
/// where its page stands.
#[cfg(any(not(target_os = "linux"), test))]
#[derive(Debug, Clone)]
struct Seen {
    id: u64,
    cards: Vec<Card>,
    frame: Option<Frame>,
}

/// The clear alarm windows watched, by label, and whether one looks where
/// the pointer is.
#[cfg(not(target_os = "linux"))]
struct Watched {
    windows: BTreeMap<String, Seen>,
    looking: bool,
}

#[cfg(not(target_os = "linux"))]
static WATCHED: Mutex<Watched> = Mutex::new(Watched {
    windows: BTreeMap::new(),
    looking: false,
});

#[cfg(not(target_os = "linux"))]
static NEXT: AtomicU64 = AtomicU64::new(0);

/// Lets a clear alarm `window` take clicks on its `cards` alone, the rest
/// going through to what is behind it. Elsewhere than Linux a window takes
/// clicks everywhere or nowhere, so while the pointer is off its cards it
/// takes none.
#[cfg(not(target_os = "linux"))]
pub fn take_clicks_on<R: Runtime>(window: &WebviewWindow<R>, cards: &[Card]) {
    if !is_clear(window) {
        return;
    }
    let label = window.label().to_string();
    let frame = frame_of(window);
    let mut watched = WATCHED.lock().expect("watched");
    match watched.windows.get_mut(&label) {
        Some(seen) => {
            seen.cards = cards.to_vec();
            seen.frame = frame;
        }
        None => {
            let id = NEXT.fetch_add(1, Ordering::Relaxed);
            watched.windows.insert(
                label.clone(),
                Seen {
                    id,
                    cards: cards.to_vec(),
                    frame,
                },
            );
            let moved = window.clone();
            window.on_window_event(move |event| {
                let frame = match event {
                    tauri::WindowEvent::Destroyed => None,
                    tauri::WindowEvent::Moved(_)
                    | tauri::WindowEvent::ScaleFactorChanged { .. } => Some(frame_of(&moved)),
                    _ => return,
                };
                let mut watched = WATCHED.lock().expect("watched");
                if !watched.windows.get(&label).is_some_and(|s| s.id == id) {
                    return;
                }
                match frame {
                    None => {
                        watched.windows.remove(&label);
                    }
                    Some(frame) => {
                        if let Some(seen) = watched.windows.get_mut(&label) {
                            seen.frame = frame;
                        }
                    }
                }
            });
        }
    }
    if !watched.looking {
        watched.looking = true;
        let app = window.app_handle().clone();
        thread::spawn(move || look(&app));
    }
}

/// Lets each watched window take clicks while the pointer is on one of its
/// cards and none while it isn't, until no window is watched.
#[cfg(not(target_os = "linux"))]
fn look<R: Runtime>(app: &AppHandle<R>) {
    let mut through: HashMap<u64, bool> = HashMap::new();
    loop {
        thread::sleep(TICK);
        let windows: Vec<_> = {
            let mut watched = WATCHED.lock().expect("watched");
            if watched.windows.is_empty() {
                watched.looking = false;
                return;
            }
            watched.windows.clone().into_iter().collect()
        };
        through.retain(|id, _| windows.iter().any(|(_, s)| s.id == *id));
        let Ok(at) = app.cursor_position() else {
            continue;
        };
        for (label, id, pass) in flips(at, &windows, &through) {
            if app
                .get_webview_window(label)
                .is_some_and(|w| w.set_ignore_cursor_events(pass).is_ok())
            {
                through.insert(id, pass);
            }
        }
    }
}

/// The windows among `windows` whose clicks flip with the pointer at `at`,
/// each with its number and whether it now lets clicks through; `through`
/// says which let them through already.
#[cfg(any(not(target_os = "linux"), test))]
fn flips<'a>(
    at: tauri::PhysicalPosition<f64>,
    windows: &'a [(String, Seen)],
    through: &std::collections::HashMap<u64, bool>,
) -> Vec<(&'a str, u64, bool)> {
    windows
        .iter()
        .filter_map(|(label, seen)| {
            let (x, y) = on_page(at, seen.frame?);
            let pass = !seen.cards.iter().any(|c| c.holds(x, y));
            (through.get(&seen.id).copied().unwrap_or(false) != pass).then_some((
                label.as_str(),
                seen.id,
                pass,
            ))
        })
        .collect()
}

/// The pointer at `at` on the page `frame` places, in CSS pixels from its
/// top left.
#[cfg(any(not(target_os = "linux"), test))]
fn on_page(at: tauri::PhysicalPosition<f64>, frame: Frame) -> (f64, f64) {
    (
        at.x / frame.pointer_scale - f64::from(frame.origin.x) / frame.scale,
        at.y / frame.pointer_scale - f64::from(frame.origin.y) / frame.scale,
    )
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

    fn screen(id: &str, x: f64) -> Screen {
        let frame = Rect {
            x,
            y: 0.0,
            width: 1920.0,
            height: 1080.0,
        };
        Screen {
            id: id.into(),
            frame,
            work: frame,
            primary: x == 0.0,
        }
    }

    #[test]
    fn two_of_the_same_monitor_are_two_screens() {
        let all = [
            screen("Dell:1920x1080@1", 0.0),
            screen("Dell:1920x1080@1", 1920.0),
        ];
        assert_ne!(key(&all[0]), key(&all[1]));
        assert_eq!(holding(&all, 2000.0, 500.0).map(key), Some(key(&all[1])));
        assert_eq!(holding(&all, 100.0, 500.0).map(key), Some(key(&all[0])));
        assert_eq!(holding(&all, 4000.0, 500.0), None);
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

    /// Not on Windows, where a test binary can't make an app (see lib.rs).
    #[cfg(not(windows))]
    #[test]
    fn only_alarm_windows_are_clear() {
        let app = tauri::test::mock_app();
        for label in [crate::face_window::LABEL, "main", "alarms"] {
            let window = crate::windows::make(app.handle(), label, |b| b).unwrap();
            assert!(!is_clear(&window), "{label}");
        }
        #[cfg(target_os = "macos")]
        assert!(is_clear(
            &crate::windows::make(app.handle(), "alarm-top_right-0", |b| b).unwrap()
        ));
    }

    const CARD: Card = Card {
        x: 12.0,
        y: 12.0,
        width: 400.0,
        height: 240.0,
        radius: 16.0,
    };

    #[test]
    fn a_card_holds_what_is_within_its_rounded_corners() {
        assert!(CARD.holds(200.0, 100.0));
        assert!(CARD.holds(12.0, 100.0) && CARD.holds(412.0, 100.0));
        assert!(CARD.holds(28.0, 12.0) && CARD.holds(396.0, 252.0));
        assert!(CARD.holds(17.0, 17.0));
        assert!(!CARD.holds(13.0, 13.0) && !CARD.holds(411.0, 251.0));
        assert!(!CARD.holds(11.0, 100.0) && !CARD.holds(413.0, 100.0));
        assert!(!CARD.holds(200.0, 11.0) && !CARD.holds(200.0, 253.0));
    }

    #[test]
    fn the_gaps_between_and_around_cards_hold_nothing() {
        let below = Card { y: 260.0, ..CARD };
        let cards = [CARD, below];
        let on = |x, y| cards.iter().any(|c| c.holds(x, y));
        assert!(on(200.0, 251.0) && on(200.0, 261.0));
        assert!(!on(200.0, 256.0) && !on(6.0, 200.0) && !on(200.0, 6.0));
    }

    #[test]
    fn a_card_too_small_for_its_radius_rounds_to_a_circle_and_a_bad_one_holds_nothing() {
        let dot = Card {
            width: 10.0,
            height: 10.0,
            ..CARD
        };
        assert!(dot.holds(17.0, 17.0) && !dot.holds(12.5, 12.5));
        let backwards = Card {
            width: -10.0,
            height: -10.0,
            ..CARD
        };
        assert!(!backwards.holds(12.0, 12.0));
        assert_eq!(backwards.rows(1000).count(), 0);
    }

    #[test]
    fn a_card_as_pixels_is_its_rows_corners_cut() {
        let rows: Vec<_> = CARD.rows(1000).collect();
        assert_eq!(rows.len(), 240);
        assert_eq!(rows[120], [12, 132, 400, 1]);
        let [x, y, w, _] = rows[0];
        assert_eq!((y, x + w / 2), (12, 212));
        assert!(x > 12 + 8 && x < 12 + 16, "{x}");
        assert_eq!(rows[239][0], x);
        assert!(rows.iter().all(|&[x, y, w, _]| {
            CARD.holds(f64::from(x) + 0.5, f64::from(y) + 0.5)
                && CARD.holds(f64::from(x + w) - 0.5, f64::from(y) + 0.5)
        }));
    }

    #[test]
    fn a_card_is_cut_to_its_page() {
        let huge = Card {
            y: -1e12,
            height: 1e15,
            ..CARD
        };
        let rows: Vec<_> = huge.rows(300).collect();
        assert_eq!((rows.len(), rows[0][1], rows[299][1]), (300, 0, 299));
    }

    #[test]
    fn a_window_flips_only_as_the_pointer_crosses_its_cards_and_one_unplaced_never() {
        use tauri::PhysicalPosition as At;
        let frame = Frame {
            origin: At::new(1000, 100),
            scale: 1.0,
            pointer_scale: 1.0,
        };
        let seen = |id, frame| Seen {
            id,
            cards: vec![CARD],
            frame,
        };
        let windows = [
            ("alarm-top_right-0".to_string(), seen(1, Some(frame))),
            ("alarm-top_left-0".to_string(), seen(2, None)),
        ];
        let on_card = At::new(1200.0, 200.0);
        let beside = At::new(1006.0, 200.0);
        let none = std::collections::HashMap::new();
        let passing = std::collections::HashMap::from([(1, true)]);
        assert_eq!(flips(on_card, &windows, &none), []);
        assert_eq!(
            flips(beside, &windows, &none),
            [("alarm-top_right-0", 1, true)]
        );
        assert_eq!(flips(beside, &windows, &passing), []);
        assert_eq!(
            flips(on_card, &windows, &passing),
            [("alarm-top_right-0", 1, false)]
        );
    }

    #[test]
    fn the_pointer_is_found_on_the_page_whatever_its_screen_scale() {
        use tauri::PhysicalPosition as At;
        // macOS: the pointer in the primary (Retina) screen's pixels, the
        // window on a plain screen beside it.
        let beside = Frame {
            origin: At::new(2000, 100),
            scale: 1.0,
            pointer_scale: 2.0,
        };
        assert_eq!(on_page(At::new(4100.0, 260.0), beside), (50.0, 30.0));
        // Windows: both in the window's own screen's pixels, at 150%.
        let scaled = Frame {
            origin: At::new(3000, 225),
            scale: 1.5,
            pointer_scale: 1.5,
        };
        assert_eq!(on_page(At::new(3150.0, 270.0), scaled), (100.0, 30.0));
    }

    #[test]
    fn positions_are_named_as_desk_names_them() {
        assert_eq!(Position::named("bottom_left"), Position::BottomLeft);
        assert_eq!(Position::named("center"), Position::Center);
        assert_eq!(Position::named("somewhere"), Position::TopRight);
    }
}
