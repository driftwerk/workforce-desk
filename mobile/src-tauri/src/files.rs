//! What the person attaches to a message, and the files that agents send: the
//! page has an id of each, a name and a small picture, and never where it is.

use std::collections::HashMap;
use std::fs;
use std::io::{self, ErrorKind};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};

use desk_mobile_core::{Places, Upload, framed, shown_as};
use serde::Serialize;
use tauri::State;
use tauri::async_runtime::spawn_blocking;
use tauri::ipc::Response;
use tauri_plugin_desk_device::{Picked, Refused, Source};
use tokio::sync::oneshot;
use uuid::Uuid;

use crate::{Command, Phone, said};

type Shared<'a> = State<'a, Arc<Places>>;

/// The most of a file that is opened: it is held whole on its way.
const MOST_OPENED: usize = 100 * 1024 * 1024;

/// One the person attached.
#[derive(Serialize)]
pub struct Attached {
    id: Uuid,
    name: String,
    #[serde(rename = "type")]
    kind: String,
    size: u64,
    /// A small picture of it, as a page shows one.
    preview: Option<String>,
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Attaching {
    Attached {
        files: Vec<Attached>,
        refused: Vec<Refused>,
    },
    NoCamera,
}

/// The files on their way to be shown, by what the page calls each opening,
/// and how to stop them.
#[derive(Default)]
pub struct Openings(Mutex<HashMap<Uuid, oneshot::Sender<()>>>);

impl Openings {
    fn begins(&self, opening: Uuid) -> oneshot::Receiver<()> {
        let (stops, stopped) = oneshot::channel();
        self.all().insert(opening, stops);
        stopped
    }

    /// Lets go of `opening`, which stops it if it still goes on.
    fn ends(&self, opening: Uuid) {
        self.all().remove(&opening);
    }

    fn all(&self) -> std::sync::MutexGuard<'_, HashMap<Uuid, oneshot::Sender<()>>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// A folder for files on their way between iOS and here, gone with this.
struct Passing(PathBuf);

impl Passing {
    fn all() -> PathBuf {
        std::env::temp_dir().join("desk-files")
    }

    fn new() -> io::Result<Self> {
        let folder = Self::all().join(Uuid::new_v4().to_string());
        fs::create_dir_all(&folder)?;
        Ok(Self(folder))
    }

