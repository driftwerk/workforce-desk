mod alarm_window;
mod attachments;
mod badge;
mod bosses;
mod broker;
mod chrome_host;
#[cfg(test)]
mod commands;
mod crew_relay;
mod custom_frame;
mod drops;
mod edit_menu;
mod face_window;
mod files;
mod fonts;
mod frame;
mod grid_windows;
mod helper;
mod hub_io;
mod hubs;
mod issues_relay;
mod key_copies;
mod knows_home;
mod knows_machines;
mod links;
mod local_bosses;
mod logins;
mod mac_calendars;
mod machine_accounts;
mod machine_secret;
mod machine_setup;
mod machines;
mod navigation;
mod pair_gate;
mod paired;
mod phone_workspaces;
mod privacy;
mod remote_images;
mod repos;
mod reread;
mod state;
mod support;
mod terminals;
mod tuple;
mod updates;
mod voice;
mod windows;
mod wsl;

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use desk_core::Paths;
use desk_core::backend::Backend;
use desk_core::host::Host;
use helper::Login;
use serde::Serialize;
use tauri::{Emitter, Manager, State};

struct App {
    /// The app's own folder: settings, hubs, themes, its log.
    paths: Paths,
    /// Where the hub and its helper run, and their folder; none on Windows
    /// until Desk is set up inside WSL.
    backend: Option<Backend>,
    helper: Mutex<helper::Status>,
    hubd_log: helper::HubdLog,
    /// Why Desk last couldn't find this computer's hub; none once it has.
    unreached: Mutex<Option<String>>,
    _themes: Mutex<Option<notify::RecommendedWatcher>>,
}

/// What a command that needs the backend says when Windows has none yet.
const NOT_SET_UP: &str =
    "Desk runs this computer's agents inside Linux, with WSL: finish setting it up first.";

impl App {
    fn backend(&self) -> CommandResult<Backend> {
        self.backend.clone().ok_or_else(|| NOT_SET_UP.to_string())
    }

    /// Logged once for as long as the same reason lasts, any secret taken out.
    fn reached(&self, outcome: Result<(), &str>) {
        let why = outcome.err().map(|w| desk_core::redact::redact(w, &[]));
        let mut kept = self.unreached.lock().expect("unreached");
        if let Some(why) = why.as_deref().filter(|w| kept.as_deref() != Some(*w)) {
            tracing::warn!(%why, "Desk couldn't find its helper's hub");
        }
        *kept = why;
    }

    /// The end of Desk Helper's log, never read on the calling thread: on
    /// Windows the backend's folder is inside WSL.
    async fn hubd_log(&self) -> Option<String> {
        let (paths, backend) = (self.paths.clone(), self.backend.clone());
        self.hubd_log
            .tail(move || helper::read_hubd_log(&paths, backend.as_ref()))
            .await
    }
}

/// The backend on this computer: in the app's own folder on macOS and
/// Linux; on Windows, inside the WSL distro setup chose, once it has.
fn backend_of(paths: &Paths) -> eyre::Result<Option<Backend>> {
    if !cfg!(windows) {
        return Ok(Some(Backend::native(paths.clone())));
    }
    Ok(match desk_core::backend::read_host(paths)? {
        Some(Host::Wsl(w)) => Some(Backend::wsl(w)),
        // A machine is never this computer's backend.
        Some(Host::Native | Host::Ssh(_)) | None => None,
    })
}

/// Where the local hub is, as the page learns it. Never its token: the page
/// reaches the hub's admin surface only through [`broker`], which holds it.
#[derive(Debug, Serialize)]
struct HubConnection {
    url: String,
}

impl HubConnection {
    /// The hub at `address`, as the page is told it.
    fn at(address: &url::Url) -> Self {
        Self {
            url: address.origin().ascii_serialization(),
        }
    }
}

type CommandResult<T> = Result<T, String>;

fn text<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

/// The local hub's address, once it has one and its token. On first launch
/// `desk-hubd` is still creating them, so this waits for both.
#[tauri::command]
async fn hub_connection(
    app: State<'_, App>,
    broker: State<'_, broker::Broker>,
) -> CommandResult<HubConnection> {
    let reached = reach_local(&app, &broker).await;
    app.reached(reached.as_ref().map(drop).map_err(String::as_str));
    reached
}

async fn reach_local(app: &App, broker: &broker::Broker) -> CommandResult<HubConnection> {
    let backend = app.backend()?;
    let deadline = Instant::now() + Duration::from_secs(120);
    loop {
        if let Some(address) = broker.address().await? {
            return Ok(HubConnection::at(&address));
        }
        // Say at once when Desk Helper can't start, rather than wait.
        let login = backend.clone();
        let blocked =
            tauri::async_runtime::spawn_blocking(move || helper::login(&login).status().blocked())
                .await
                .map_err(text)?;
        if let Some(why) = blocked {
            return Err(why);
        }
        // The page shows how far it has got meanwhile, and asks again.
        if Instant::now() > deadline {
            return Err("Desk isn’t ready yet.".into());
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

/// What the page needs to know about this computer, read once at start.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HostInfo {
    /// `macos`, `linux` or `windows`.
    platform: &'static str,
    /// Where the backend runs; none on Windows until Desk is set up in WSL.
    host: Option<Host>,
    computer_name: Option<String>,
    /// Where the backend keeps its secrets, as Help names it.
    keys: &'static str,
}

#[tauri::command]
async fn host_info(app: State<'_, App>) -> CommandResult<HostInfo> {
    let (paths, backend) = (app.paths.clone(), app.backend.clone());
    tauri::async_runtime::spawn_blocking(move || {
        let keys = match &backend {
            Some(b) => desk_core::Secrets::for_host(&b.paths, &b.host),
            None => desk_core::Secrets::for_host(&paths, &Host::Native),
        };
        Ok(HostInfo {
            platform: std::env::consts::OS,
            keys: keys.map_err(text)?.store().name(),
            host: backend.map(|b| b.host),
            computer_name: desk_core::computer_name(),
        })
    })
    .await
    .map_err(text)?
}

/// Held while Desk writes its own files (settings, themes), one at a time
/// as the main thread once kept them: a write reads what it replaces, and
/// goes through a temporary file of the same name.
static WRITING: Mutex<()> = Mutex::new(());

/// `write` holding [`WRITING`], off the main thread.
async fn written<T: Send + 'static>(
    write: impl FnOnce() -> CommandResult<T> + Send + 'static,
) -> CommandResult<T> {
    blocking(move || {
        let _one = WRITING
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        write()
    })
    .await
}

#[tauri::command]
async fn settings_load(app: State<'_, App>) -> CommandResult<files::Settings> {
    let paths = app.paths.clone();
    blocking(move || files::load_settings(&paths).map_err(text)).await
}

#[tauri::command]
async fn settings_save(
    app: State<'_, App>,
    app_handle: tauri::AppHandle,
    window: tauri::WebviewWindow,
    settings: files::Settings,
) -> CommandResult<()> {
    let paths = app.paths.clone();
    let from_main = window.label() == "main";
    written(move || {
        let settings = if from_main {
            settings
        } else {
            files::with_faces_on_file(&paths, settings)
        };
        let written = files::save_settings(&paths, &settings).map_err(text)?;
        app_handle.state::<voice::Voice>().follow_face(&written);
        // Running audio follows at once (what was written: an older window's
        // audio isn't): a new device or echo cancelling rebuilds it, the rest
        // applies as it is.
        let before = desk_voice::audio::prefs::get();
        desk_voice::audio::prefs::set(written.audio.clone());
        if before.only_my_voice != written.audio.only_my_voice
            || before.input != written.audio.input
        {
            voice::only::changed(&app_handle);
        }
        Ok(())
    })
    .await
}

#[tauri::command]
async fn themes_list(app: State<'_, App>) -> CommandResult<Vec<files::ThemeFile>> {
    let themes = app.paths.themes();
    blocking(move || files::list_themes(&themes).map_err(text)).await
}

#[tauri::command]
async fn themes_write(app: State<'_, App>, id: String, source: String) -> CommandResult<()> {
    let themes = app.paths.themes();
    written(move || files::write_theme(&themes, &id, &source).map_err(text)).await
}

/// The theme proposals agents made, which the person hasn't kept.
#[tauri::command]
async fn themes_proposals(app: State<'_, App>) -> CommandResult<Vec<files::ThemeFile>> {
    let themes = app.paths.themes();
    blocking(move || files::list_proposals(&themes).map_err(text)).await
}

/// Saves an agent's theme proposal: a proposal's file in the themes folder,
/// never a theme, nor one of Desk's own.
#[tauri::command]
async fn themes_propose(app: State<'_, App>, id: String, source: String) -> CommandResult<()> {
    let themes = app.paths.themes();
    written(move || files::write_proposal(&themes, &id, &source).map_err(text)).await
}

#[tauri::command]
async fn themes_proposal_remove(app: State<'_, App>, id: String) -> CommandResult<()> {
    let themes = app.paths.themes();
    written(move || files::remove_proposal(&themes, &id).map_err(text)).await
}

/// `f` off the main thread: no command waits there on a file, a lock or
/// another program, which would freeze every window.
async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> CommandResult<T> + Send + 'static,
) -> CommandResult<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(text)?
}

