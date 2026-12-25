//! Desk on the iPhone: what the page may ask of the phone and, over the link,
//! of the person's computers.

#![cfg(target_os = "ios")]

mod hub;
mod keychain;
mod latest;
mod pairing;
mod voice_trial;

use std::sync::Arc;

use desk_mobile_core::{Calls, Computer, Computers, Name, Saved, Sockets};
use desk_mobile_link::over_the_relay;
use latest::Latest;
use pairing::Pairing;
use serde::Serialize;
use tauri::async_runtime::{block_on, spawn};
use tauri::ipc::{Channel, Invoke};
use tauri::webview::{PageLoadEvent, WebviewWindowBuilder};
use tauri::{App, AppHandle, Manager, State, Window, WindowEvent, Wry};
use tauri_plugin_desk_device::{Device, Style};
use tokio::sync::watch;
use url::Url;
use uuid::Uuid;

type Shared<'a> = State<'a, Arc<Computers>>;
type Phone<'a> = State<'a, Device<Wry>>;

/// The page being told of the computers.
#[derive(Default)]
struct Following(Latest);

/// What went wrong, for the page's log.
type Command<T = ()> = Result<T, String>;

fn said(why: impl ToString) -> String {
    why.to_string()
}

/// Tells the page what `shown` has, now and at each change, in place of what
/// was telling it before.
fn follow<T>(latest: &Latest, mut shown: watch::Receiver<T>, events: Channel<T>)
where
    T: Clone + Serialize + Send + Sync + 'static,
{
    latest.replace(spawn(async move {
        loop {
            let now = shown.borrow_and_update().clone();
            let _ = events.send(now);
            if shown.changed().await.is_err() {
                return;
            }
        }
    }));
}

// What changes something, or is told in turn, isn't async: those run one at a
// time, in the order the page asked.

#[tauri::command]
fn computers_follow(
    computers: Shared<'_>,
    following: State<'_, Following>,
    events: Channel<Option<Vec<Computer>>>,
) {
    follow(&following.0, computers.shown(), events);
}

#[tauri::command]
fn computer_reconnect(computers: Shared<'_>, id: Uuid) -> Command {
    computers.reconnect(id).map_err(said)
}

#[tauri::command]
fn computer_rename(computers: Shared<'_>, id: Uuid, name: String) -> Command {
    computers
        .rename(id, &name)
        .map_err(said)?
        .then_some(())
        .ok_or_else(|| "That can't be a computer's name.".into())
}

#[tauri::command]
fn computer_remove(computers: Shared<'_>, id: Uuid) -> Command {
    computers.remove(id)
}

#[tauri::command]
fn saved_read(computers: Shared<'_>, computer: Uuid, name: Name) -> Command<Option<String>> {
    computers.read(computer, name)
}

#[tauri::command]
fn saved_write(computers: Shared<'_>, computer: Uuid, name: Name, value: String) -> Command {
    computers.save(computer, name, &value)
}

#[tauri::command]
async fn computers_open(computers: Shared<'_>) -> Command {
    computers.open();
    Ok(())
}

#[tauri::command]
async fn style_set(device: Phone<'_>, style: Style) -> Command {
    device.set_style(style).await.map_err(said)
}

#[tauri::command]
async fn open_settings(device: Phone<'_>) -> Command {
    device.open_settings().await.map_err(said)
}

/// Opens a web or mail address outside the app, and no other: some would act
/// in another app without asking.
#[tauri::command]
async fn open_link(device: Phone<'_>, url: Url) -> Command {
    match url.scheme() {
        "http" | "https" | "mailto" => device.open(url.as_str()).await.map_err(said),
        _ => Err("Only web and mail addresses can be opened.".into()),
    }
}

