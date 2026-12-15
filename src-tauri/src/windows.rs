//! The one place Desk's windows are made and taken away. A window made on
//! the main thread outside the event loop's own handler (a synchronous
//! command, a page or navigation callback) deadlocks on Windows: WebView2
//! pumps messages while tauri-runtime-wry holds its web context lock, and a
//! window destroyed in that pump takes the same lock. Made from any other
//! thread, the build runs inside the event loop's handler, where such
//! events wait their turn. So windows are made at startup (inside that
//! handler) or off the main thread, never anywhere else; on the main thread
//! [`make`] refuses rather than risk it, on every system alike.

use std::sync::OnceLock;
use std::sync::mpsc;
use std::thread::{self, ThreadId};
use std::time::Duration;

use tauri::utils::config::WindowConfig;
use tauri::{App, AppHandle, Manager, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::navigation;

/// The thread Desk's event loop runs on, as startup saw it.
static MAIN: OnceLock<ThreadId> = OnceLock::new();

/// How long taking a window away waits for it to be gone.
const GONE: Duration = Duration::from_secs(5);

type Builder<'a, R> = WebviewWindowBuilder<'a, R, AppHandle<R>>;

/// Makes the window `config` describes, at startup, after `set` has had
/// its say. Startup runs on the main thread, so it's recorded here.
pub fn at_startup<R: Runtime>(
    app: &App<R>,
    config: &WindowConfig,
    set: impl for<'a> FnOnce(Builder<'a, R>) -> Builder<'a, R>,
) -> tauri::Result<WebviewWindow<R>> {
    MAIN.get_or_init(|| thread::current().id());
    let handle = app.handle();
    set(kept(
        WebviewWindowBuilder::from_config(handle, config)?,
        handle,
    ))
    .build()
}

/// Makes window `label` showing Desk's page, after `set` has had its say.
/// Blocks until it's made: never on the main thread (an async command runs
/// it through `blocking`).
pub fn make<R: Runtime>(
    app: &AppHandle<R>,
    label: &str,
    set: impl for<'a> FnOnce(Builder<'a, R>) -> Builder<'a, R>,
) -> tauri::Result<WebviewWindow<R>> {
    made(app, label, MAIN.get(), set)
}

fn made<R: Runtime>(
    app: &AppHandle<R>,
    label: &str,
    main: Option<&ThreadId>,
    set: impl for<'a> FnOnce(Builder<'a, R>) -> Builder<'a, R>,
) -> tauri::Result<WebviewWindow<R>> {
    if main == Some(&thread::current().id()) {
        tracing::error!(label, "a window was asked for on the main thread");
        return Err(std::io::Error::other("a window is never made on the main thread").into());
    }
    let builder = kept(
        WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into())),
        app,
    );
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);
    set(builder).build()
}

/// `builder` kept to Desk's own pages, and opening no windows.
fn kept<'a, R: Runtime>(builder: Builder<'a, R>, app: &AppHandle<R>) -> Builder<'a, R> {
    let dev = navigation::dev_url(app);
    builder
        .on_navigation(move |url| {
            let ok = navigation::allowed(url, dev.as_ref());
            if !ok {
                tracing::warn!(scheme = url.scheme(), host = ?url.host_str(), "a window was kept from leaving Desk");
            }
            ok
        })
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
}

/// Takes `window` away and, off the main thread, waits until it's gone, so
/// its label is free for the next one.
pub fn unmake<R: Runtime>(window: &WebviewWindow<R>) {
    let label = window.label();
    if MAIN.get() == Some(&thread::current().id()) {
        if let Err(e) = window.destroy() {
            tracing::warn!(label, error = %e, "couldn't take a window away");
        }
        return;
    }
    let (tx, rx) = mpsc::channel();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::Destroyed = event {
            let _ = tx.send(());
        }
    });
    match window.destroy() {
        Err(e) => tracing::warn!(label, error = %e, "couldn't take a window away"),
        Ok(()) => {
            if window.app_handle().get_webview_window(label).is_some()
                && rx.recv_timeout(GONE).is_err()
            {
                tracing::warn!(label, "a window was slow to go");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    /// Every window is made here: nothing else names a builder.
    #[test]
    fn windows_are_made_only_here() {
        fn sources(dir: &Path) -> Vec<std::path::PathBuf> {
            std::fs::read_dir(dir)
                .unwrap()
                .flatten()
                .map(|e| e.path())
                .flat_map(|p| if p.is_dir() { sources(&p) } else { vec![p] })
                .filter(|p| p.extension().is_some_and(|x| x == "rs"))
                .collect()
        }
        let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let here = src.join("windows.rs");
        let elsewhere: Vec<_> = sources(&src)
            .into_iter()
            .filter(|p| *p != here)
            .filter(|p| {
                let source = std::fs::read_to_string(p).unwrap();
                ["WindowBuilder", "WebviewBuilder", "Window::builder"]
                    .iter()
                    .any(|b| source.contains(b))
            })
            .collect();
        assert!(
            elsewhere.is_empty(),
            "windows made outside windows.rs: {elsewhere:?}"
        );
    }

    /// Not on Windows: a test binary can't make an app there (see the
    /// capabilities test in lib.rs).
    #[cfg(not(windows))]
    #[test]
    fn a_window_is_never_made_on_the_main_thread() {
        use tauri::Manager;
        let app = tauri::test::mock_app();
        let main = std::thread::current().id();
        assert!(super::made(app.handle(), "refused", Some(&main), |b| b).is_err());
        assert!(app.get_webview_window("refused").is_none());
        assert!(super::made(app.handle(), "made", None, |b| b).is_ok());
    }
}