/// Opens the themes folder in the system's file manager.
#[tauri::command]
async fn themes_reveal(handle: tauri::AppHandle, app: State<'_, App>) -> CommandResult<()> {
    use tauri_plugin_opener::OpenerExt;
    let dir = app.paths.themes();
    blocking(move || {
        std::fs::create_dir_all(&dir).map_err(text)?;
        handle
            .opener()
            .open_path(dir.to_string_lossy(), None::<&str>)
            .map_err(text)
    })
    .await
}

/// Opens a folder the local hub keeps, such as an agent's documents, in the
/// system's file manager.
#[tauri::command]
async fn hub_path_open(
    handle: tauri::AppHandle,
    app: State<'_, App>,
    path: PathBuf,
) -> CommandResult<()> {
    use tauri_plugin_opener::OpenerExt;
    let paths = app.paths.clone();
    blocking(move || {
        let path = files::within_hub_data(&paths, &path).map_err(text)?;
        handle
            .opener()
            .open_path(path.to_string_lossy(), None::<&str>)
            .map_err(text)
    })
    .await
}

/// Shows a place the local hub keeps in the system's file manager.
#[tauri::command]
async fn hub_path_reveal(app: State<'_, App>, path: PathBuf) -> CommandResult<()> {
    let paths = app.paths.clone();
    blocking(move || {
        let path = files::within_hub_data(&paths, &path).map_err(text)?;
        tauri_plugin_opener::reveal_item_in_dir(path).map_err(text)
    })
    .await
}

/// Shows Desk's own log on this computer in the system's file manager.
#[tauri::command]
async fn machine_reveal_log(app: State<'_, App>) -> CommandResult<()> {
    let log = app.paths.logs().join("desk.log");
    blocking(move || {
        if !log.exists() {
            return Err("Desk hasn't written its log on this computer yet.".into());
        }
        tauri_plugin_opener::reveal_item_in_dir(&log).map_err(text)
    })
    .await
}

#[tauri::command]
async fn hubs_list(
    app: State<'_, App>,
    machines: State<'_, machines::MachineIo>,
) -> CommandResult<Vec<hubs::HubAccount>> {
    let (paths, backend) = (app.paths.clone(), app.backend.clone());
    let mut all =
        tauri::async_runtime::spawn_blocking(move || hubs::accounts(&paths, backend.as_ref()))
            .await
            .map_err(text)?
            .map_err(text)?;
    // Each machine's, once Desk has reached it.
    all.extend(machines.accounts());
    Ok(all)
}

/// Leaves a paired hub, and forgets it and its token: `None` once the hub was
/// told, else the phones it may still have through this Desk. (A hub is
/// paired, and its token kept, by `hub_io::pair_collect`: the page never
/// holds one to hand over.)
#[tauri::command]
async fn hubs_remove(
    handle: tauri::AppHandle,
    app: State<'_, App>,
    io: State<'_, hub_io::HubIo>,
    ending: State<'_, Arc<knows_machines::Ending>>,
    machines: State<'_, Arc<desk_machine::Machines>>,
    id: String,
) -> CommandResult<Option<Vec<String>>> {
    if hubs::machine_of(&id).is_some() {
        return Err("A machine is removed from Settings → Machines.".into());
    }
    // Its agents' links are revoked while Desk can still ask it to.
    bosses::hub_removing(&handle, &id).await?;
    // What agents there see of the person's work stops with the hub: their
    // links are unlinked on this computer's hub and each machine's, and the
    // tokens ended there while Desk still holds its device token.
    let list = {
        let machines = Arc::clone(&machines);
        tauri::async_runtime::spawn_blocking(move || knows_machines::machines_of(&machines))
            .await
            .unwrap_or_default()
    };
    let here: Vec<String> = std::iter::once(desk_core::LOCAL_HUB_ID.to_string())
        .chain(list.iter().map(|m| m.hub.clone()))
        .collect();
    let engines: Vec<String> = std::iter::once(hub_io::KNOWS_ENGINE_ID.to_string())
        .chain(list.iter().map(|m| m.id.clone()))
        .collect();
    ending.hub(&io, &id, &here, &engines).await;
    let address = hubs::read_records(&app.paths)
        .map_err(text)?
        .into_iter()
        .find_map(|r| (r.id == id).then_some(r.url));
    let untold = match address {
        Some(at) => phone_workspaces::leave(io.paired(), &app.paths, &id, &at).await,
        None => None,
    };
    let removed = hubs::remove(&app.paths, &id).map_err(text);
    io.forget();
    // Its agents boss nothing here any more: their groups are stopped.
    if removed.is_ok() {
        bosses::hub_removed(handle, id);
    }
    removed.map(|()| untold)
}

/// Names a paired workspace as it names itself (`/api/me`'s `workspace`).
#[tauri::command]
async fn hubs_rename(
    app: State<'_, App>,
    io: State<'_, hub_io::HubIo>,
    id: String,
    label: String,
) -> CommandResult<()> {
    if hubs::machine_of(&id).is_some() || id == desk_core::LOCAL_HUB_ID {
        return Err("Only a workspace is renamed here.".into());
    }
    let paths = app.paths.clone();
    blocking(move || hubs::rename(&paths, &id, &label).map_err(text)).await?;
    io.forget();
    Ok(())
}

#[tauri::command]
fn tuple_enable(app: tauri::AppHandle, tuple: State<'_, tuple::Tuple>, names: Vec<String>) {
    tuple.enable(app, names);
}

#[tauri::command]
fn tuple_disable(tuple: State<'_, tuple::Tuple>) {
    tuple.disable();
}

#[tauri::command]
async fn tuple_reply(agent: String, answer: String) -> CommandResult<()> {
    let tuple = desk_tuple::binary().ok_or("Tuple isn't installed on this computer")?;
    desk_tuple::notify(&tuple, &agent, &answer)
        .await
        .map_err(text)
}

/// Whether this computer has Tuple: Settings offers it only then.
#[tauri::command]
fn tuple_available() -> bool {
    desk_tuple::binary().is_some()
}

#[tauri::command]
async fn login_start(
    app: tauri::AppHandle,
    plan: logins::Plan,
    to: Option<logins::ClaudeUse>,
) -> CommandResult<()> {
    let backend = app.state::<App>().backend()?;
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<logins::Logins>()
            .start(&app, backend, plan, to.unwrap_or_default())
    })
    .await
    .map_err(text)?
}

/// Off the main thread: typing the code waits on the sign-in's terminal.
#[tauri::command]
async fn login_code(app: tauri::AppHandle, plan: logins::Plan, code: String) -> CommandResult<()> {
    blocking(move || app.state::<logins::Logins>().code(plan, &code)).await
}

/// Off the main thread: inside WSL, ending a sign-in runs `wsl.exe`.
#[tauri::command]
async fn login_cancel(app: tauri::AppHandle, plan: logins::Plan) -> CommandResult<()> {
    let backend = app.state::<App>().backend().ok();
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<logins::Logins>().cancel(plan, backend.as_ref())
    })
    .await
    .map_err(text)
}

/// Where Desk Helper stands, as Settings → Help shows it. Registers it
/// again first if it was found unregistered (the person may have removed it).
#[tauri::command]
async fn helper_status(app: State<'_, App>) -> CommandResult<helper::Status> {
    let backend = app.backend.clone();
    let status = tauri::async_runtime::spawn_blocking(move || {
        let Some(backend) = backend else {
            return helper::Status::NotRegistered;
        };
        let login = helper::login(&backend);
        match login.status() {
            helper::Status::NotRegistered => login.ensure(),
            status => status,
        }
    })
    .await
    .map_err(text)?;
    *app.helper.lock().expect("helper") = status.clone();
    Ok(status)
}

/// Starts Desk Helper now, the way the system starts it at login (the
/// installed app: its login item; a development run starts nothing — the
/// supervisor is started by hand), and says where it stands.
#[tauri::command]
async fn helper_start(app: State<'_, App>) -> CommandResult<helper::Status> {
    let backend = app.backend.clone();
    let status = tauri::async_runtime::spawn_blocking(move || match backend {
        Some(backend) => helper::login(&backend).start(),
        None => helper::Status::NotRegistered,
    })
    .await
    .map_err(text)?;
    *app.helper.lock().expect("helper") = status.clone();
    Ok(status)
}

