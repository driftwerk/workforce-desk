//! Desk on the iPhone: what the page may ask of the phone and, over the link,
//! of the person's computers and, with a token the page never has, of their
//! hubs.

#![cfg(target_os = "ios")]

mod files;
mod hub;
mod keychain;
mod latest;
mod models;
mod myvoice;
mod pairing;
mod talk;
mod voices;
mod workspaces;

use std::path::Path;
use std::sync::Arc;

use desk_mobile_core::{
    Calls, Computer, Computers, Front, Hubs, Name, Places, Private, Saved, Screen, Sockets,
};
use desk_mobile_link::over_the_relay;
use desk_mobile_models::{Fetches, SETS};
use desk_mobile_voice::{Mine, Since, Talks, log_filter};
use latest::Latest;
use pairing::Pairing;
use serde::Serialize;
use tauri::async_runtime::{JoinHandle, block_on, spawn};
use tauri::ipc::{Channel, Invoke};
use tauri::webview::{PageLoadEvent, WebviewWindowBuilder};
use tauri::{App, AppHandle, Manager, State, Window, WindowEvent, Wry};
use tauri_plugin_desk_device::{Device, Online, Style};
use tokio::runtime::Handle;
use tokio::sync::watch;
use tracing_subscriber::layer::{Layer, SubscriberExt};
use tracing_subscriber::util::SubscriberInitExt;
use url::Url;
use uuid::Uuid;

type Shared<'a> = State<'a, Arc<Computers>>;
type Phone<'a> = State<'a, Device<Wry>>;

/// The page being told of the computers, of the hubs, of the speech models, of
/// the person's voice and of the spoken conversation.
#[derive(Default)]
struct Following {
    computers: Latest,
    hubs: Latest,
    mine: Latest,
    models: Latest,
    talk: Latest,
}

/// What went wrong, for the page's log.
type Command<T = ()> = Result<T, String>;

fn said(why: impl ToString) -> String {
    why.to_string()
}

/// Tells the page what `shown` holds, now and each time it changes.
fn follow<T>(mut shown: watch::Receiver<T>, events: Channel<T>) -> JoinHandle<()>
where
    T: Clone + Send + Sync + Serialize + 'static,
{
    spawn(async move {
        loop {
            let all = shown.borrow_and_update().clone();
            let _ = events.send(all);
            if shown.changed().await.is_err() {
                return;
            }
        }
    })
}

// What changes something, or is told in turn, isn't async: those run one at a
// time, in the order the page asked.

#[tauri::command]
fn computers_follow(
    computers: Shared<'_>,
    following: State<'_, Following>,
    events: Channel<Option<Vec<Computer>>>,
) {
    following
        .computers
        .replace(follow(computers.shown(), events));
}

#[tauri::command]
fn computer_reconnect(computers: Shared<'_>, id: Uuid) -> Command {
    computers.reconnect(id).map_err(said)
}

/// Whether `name` is what the computer is called now: not every name can be
/// shown.
#[tauri::command]
fn computer_rename(computers: Shared<'_>, id: Uuid, name: String) -> Command<bool> {
    computers.rename(id, &name).map_err(said)
}

#[tauri::command]
fn computer_remove(computers: Shared<'_>, talks: talk::Shared<'_>, id: Uuid) -> Command {
    computers.remove(id)?;
    talks.removes(id);
    Ok(())
}

#[tauri::command]
fn saved_read(talks: talk::Shared<'_>, place: Uuid, name: Name) -> Command<Option<String>> {
    talks.read(place, name)
}

#[tauri::command]
fn saved_write(talks: talk::Shared<'_>, place: Uuid, name: Name, value: String) -> Command {
    talks.save(place, name, &value)
}

