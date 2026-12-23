//! The calendars on this Mac (every account the Calendar app has: iCloud,
//! Google, Exchange, subscriptions), carried for this computer's hub.
//!
//! The hub runs in Desk Helper, a program launchd starts: macOS would ask
//! the person about it as a background program of its own. So the
//! calendars are read here, in Desk.app, through EventKit, and the one
//! question ("Desk would like to access your calendars") comes from Desk,
//! once, when the person presses Allow under "Calendars on this computer"
//! ([`calendar_allow`]), never before and never twice.
//!
//! While Desk is open it long-polls the hub (`GET
//! /api/desk/calendars/mac/relay`, the hub's own token) for the hub's calls
//! (the list of calendars, a window of one's events, an event saved or
//! removed), runs each against the store, and posts its answer for that
//! call alone (`POST /api/desk/calendars/mac/relay/{id}`). It tells the hub
//! the calendars changed (`POST /api/desk/calendars/mac/changed`) once
//! they settle after EventKit says so, when Desk is allowed, and, while
//! Desk may see them, when it starts and each time the hub is reached
//! again.
//!
//! These routes are the native side's alone ([`crate::broker::routes::relay_local`]),
//! refused for the page on every hub. Off a Mac nothing starts and nothing
//! asks.

#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

mod courier;
#[cfg(target_os = "macos")]
mod event_kit;
pub mod protocol;
#[cfg(test)]
mod tests;

use std::future::Future;
use std::sync::{Arc, Mutex};

use chrono::{DateTime, Utc};
use tokio::sync::{Notify, watch};

use crate::broker::{Answer, Unanswered};
pub use protocol::Access;
use protocol::{Calendar, Found, Remove, Save};

/// The Mac's calendars, as the courier and the page's commands use them.
pub trait Store: Send + Sync + 'static {
    /// Whether Desk may see them now. Never asks.
    fn access(&self) -> Access;
    /// Asks the person (the system's own question), and whether Desk may
    /// see them once they answered.
    fn request(&self) -> impl Future<Output = Access> + Send;
    fn calendars(&self) -> impl Future<Output = Result<Vec<Calendar>, String>> + Send;
    /// Calendar `calendar`'s events from `from` to `to`, each occurrence
    /// of a repeating one on its own.
    fn events(
        &self,
        calendar: String,
        from: DateTime<Utc>,
        to: DateTime<Utc>,
    ) -> impl Future<Output = Result<Vec<Found>, String>> + Send;
    /// The event's id once saved.
    fn save(&self, save: Save) -> impl Future<Output = Result<String, String>> + Send;
    fn remove(&self, remove: Remove) -> impl Future<Output = Result<(), String>> + Send;
}

/// The store, what is told of its changes, and the access last seen, while
/// Desk is open.
pub struct Calendars<S> {
    store: Arc<S>,
    changed: Arc<Notify>,
    seen: Mutex<Access>,
    stop: watch::Sender<bool>,
}

impl<S: Store> Calendars<S> {
    fn new(store: Arc<S>, changed: Arc<Notify>, stop: watch::Sender<bool>) -> Self {
        let seen = Mutex::new(store.access());
        Self {
            store,
            changed,
            seen,
            stop,
        }
    }

    /// Whether Desk may see the calendars now, the hub told once Desk came
    /// to be allowed (by Allow, or in System Settings).
    pub fn access(&self) -> Access {
        let now = self.store.access();
        let was = std::mem::replace(
            &mut *self.seen.lock().unwrap_or_else(|e| e.into_inner()),
            now,
        );
        if now == Access::Granted && was != Access::Granted {
            self.changed.notify_one();
        }
        now
    }

    /// Asks the person only when they never were, and tells the hub once
    /// they allowed it.
    pub async fn allow(&self) -> Access {
        match self.access() {
            Access::NotAsked => {
                self.store.request().await;
                self.access()
            }
            other => {
                tracing::info!(access = ?other, "Desk wasn't asked again to see this Mac's calendars");
                other
            }
        }
    }

    pub fn stop(&self) {
        let _ = self.stop.send(true);
    }
}

/// No calendars: off a Mac there is no store, so nothing is ever made of
/// this.
#[cfg(not(target_os = "macos"))]
pub enum Absent {}

#[cfg(not(target_os = "macos"))]
impl Store for Absent {
    fn access(&self) -> Access {
        match *self {}
    }