/// Why Desk can't find Desk Helper's hub, while it can't; else what
/// `desk-hubd.log` last said about Desk Helper stopping, if readable.
#[tauri::command]
async fn helper_last_reason(app: State<'_, App>) -> CommandResult<Option<String>> {
    let unreached = app.unreached.lock().expect("unreached").clone();
    Ok(match unreached {
        Some(why) => Some(why),
        None => app
            .hubd_log()
            .await
            .as_deref()
            .and_then(helper::shown_reason),
    })
}

/// How far Desk Helper has got since it last started, from its log; none
/// when it hasn't logged a start.
#[tauri::command]
async fn helper_progress(app: State<'_, App>) -> CommandResult<Option<helper::Stage>> {
    Ok(app.hubd_log().await.as_deref().and_then(helper::stage))
}

/// Copies Desk into the Applications folder, then quits and opens the copy
/// (macOS, when it runs from its disk image or Downloads). Answers only
/// when it couldn't, with why.
#[tauri::command]
async fn helper_move_to_applications(
    handle: tauri::AppHandle,
    app: State<'_, App>,
) -> CommandResult<()> {
    #[cfg(target_os = "macos")]
    {
        // Only a Desk that can't keep running where it is moves itself.
        let backend = app.backend()?;
        let status = tauri::async_runtime::spawn_blocking(move || helper::login(&backend).status())
            .await
            .map_err(text)?;
        if status != helper::Status::MoveToApplications {
            return Err("Desk is already where it can keep running, so it moves nothing.".into());
        }
        let exe = std::env::current_exe().map_err(text)?;
        let moved = tauri::async_runtime::spawn_blocking(move || {
            helper::moving::copy_to_applications(&exe)
        })
        .await
        .map_err(text)?
        .map_err(text)?;
        tracing::info!(to = %moved.display(), "Desk copied itself to Applications; reopening there");
        helper::moving::reopen_after_exit(&moved).map_err(text)?;
        handle.exit(0);
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (handle, app);
        Err("Only Desk on a Mac is moved to the Applications folder.".into())
    }
}

#[tauri::command]
fn helper_open_login_items(app: State<'_, App>) {
    if let Some(backend) = &app.backend {
        helper::login(backend).open_settings();
    }
}

/// Off the main thread: finding the CLI reads the login shell's PATH.
#[tauri::command]
async fn cli_installed(app: State<'_, App>, plan: logins::install::Cli) -> CommandResult<bool> {
    let backend = app.backend()?;
    tauri::async_runtime::spawn_blocking(move || logins::install::installed(&backend, plan))
        .await
        .map_err(text)
}

#[tauri::command]
async fn cli_install(app: tauri::AppHandle, plan: logins::install::Cli) -> CommandResult<()> {
    let backend = app.state::<App>().backend()?;
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<logins::install::Installs>()
            .start(&app, backend, plan)
    })
    .await
    .map_err(text)?
}

/// Saves a zip of recent logs, every secret taken out, at `path`.
#[tauri::command]
async fn report_save(app: State<'_, App>, path: PathBuf, about: String) -> CommandResult<()> {
    let (paths, backend) = (app.paths.clone(), app.backend.clone());
    let helper = format!("{:?}", *app.helper.lock().expect("helper"));
    tauri::async_runtime::spawn_blocking(move || {
        let about = format!(
            "{about}\n{}\nDesk Helper: {helper}\n",
            os_version(backend.as_ref())
        );
        let known = support::known_secrets(&paths, backend.as_ref());
        support::write_report(&paths, backend.as_ref(), &known, &about, &path)
    })
    .await
    .map_err(text)?
    .map_err(text)
}

/// The system and its version, as a report says it ("macOS 15.1"), and
/// with WSL the distro and its kernel.
fn os_version(backend: Option<&Backend>) -> String {
    let system = match tauri_plugin_os::platform() {
        "macos" => "macOS",
        "windows" => "Windows",
        "linux" => "Linux",
        other => other,
    };
    let os = format!("{system} {}", tauri_plugin_os::version());
    match backend.map(|b| &b.host) {
        Some(host @ Host::Wsl(w)) => {
            let kernel = host
                .invocation("uname", &["-r"])
                .output_within(desk_core::backend::ASK_WAIT)
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                .unwrap_or_default();
            format!("{os}\nWSL: {} (kernel {kernel})", w.distro)
        }
        Some(Host::Native | Host::Ssh(_)) | None => os,
    }
}

/// Stops Desk Helper and takes it out of what starts at login; with
/// `everything`, deletes Desk's folders and secrets too.
#[tauri::command]
async fn data_remove(app: State<'_, App>, everything: bool) -> CommandResult<()> {
    let (paths, backend) = (app.paths.clone(), app.backend.clone());
    tauri::async_runtime::spawn_blocking(move || {
        support::remove(&paths, backend.as_ref(), everything)
    })
    .await
    .map_err(text)?
    .map_err(text)
}

/// Everything Desk keeps to restore (its own copy; the hub has the same).
#[tauri::command]
fn desk_state_load(store: State<'_, Arc<state::StateStore>>) -> BTreeMap<String, state::Entry> {
    store.all()
}

/// A change the page made, kept at once and written within the debounce.
#[tauri::command]
fn desk_state_put(store: State<'_, Arc<state::StateStore>>, key: String, value: serde_json::Value) {
    store.put(&key, value);
}

#[tauri::command]
fn desk_state_remove(store: State<'_, Arc<state::StateStore>>, key: String) {
    store.remove(&key);
}

/// The hub has stored `value` under `key`.
#[tauri::command]
fn desk_state_synced(
    store: State<'_, Arc<state::StateStore>>,
    key: String,
    value: serde_json::Value,
    updated_at: Option<String>,
) {
    store.synced(&key, &value, updated_at);
}

/// The hub's value for `key` (none: it has none), taken unless this one
/// hasn't reached the hub yet. True when taken.
#[tauri::command]
fn desk_state_adopt(
    store: State<'_, Arc<state::StateStore>>,
    key: String,
    value: Option<serde_json::Value>,
    updated_at: Option<String>,
) -> bool {
    store.adopt(&key, value.map(|v| (v, updated_at)))
}

#[tauri::command]
async fn desk_state_flush(store: State<'_, Arc<state::StateStore>>) -> CommandResult<()> {
    let store = Arc::clone(&store);
    blocking(move || store.flush().map_err(text)).await
}

/// The page has put back what was open and painted its theme: the window
/// takes the theme's background (`#RRGGBB`, see `window_background`), seen
/// at its edges while it resizes, and can be seen.
#[tauri::command]
fn desk_ready(window: tauri::WebviewWindow, frames: State<'_, Frames>, background: Option<String>) {
    tracing::info!(label = window.label(), "page ready");
    if let Some(bg) = background {
        window_background(window.clone(), bg);
    }
    if let Some(t) = frames.0.lock().expect("frames").get(window.label()) {
        t.show(&window, "page ready");
    } else {
        let _ = window.show();
    }
}

/// Keeps a window's own background on its theme's (`#RRGGBB`), and a clear
/// one's (an alarm's) clear; a colour that isn't one is left out.
#[tauri::command]
fn window_background(window: tauri::WebviewWindow, background: String) {
    if alarm_window::is_clear(&window) {
        return;
    }
    match theme_colour(&background) {
        Some(c) => {
            if let Err(e) = window.set_background_color(Some(c)) {
                tracing::warn!(label = window.label(), error = %e, "couldn't set the window's background");
            }
        }
        None => {
            // What the page sent, cut short: it may be anything.
            let shown: String = background.chars().take(16).collect();
            tracing::warn!(
                label = window.label(),
                background = %shown,
                "not a background colour"
            )
        }
    }
}

/// `#RRGGBB` as an opaque colour.
fn theme_colour(hex: &str) -> Option<tauri::window::Color> {
    let h = hex.strip_prefix('#')?;
    if h.len() != 6 || !h.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let at = |i: usize| u8::from_str_radix(&h[i..i + 2], 16).ok();
    Some(tauri::window::Color(at(0)?, at(2)?, at(4)?, 255))
}

/// Each window's frame keeper, by label.
#[derive(Default)]
struct Frames(Mutex<BTreeMap<String, Arc<frame::Tracker>>>);

/// Desk's windows of their own (grids', the face's) are opened and closed
/// one at a time.
#[derive(Default)]
struct WindowTurn(tokio::sync::Mutex<()>);

/// Opens grid `grid`'s own window on its monitor (or brings it forward if
/// it's open); answers the monitor it's on, or none when that monitor isn't
/// connected (the grid waits for it).
#[tauri::command]
async fn grid_window_open(
    app: tauri::AppHandle,
    turn: State<'_, WindowTurn>,
    store: State<'_, Arc<state::StateStore>>,
    grid: String,
    title: String,
    mode: grid_windows::Mode,
    monitor: Option<grid_windows::Wanted>,
) -> CommandResult<Option<grid_windows::MonitorInfo>> {
    let _turn = turn.0.lock().await;
    let store = store.inner().clone();
    blocking(move || {
        let label = grid_windows::label(&grid);
        if let Some(w) = app.get_webview_window(&label) {
            let _ = w.set_focus();
            return Ok(grid_windows::monitor_of(&w));
        }
        let made =
            grid_windows::open(&app, store, &grid, &title, mode, monitor.as_ref()).map_err(text)?;
        Ok(made.map(|(tracker, monitor)| {
            app.state::<Frames>()
                .0
                .lock()
                .expect("frames")
                .insert(label, tracker);
            monitor
        }))
    })
    .await
}

