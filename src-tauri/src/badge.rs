//! The app's mark: what's for you as a count on its icon, else what your
//! agents are doing or a dot when only something new is unread, and the
//! window's title saying the same. macOS badges the dock icon, Linux the
//! launcher entry with the count (where the desktop supports it), Windows
//! draws Desk's overlay on the taskbar icon.

use tauri::WebviewWindow;

/// The overlay's side, in pixels: Desk draws it as RGBA.
#[cfg(target_os = "windows")]
const OVERLAY: u32 = 32;

/// "Desk (3)", "Desk •", or "Desk", then what the agents are doing:
/// "Desk (3) · 2 working".
pub fn title(count: u32, dot: bool, agents: Option<&str>) -> String {
    let unread = match (count, dot) {
        (0, true) => "Desk •".into(),
        (0, false) => "Desk".into(),
        (n, _) if n > 99 => "Desk (99+)".into(),
        (n, _) => format!("Desk ({n})"),
    };
    match agents.filter(|a| !a.is_empty()) {
        Some(agents) => format!("{unread} · {agents}"),
        None => unread,
    }
}

/// Marks the app: macOS's dock with `count`, else `label`; Linux's launcher
/// with `count`; Windows' taskbar with Desk's `overlay`; and the title with
/// what's unread, then `agents`.
#[tauri::command]
pub fn set_unread_badge(
    window: WebviewWindow,
    count: u32,
    dot: bool,
    label: Option<String>,
    agents: Option<String>,
    overlay: Option<Vec<u8>>,
) -> Result<(), String> {
    #[cfg(not(target_os = "macos"))]
    let _ = label;
    #[cfg(not(target_os = "windows"))]
    let _ = overlay;
    let fail = |e: tauri::Error| e.to_string();
    window
        .set_title(&title(count, dot, agents.as_deref()))
        .map_err(fail)?;
    #[cfg(target_os = "macos")]
    if count > 0 {
        window.set_badge_count(Some(count.into())).map_err(fail)?;
    } else {
        window.set_badge_label(label).map_err(fail)?;
    }
    #[cfg(target_os = "linux")]
    window
        .set_badge_count((count > 0).then_some(count.into()))
        .map_err(fail)?;
    #[cfg(target_os = "windows")]
    window
        .set_overlay_icon(
            overlay
                .filter(|rgba| rgba.len() == (OVERLAY * OVERLAY * 4) as usize)
                .map(|rgba| tauri::image::Image::new_owned(rgba, OVERLAY, OVERLAY)),
        )
        .map_err(fail)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_title_carries_the_count_or_the_dot_then_the_agents() {
        assert_eq!(title(0, false, None), "Desk");
        assert_eq!(title(0, true, None), "Desk •");
        assert_eq!(title(3, true, None), "Desk (3)");
        assert_eq!(title(120, false, None), "Desk (99+)");
        assert_eq!(title(3, false, Some("2 working")), "Desk (3) · 2 working");
        assert_eq!(
            title(0, false, Some("1 needs you · 2 working")),
            "Desk · 1 needs you · 2 working"
        );
        assert_eq!(title(0, false, Some("")), "Desk");
    }
}