    async fn request(&self) -> Access {
        match *self {}
    }

    async fn calendars(&self) -> Result<Vec<Calendar>, String> {
        match *self {}
    }

    async fn events(
        &self,
        _: String,
        _: DateTime<Utc>,
        _: DateTime<Utc>,
    ) -> Result<Vec<Found>, String> {
        match *self {}
    }

    async fn save(&self, _: Save) -> Result<String, String> {
        match *self {}
    }

    async fn remove(&self, _: Remove) -> Result<(), String> {
        match *self {}
    }
}

#[cfg(target_os = "macos")]
pub type Native = event_kit::EventKit;
#[cfg(not(target_os = "macos"))]
pub type Native = Absent;

/// What the page is told once the Mac's calendars
/// (or Desk's access to them) changed and settled: it reads them again.
pub const CHANGED: &str = "mac-calendars-changed";

/// Starts the Mac's calendars' courier while Desk is open, each change
/// EventKit says told to it and to the page.
#[cfg(target_os = "macos")]
pub fn start(app: tauri::AppHandle) -> Calendars<Native> {
    use tauri::Emitter;
    let (changed, page) = (Arc::new(Notify::new()), Arc::new(Notify::new()));
    let (hub_told, page_told) = (Arc::clone(&changed), Arc::clone(&page));
    let store = Arc::new(event_kit::EventKit::new(move || {
        hub_told.notify_one();
        page_told.notify_one();
    }));
    let (stop, stopped) = watch::channel(false);
    let pace = courier::Pace::default();
    let shown = app.clone();
    tauri::async_runtime::spawn(courier::on_settled(
        page,
        stopped.clone(),
        pace.settle,
        move || {
            let access = system_access();
            tracing::info!(access = ?access, "this Mac's calendars changed");
            if let Err(e) = shown.emit(CHANGED, ()) {
                tracing::warn!(error = %e, "the page couldn't be told this Mac's calendars changed");
            }
            std::future::ready(())
        },
    ));
    tauri::async_runtime::spawn(courier::run(
        Arc::new(Desk(app)),
        Arc::clone(&store),
        Arc::clone(&changed),
        chrono::Local,
        stopped,
        pace,
    ));
    Calendars::new(store, changed, stop)
}

/// Whether Desk may see the Mac's calendars, as the system tells it.
#[cfg(target_os = "macos")]
pub fn system_access() -> Access {
    event_kit::status()
}

#[cfg(not(target_os = "macos"))]
pub fn system_access() -> Access {
    Access::Unsupported
}

/// Whether Desk may see this computer's calendars. Never asks.
#[tauri::command]
pub fn calendar_access(app: tauri::AppHandle) -> Access {
    use tauri::Manager;
    app.try_state::<Calendars<Native>>()
        .map_or(Access::Unsupported, |c| c.access())
}

/// Asks the person to let Desk see this computer's calendars, the one
/// path that asks, and only when they never were: what they said.
#[tauri::command]
pub async fn calendar_allow(app: tauri::AppHandle) -> Access {
    use tauri::Manager;
    match app.try_state::<Calendars<Native>>() {
        Some(c) => c.allow().await,
        None => Access::Unsupported,
    }
}

/// This computer's hub through its broker.
struct Desk(tauri::AppHandle);

impl Desk {
    async fn send(
        &self,
        method: &str,
        target: &str,
        body: Option<Vec<u8>>,
        most: usize,
    ) -> Result<Answer, Unanswered> {
        use tauri::Manager;
        self.0
            .state::<crate::broker::Broker>()
            .relay_local(method, target, body, most)
            .await
    }
}

/// The most of an answer to a post read.
const MOST_POSTED: usize = 64 * 1024;

impl courier::Ends for Desk {
    async fn take(&self) -> Result<Answer, Unanswered> {
        self.send(
            "GET",
            "/api/desk/calendars/mac/relay",
            None,
            courier::MOST_POLL,
        )
        .await
    }

    async fn answer(&self, id: &str, body: Vec<u8>) -> Result<Answer, Unanswered> {
        let target = format!("/api/desk/calendars/mac/relay/{id}");
        self.send("POST", &target, Some(body), MOST_POSTED).await
    }

    async fn changed(&self) -> Result<Answer, Unanswered> {
        self.send(
            "POST",
            "/api/desk/calendars/mac/changed",
            Some(b"{}".to_vec()),
            MOST_POSTED,
        )
        .await
    }
}