/// Closes grid `grid`'s window, if it has one (its monitor went away, or
/// the grid moved back to the main window), and waits until it's gone.
#[tauri::command]
async fn grid_window_close(
    app: tauri::AppHandle,
    turn: State<'_, WindowTurn>,
    frames: State<'_, Frames>,
    grid: String,
) -> CommandResult<()> {
    let _turn = turn.0.lock().await;
    let label = grid_windows::label(&grid);
    frames.0.lock().expect("frames").remove(&label);
    blocking(move || {
        if let Some(w) = app.get_webview_window(&label) {
            windows::unmake(&w);
        }
        Ok(())
    })
    .await
}

/// Brings Desk's main window forward: shown, out of the Dock and focused
/// (for the Ask shortcut, and for a thread or a ticket a grid's own window
/// opened there).
#[tauri::command]
fn main_window_focus(app: tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// The grids that have a window of their own now.
#[tauri::command]
fn grid_windows_open(app: tauri::AppHandle) -> Vec<String> {
    app.webview_windows()
        .keys()
        .filter_map(|l| l.strip_prefix("grid-").map(str::to_string))
        .collect()
}

/// Opens the talking head's own window, unless it's open.
#[tauri::command]
async fn face_window_open(
    app: tauri::AppHandle,
    turn: State<'_, WindowTurn>,
    store: State<'_, Arc<state::StateStore>>,
) -> CommandResult<()> {
    let _turn = turn.0.lock().await;
    let store = store.inner().clone();
    blocking(move || {
        if app.get_webview_window(face_window::LABEL).is_none() {
            let tracker = face_window::open(&app, store).map_err(text)?;
            app.state::<Frames>()
                .0
                .lock()
                .expect("frames")
                .insert(face_window::LABEL.into(), tracker);
            // The main window went while this one was made: it goes too.
            if app.get_webview_window("main").is_none() {
                close_face(&app);
            }
        }
        Ok(())
    })
    .await
}

/// Takes the talking head's own window away, if it's open.
fn close_face<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    app.state::<Frames>()
        .0
        .lock()
        .expect("frames")
        .remove(face_window::LABEL);
    if let Some(w) = app.get_webview_window(face_window::LABEL) {
        windows::unmake(&w);
    }
}

/// Closes the talking head's own window, if it's open, and waits until it's
/// gone.
#[tauri::command]
async fn face_window_close(
    app: tauri::AppHandle,
    turn: State<'_, WindowTurn>,
) -> CommandResult<()> {
    let _turn = turn.0.lock().await;
    blocking(move || {
        close_face(&app);
        Ok(())
    })
    .await
}

/// The screens an alarm may show on, and which the main window and the
/// pointer are on.
#[tauri::command]
async fn alarm_screens(app: tauri::AppHandle) -> CommandResult<alarm_window::Screens> {
    blocking(move || Ok(alarm_window::screens(&app))).await
}

/// Where the cards stand on this alarm window's page: a clear one takes
/// clicks on them alone.
#[tauri::command]
fn alarm_cards(window: tauri::WebviewWindow, cards: Vec<alarm_window::Card>) {
    alarm_window::take_clicks_on(&window, &cards);
}

/// Shows each alarm window `shown` says, as it says, and closes the rest:
/// none closes them all.
#[tauri::command]
async fn alarm_windows_show(
    app: tauri::AppHandle,
    turn: State<'_, WindowTurn>,
    shown: Vec<alarm_window::Shown>,
) -> CommandResult<()> {
    let _turn = turn.0.lock().await;
    blocking(move || {
        let labels: Vec<String> = shown.iter().map(|s| s.label.clone()).collect();
        if labels.iter().any(|l| !alarm_window::is_alarm(l)) {
            return Err("Only an alarm's own window shows here.".into());
        }
        alarm_window::close_others(&app, &labels);
        for s in &shown {
            alarm_window::show(&app, s).map_err(text)?;
        }
        // The main window went while these were made: they go too.
        if app.get_webview_window("main").is_none() {
            alarm_window::close_others(&app, &[]);
        }
        Ok(())
    })
    .await
}

/// Puts this grid window in a window mode.
#[tauri::command]
fn grid_window_mode(
    window: tauri::WebviewWindow,
    frames: State<'_, Frames>,
    store: State<'_, Arc<state::StateStore>>,
    mode: grid_windows::Mode,
) {
    let tracker = frames
        .0
        .lock()
        .expect("frames")
        .get(window.label())
        .cloned();
    grid_windows::set_mode(&window, tracker, store.inner().clone(), mode);
}

/// The monitor this window is on.
#[tauri::command]
fn grid_window_monitor(window: tauri::WebviewWindow) -> Option<grid_windows::MonitorInfo> {
    grid_windows::monitor_of(&window)
}

/// The monitors connected now.
#[tauri::command]
fn grid_monitors(app: tauri::AppHandle) -> Vec<grid_windows::MonitorInfo> {
    grid_windows::monitors(&app)
}

/// The person's home folder where the backend runs, as it names it: where
/// a terminal opens when it has no folder of its own.
#[tauri::command]
fn backend_home(handle: tauri::AppHandle, app: State<'_, App>) -> CommandResult<String> {
    match app.backend()?.host {
        Host::Wsl(w) => Ok(w.home),
        Host::Ssh(m) => Err(format!("{} names its own home", m.name)),
        Host::Native => Ok(handle
            .path()
            .home_dir()
            .map_err(text)?
            .to_string_lossy()
            .into_owned()),
    }
}

/// A folder the person picks for the backend to work in (a session's), as
/// the backend names it: on Windows one in the distro or on a Windows
/// drive, which WSL reaches; none when they cancel.
#[tauri::command]
async fn pick_folder(
    handle: tauri::AppHandle,
    app: State<'_, App>,
) -> CommandResult<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    let host = app.backend()?.host;
    tauri::async_runtime::spawn_blocking(move || {
        let dialog = handle.dialog().file();
        let dialog = match &host {
            Host::Wsl(w) => dialog.set_directory(host.host_path(&w.home)),
            Host::Ssh(m) => return Err(format!("A folder on {} is typed, not picked.", m.name)),
            Host::Native => dialog,
        };
        let Some(picked) = dialog.blocking_pick_folder() else {
            return Ok(None);
        };
        let picked = picked.into_path().map_err(text)?;
        match (host.backend_path(&picked), &host) {
            (Some(path), _) => Ok(Some(path)),
            (None, Host::Wsl(w)) => Err(format!(
                "Pick a folder in {} or on a Windows drive.",
                w.distro
            )),
            (None, Host::Native | Host::Ssh(_)) => {
                Err(format!("Desk can't use {}", picked.display()))
            }
        }
    })
    .await
    .map_err(text)?
}

/// Desk's Claude Code plugin folder, for the shells of grid terminals, as
/// the backend names it; none when this build doesn't have it.
#[tauri::command]
async fn claude_plugin_dir(
    handle: tauri::AppHandle,
    app: State<'_, App>,
    machines: State<'_, machines::MachineIo>,
    machine: Option<String>,
) -> CommandResult<Option<String>> {
    match machine {
        // On a machine: beside its backend, named from its home there
        // (read over SSH once).
        Some(id) => {
            let link = machines.link(&id)?;
            tauri::async_runtime::spawn_blocking(move || link.plugin_dir().map(Some))
                .await
                .map_err(text)?
        }
        None => Ok(terminals::plugin_dir(&handle, &app.backend()?.host)),
    }
}

/// A machine's home folder, as it says it over SSH (read once): where `~`
/// is there, whether or not its hub answers.
#[tauri::command]
async fn machine_home(
    machines: State<'_, machines::MachineIo>,
    machine: String,
) -> CommandResult<String> {
    let link = machines.link(&machine)?;
    tauri::async_runtime::spawn_blocking(move || link.home())
        .await
        .map_err(text)?
}

/// The repositories of the folders Desk's sessions run in, with their
/// remotes and workflows: what Act fully's setup suggests.
#[tauri::command]
async fn repo_facts(
    app: State<'_, App>,
    folders: Vec<String>,
) -> CommandResult<Vec<repos::RepoFacts>> {
    let backend = app.backend()?;
    tauri::async_runtime::spawn_blocking(move || repos::repo_facts(&backend.host, &folders))
        .await
        .map_err(text)
}

