//! Desk on the iPhone: what the page may ask of the phone and, over the link,
//! of the person's computers.

#![cfg(target_os = "ios")]

mod hub;
mod keychain;
mod latest;
mod pairing;

use std::sync::Arc;

use desk_mobile_core::{Computer, Computers, Name, Saved, Sockets};
use desk_mobile_link::over_the_relay;
use latest::Latest;
use pairing::Pairing;
use tauri::async_runtime::{block_on, spawn};
use tauri::ipc::Channel;
use tauri::webview::{PageLoadEvent, WebviewWindowBuilder};
use tauri::{App, AppHandle, Manager, State, WindowEvent, Wry};
use tauri_plugin_desk_device::{Device, Style};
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

// What changes something, or is told in turn, isn't async: those run one at a
// time, in the order the page asked.

#[tauri::command]
fn computers_follow(
    computers: Shared<'_>,
    following: State<'_, Following>,
    events: Channel<Vec<Computer>>,
) {
    let mut shown = computers.shown();
    following.0.replace(spawn(async move {
        loop {
            let all = shown.borrow_and_update().clone();
            if let Some(all) = all {
                let _ = events.send(all);
            }
            if shown.changed().await.is_err() {
                return;
            }
        }
    }));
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
async fn app_came_forward(computers: Shared<'_>) -> Command {
    computers.came_forward();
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
    app.manage(computers);
    open_page(app.handle())?;
    Ok(())
}

fn open_page(app: &AppHandle) -> tauri::Result<()> {
    for config in &app.config().app.windows {
        WebviewWindowBuilder::from_config(app, config)?
            .on_navigation(|to| to.scheme() == "tauri" || cfg!(dev))
            .on_page_load(|window, load| {
                if load.event() == PageLoadEvent::Started {
                    window.state::<Sockets>().close_all();
                }
            })
            .build()?;
    }
    Ok(())
}

#[tauri::mobile_entry_point]
pub fn run() {
    tracing_subscriber::fmt().with_ansi(false).init();
    tauri::Builder::default()
        .plugin(tauri_plugin_desk_device::init())
        .manage(Sockets::default())
        .manage(Pairing::default())
        .manage(Following::default())
        .setup(set_up)
        .on_window_event(|window, event| {
            if matches!(event, WindowEvent::Suspended) {
                window.state::<Arc<Computers>>().put_away();
            }
        })
        .on_web_content_process_terminate(|webview| {
            if let Err(why) = webview.reload() {
                tracing::error!(error = %why, "the page couldn't be opened again");
            }
        })
        .invoke_handler(tauri::generate_handler![
            app_came_forward,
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
        ])
        .run(tauri::generate_context!())
        .expect("Desk couldn't start");
}
