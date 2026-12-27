//! What the person attaches to a message, and the files that agents send: the
//! page has an id of each, a name and a small picture, and never where it is.

use std::ffi::OsStr;
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use desk_mobile_core::{Places, Upload, framed};
use serde::Serialize;
use tauri::State;
use tauri::async_runtime::spawn_blocking;
use tauri::ipc::Response;
use tauri_plugin_desk_device::{Picked, Refused, Source};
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

/// The longest name a file can have, in bytes.
const LONGEST_NAME: usize = 255;
/// What would be drawn as a page, which may ask for things elsewhere: Apple
/// doesn't say that its viewer won't let it.
const PAGES: [&str; 8] = [
    "html",
    "htm",
    "shtml",
    "xhtml",
    "xht",
    "svg",
    "svgz",
    "webarchive",
];

/// What of `name` can be a file's, with its ending. A page is shown as the
/// words it is written in.
fn shown_as(name: &str) -> String {
    let name = Path::new(name).file_name().and_then(OsStr::to_str);
    let name = name.unwrap_or("File");
    let ending = Path::new(name).extension().and_then(OsStr::to_str);
    let ending = ending.map(str::to_lowercase).unwrap_or_default();
    let (stem, ending) = match name.rfind('.') {
        _ if PAGES.contains(&ending.as_str()) => (name, ".txt"),
        Some(at) if name.len() - at <= 32 => name.split_at(at),
        _ => (name, ""),
    };
    let most = stem.len().min(LONGEST_NAME - ending.len());
    let at = (0..=most).rev().find(|at| stem.is_char_boundary(*at));
    format!("{}{ending}", &stem[..at.unwrap_or_default()])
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

/// Shows the person a file of a conversation, until they close it.
#[tauri::command]
pub async fn file_open(
    device: Phone<'_>,
    places: Shared<'_>,
    place: Uuid,
    agent: String,
    artifact: String,
    name: String,
) -> Command {
    let answer = places.file(place, &agent, &artifact, MOST_OPENED).await?;
    match answer.status {
        200 => show(&device, &name, &answer.body).await,
        status => Err(format!("The file wasn't given: {status}.")),
    }
}

async fn show(device: &Phone<'_>, name: &str, bytes: &[u8]) -> Command {
    let passing = Passing::new().map_err(said)?;
    let path = passing.holds(name, bytes).map_err(said)?;
    device.show(&path).await.map_err(said)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_is_shown_by_a_name_it_can_have_and_a_page_as_words() {
        for (name, shown) in [
            ("Plan.pdf", "Plan.pdf"),
            ("../../Plan.v2.pdf", "Plan.v2.pdf"),
            ("..", "File"),
            ("", "File"),
            (".notes", ".notes"),
            ("Report.HTML", "Report.HTML.txt"),
            ("logo.svg", "logo.svg.txt"),
        ] {
            assert_eq!(shown_as(name), shown, "{name}");
        }
        for ending in [".pdf", ".html", ""] {
            let shown = shown_as(&format!("{}{ending}", "\u{e9}".repeat(200)));
            assert!((253..=255).contains(&shown.len()), "{ending}");
        }
        assert!(shown_as(&format!("{}.pdf", "a".repeat(300))).ends_with("a.pdf"));
    }
}