/// What's running in a terminal whose shell is `pid`, shell first.
#[tauri::command]
async fn programs_under(app: State<'_, App>, pid: u32) -> CommandResult<Vec<String>> {
    let backend = app.backend()?;
    tauri::async_runtime::spawn_blocking(move || terminals::programs_under(&backend.host, pid))
        .await
        .map_err(text)?
        .map_err(text)
}

/// How this install of Desk updates, from its running program.
fn how_here(app: &App) -> updates::How {
    let Ok(exe) = std::env::current_exe() else {
        return updates::How::Never("Desk couldn't tell where its program is");
    };
    let exe = exe.canonicalize().unwrap_or(exe);
    let env = std::env::vars().collect();
    let install = desk_core::install::Install::of(&exe, &env, &app.paths);
    updates::how(&exe, &install, cfg!(debug_assertions), std::env::consts::OS)
}

/// Whether this computer's sessions are in the PTY holder, which keeps
/// them running while Desk restarts.
fn sessions_kept(app: &App) -> bool {
    #[cfg(unix)]
    if let Some(b) = &app.backend
        && matches!(b.host, Host::Native)
    {
        return desk_core::holder::answers(&b.paths.pty_socket());
    }
    let _ = app;
    false
}

/// How this install of Desk gets a new version.
#[tauri::command]
async fn updating(handle: tauri::AppHandle) -> CommandResult<updates::Updating> {
    blocking(move || {
        let app = handle.state::<App>();
        Ok(updates::updating(
            how_here(&app),
            updater_endpoint(&handle).as_deref(),
            sessions_kept(&app),
        ))
    })
    .await
}

/// The update found by the last check, and its download once made. The
/// page never holds the updater itself: every step is gated here.
#[derive(Default)]
struct PendingUpdate(Mutex<updates::Held<tauri_plugin_updater::Update>>);

/// The update channel `settings.json` holds: Stable unless it says
/// Nightly, and Stable when it can't be read.
fn channel_here(app: &App) -> updates::Channel {
    match files::load_settings(&app.paths) {
        Ok(s) => updates::Channel::from_setting(&s.update_channel),
        Err(e) => {
            tracing::warn!("reading the update channel, so staying on Stable: {e}");
            updates::Channel::Stable
        }
    }
}

/// Sets which builds Desk updates to: `stable` or `nightly`. The next
/// check follows it; what an earlier one found is checked against it again
/// before it downloads or installs.
#[tauri::command]
async fn update_channel_set(app: State<'_, App>, channel: String) -> CommandResult<()> {
    let paths = app.paths.clone();
    written(move || {
        files::save_update_channel(&paths, &channel).map_err(text)?;
        tracing::info!(%channel, "update channel set");
        Ok(())
    })
    .await
}

/// Looks in `feed` for a version newer than this Desk's and of the feed's
/// own kind, as `channel` takes it (`updates::takes`).
async fn check_feed(
    handle: &tauri::AppHandle,
    channel: updates::Channel,
    feed: updates::Feed,
) -> eyre::Result<Option<(tauri_plugin_updater::Update, semver::Version)>> {
    use tauri_plugin_updater::UpdaterExt;
    let mut builder = handle
        .updater_builder()
        .version_comparator(move |current, release| {
            updates::takes(channel, feed, &current, &release.version)
        });
    if feed == updates::Feed::Nightly {
        let stable = updater_endpoint(handle)
            .ok_or_else(|| eyre::eyre!("this build has no updater address"))?;
        let nightly = updates::nightly_endpoint(&stable).ok_or_else(|| {
            eyre::eyre!("the updater's address ({stable}) has no nightly feed beside it")
        })?;
        builder = builder.endpoints(vec![nightly.parse()?])?;
    }
    let found = builder.build()?.check().await?;
    Ok(match found {
        Some(u) => {
            let v = semver::Version::parse(&u.version)?;
            Some((u, v))
        }
        None => None,
    })
}

/// The stable feed built into this Desk (`plugins.updater.endpoints`).
fn updater_endpoint(handle: &tauri::AppHandle) -> Option<String> {
    handle
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|u| u["endpoints"][0].as_str().map(str::to_string))
}

/// Looks for a new version: its version, or none. A development build, or
/// one whose program an update couldn't replace, never looks. On Stable
/// only Stable's feed is read; on Nightly the nightly feed too, and the
/// newer of the two is taken. A newer version than the one held replaces
/// it, and its download.
#[tauri::command]
async fn update_check(
    handle: tauri::AppHandle,
    app: State<'_, App>,
    pending: State<'_, PendingUpdate>,
) -> CommandResult<Option<String>> {
    let how = how_here(&app);
    if let updates::How::Never(why) = how {
        tracing::info!("not checking for updates: {why}");
        return Ok(None);
    }
    let channel = updates::channel_for(how, channel_here(&app));
    let mut found = Vec::new();
    for feed in channel.feeds() {
        let result = check_feed(&handle, channel, *feed).await;
        if let Err(e) = &result {
            tracing::warn!(?feed, "checking for updates: {e}");
        }
        found.push(result);
    }
    let found = updates::newest(found).map_err(text)?;
    let version = found.as_ref().map(|(u, _)| u.version.clone());
    pending.0.lock().map_err(text)?.found(found.map(|(u, _)| {
        let v = u.version.clone();
        (u, v)
    }));
    Ok(version)
}

/// Refused unless `version` is one this Desk's channel takes now: the
/// channel may have changed since the check that found it.
fn refuse_off_channel(handle: &tauri::AppHandle, app: &App, version: &str) -> CommandResult<()> {
    let channel = channel_here(app);
    if updates::allowed(channel, &handle.package_info().version, version) {
        return Ok(());
    }
    tracing::warn!(
        version,
        ?channel,
        "refusing an update its channel doesn't take"
    );
    Err(format!(
        "Desk {version} isn't an update {} takes: check for updates again",
        match channel {
            updates::Channel::Stable => "Stable",
            updates::Channel::Nightly => "Nightly",
        }
    ))
}

/// Downloads the version the last check found (its signature is checked
/// as it installs), for an install that updates itself.
#[tauri::command]
async fn update_download(
    handle: tauri::AppHandle,
    app: State<'_, App>,
    pending: State<'_, PendingUpdate>,
) -> CommandResult<()> {
    let how = how_here(&app);
    if how != updates::How::Itself {
        return Err(refuse_update(how));
    }
    let (update, version) = {
        let held = pending.0.lock().map_err(text)?;
        match held.to_download() {
            Some(found) => found,
            None if held.has() => return Ok(()),
            None => return Err("Desk hasn't found an update to download".into()),
        }
    };
    refuse_off_channel(&handle, &app, &version)?;
    let bytes = update.download(|_, _| {}, || {}).await.map_err(text)?;
    pending.0.lock().map_err(text)?.downloaded(&version, bytes);
    Ok(())
}

/// Installs the downloaded `version`, the one the page offered, and
/// restarts into it: refused unless it is the newest found. Refused too,
/// and the reason logged, unless this install updates itself: on macOS,
/// only a program inside a `.app` bundle, since the updater replaces
/// whatever folder it takes for the bundle.
#[tauri::command]
async fn update_install(
    handle: tauri::AppHandle,
    app: State<'_, App>,
    pending: State<'_, PendingUpdate>,
    version: String,
) -> CommandResult<()> {
    let how = how_here(&app);
    if how != updates::How::Itself {
        return Err(refuse_update(how));
    }
    let Some((update, bytes)) = pending.0.lock().map_err(text)?.to_install(&version) else {
        return Err(format!(
            "Desk {version} isn't the newest version downloaded: check for updates again"
        ));
    };
    refuse_off_channel(&handle, &app, &update.version)?;
    tracing::info!(version = %update.version, "installing the update, then restarting");
    tauri::async_runtime::spawn_blocking(move || update.install(bytes.as_slice()))
        .await
        .map_err(text)?
        .map_err(text)?;
    handle.restart()
}

/// Why an update isn't installed here, logged.
fn refuse_update(how: updates::How) -> String {
    let why = match how {
        updates::How::Never(why) => why,
        updates::How::Package => "the system's package manager updates this install",
        updates::How::Itself => "",
    };
    tracing::warn!("refusing to install an update: {why}");
    format!("Desk doesn't install updates here: {why}.")
}

#[tauri::command]
async fn resume_later(app: State<'_, App>, ids: Vec<String>) -> CommandResult<()> {
    let paths = app.paths.clone();
    blocking(move || updates::resume_later(&paths, &ids).map_err(text)).await
}

#[tauri::command]
async fn resume_take(app: State<'_, App>) -> CommandResult<Vec<String>> {
    let paths = app.paths.clone();
    blocking(move || updates::resume_take(&paths).map_err(text)).await
}