    /// Writes `bytes` there, as what is called `name` can be shown.
    fn holds(&self, name: &str, bytes: &[u8]) -> io::Result<PathBuf> {
        let path = self.0.join(shown_as(name));
        fs::write(&path, bytes)?;
        Ok(path)
    }
}

impl Drop for Passing {
    fn drop(&mut self) {
        if let Err(why) = fs::remove_dir_all(&self.0) {
            tracing::warn!(error = %why, "a file passed on couldn't be deleted yet");
        }
    }
}

/// Deletes what an app that was stopped left on its way.
pub fn clear_passing() {
    match fs::remove_dir_all(Passing::all()) {
        Err(why) if why.kind() != ErrorKind::NotFound => {
            tracing::warn!(error = %why, "files passed on before couldn't be deleted");
        }
        _ => {}
    }
}

/// Has the person choose what to attach at `place`: at most `most`, each of no
/// more than `bytes`.
#[tauri::command]
pub async fn files_pick(
    device: Phone<'_>,
    places: Shared<'_>,
    place: Uuid,
    from: Source,
    most: u32,
    bytes: u64,
) -> Command<Attaching> {
    let passing = Passing::new().map_err(said)?;
    let picked = device
        .pick(from, most, bytes, &passing.0)
        .await
        .map_err(said)?;
    let Picked::Picked { files, refused } = picked else {
        return Ok(Attaching::NoCamera);
    };
    let places = Arc::clone(&places);
    let kept = spawn_blocking(move || {
        let _passing = passing;
        files
            .into_iter()
            .map(|file| {
                let id = Uuid::new_v4();
                let bytes = fs::read(&file.path).map_err(said)?;
                let size = bytes.len() as u64;
                places.keep_file(place, id, bytes)?;
                Ok(Attached {
                    id,
                    name: file.name,
                    kind: file.kind,
                    size,
                    preview: file.preview,
                })
            })
            .collect::<Command<_>>()
    });
    Ok(Attaching::Attached {
        files: kept.await.map_err(said)??,
        refused,
    })
}

/// Whether something can be pasted as a file.
#[tauri::command]
pub async fn files_pasteable(device: Phone<'_>) -> Command<bool> {
    device.can_paste().await.map_err(said)
}

#[tauri::command]
pub async fn files_drop(places: Shared<'_>, place: Uuid, files: Vec<Uuid>) -> Command {
    let places = Arc::clone(&places);
    spawn_blocking(move || places.drop_files(place, &files))
        .await
        .map_err(said)?
}

/// Deletes what was attached at `place` but for `files`.
#[tauri::command]
pub async fn files_keep_only(places: Shared<'_>, place: Uuid, files: Vec<Uuid>) -> Command {
    let places = Arc::clone(&places);
    spawn_blocking(move || places.keep_only(place, &files))
        .await
        .map_err(said)?
}

#[tauri::command]
pub async fn file_upload(
    places: Shared<'_>,
    place: Uuid,
    agent: String,
    file: Uuid,
    name: String,
    kind: String,
) -> Command<Upload> {
    places.upload(place, &agent, file, (&name, &kind)).await
}

/// Has `place` let go of `files` it was given for `agent`, on a message that
/// doesn't go after all.
#[tauri::command]
pub async fn files_take_back(
    places: Shared<'_>,
    place: Uuid,
    agent: String,
    files: Vec<Uuid>,
) -> Command {
    Ok(places.take_back(place, &agent, &files).await?)
}

/// Shows the person what they attached, until they close it.
#[tauri::command]
pub async fn file_show(
    device: Phone<'_>,
    places: Shared<'_>,
    place: Uuid,
    file: Uuid,
    name: String,
) -> Command {
    let bytes = places.read_file(place, file)?;
    let bytes = bytes.ok_or("This phone has it no more.")?;
    show(&device, &name, &bytes).await
}

/// A file of a conversation, for the page to draw.
#[tauri::command]
pub async fn file_read(
    places: Shared<'_>,
    place: Uuid,
    agent: String,
    artifact: String,
    most: usize,
) -> Command<Response> {
    let answer = places.file(place, &agent, &artifact, most).await?;
    let kind = answer.content_type.as_deref();
    Ok(Response::new(framed(answer.status, kind, &answer.body)))
}

/// Shows the person a file of a conversation, until they close it, unless its
/// `opening` is stopped while the file is on its way.
#[tauri::command]
#[expect(clippy::too_many_arguments, reason = "each is one the page names")]
pub async fn file_open(
    device: Phone<'_>,
    places: Shared<'_>,
    openings: State<'_, Openings>,
    place: Uuid,
    agent: String,
    artifact: String,
    name: String,
    opening: Uuid,
) -> Command {
    let stopped = openings.begins(opening);
    let came = tokio::select! {
        came = places.file(place, &agent, &artifact, MOST_OPENED) => Some(came),
        _ = stopped => None,
    };
    openings.ends(opening);
    let Some(answer) = came.transpose()? else {
        return Ok(());
    };
    match answer.status {
        200 => show(&device, &name, &answer.body).await,
        status => Err(format!("The file wasn't given: {status}.")),
    }
}

#[tauri::command]
pub fn file_open_stop(openings: State<'_, Openings>, opening: Uuid) {
    openings.ends(opening);
}

async fn show(device: &Phone<'_>, name: &str, bytes: &[u8]) -> Command {
    let passing = Passing::new().map_err(said)?;
    let path = passing.holds(name, bytes).map_err(said)?;
    device.show(&path).await.map_err(said)
}