fn set_up(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    let folder = app.path().app_data_dir()?.join("computers");
    let device = app.state::<Device<Wry>>();
    if let Err(why) = device.keep_out_of_backups(&folder) {
        tracing::warn!(error = %why, "what is saved is in the phone's backups");
    }
    let saved = Saved::at(folder.join("saved"));
    let computers =
        block_on(async { Computers::new(Box::new(keychain::Keychain), saved, over_the_relay()) });
    let hears = Arc::clone(&computers);
    if let Err(why) = device.follow_network(move |over| hears.network(over)) {
        tracing::warn!(error = %why, "the phone's network can't be followed");
    }
    let hears = Arc::clone(&computers);
    let uncovered = move || {
        hears.uncovered();
        let computers = Arc::clone(&hears);
        spawn(async move { computers.open() });
    };
    if let Err(why) = device.follow_active(uncovered) {
        tracing::warn!(error = %why, "the app can't tell when it is used again");
    }
    app.manage(computers);
    if let Err(why) = voice_trial::set_up(app) {
        tracing::error!(error = %why, "there is no voice trial");
    }
    open_page(app.handle())?;
    Ok(())
}

fn open_page(app: &AppHandle) -> tauri::Result<()> {
    for config in &app.config().app.windows {
        WebviewWindowBuilder::from_config(app, config)?
            .on_navigation(|to| to.scheme() == "tauri" || cfg!(dev))
            .on_page_load(|window, load| {
                if load.event() == PageLoadEvent::Started {
                    window.state::<Calls>().forget();
                    window.state::<Sockets>().close_all();
                    if let Err(why) = window
                        .state::<Pairing>()
                        .stop(&window.state::<Device<Wry>>())
                    {
                        tracing::warn!(error = %why, "the camera couldn't be stopped");
                    }
                }
            })
            .build()?;
    }
    Ok(())
}

fn on_window(window: &Window<Wry>, event: &WindowEvent) {
    let Some(computers) = window.try_state::<Arc<Computers>>() else {
        return;
    };
    let computers = Arc::clone(computers.inner());
    match event {
        WindowEvent::Suspended => computers.put_away(),
        WindowEvent::Resumed => {
            computers.returns();
            spawn(async move { computers.came_forward() });
        }
        _ => {}
    }
}

/// `handler` for the first of each of the page's calls that has an id. When
/// Tauri's own way for the page to call fails, as it does while iOS puts the
/// app away, it makes the same call again another way: what the first came to
/// isn't known then, and it is never done twice.
fn once(
    handler: impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static,
) -> impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static {
    move |invoke| {
        let Invoke {
            message, resolver, ..
        } = &invoke;
        let id = message.headers().get("x-desk-once");
        let id = id.and_then(|id| Uuid::try_parse_ascii(id.as_bytes()).ok());
        if id.is_none_or(|id| message.webview_ref().state::<Calls>().is_new(id)) {
            return handler(invoke);
        }
        match message.command() {
            "hub_fetch" | "hub_socket_open" => {
                resolver.clone().reject("What came of it isn't known.");
            }
            _ => resolver.clone().resolve(()),
        }
        true
    }
}

#[tauri::mobile_entry_point]
pub fn run() {
    tracing_subscriber::fmt().with_ansi(false).init();
    tauri::Builder::default()
        .plugin(tauri_plugin_desk_device::init())
        .plugin(tauri_plugin_desk_sound::init())
        .manage(Calls::default())
        .manage(Sockets::default())
        .manage(Pairing::default())
        .manage(Following::default())
        .setup(set_up)
        .on_window_event(on_window)
        .on_web_content_process_terminate(|webview| {
            if let Err(why) = webview.reload() {
                tracing::error!(error = %why, "the page couldn't be opened again");
            }
        })
        .invoke_handler(once(tauri::generate_handler![
            computers_open,
            computer_reconnect,
            computer_remove,
            computer_rename,
            computers_follow,
            hub::hub_fetch,
            hub::hub_socket_open,
            hub::socket_ack,
            hub::socket_close,
            hub::socket_send,
            open_link,
            open_settings,
            pairing::pair_cancel,
            pairing::pair_scan,
            pairing::phone_name,
            saved_read,
            saved_write,
            style_set,
            voice_trial::voice_trial_copy,
            voice_trial::voice_trial_follow,
            voice_trial::voice_trial_remove,
            voice_trial::voice_trial_start,
            voice_trial::voice_trial_stop,
        ]))
        .run(tauri::generate_context!())
        .expect("Desk couldn't start");
}