/// Logs to `logs/desk.log` when Finder or launchd started Desk (nothing
/// reads its terminal), to the terminal in development.
fn init_logging(paths: &Paths) {
    use std::io::IsTerminal;
    let filter =
        tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into());
    let log = paths.logs().join("desk.log");
    let file = (!std::io::stderr().is_terminal())
        .then(|| {
            std::fs::create_dir_all(paths.logs()).ok()?;
            desk_core::logs::append_log(&log, desk_core::logs::LOG_LIMIT).ok()
        })
        .flatten();
    match file {
        Some(f) => tracing_subscriber::fmt()
            .with_env_filter(filter)
            .with_ansi(false)
            .with_writer(Mutex::new(f))
            .init(),
        None => tracing_subscriber::fmt().with_env_filter(filter).init(),
    }
}

pub fn run() {
    // A workspace build can give reqwest rustls without a crypto provider
    // (postgresql_embedded asks for that); every client shares this one.
    let _ = rustls::crypto::ring::default_provider().install_default();
    // The hubs' sockets are held in this process, not the webview's.
    #[cfg(unix)]
    if let Err(e) = desk_core::process::raise_open_files(4096) {
        eprintln!("Couldn't raise the open-files limit: {e}");
    }
    // Chrome starting the AppImage as Desk's native messaging host: a relay
    // to the local hub (see desk-chrome-host), never the app.
    #[cfg(target_os = "linux")]
    {
        let args: Vec<String> = std::env::args().skip(1).collect();
        if desk_chrome_host::is_chrome_launch(&args) {
            std::process::exit(desk_chrome_host::run(&args, chrome_host::native_hub));
        }
    }
    // `Desk.AppImage --helper`: what the AppImage's login service runs.
    #[cfg(target_os = "linux")]
    if std::env::args().any(|a| a == "--helper") {
        std::process::exit(helper::run_bundled());
    }
    if let Ok(paths) = Paths::new() {
        init_logging(&paths);
        // `Desk --unregister-helper`: takes Desk Helper out of what starts
        // at login and stops it, for uninstall scripts and for testing a
        // build.
        if std::env::args().any(|a| a == "--unregister-helper") {
            let unregistered = match backend_of(&paths) {
                Ok(Some(backend)) => helper::login(&backend).unregister(),
                Ok(None) => Ok(()),
                Err(e) => Err(e),
            };
            let code = match unregistered {
                Ok(()) => 0,
                Err(e) => {
                    eprintln!("Couldn't remove Desk Helper: {e}");
                    1
                }
            };
            std::process::exit(code);
        }
    }
    edit_menu::with_menu(tauri::Builder::default())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(tuple::Tuple::default())
        .manage(PendingUpdate::default())
        .manage(logins::Logins::default())
        .manage(logins::install::Installs::default())
        .manage(Frames::default())
        .manage(WindowTurn::default())
        .manage(drops::Drops::default())
        .manage(drops::Copies::default())
        .manage(drops::Pastes::default())
        .register_asynchronous_uri_scheme_protocol(attachments::SCHEME, attachments::protocol)
        .register_uri_scheme_protocol(custom_frame::SCHEME, custom_frame::protocol)
        .setup(|app| {
            let paths = Paths::new()?;
            // Kept under its limit for as long as Desk runs, not only at
            // its launch.
            tauri::async_runtime::spawn(desk_core::logs::keep_capped(
                vec![paths.logs().join("desk.log")],
                desk_core::logs::LOG_LIMIT,
                desk_core::logs::CAP_EVERY,
            ));
            // What was open, and where the window was, before anything shows.
            let store = state::StateStore::open(paths.desk_state());
            let handle = app.handle().clone();
            store.on_native_change(move |changed| {
                let _ = handle.emit("desk-state", changed);
            });
            let main = frame::Tracker::build(app, "main", store.clone())?;
            app.state::<Frames>()
                .0
                .lock()
                .expect("frames")
                .insert("main".into(), main);
            app.manage(store);
            let backend = backend_of(&paths)?;
            tracing::info!(host = ?backend.as_ref().map(|b| &b.host), version = %app.package_info().version, "Desk starting");
            // Where Chrome finds Desk's host, for Desk's extension.
            {
                let paths = paths.clone();
                tauri::async_runtime::spawn_blocking(move || match chrome_host::install(&paths) {
                    Ok(Some(file)) => tracing::info!(manifest = %file.display(), "Chrome can reach Desk"),
                    Ok(None) => {}
                    Err(e) => tracing::warn!(error = %format!("{e:#}"), "couldn't tell Chrome where Desk is"),
                });
            }
            let watcher = files::watch_themes(app.handle().clone(), &paths.themes())?;
            let handle = app.handle().clone();
            let face = desk_voice::face::Face::new(move |event| {
                let _ = handle.emit("voice-face", event);
            });
            let voice = voice::Voice::new(&paths, backend.clone(), face);
            // Voice opens the microphone the person chose from the start.
            if let Ok(settings) = files::load_settings(&paths) {
                voice.follow_face(&settings);
                desk_voice::audio::prefs::set(settings.audio);
            }
            app.manage(voice);
            app.manage(voice::Enrolling::new(&paths));
            // Every hub socket the page holds, the local hub's admin ones
            // and every paired hub's, and the hubs it reaches by id.
            let sockets = Arc::new(broker::socket::Sockets::default());
            // The person's own machines, reached over SSH (none until one
            // is added).
            // One ssh for every machine, which knows Desk's own key and
            // the machines it was put on.
            let ssh = desk_machine::SshExe::system()
                .with_own_key(paths.root.join("machines").join("ssh").join("id_ed25519"))
                // Desk's own SSH entries, for machines whose entry forwards ports.
                .with_desk_config(paths.root.join("machines").join("ssh").join("config"));
            let machines = Arc::new(desk_machine::Machines::new(
                ssh.clone(),
                &paths.root.join("machines"),
            ));
            app.manage(Arc::new(machine_secret::SecretField::default()));
            let paired = Arc::new(paired::Paired::new(
                paths.clone(),
                backend.clone(),
                Arc::clone(&machines),
            ));
            // What agents on other hubs see of the person's machines
            // (Sees K7): told when a rule changes, and every few minutes.
            let knows = Arc::new(knows_machines::KnowsMachines::default());
            app.manage(Arc::clone(&knows));
            // This computer's own links with them, made again before they
            // end (DW-937).
            let home = Arc::new(knows_home::KnowsHome::default());
            app.manage(Arc::clone(&home));
            let ending = Arc::new(knows_machines::Ending::at(&paths));
            app.manage(Arc::clone(&ending));
            app.manage(Arc::clone(&machines));
            {
                let (handle, machines) = (app.handle().clone(), Arc::clone(&machines));
                let (ending, paths) = (Arc::clone(&ending), paths.clone());
                tauri::async_runtime::spawn(async move {
                    loop {
                        tokio::time::sleep(knows_machines::EVERY).await;
                        let list = {
                            let machines = Arc::clone(&machines);
                            tauri::async_runtime::spawn_blocking(move || {
                                knows_machines::machines_of(&machines)
                            })
                            .await
                            .unwrap_or_default()
                        };
                        if let Some(io) = handle.try_state::<hub_io::HubIo>() {
                            // What a removed machine's tokens still owe
                            // an agent's hub is told again first.
                            ending
                                .retry(&io, knows_machines::paired_hubs(&paths).as_deref())
                                .await;
                            if let Some(broker) = handle.try_state::<broker::Broker>() {
                                let broker = broker.inner();
                                home.renew(&io, move || async move {
                                    let answer =
                                        broker.fetch_native("GET", "/api/desk/engine-key").await?;
                                    hub_io::engine_key_of(answer.status, &answer.body)
                                })
                                .await;
                            }
                            knows.sync_all(&io, &list).await;
                        }
                    }
                });
            }
            app.manage(machines::MachineIo::new(
                Arc::clone(&machines),
                Arc::clone(&sockets),
            ));
            // The machines added (machines.json), each connected to, and
            // upgraded when it is on an older Desk.
            let home = std::env::var_os("HOME")
                .map(std::path::PathBuf::from)
                .unwrap_or_default();
            let fleet = desk_machine::fleet::Fleet::new(
                ssh,
                machines,
                paths.root.join("machines.json"),
                home.clone(),
                Arc::new(machine_setup::AppHost {
                    app: app.handle().clone(),
                    version: app.package_info().version.to_string(),
                    cache: paths.root.join("machines").join("backend"),
                    home,
                }),
                Arc::new(pair_gate::NativeConfirm(app.handle().clone())),
                Arc::new(pair_gate::NativeConfirm(app.handle().clone())),
                desk_machine::fleet::Timing::default(),
            );
            app.manage(Arc::clone(&fleet));
            std::thread::spawn(move || fleet.load());
            app.manage(attachments::Files::new(
                Arc::clone(&paired),
                app.path().app_cache_dir().ok().map(|dir| {
                    attachments::MediaCache::new(dir.join("media"), attachments::MEDIA_CACHE_LIMIT)
                }),
            ));
            app.manage(broker::Broker::new(backend.clone(), Arc::clone(&sockets)));
            let workspaces = Arc::clone(&paired);
            app.manage(hub_io::HubIo::new(paired, Arc::clone(&sockets)));
            app.manage(pair_gate::PairGate::new(
                paths.clone(),
                Arc::new(pair_gate::NativeConfirm(app.handle().clone())),
            ));
            app.manage(sockets);
            // A group's boss on another hub: its grants and links renewed.
            bosses::keep_alive(app.handle().clone());
            // A group's boss here: its grants on the machines that hold the
            // group's sessions.
            local_bosses::keep_alive(app.handle().clone());
            // A local boss's calls on its group's machine sessions, carried
            // to each machine while Desk is open.
            app.manage(crew_relay::start(app.handle().clone()));
            // The machines' sessions' Linear and Jira calls and Desk memory
            // calls, carried to this computer's hub, which holds the boards'
            // links and the sidebar's groups.
            app.manage(issues_relay::start(app.handle().clone()));
            // The person's phones connected to Desk's workspaces.
            app.manage(phone_workspaces::start(
                app.handle().clone(),
                workspaces,
                &paths,
            ));
            // The calendars on this Mac, carried for this computer's hub,
            // which can't ask for them itself.
            #[cfg(target_os = "macos")]
            app.manage(mac_calendars::start(app.handle().clone()));
            app.manage(App {
                paths,
                backend,
                helper: Mutex::new(helper::Status::Starting),
                hubd_log: helper::HubdLog::new(helper::LOG_WAIT),
                unreached: Mutex::default(),
                _themes: Mutex::new(Some(watcher)),
            });
            // The installed app makes Desk Helper start at login (on Windows
            // it also installs the backend it carries into WSL, which takes
            // a while): off the main thread. A development run talks to a
            // supervisor started by hand.
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let app = handle.state::<App>();
                let status = match &app.backend {
                    Some(backend) => helper::login(backend).ensure(),
                    None => helper::Status::NotRegistered,
                };
                tracing::info!(?status, "Desk Helper");
                *app.helper.lock().expect("helper") = status;
            });
            Ok(())
        })
        // A page loading again, or a window gone, holds none of its hub
        // sockets any more.
        .on_page_load(|webview, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Started
                && let Some(sockets) = webview.try_state::<Arc<broker::socket::Sockets>>()
            {
                sockets.close_owned(webview.label());
            }
        })
        .on_window_event(|window, event| {
            // Files dropped on a window: the page may ask about these
            // paths, and only these (see drops.rs).
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event
                && let Some(drops) = window.try_state::<drops::Drops>()
            {
                drops.saw(window.label(), paths);
            }
            if let tauri::WindowEvent::Destroyed = event
                && let Some(sockets) = window.try_state::<Arc<broker::socket::Sockets>>()
            {
                sockets.close_owned(window.label());
            }
            // The face and the alarm have no frame to close them by: they go
            // with the main window, whose page alone says what they show.
            if let tauri::WindowEvent::Destroyed = event
                && window.label() == "main"
            {
                close_face(window.app_handle());
                alarm_window::close_others(window.app_handle(), &[]);
            }
        })
        .invoke_handler(tauri::generate_handler![
            hub_connection,
            broker::local_hub_fetch,
            broker::local_hub_socket_open,
            machines::machine_fetch,
            machines::machine_sign_in_forward,
            machines::machine_sign_in_forward_stop,
            machines::machine_open_sign_in_page,
            machines::machine_socket_open,
            machine_setup::machines_list,
            machine_setup::machine_probe,
            machine_setup::machine_trust,
            machine_setup::machine_install_key,
            machine_setup::machine_unlock_key,
            machine_setup::machine_forget_key,
            machine_setup::machine_linger_with_password,
            machine_secret::machine_secret_request,
            machine_secret::machine_secret_submit,
            machine_secret::machine_secret_cancel,
            machine_setup::machine_public_key,
            machine_setup::machine_add,
            machine_setup::machine_reconnect,
            machine_setup::machine_remove,
            machine_accounts::machine_share_accounts,
            links::open_terminal_link,
            chrome_host::open_chrome_extensions,
            machine_setup::machine_log,
            machine_setup::machine_remote_log,
            machine_setup::machine_ssh_hosts,
            machine_setup::machine_desk_entry,
            machine_setup::machine_edit,
            machine_setup::machine_check_reach,
            machine_setup::machine_cancel_add,
            machine_setup::machine_retry_engines,
            machine_setup::machine_cancel_update,
            machine_setup::machine_uninstall,
            machine_setup::machine_cancel_uninstall,
            machine_reveal_log,
            broker::socket_send,
            broker::socket_ack,
            broker::socket_close,
            hub_io::hub_fetch,
            hub_io::board_sync_mint,
            hub_io::knows_link,
            key_copies::key_copies_take,
            key_copies::key_copies_kept,
            bosses::boss_offer,
            bosses::boss_status,
            bosses::boss_conversation,
            bosses::boss_link,
            bosses::boss_set,
            bosses::boss_pause,
            bosses::boss_resume,
            bosses::boss_unlink,
            bosses::boss_retry,
            bosses::boss_unpause_engine,
            bosses::boss_layout_changed,
            local_bosses::local_boss_grants,
            local_bosses::plan_grants_changed,
            knows_machines::knows_machines,
            hub_io::hub_socket_open,
            hub_io::pair_request,
            hub_io::pair_collect,
            fonts::fonts_list,
            host_info,
            badge::set_unread_badge,
            settings_load,
            settings_save,
            themes_list,
            themes_write,
            themes_proposals,
            themes_propose,
            themes_proposal_remove,
            themes_reveal,
            hub_path_open,
            hub_path_reveal,
            hubs_list,
            hubs_remove,
            phone_workspaces::phones_untold,
            hubs_rename,
            tuple_enable,
            tuple_disable,
            tuple_reply,
            tuple_available,
            login_start,
            login_code,
            login_cancel,
            helper_status,
            helper_open_login_items,
            helper_start,
            helper_last_reason,
            helper_progress,
            helper_move_to_applications,
            cli_installed,
            cli_install,
            report_save,
            data_remove,
            updating,
            update_check,
            update_channel_set,
            update_download,
            update_install,
            resume_later,
            resume_take,
            desk_state_load,
            desk_state_put,
            desk_state_remove,
            desk_state_synced,
            desk_state_adopt,
            desk_state_flush,
            desk_ready,
            window_background,
            claude_plugin_dir,
            machine_home,
            backend_home,
            pick_folder,
            programs_under,
            repo_facts,
            grid_window_open,
            grid_window_close,
            face_window_open,
            face_window_close,
            alarm_screens,
            alarm_windows_show,
            alarm_cards,
            grid_windows_open,
            main_window_focus,
            grid_window_mode,
            grid_window_monitor,
            grid_monitors,
            attachments::attachment_open,
            attachments::attachment_save,
            attachments::attachment_upload,
            drops::dropped_files,
            privacy::privacy_open,
            privacy::privacy_check,
            mac_calendars::calendar_access,
            mac_calendars::calendar_allow,
            drops::dropped_file_read,
            drops::terminal_drop,
            drops::terminal_drop_cancel,
            drops::terminal_paste_image,
            remote_images::remote_image_fetch,
            voice::voice_enable,
            voice::voice_disable,
            voice::voice_claim,
            voice::voice_listen_start,
            voice::voice_listen_stop,
            voice::voice_listen_cancel,
            voice::voiceprint::voice_voiceprint,
            voice::voiceprint::voice_enrol_prepare,
            voice::voiceprint::voice_enrol_step,
            voice::voiceprint::voice_enrol_stop,
            voice::voiceprint::voice_enrol_cancel,
            voice::voiceprint::voice_enrol_finish,
            voice::voiceprint::voice_voiceprint_forget,
            voice::room::voice_room_part,
            voice::room::voice_room_stop,
            voice::room::voice_room_cancel,
            voice::room::voice_room_finish,
            voice::room::voice_only_my_voice,
            voice::voice_set_roster,
            voice::voice_push_to_talk,
            voice::voice_speak,
            voice::voice_stop_speaking,
            voice::voice_face_choose,
            voice::voice_face_model,
            voice::voice_tool_result,
            voice::voice_try,
            voice::voice_alarm,
            voice::voice_alarm_stop,
            voice::voice_kokoro_voices,
            voice::voice_engine_voices,
            voice::voice_lookup,
            voice::voice_status,
            voice::voice_audio_devices,
            voice::voice_audio_status,
            voice::voice_audio_level,
            voice::voice_audio_meter,
            voice::voice_audio_test,
            wsl::wsl_detect,
            wsl::wsl_install,
            wsl::wsl_forget_resume,
            wsl::wsl_convert,
            wsl::wsl_create_user,
            wsl::wsl_user_name,
            wsl::wsl_install_alongside,
            wsl::wsl_setup,
            wsl::wsl_fix_forwarding,
            wsl::wsl_installed
        ])
        .build(tauri::generate_context!())
        .expect("Desk failed to start")
        .run(|app, event| {
            // Quitting, however it happens, writes what's pending first.
            if let tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit = event {
                grid_windows::quitting();
            }
            // Machines' forwards end with Desk, not after it.
            if let tauri::RunEvent::Exit = event
                && let Some(fleet) = app.try_state::<Arc<desk_machine::fleet::Fleet>>()
            {
                fleet.shutdown();
            }
            if let tauri::RunEvent::Exit = event
                && let Some(relay) = app.try_state::<crew_relay::Stop>()
            {
                relay.stop();
            }
            if let tauri::RunEvent::Exit = event
                && let Some(relay) = app.try_state::<issues_relay::Stop>()
            {
                relay.stop();
            }
            if let tauri::RunEvent::Exit = event
                && let Some(phones) = app.try_state::<phone_workspaces::Stop>()
            {
                phones.stop();
            }
            if let tauri::RunEvent::Exit = event
                && let Some(calendars) =
                    app.try_state::<mac_calendars::Calendars<mac_calendars::Native>>()
            {
                calendars.stop();
            }
            if let tauri::RunEvent::Exit = event
                && let Some(io) = app.try_state::<machines::MachineIo>()
            {
                io.end_callbacks();
            }
            if let tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit = event
                && let Some(store) = app.try_state::<Arc<state::StateStore>>()
                && let Err(e) = store.flush()
            {
                tracing::warn!(error = %e, "couldn't save desk state");
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    /// A theme's background reaches the window as the same opaque colour; a
    /// colour that isn't `#RRGGBB` is refused.
    #[test]
    fn a_theme_background_is_read_as_its_colour() {
        let c = theme_colour("#FBFAF7").unwrap();
        assert_eq!((c.0, c.1, c.2, c.3), (0xFB, 0xFA, 0xF7, 255));
        let c = theme_colour("#111210").unwrap();
        assert_eq!((c.0, c.1, c.2, c.3), (0x11, 0x12, 0x10, 255));
        for bad in ["111210", "#11121", "#1112100", "#GG1210", "", "#ééé"] {
            assert!(theme_colour(bad).is_none(), "{bad}");
        }
    }

    /// Every command `generate_handler!` registers is declared to the ACL
    /// (`commands.rs`, read by build.rs), and nothing else: one left out
    /// would be refused in every window.
    #[test]
    fn every_command_is_declared_to_the_acl() {
        let src = include_str!("lib.rs");
        let list = &src[src.find("generate_handler![").unwrap() + "generate_handler![".len()..];
        let list = &list[..list.find(']').unwrap()];
        let registered: BTreeSet<&str> = list
            .split(',')
            .map(str::trim)
            .filter(|c| !c.is_empty())
            .map(|c| c.rsplit("::").next().unwrap())
            .collect();
        let declared: BTreeSet<&str> = commands::COMMANDS.iter().copied().collect();
        assert_eq!(registered, declared);
        assert_eq!(
            declared.len(),
            commands::COMMANDS.len(),
            "declared once each"
        );
    }

    /// The main window is granted every command but the ones only the
    /// machine-secret prompt may call: a command added without its grant is
    /// refused there, and the page's call fails quietly.
    #[test]
    fn the_main_window_is_granted_every_command() {
        const ONLY_THE_SECRET_PROMPT: &[&str] = &[
            "machine_secret_request",
            "machine_secret_submit",
            "machine_secret_cancel",
        ];
        let main = include_str!("../capabilities/main.json");
        let missing: Vec<&str> = commands::COMMANDS
            .iter()
            .copied()
            .filter(|c| !ONLY_THE_SECRET_PROMPT.contains(c))
            .filter(|c| !main.contains(&format!("\"allow-{}\"", c.replace('_', "-"))))
            .collect();
        assert!(
            missing.is_empty(),
            "not granted to the main window: {missing:?}"
        );
    }

    /// The capabilities as the build resolved them: a grid's window is
    /// refused what only the main window may do, which the main window
    /// gets past the ACL for.
    ///
    /// Not on Windows: building an app links in its menus, which need the
    /// Common Controls v6 that only the app's manifest asks for, and a test
    /// binary has none (it fails to load, `STATUS_ENTRYPOINT_NOT_FOUND`).
    /// The capabilities are the same files on every system.
    #[cfg(not(windows))]
    #[test]
    fn a_grid_window_is_refused_what_only_the_main_window_may_do() {
        use tauri::ipc::{CallbackFn, InvokeBody};
        use tauri::test::{INVOKE_KEY, get_ipc_response, mock_builder};
        use tauri::webview::InvokeRequest;
        let app = mock_builder()
            .build(tauri::generate_context!("tauri.conf.json", test = true))
            .unwrap();
        let ask = |label: &str, cmd: &str| {
            let webview = app
                .get_webview_window(label)
                .unwrap_or_else(|| windows::make(app.handle(), label, |b| b).unwrap());
            let answer = get_ipc_response(
                &webview,
                InvokeRequest {
                    cmd: cmd.into(),
                    callback: CallbackFn(0),
                    error: CallbackFn(1),
                    url: "tauri://localhost".parse().unwrap(),
                    body: InvokeBody::default(),
                    headers: Default::default(),
                    invoke_key: INVOKE_KEY.to_string(),
                },
            );
            match answer {
                Ok(_) => String::new(),
                Err(e) => e.to_string(),
            }
        };
        for cmd in [
            "data_remove",
            "pair_request",
            "pair_collect",
            "hubs_remove",
            "phones_untold",
            "hubs_rename",
            "wsl_install",
            "report_save",
        ] {
            let refused = ask("grid-a", cmd);
            assert!(
                refused.contains("not allowed"),
                "{cmd} in a grid: {refused}"
            );
            let main = ask("main", cmd);
            assert!(!main.contains("not allowed"), "{cmd} in main: {main}");
        }
        // What a grid's panes use, it gets past the ACL for.
        for cmd in [
            "hub_fetch",
            "hub_socket_open",
            "desk_state_put",
            "attachment_upload",
        ] {
            let grid = ask("grid-b", cmd);
            assert!(!grid.contains("not allowed"), "{cmd} in a grid: {grid}");
        }
        // And a window that is neither gets nothing.
        let other = ask("elsewhere", "hub_fetch");
        assert!(other.contains("not allowed"), "{other}");
        // Desk's own password field alone asks for and answers a password;
        // it can do nothing with machines, pairing or the hub.
        for cmd in [
            "machine_secret_request",
            "machine_secret_submit",
            "machine_secret_cancel",
        ] {
            for label in ["main", "grid-c"] {
                let refused = ask(label, cmd);
                assert!(
                    refused.contains("not allowed"),
                    "{cmd} in {label}: {refused}"
                );
            }
            let own = ask(machine_secret::LABEL, cmd);
            assert!(!own.contains("not allowed"), "{cmd} in its window: {own}");
        }
        for cmd in [
            "machine_install_key",
            "machine_add",
            "hub_fetch",
            "pair_request",
        ] {
            let refused = ask(machine_secret::LABEL, cmd);
            assert!(
                refused.contains("not allowed"),
                "{cmd} in the field: {refused}"
            );
        }
        // The face's own window reads its model and shows itself, and can
        // do nothing else of Desk's.
        for cmd in ["voice_face_model", "desk_ready"] {
            let own = ask(face_window::LABEL, cmd);
            assert!(!own.contains("not allowed"), "{cmd} in the face: {own}");
        }
        for cmd in [
            "hub_fetch",
            "settings_save",
            "voice_face_choose",
            "face_window_close",
        ] {
            let refused = ask(face_window::LABEL, cmd);
            assert!(
                refused.contains("not allowed"),
                "{cmd} in the face: {refused}"
            );
        }
        // The alarm's own window shows itself, says where its cards are and
        // tells the main window what was pressed, and can do nothing else of
        // Desk's.
        for cmd in ["desk_ready", "alarm_cards"] {
            let own = ask("alarm-top_right-0", cmd);
            assert!(!own.contains("not allowed"), "{cmd} in the alarm: {own}");
        }
        for cmd in [
            "hub_fetch",
            "settings_save",
            "voice_alarm",
            "voice_alarm_stop",
            "alarm_screens",
            "alarm_windows_show",
        ] {
            let refused = ask("alarm-top_right-0", cmd);
            assert!(
                refused.contains("not allowed"),
                "{cmd} in the alarm: {refused}"
            );
        }
    }

    /// What `hub_connection` hands the page, serialized as the IPC sends it.
    #[test]
    fn hub_connection_is_the_hubs_origin_alone() {
        let address = url::Url::parse("http://127.0.0.1:3/").unwrap();
        let json = serde_json::to_value(HubConnection::at(&address)).unwrap();
        assert_eq!(json, serde_json::json!({ "url": "http://127.0.0.1:3" }));
    }
}