#[tauri::command]
async fn keys_open(computers: Shared<'_>, hubs: State<'_, Arc<Hubs>>) -> Command {
    computers.open();
    hubs.open();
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
    let data = app.path().app_data_dir()?;
    let (computers_folder, hubs_folder) = (data.join("computers"), data.join("hubs"));
    let voice_folder = data.join("voice");
    let mine_folder = data.join("my-voice");
    files::clear_passing();
    let device = app.state::<Device<Wry>>();
    for folder in [&computers_folder, &hubs_folder, &voice_folder, &mine_folder] {
        if let Err(why) = device.keep_out_of_backups(folder) {
            tracing::warn!(error = %why, "what is saved is in the phone's backups");
        }
    }
    let phone = app.handle().clone();
    app.manage(Screen::new(move |on| {
        let told = phone.state::<Device<Wry>>().keep_awake(on);
        if let Err(why) = &told {
            tracing::warn!(error = %why, on, "whether the screen stays on couldn't be set");
        }
        told.is_ok()
    }));
    let saved = Saved::at(computers_folder.join("saved"));
    let phone = models::IPhone(app.handle().clone());
    let (computers, hubs, models, runtime) = block_on(async {
        (
            Computers::new(Box::new(keychain::Keychain), saved, over_the_relay()),
            Hubs::new(Box::new(keychain::Keychain), &hubs_folder),
            Fetches::new(&voice_folder, SETS, Box::new(phone)),
            Handle::current(),
        )
    });
    let hears = (
        Arc::clone(&computers),
        Arc::clone(&hubs),
        Arc::clone(&models),
    );
    let network = move |online: Option<Online>| {
        hears.2.network(models::network_of(online.as_ref()));
        hears.1.network(online.is_some());
        hears.0.network(online.map(|online| online.over));
    };
    if let Err(why) = device.follow_network(network) {
        tracing::warn!(error = %why, "the phone's network can't be followed");
    }
    let private = Private::new(
        Box::new(keychain::Keychain),
        "my voice",
        mine_folder.join("voice"),
    );
    let has = Arc::clone(&models);
    let phone = app.handle().clone();
    let creates = move |file: &Path| {
        phone
            .state::<Device<Wry>>()
            .create_private(file)
            .map_err(said)
    };
    let mine = Mine::new(private, &mine_folder, creates, move || {
        myvoice::are_here(&has)
    });
    let hears = (Arc::clone(&computers), Arc::clone(&hubs), Arc::clone(&mine));
    let uncovered = move || {
        hears.0.uncovered();
        hears.1.returns();
        let (computers, hubs, mine) = hears.clone();
        spawn(async move {
            computers.open();
            hubs.open();
            mine.open();
        });
    };
    if let Err(why) = device.follow_active(uncovered) {
        tracing::warn!(error = %why, "the app can't tell when it is used again");
    }
    let places = Arc::new(Places::new(Arc::clone(&computers), Arc::clone(&hubs)));
    let talks = Talks::new(places.clone(), voice_folder.join("times.json"), runtime);
    let front = Arc::new(Front::default());
    let hears = (Arc::clone(&front), Arc::clone(&talks), Arc::clone(&mine));
    let fronts = move |in_front: bool| {
        hears.0.is(in_front);
        hears.1.goes_away(!in_front);
        if !in_front {
            hears.2.stop();
        }
    };
    if let Err(why) = device.follow_front(fronts) {
        tracing::warn!(error = %why, "the app can't tell when it is put away");
    }
    let hears = Arc::clone(&talks);
    if let Err(why) = device.follow_heat(move |heat| hears.is_heated(talk::heat_of(heat))) {
        tracing::warn!(error = %why, "how hot the phone is can't be followed");
    }
    app.manage(front);
    app.manage(places);
    app.manage(talks);
    app.manage(computers);
    app.manage(hubs);
    app.manage(mine);
    app.manage(models);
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
                    window.state::<Arc<Talks>>().page_goes();
                    window.state::<Arc<Mine>>().stop();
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
    let (Some(computers), Some(hubs), Some(models), Some(talks)) = (
        window.try_state::<Arc<Computers>>(),
        window.try_state::<Arc<Hubs>>(),
        window.try_state::<Arc<Fetches>>(),
        window.try_state::<Arc<Talks>>(),
    ) else {
        return;
    };
    let (computers, hubs) = (Arc::clone(computers.inner()), Arc::clone(hubs.inner()));
    if matches!(event, WindowEvent::Resumed) {
        models.returns();
        window.state::<Screen>().returns();
    }
    match event {
        WindowEvent::Suspended => {
            hubs.put_away();
            computers.put_away();
        }
        WindowEvent::Resumed => match talks.returns() {
            // To connect anew would cut an answer short.
            Since::WentOn => {
                computers.uncovered();
                hubs.returns();
            }
            Since::Held { dialed } => {
                computers.returns();
                hubs.returns();
                spawn(async move {
                    computers.came_forward(dialed);
                    hubs.came_forward();
                });
            }
        },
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
            "file_upload" | "files_pick" | "hub_fetch" | "hub_socket_open" | "voice_sample" => {
                resolver.clone().reject("What came of it isn't known.");
            }
            _ => resolver.clone().resolve(()),
        }
        true
    }
}

#[tauri::mobile_entry_point]
pub fn run() {
    tracing_subscriber::registry()
        .with(
            tracing_subscriber::fmt::layer()
                .with_ansi(false)
                .with_filter(log_filter()),
        )
        .init();
    tauri::Builder::default()
        .plugin(tauri_plugin_desk_device::init())
        .plugin(tauri_plugin_desk_audio::init())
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
            computer_reconnect,
            computer_remove,
            computer_rename,
            computers_follow,
            files::file_open,
            files::file_read,
            files::file_show,
            files::file_upload,
            files::files_drop,
            files::files_keep_only,
            files::files_pasteable,
            files::files_pick,
            hub::hub_fetch,
            hub::hub_socket_open,
            hub::socket_ack,
            hub::socket_close,
            hub::socket_send,
            keys_open,
            models::models_cancel,
            models::models_fetch,
            models::models_follow,
            models::models_remove,
            myvoice::my_voice_cancel,
            myvoice::my_voice_follow,
            myvoice::my_voice_forget,
            myvoice::my_voice_learn,
            myvoice::my_voice_listen,
            myvoice::my_voice_measure,
            myvoice::my_voice_mode,
            myvoice::my_voice_spot,
            myvoice::my_voice_stop,
            myvoice::my_voice_teach,
            myvoice::my_voice_want,
            open_link,
            open_settings,
            pairing::pair_cancel,
            pairing::pair_scan,
            pairing::phone_name,
            saved_read,
            saved_write,
            style_set,
            talk::talk_asks,
            talk::talk_carry_on,
            talk::talk_end,
            talk::talk_follow,
            talk::talk_interrupt,
            talk::talk_modes,
            talk::talk_start,
            talk::talk_taken_back,
            talk::talk_times,
            talk::talk_typed,
            voices::voice_sample,
            voices::voice_sample_here,
            voices::voices_here,
            workspaces::workspace_approve,
            workspaces::workspace_check,
            workspaces::workspace_connect,
            workspaces::workspace_connect_stop,
            workspaces::workspace_disconnect,
            workspaces::workspace_rename,
            workspaces::workspace_untold_seen,
            workspaces::workspaces_follow,
        ]))
        .run(tauri::generate_context!())
        .expect("Desk couldn't start");
}
