//! Files in Desk's conversations, fetched from the hub whose agent holds
//! them with that hub's token, which never leaves this side: shown through
//! the `deskfile://localhost/<hub>/<agent>/<artifact>` scheme (ranges
//! forwarded, so audio and video seek), opened in their app, saved where the
//! person chooses, and uploaded from the page's own bytes. Audio and video
//! are copied whole to Desk's cache as they first play, and played from the
//! copy after that.

use std::collections::{HashMap, HashSet};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, SystemTime};

use percent_encoding::percent_decode_str;
use reqwest::Url;
use tauri::http::{self, HeaderMap, HeaderName, HeaderValue, header};
use tokio::io::AsyncWriteExt;

use crate::paired::{Failure, Paired};

/// The scheme the page shows files through.
pub const SCHEME: &str = "deskfile";

/// The most bytes one ranged request is answered with: a player asking for
/// the rest of a long video gets it in pieces, never buffered whole.
const RANGE_CHUNK: u64 = 2 * 1024 * 1024;

/// The most bytes of audio and video Desk keeps copies of: past it, the
/// copies played least lately go first.
pub const MEDIA_CACHE_LIMIT: u64 = 2 * 1024 * 1024 * 1024;

/// How long a copy may go without a byte coming before it is given up.
/// Only a stall ends it: a long file on a slow link takes as long as it
/// takes (the hub's client times each read, never the whole download).
const COPY_IDLE: Duration = Duration::from_secs(30);

/// In a copy's folder: its bytes, what they are (their Content-Type), and
/// the bytes while they are still coming.
const COPY_DATA: &str = "data";
const COPY_TYPE: &str = "type";
const COPY_PARTIAL: &str = ".data.desk-download";

/// A file of a conversation: the hub, the agent whose store holds it, and
/// its artifact id.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct FileRef {
    pub hub: String,
    pub agent: String,
    pub artifact: String,
}

/// The hubs Desk is paired with, by id: each file is fetched from its own
/// hub with that hub's token, by the client for where it is.
pub struct Files {
    paired: Arc<Paired>,
    /// Where audio and video are copied, when Desk has a cache folder.
    media: Option<Arc<MediaCache>>,
}

/// Asks `file`'s hub for it, or for the `range` of it (held to
/// [`RANGE_CHUNK`]).
async fn fetch(
    paired: &Arc<Paired>,
    file: &FileRef,
    range: Option<&str>,
) -> Result<reqwest::Response, Failure> {
    paired
        .send(&file.hub, |hub| {
            let url = download_url(hub.base.as_str(), &file.agent, &file.artifact)?;
            let request = hub.client.get(url);
            Some(match range {
                Some(range) => request.header(header::RANGE, bounded_range(range)),
                None => request,
            })
        })
        .await
}

impl Files {
    pub fn new(paired: Arc<Paired>, media: Option<MediaCache>) -> Self {
        Self {
            paired,
            media: media.map(Arc::new),
        }
    }

    async fn download(
        &self,
        file: &FileRef,
        range: Option<&str>,
    ) -> Result<reqwest::Response, Failure> {
        fetch(&self.paired, file, range).await
    }

    /// Copies `file` whole into the media cache in the background, unless
    /// it is being copied already or its copy broke off a moment ago; then
    /// makes room in the cache.
    fn copy_in_background(&self, file: &FileRef) {
        let Some(media) = self.media.clone() else {
            return;
        };
        if !media.begin(file) {
            return;
        }
        let paired = Arc::clone(&self.paired);
        let file = file.clone();
        tauri::async_runtime::spawn(async move {
            let copied = match fetch(&paired, &file, None).await {
                Ok(response) => media.store(&file, response).await,
                Err(e) => Err(e.to_string()),
            };
            if let Err(e) = &copied {
                tracing::warn!(error = %e, hub = %file.hub, "a media file couldn't be copied to the cache");
            }
            media.end(&file, copied.is_ok());
            if copied.is_ok() {
                let _ = tauri::async_runtime::spawn_blocking(move || media.evict()).await;
            }
        });
    }

    /// What the scheme answers `request` with.
    async fn serve(&self, request: &http::Request<Vec<u8>>) -> http::Response<Vec<u8>> {
        let Some(file) = file_ref(request.uri()) else {
            return empty(http::StatusCode::NOT_FOUND);
        };
        let range = request
            .headers()
            .get(header::RANGE)
            .and_then(|v| v.to_str().ok());
        let held = match &self.media {
            Some(media) => media.held(&file).await,
            None => None,
        };
        let copied = held.is_some();
        if let Some(copy) = held
            && let Some(response) = answer_from(copy, range).await
        {
            return response;
        }
        let response = match self.download(&file, range).await {
            Ok(response) => response,
            Err(Failure::Unknown | Failure::Refused(_)) => {
                return empty(http::StatusCode::NOT_FOUND);
            }
            Err(Failure::Unreachable(why)) => {
                tracing::warn!(%why, hub = %file.hub, "a file's workspace is unreachable");
                return empty(http::StatusCode::BAD_GATEWAY);
            }
        };
        let status = response.status();
        let headers = forwarded(response.headers());
        // A file Desk holds whole, asked for what only the hub answers (all
        // of a long one, several ranges), isn't copied again.
        if !copied
            && let Some(limit) = self.media.as_ref().map(|m| m.limit)
            && worth_copying(status, response.headers(), range.is_some(), limit)
        {
            self.copy_in_background(&file);
        }
        let body = match response.bytes().await {
            Ok(body) => body.to_vec(),
            Err(e) => {
                tracing::warn!(error = %e.without_url(), "a file's download broke off");
                return empty(http::StatusCode::BAD_GATEWAY);
            }
        };
        secured(headers.into_iter().fold(
            http::Response::builder().status(status.as_u16()),
            |b, (k, v)| b.header(k, v),
        ))
        .header(header::CONTENT_LENGTH, body.len())
        .body(body)
        .unwrap_or_else(|_| empty(http::StatusCode::BAD_GATEWAY))
    }

    /// Writes the whole of `file` to `dest`, through a temporary file beside
    /// it, so `dest` is only ever complete.
    async fn save_to(&self, file: &FileRef, dest: &Path) -> Result<(), String> {
        let mut response = self.download(file, None).await.map_err(|e| e.to_string())?;
        if !response.status().is_success() {
            return Err(refusal(response).await);
        }
        let partial = partial_path(dest);
        let written = async {
            let mut out = tokio::fs::File::create(&partial).await?;
            while let Some(chunk) = response.chunk().await.map_err(std::io::Error::other)? {
                out.write_all(&chunk).await?;
            }
            out.flush().await?;
            quarantine(&partial);
            tokio::fs::rename(&partial, dest).await
        }
        .await;
        if let Err(e) = written {
            let _ = tokio::fs::remove_file(&partial).await;
            return Err(format!("Couldn't save the file: {e}"));
        }
        Ok(())
    }
}

/// Marks a file fetched from a hub as downloaded from elsewhere, as
/// browsers do, so macOS treats what could run in it as untrusted; a volume
/// that keeps no such marks still gets the file.
#[cfg(target_os = "macos")]
fn quarantine(path: &Path) {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    if let Err(e) = xattr::set(
        path,
        "com.apple.quarantine",
        format!("0081;{now:x};Desk;").as_bytes(),
    ) {
        tracing::warn!(error = %e, "a downloaded file couldn't be marked quarantined");
    }
}

#[cfg(not(target_os = "macos"))]
fn quarantine(_: &Path) {}

/// A response with no body.
fn empty(status: http::StatusCode) -> http::Response<Vec<u8>> {
    let mut response = http::Response::new(Vec::new());
    *response.status_mut() = status;
    response
}

/// The answer to `range` from `copy`, read off the async runtime's
/// threads; none when it is left to the hub or the copy couldn't be read.
async fn answer_from(copy: WholeCopy, range: Option<&str>) -> Option<http::Response<Vec<u8>>> {
    let range = range.map(str::to_string);
    match tauri::async_runtime::spawn_blocking(move || copy.answer(range.as_deref())).await {
        Ok(Ok(response)) => response,
        Ok(Err(e)) => {
            tracing::warn!(error = %e, "a copy of a file couldn't be read");
            None
        }
        Err(_) => None,
    }
}

/// `builder` with what every answer to the page carries: kept a while,
/// shown in a sandbox, never sniffed for another type.
fn secured(builder: http::response::Builder) -> http::response::Builder {
    builder
        .header(header::CACHE_CONTROL, "private, max-age=3600")
        .header(header::CONTENT_SECURITY_POLICY, "sandbox")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
}

/// Whether the hub's answer is to a file worth copying whole: a part, or
/// the whole, of audio or video (or of anything the page asked a range
/// of), no longer than `limit` bytes.
fn worth_copying(
    status: reqwest::StatusCode,
    headers: &HeaderMap,
    ranged: bool,
    limit: u64,
) -> bool {
    let media = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|t| t.trim().to_ascii_lowercase())
        .is_some_and(|t| t.starts_with("video/") || t.starts_with("audio/"));
    // A part says the whole file's length after its `/`; the whole says it
    // as its own length.
    let total = match status {
        reqwest::StatusCode::PARTIAL_CONTENT => headers
            .get(header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.rsplit_once('/'))
            .and_then(|(_, total)| total.trim().parse::<u64>().ok()),
        reqwest::StatusCode::OK => headers
            .get(header::CONTENT_LENGTH)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.trim().parse::<u64>().ok()),
        _ => return false,
    };
    (media || ranged) && total.is_some_and(|t| t <= limit)
}

/// What a Range header asks of a file `total` bytes long.
#[derive(Debug, PartialEq, Eq)]
enum Wanted {
    /// No range: the whole file.
    Whole,
    /// Bytes `first..=last`, at most [`RANGE_CHUNK`] of them.
    Part(u64, u64),
    /// A range the file doesn't have.
    Unsatisfiable,
    /// A range not read here (several, another unit, malformed).
    Unread,
}

/// What `range` asks of a file `total` bytes long: an open or long range
/// held to [`RANGE_CHUNK`], an end past the file's held to its last byte,
/// the last `N` bytes for `bytes=-N`.
fn wanted(range: Option<&str>, total: u64) -> Wanted {
    let Some(range) = range else {
        return Wanted::Whole;
    };
    let Some((start, end)) = range
        .trim()
        .strip_prefix("bytes=")
        .and_then(|r| r.split_once('-'))
        .filter(|(_, end)| !end.contains(','))
    else {
        return Wanted::Unread;
    };
    let (start, end) = (start.trim(), end.trim());
    let (first, last) = if start.is_empty() {
        let Ok(n) = end.parse::<u64>() else {
            return Wanted::Unread;
        };
        if n == 0 || total == 0 {
            return Wanted::Unsatisfiable;
        }
        (total - n.min(total), total - 1)
    } else {
        let Ok(first) = start.parse::<u64>() else {
            return Wanted::Unread;
        };
        let last = match end {
            "" => u64::MAX,
            end => match end.parse::<u64>() {
                Ok(last) if last >= first => last,
                _ => return Wanted::Unread,
            },
        };
        if first >= total {
            return Wanted::Unsatisfiable;
        }
        (first, last.min(total - 1))
    };
    Wanted::Part(first, last.min(first.saturating_add(RANGE_CHUNK - 1)))
}

/// Desk's copies of the audio and video it plays, under `root`: a folder
/// per file, `<hub>/<agent>/<artifact>`, holding its bytes and what they
/// are. A file is copied by one download at a time, and one whose copy
/// broke off isn't tried again while Desk runs: it plays from the hub, as
/// before, rather than a fresh download competing with it. Past `limit`
/// bytes the copies played least lately are removed.
pub struct MediaCache {
    root: PathBuf,
    limit: u64,
    /// How long a copy may go without a byte coming.
    idle: Duration,
    copying: Mutex<HashMap<FileRef, Copying>>,
}

/// Where a file's copy stands.
enum Copying {
    Now,
    BrokeOff,
}

/// A whole copy of a file: where it is, its length, and what it is.
struct WholeCopy {
    path: PathBuf,
    len: u64,
    content_type: HeaderValue,
}

impl MediaCache {
    pub fn new(root: PathBuf, limit: u64) -> Self {
        Self {
            root,
            limit,
            idle: COPY_IDLE,
            copying: Mutex::new(HashMap::new()),
        }
    }

    /// The folder of `file`'s copy.
    fn dir(&self, file: &FileRef) -> PathBuf {
        self.root
            .join(safe_filename(&file.hub))
            .join(safe_filename(&file.agent))
            .join(safe_filename(&file.artifact))
    }

    /// Whether the caller is to copy `file`: not while it is being copied,
    /// nor ever again once its copy broke off.
    fn begin(&self, file: &FileRef) -> bool {
        let mut copying = self.copying.lock().unwrap_or_else(PoisonError::into_inner);
        if copying.contains_key(file) {
            return false;
        }
        copying.insert(file.clone(), Copying::Now);
        true
    }

    /// `file`'s copy is over, whole or broken off.
    fn end(&self, file: &FileRef, whole: bool) {
        let mut copying = self.copying.lock().unwrap_or_else(PoisonError::into_inner);
        if whole {
            copying.remove(file);
        } else {
            copying.insert(file.clone(), Copying::BrokeOff);
        }
    }

    /// The folders of the files being copied now.
    fn being_copied(&self) -> HashSet<PathBuf> {
        let copying = self.copying.lock().unwrap_or_else(PoisonError::into_inner);
        copying
            .iter()
            .filter(|(_, c)| matches!(c, Copying::Now))
            .map(|(file, _)| self.dir(file))
            .collect()
    }

    /// The whole copy of `file`, if there is one.
    async fn held(&self, file: &FileRef) -> Option<WholeCopy> {
        let dir = self.dir(file);
        let content_type = tokio::fs::read_to_string(dir.join(COPY_TYPE)).await.ok()?;
        let content_type = HeaderValue::from_str(content_type.trim()).ok()?;
        let path = dir.join(COPY_DATA);
        let len = tokio::fs::metadata(&path).await.ok()?.len();
        Some(WholeCopy {
            path,
            len,
            content_type,
        })
    }

    /// Writes the hub's whole answer as `file`'s copy, through a partial
    /// file renamed only once every byte the hub said it would send came;
    /// given up when no byte comes for the cache's `idle`.
    async fn store(&self, file: &FileRef, mut response: reqwest::Response) -> Result<(), String> {
        if response.status() != reqwest::StatusCode::OK {
            return Err(format!("the workspace answered {}", response.status()));
        }
        let expected = response.content_length();
        if expected.is_some_and(|n| n > self.limit) {
            return Err("it is larger than the cache".into());
        }
        let content_type = response
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("application/octet-stream")
            .to_string();
        let dir = self.dir(file);
        let partial = dir.join(COPY_PARTIAL);
        let written = async {
            tokio::fs::create_dir_all(&dir).await?;
            let mut out = tokio::fs::File::create(&partial).await?;
            let mut len = 0u64;
            loop {
                let next = tokio::time::timeout(self.idle, response.chunk())
                    .await
                    .map_err(|_| std::io::Error::other("the download stalled"))?;
                let Some(chunk) = next.map_err(|e| std::io::Error::other(e.without_url()))? else {
                    break;
                };
                len += chunk.len() as u64;
                if len > self.limit {
                    return Err(std::io::Error::other("it is larger than the cache"));
                }
                out.write_all(&chunk).await?;
            }
            out.flush().await?;
            if expected.is_some_and(|n| n != len) {
                return Err(std::io::Error::other("the download broke off"));
            }
            // What it is is written first, so a copy is never without it.
            tokio::fs::write(dir.join(COPY_TYPE), &content_type).await?;
            tokio::fs::rename(&partial, dir.join(COPY_DATA)).await
        }
        .await;
        if let Err(e) = written {
            let _ = tokio::fs::remove_file(&partial).await;
            return Err(e.to_string());
        }
        Ok(())
    }

    /// Makes the copies fit the cache's limit: removes those played least
    /// lately past it, and partial files no download is writing; never a
    /// copy being made.
    fn evict(&self) {
        evict(&self.root, self.limit, &self.being_copied());
    }
}

/// Under `root`, removes the copies played least lately until the rest fit
/// in `limit` bytes, and partial files left by downloads that ended; skips
/// the folders in `busy`.
fn evict(root: &Path, limit: u64, busy: &HashSet<PathBuf>) {
    let subdirs = |dir: &Path| -> Vec<PathBuf> {
        std::fs::read_dir(dir)
            .map(|entries| {
                entries
                    .flatten()
                    .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
                    .map(|e| e.path())
                    .collect()
            })
            .unwrap_or_default()
    };
    let mut copies = Vec::new();
    for hub in subdirs(root) {
        for agent in subdirs(&hub) {
            for dir in subdirs(&agent) {
                if busy.contains(&dir) {
                    continue;
                }
                let _ = std::fs::remove_file(dir.join(COPY_PARTIAL));
                if let Ok(meta) = std::fs::metadata(dir.join(COPY_DATA)) {
                    let played = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
                    copies.push((played, meta.len(), dir));
                }
            }
        }
    }
    copies.sort_by_key(|c| std::cmp::Reverse(c.0));
    let mut kept = 0u64;
    for (_, len, dir) in copies {
        kept = kept.saturating_add(len);
        if kept > limit {
            let _ = std::fs::remove_file(dir.join(COPY_DATA));
            let _ = std::fs::remove_file(dir.join(COPY_TYPE));
            let _ = std::fs::remove_dir(&dir);
        }
    }
}

impl WholeCopy {
    /// The answer to `range` from this copy: a part (206), a part it
    /// doesn't have (416), or the whole of a short file (200); none for
    /// what is left to the hub (a long file wanted whole, a range not read
    /// here). A part from the start marks the copy as played now.
    fn answer(&self, range: Option<&str>) -> std::io::Result<Option<http::Response<Vec<u8>>>> {
        let total = self.len;
        let (first, last) = match wanted(range, total) {
            Wanted::Unread => return Ok(None),
            Wanted::Whole if total > RANGE_CHUNK => return Ok(None),
            Wanted::Unsatisfiable => {
                return Ok(secured(http::Response::builder().status(416))
                    .header(header::CONTENT_RANGE, format!("bytes */{total}"))
                    .header(header::ACCEPT_RANGES, "bytes")
                    .body(Vec::new())
                    .ok());
            }
            Wanted::Whole => (0, total),
            Wanted::Part(first, last) => (first, last + 1),
        };
        let mut file = std::fs::File::options()
            .read(true)
            .write(true)
            .open(&self.path)?;
        if first == 0 {
            let _ = file.set_modified(SystemTime::now());
        }
        file.seek(SeekFrom::Start(first))?;
        let mut body = vec![0; usize::try_from(last - first).map_err(std::io::Error::other)?];
        file.read_exact(&mut body)?;
        let builder = match range {
            None => http::Response::builder().status(200),
            Some(_) => http::Response::builder().status(206).header(
                header::CONTENT_RANGE,
                format!("bytes {first}-{}/{total}", last - 1),
            ),
        };
        Ok(secured(builder)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_TYPE, self.content_type.clone())
            .header(header::CONTENT_LENGTH, body.len())
            .body(body)
            .ok())
    }
}

/// The file a `deskfile://localhost/<hub>/<agent>/<artifact>` URL names,
/// each part percent-decoded; none for any other shape.
pub fn file_ref(uri: &http::Uri) -> Option<FileRef> {
    let decoded: Vec<String> = uri
        .path()
        .strip_prefix('/')?
        .split('/')
        .map(|part| {
            percent_decode_str(part)
                .decode_utf8()
                .ok()
                .map(|p| p.into_owned())
        })
        .collect::<Option<_>>()?;
    let usable = |p: &String| !p.is_empty() && p != "." && p != ".." && !p.contains('/');
    match decoded.as_slice() {
        [hub, agent, artifact] if [hub, agent, artifact].into_iter().all(usable) => Some(FileRef {
            hub: hub.clone(),
            agent: agent.clone(),
            artifact: artifact.clone(),
        }),
        _ => None,
    }
}

/// `base` with `segments` appended to its path, each encoded as one.
fn hub_url<'a>(base: &str, segments: impl IntoIterator<Item = &'a str>) -> Option<Url> {
    let mut url = Url::parse(base).ok()?;
    url.path_segments_mut()
        .ok()?
        .pop_if_empty()
        .extend(segments);
    Some(url)
}

/// Where hub `base` serves an agent's file.
pub fn download_url(base: &str, agent: &str, artifact: &str) -> Option<Url> {
    hub_url(base, ["api", "agents", agent, "attachments", artifact])
}

/// Where hub `base` takes a file for the agent's conversation on `channel`.
pub fn upload_url(base: &str, agent: &str, channel: &str, filename: &str) -> Option<Url> {
    let mut url = hub_url(base, ["api", "agents", agent, "attachments"])?;
    url.query_pairs_mut()
        .append_pair("channel", channel)
        .append_pair("filename", filename);
    Some(url)
}

/// `range` held to [`RANGE_CHUNK`] bytes when it is one open or long
/// `bytes=start-end` range; anything else (a suffix, several ranges) as is.
pub fn bounded_range(range: &str) -> String {
    let bounded = range
        .trim()
        .strip_prefix("bytes=")
        .and_then(|r| r.split_once('-'))
        .filter(|(start, end)| !start.is_empty() && !end.contains(','))
        .and_then(|(start, end)| {
            let start: u64 = start.trim().parse().ok()?;
            let last = start.checked_add(RANGE_CHUNK - 1)?;
            let end = match end.trim() {
                "" => last,
                end => end.parse::<u64>().ok()?.min(last),
            };
            Some(format!("bytes={start}-{end}"))
        });
    bounded.unwrap_or_else(|| range.to_string())
}

/// The headers of the hub's answer the page is given: what the file is,
/// and which part of it this is. Its length is the body's own.
pub fn forwarded(headers: &HeaderMap) -> Vec<(HeaderName, HeaderValue)> {
    [
        header::CONTENT_TYPE,
        header::CONTENT_RANGE,
        header::ACCEPT_RANGES,
    ]
    .into_iter()
    .filter_map(|name| headers.get(&name).map(|v| (name, v.clone())))
    .collect()
}

/// The names Windows keeps for its devices, whatever their extension.
const RESERVED_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM0", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
    "COM8", "COM9", "LPT0", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// `name` as a file name of its own on any system: no folders, no
/// characters Windows refuses or control characters, not hidden, not ending
/// in a dot or a space, never a device's name, at most 200 characters;
/// `file` when nothing is left.
pub fn safe_filename(name: &str) -> String {
    let refused = |c: char| c.is_control() || "<>:\"/\\|?*".contains(c);
    let replaced: String = name
        .chars()
        .map(|c| if refused(c) { '_' } else { c })
        .collect();
    let trimmed = |s: &str| {
        s.trim()
            .trim_start_matches('.')
            .trim_end_matches(['.', ' '])
            .to_string()
    };
    let kept = trimmed(&trimmed(&replaced).chars().take(200).collect::<String>());
    let stem = kept.split('.').next().unwrap_or_default().trim_end();
    match kept.as_str() {
        "" => "file".into(),
        _ if RESERVED_NAMES.contains(&stem.to_ascii_uppercase().as_str()) => format!("_{kept}"),
        _ => kept,
    }
}

/// Where a download for `dest` is written until it is whole.
fn partial_path(dest: &Path) -> PathBuf {
    let name = dest
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    dest.with_file_name(format!(".{name}.desk-download"))
}

/// What a hub that refused said: its JSON `error`, else the status line.
async fn refusal(response: reqwest::Response) -> String {
    let status = response.status();
    let said = response
        .json::<serde_json::Value>()
        .await
        .ok()
        .and_then(|v| v["error"].as_str().map(str::to_string))
        .filter(|e| !e.trim().is_empty());
    said.unwrap_or_else(|| format!("The workspace refused that ({status})."))
}

/// Answers the page's `deskfile:` requests.
pub fn protocol<R: tauri::Runtime>(
    ctx: tauri::UriSchemeContext<'_, R>,
    request: http::Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    use tauri::Manager;
    let app = ctx.app_handle().clone();
    tauri::async_runtime::spawn(async move {
        let response = match app.try_state::<Files>() {
            Some(files) => files.serve(&request).await,
            None => empty(http::StatusCode::SERVICE_UNAVAILABLE),
        };
        responder.respond(response);
    });
}

type CommandResult<T> = Result<T, String>;

/// Downloads a file into Desk's cache (once) and opens it in its app.
#[tauri::command]
pub async fn attachment_open(
    app: tauri::AppHandle,
    files: tauri::State<'_, Files>,
    hub: String,
    agent: String,
    artifact: String,
    filename: String,
) -> CommandResult<()> {
    use tauri::Manager;
    use tauri_plugin_opener::OpenerExt;
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("attachments")
        .join(safe_filename(&hub))
        .join(safe_filename(&agent))
        .join(safe_filename(&artifact));
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| format!("Couldn't make room for the file: {e}"))?;
    let path = dir.join(safe_filename(&filename));
    if !tokio::fs::try_exists(&path).await.unwrap_or(false) {
        files
            .save_to(
                &FileRef {
                    hub,
                    agent,
                    artifact,
                },
                &path,
            )
            .await?;
    }
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(|e| format!("Couldn't open the file: {e}"))
}

/// Saves a file where the person chose.
#[tauri::command]
pub async fn attachment_save(
    files: tauri::State<'_, Files>,
    hub: String,
    agent: String,
    artifact: String,
    path: PathBuf,
) -> CommandResult<()> {
    files
        .save_to(
            &FileRef {
                hub,
                agent,
                artifact,
            },
            &path,
        )
        .await
}

/// A header of an upload, percent-decoded.
fn upload_header(headers: &HeaderMap, name: &str) -> CommandResult<String> {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| percent_decode_str(v).decode_utf8().ok())
        .map(|v| v.into_owned())
        .filter(|v| !v.trim().is_empty())
        .ok_or_else(|| format!("The upload didn't say its {}.", &name["x-desk-".len()..]))
}

/// Uploads the page's bytes (the raw body) to an agent's conversation on its
/// hub, named by the `x-desk-hub`, `x-desk-agent`, `x-desk-channel` and
/// `x-desk-filename` headers; answers with what the hub said of the file.
#[tauri::command]
pub async fn attachment_upload(
    files: tauri::State<'_, Files>,
    request: tauri::ipc::Request<'_>,
) -> CommandResult<serde_json::Value> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("The upload carried no file.".into());
    };
    let headers = request.headers();
    let [hub, agent, channel, filename] = [
        "x-desk-hub",
        "x-desk-agent",
        "x-desk-channel",
        "x-desk-filename",
    ]
    .map(|name| upload_header(headers, name));
    let (hub, agent, channel, filename) = (hub?, agent?, channel?, filename?);
    let body = bytes::Bytes::copy_from_slice(bytes);
    let response = files
        .paired
        .send(&hub, |account| {
            let url = upload_url(account.base.as_str(), &agent, &channel, &filename)?;
            Some(
                account
                    .uploads
                    .post(url)
                    .timeout(desk_core::net::upload_timeout(body.len()))
                    .header(header::CONTENT_TYPE, "application/octet-stream")
                    .body(body.clone()),
            )
        })
        .await
        .map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(refusal(response).await);
    }
    response.json().await.map_err(|e| {
        format!(
            "The workspace's answer couldn't be read: {}",
            e.without_url()
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn uri(s: &str) -> http::Uri {
        s.parse().unwrap()
    }

    #[test]
    fn a_file_url_names_its_hub_agent_and_artifact() {
        assert_eq!(
            file_ref(&uri(
                "deskfile://localhost/workforce-example-com/scout%20bot/art_1"
            )),
            Some(FileRef {
                hub: "workforce-example-com".into(),
                agent: "scout bot".into(),
                artifact: "art_1".into(),
            })
        );
        for bad in [
            "deskfile://localhost/local/scout",
            "deskfile://localhost/local/scout/art_1/more",
            "deskfile://localhost//scout/art_1",
            "deskfile://localhost/local/scout/..",
            "deskfile://localhost/local/a%2Fb/art_1",
            "deskfile://localhost/local/scout/%FF",
        ] {
            assert_eq!(file_ref(&uri(bad)), None, "{bad}");
        }
    }

    #[test]
    fn hub_urls_keep_each_part_one_segment() {
        assert_eq!(
            download_url("https://hub.example.com", "scout", "art_1")
                .unwrap()
                .as_str(),
            "https://hub.example.com/api/agents/scout/attachments/art_1"
        );
        assert_eq!(
            download_url("http://127.0.0.1:7000/", "a b", "x?y")
                .unwrap()
                .as_str(),
            "http://127.0.0.1:7000/api/agents/a%20b/attachments/x%3Fy"
        );
        assert_eq!(
            upload_url(
                "https://hub.example.com",
                "scout",
                "desk:6f1c",
                "Q3 report.pdf"
            )
            .unwrap()
            .as_str(),
            "https://hub.example.com/api/agents/scout/attachments?channel=desk%3A6f1c&filename=Q3+report.pdf"
        );
        assert_eq!(download_url("not a url", "scout", "art_1"), None);
    }

    #[test]
    fn a_long_or_open_range_is_answered_in_pieces() {
        let mb2 = RANGE_CHUNK - 1;
        assert_eq!(bounded_range("bytes=0-1"), "bytes=0-1");
        assert_eq!(bounded_range("bytes=0-"), format!("bytes=0-{mb2}"));
        assert_eq!(
            bounded_range("bytes=100-999999999"),
            format!("bytes=100-{}", 100 + mb2)
        );
        for kept in [
            "bytes=-500",
            "bytes=0-1,5-9",
            "items=0-1",
            "bytes=x-",
            "bytes=18446744073709551615-",
        ] {
            assert_eq!(bounded_range(kept), kept);
        }
    }

    #[test]
    fn a_range_of_a_copy_is_read_as_a_player_asks_it() {
        let total = 10 * RANGE_CHUNK;
        assert_eq!(wanted(None, total), Wanted::Whole);
        assert_eq!(wanted(Some("bytes=0-1"), total), Wanted::Part(0, 1));
        assert_eq!(
            wanted(Some("bytes=5-"), total),
            Wanted::Part(5, 5 + RANGE_CHUNK - 1)
        );
        assert_eq!(
            wanted(Some("bytes=0-999999999999"), total),
            Wanted::Part(0, RANGE_CHUNK - 1)
        );
        // An end past the file is its last byte.
        assert_eq!(wanted(Some("bytes=90-200"), 100), Wanted::Part(90, 99));
        assert_eq!(wanted(Some("bytes=-10"), 100), Wanted::Part(90, 99));
        assert_eq!(wanted(Some("bytes=-500"), 100), Wanted::Part(0, 99));
        assert_eq!(
            wanted(Some("bytes=-500"), total),
            Wanted::Part(total - 500, total - 1)
        );
        for unsatisfiable in ["bytes=100-", "bytes=100-200", "bytes=-0"] {
            assert_eq!(
                wanted(Some(unsatisfiable), 100),
                Wanted::Unsatisfiable,
                "{unsatisfiable}"
            );
        }
        assert_eq!(wanted(Some("bytes=0-"), 0), Wanted::Unsatisfiable);
        for unread in [
            "bytes=0-1,5-9",
            "items=0-1",
            "bytes=x-",
            "bytes=9-3",
            "bytes=-x",
        ] {
            assert_eq!(wanted(Some(unread), 100), Wanted::Unread, "{unread}");
        }
    }

    fn copy_of(bytes: &[u8]) -> (tempfile::TempDir, WholeCopy) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(COPY_DATA);
        std::fs::write(&path, bytes).unwrap();
        let copy = WholeCopy {
            path,
            len: bytes.len() as u64,
            content_type: HeaderValue::from_static("video/mp4"),
        };
        (dir, copy)
    }

    fn header_of(response: &http::Response<Vec<u8>>, name: HeaderName) -> &str {
        response.headers().get(name).unwrap().to_str().unwrap()
    }

    #[test]
    fn a_copy_answers_a_part_with_where_it_is_in_the_file() {
        let bytes: Vec<u8> = (0..=255).collect();
        let (_dir, copy) = copy_of(&bytes);
        let part = copy.answer(Some("bytes=10-19")).unwrap().unwrap();
        assert_eq!(part.status(), 206);
        assert_eq!(part.body(), &bytes[10..20]);
        assert_eq!(header_of(&part, header::CONTENT_RANGE), "bytes 10-19/256");
        assert_eq!(header_of(&part, header::CONTENT_LENGTH), "10");
        assert_eq!(header_of(&part, header::CONTENT_TYPE), "video/mp4");
        assert_eq!(header_of(&part, header::ACCEPT_RANGES), "bytes");
        assert_eq!(header_of(&part, header::CONTENT_SECURITY_POLICY), "sandbox");
        assert_eq!(header_of(&part, header::X_CONTENT_TYPE_OPTIONS), "nosniff");
        assert_eq!(
            header_of(&part, header::CACHE_CONTROL),
            "private, max-age=3600"
        );

        let probe = copy.answer(Some("bytes=0-1")).unwrap().unwrap();
        assert_eq!(probe.body(), &bytes[..2]);
        assert_eq!(header_of(&probe, header::CONTENT_RANGE), "bytes 0-1/256");

        let tail = copy.answer(Some("bytes=-6")).unwrap().unwrap();
        assert_eq!(tail.body(), &bytes[250..]);
        assert_eq!(header_of(&tail, header::CONTENT_RANGE), "bytes 250-255/256");

        let rest = copy.answer(Some("bytes=200-")).unwrap().unwrap();
        assert_eq!(rest.body(), &bytes[200..]);

        let whole = copy.answer(None).unwrap().unwrap();
        assert_eq!(whole.status(), 200);
        assert_eq!(whole.body(), &bytes);
        assert!(whole.headers().get(header::CONTENT_RANGE).is_none());

        let past = copy.answer(Some("bytes=256-")).unwrap().unwrap();
        assert_eq!(past.status(), 416);
        assert_eq!(header_of(&past, header::CONTENT_RANGE), "bytes */256");
        assert!(past.body().is_empty());

        assert!(copy.answer(Some("bytes=0-1,4-5")).unwrap().is_none());
    }

    #[test]
    fn a_long_copy_is_answered_in_pieces_and_never_whole() {
        let bytes = vec![7u8; (RANGE_CHUNK + 10) as usize];
        let (_dir, copy) = copy_of(&bytes);
        let open = copy.answer(Some("bytes=0-")).unwrap().unwrap();
        assert_eq!(open.body().len() as u64, RANGE_CHUNK);
        assert_eq!(
            header_of(&open, header::CONTENT_RANGE),
            format!("bytes 0-{}/{}", RANGE_CHUNK - 1, RANGE_CHUNK + 10)
        );
        let rest = copy
            .answer(Some(&format!("bytes={RANGE_CHUNK}-")))
            .unwrap()
            .unwrap();
        assert_eq!(rest.body().len(), 10);
        // Wanted whole, it is left to the hub.
        assert!(copy.answer(None).unwrap().is_none());
    }

    fn file(artifact: &str) -> FileRef {
        FileRef {
            hub: "local".into(),
            agent: "scout".into(),
            artifact: artifact.into(),
        }
    }

    #[test]
    fn a_file_is_copied_by_one_download_at_a_time() {
        let cache = MediaCache::new(PathBuf::from("/nowhere"), MEDIA_CACHE_LIMIT);
        let (a, b) = (file("art_a"), file("art_b"));
        assert!(cache.begin(&a));
        assert!(
            !cache.begin(&a),
            "a second request waits for the first copy"
        );
        assert!(cache.begin(&b));
        assert_eq!(
            cache.being_copied(),
            HashSet::from([cache.dir(&a), cache.dir(&b)])
        );
        cache.end(&a, true);
        assert!(cache.begin(&a), "a copy since removed is copied again");
        cache.end(&b, false);
        assert!(!cache.begin(&b), "a copy that broke off isn't tried again");
        assert!(!cache.begin(&b), "nor later in the run");
        assert_eq!(cache.being_copied(), HashSet::from([cache.dir(&a)]));
    }

    #[test]
    fn whats_worth_copying_is_media_that_fits() {
        let headers = |pairs: &[(&'static str, &'static str)]| {
            let mut h = HeaderMap::new();
            for (k, v) in pairs {
                h.insert(HeaderName::from_static(k), HeaderValue::from_static(v));
            }
            h
        };
        let ok = reqwest::StatusCode::OK;
        let part = reqwest::StatusCode::PARTIAL_CONTENT;
        let video_part = headers(&[
            ("content-type", "video/mp4"),
            ("content-range", "bytes 0-1/900"),
        ]);
        assert!(worth_copying(part, &video_part, true, 1000));
        assert!(!worth_copying(part, &video_part, true, 899), "too big");
        let audio = headers(&[("content-type", "Audio/mpeg"), ("content-length", "900")]);
        assert!(worth_copying(ok, &audio, false, 1000));
        let image = headers(&[("content-type", "image/png"), ("content-length", "900")]);
        assert!(!worth_copying(ok, &image, false, 1000));
        assert!(
            worth_copying(ok, &image, true, 1000),
            "the page asked a range"
        );
        let unknown = headers(&[("content-type", "video/mp4")]);
        assert!(!worth_copying(ok, &unknown, true, 1000), "no length");
        assert!(!worth_copying(
            reqwest::StatusCode::NOT_FOUND,
            &audio,
            true,
            1000
        ));
    }

    #[tokio::test]
    async fn a_copy_is_held_only_once_whole() {
        let root = tempfile::tempdir().unwrap();
        let cache = MediaCache::new(root.path().to_path_buf(), MEDIA_CACHE_LIMIT);
        let f = file("art_1");
        assert!(cache.held(&f).await.is_none());
        let dir = cache.dir(&f);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(COPY_PARTIAL), b"half").unwrap();
        assert!(cache.held(&f).await.is_none());
        std::fs::write(dir.join(COPY_DATA), b"whole").unwrap();
        assert!(cache.held(&f).await.is_none(), "not without what it is");
        std::fs::write(dir.join(COPY_TYPE), "video/webm").unwrap();
        let copy = cache.held(&f).await.unwrap();
        assert_eq!(
            (copy.len, copy.content_type.to_str().unwrap()),
            (5, "video/webm")
        );
    }

    fn answered(status: u16, body: &'static [u8]) -> reqwest::Response {
        reqwest::Response::from(
            http::Response::builder()
                .status(status)
                .header(header::CONTENT_TYPE, "video/mp4")
                .body(body.to_vec())
                .unwrap(),
        )
    }

    #[tokio::test]
    async fn only_the_whole_file_is_kept_as_its_copy() {
        let root = tempfile::tempdir().unwrap();
        let cache = MediaCache::new(root.path().to_path_buf(), 8);
        let f = file("art_1");
        assert!(cache.store(&f, answered(206, b"ab")).await.is_err());
        assert!(cache.store(&f, answered(200, b"too long!")).await.is_err());
        assert!(cache.held(&f).await.is_none());
        assert!(!cache.dir(&f).join(COPY_PARTIAL).exists());
        cache.store(&f, answered(200, b"frames")).await.unwrap();
        let copy = cache.held(&f).await.unwrap();
        assert_eq!(std::fs::read(&copy.path).unwrap(), b"frames");
        assert_eq!(copy.content_type, "video/mp4");
    }

    /// A hub on this computer that answers with `chunks` bytes of a
    /// `total`-byte file, `every` apart, then holds the connection open for
    /// good without sending more.
    async fn trickling_hub(total: usize, chunks: usize, every: Duration) -> String {
        use tokio::io::AsyncReadExt;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = [0u8; 1024];
            let _ = socket.read(&mut request).await;
            let head = format!(
                "HTTP/1.1 200 OK\r\ncontent-type: video/mp4\r\ncontent-length: {total}\r\n\r\n"
            );
            socket.write_all(head.as_bytes()).await.unwrap();
            for _ in 0..chunks {
                tokio::time::sleep(every).await;
                if socket.write_all(&[b'x'; 10]).await.is_err() {
                    return;
                }
            }
            std::future::pending::<()>().await;
        });
        format!("http://{addr}/")
    }

    #[tokio::test]
    async fn a_slow_copy_carries_on_for_as_long_as_bytes_keep_coming() {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let root = tempfile::tempdir().unwrap();
        let mut cache = MediaCache::new(root.path().to_path_buf(), MEDIA_CACHE_LIMIT);
        let idle = Duration::from_secs(1);
        cache.idle = idle;
        // Each read timed as the hub's clients time them: the whole takes
        // more than twice as long as either timeout, and each byte comes
        // well within them on a busy machine.
        let client = reqwest::Client::builder()
            .no_proxy()
            .read_timeout(idle)
            .build()
            .unwrap();
        let url = trickling_hub(250, 25, Duration::from_millis(100)).await;
        let started = std::time::Instant::now();
        let response = client.get(url).send().await.unwrap();
        cache.store(&file("art_slow"), response).await.unwrap();
        assert!(started.elapsed() > idle * 2);
        assert_eq!(cache.held(&file("art_slow")).await.unwrap().len, 250);
    }

    #[tokio::test]
    async fn a_copy_that_stalls_is_given_up() {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let root = tempfile::tempdir().unwrap();
        let mut cache = MediaCache::new(root.path().to_path_buf(), MEDIA_CACHE_LIMIT);
        cache.idle = Duration::from_millis(300);
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let url = trickling_hub(1000, 2, Duration::from_millis(10)).await;
        let response = client.get(url).send().await.unwrap();
        // The hub never ends it: only the cache's idle can, well before this.
        let stalled = tokio::time::timeout(
            Duration::from_secs(60),
            cache.store(&file("art_stall"), response),
        )
        .await
        .expect("the stalled copy was never given up");
        assert_eq!(stalled.unwrap_err(), "the download stalled");
        assert!(cache.held(&file("art_stall")).await.is_none());
        assert!(!cache.dir(&file("art_stall")).join(COPY_PARTIAL).exists());
    }

    #[test]
    fn the_copies_played_least_lately_go_first() {
        let root = tempfile::tempdir().unwrap();
        let cache = MediaCache::new(root.path().to_path_buf(), 25);
        let now = SystemTime::now();
        let put = |artifact: &str, len: usize, ago: u64| {
            let dir = cache.dir(&file(artifact));
            std::fs::create_dir_all(&dir).unwrap();
            let data = dir.join(COPY_DATA);
            std::fs::write(&data, vec![0u8; len]).unwrap();
            std::fs::write(dir.join(COPY_TYPE), "video/mp4").unwrap();
            std::fs::File::options()
                .write(true)
                .open(&data)
                .unwrap()
                .set_modified(now - Duration::from_secs(ago))
                .unwrap();
            dir
        };
        let newest = put("art_new", 10, 1);
        let middle = put("art_mid", 10, 60);
        let oldest = put("art_old", 10, 3600);
        let copying = cache.dir(&file("art_busy"));
        std::fs::create_dir_all(&copying).unwrap();
        std::fs::write(copying.join(COPY_PARTIAL), b"coming").unwrap();
        let stale = cache.dir(&file("art_stale"));
        std::fs::create_dir_all(&stale).unwrap();
        std::fs::write(stale.join(COPY_PARTIAL), b"left").unwrap();
        assert!(cache.begin(&file("art_busy")));

        cache.evict();

        assert!(newest.join(COPY_DATA).exists());
        assert!(middle.join(COPY_DATA).exists());
        assert!(!oldest.exists(), "past the limit");
        assert!(copying.join(COPY_PARTIAL).exists(), "still being written");
        assert!(
            !stale.join(COPY_PARTIAL).exists(),
            "left by a download that ended"
        );
    }

    #[test]
    fn only_what_the_file_is_and_which_part_is_passed_on() {
        let mut headers = HeaderMap::new();
        for (k, v) in [
            ("content-type", "video/mp4"),
            ("content-range", "bytes 0-1/90"),
            ("accept-ranges", "bytes"),
            ("content-length", "2"),
            ("set-cookie", "s=1"),
            ("content-disposition", "attachment"),
        ] {
            headers.insert(HeaderName::from_static(k), HeaderValue::from_static(v));
        }
        let names: Vec<_> = forwarded(&headers).into_iter().map(|(k, _)| k).collect();
        assert_eq!(
            names,
            [
                header::CONTENT_TYPE,
                header::CONTENT_RANGE,
                header::ACCEPT_RANGES
            ]
        );
    }

    #[test]
    fn a_file_name_stays_one_file() {
        assert_eq!(safe_filename("report.pdf"), "report.pdf");
        assert_eq!(safe_filename("../../etc/passwd"), "_.._etc_passwd");
        assert_eq!(safe_filename(".hidden"), "hidden");
        assert_eq!(safe_filename(" a:b\n"), "a_b_");
        assert_eq!(safe_filename(".."), "file");
        assert_eq!(safe_filename("a<b>c\"d|e?f*g.txt"), "a_b_c_d_e_f_g.txt");
        assert_eq!(safe_filename("..\\..\\x"), "_.._x");
        assert_eq!(safe_filename("report. . "), "report");
        assert_eq!(safe_filename("CON"), "_CON");
        assert_eq!(safe_filename("nul.txt"), "_nul.txt");
        assert_eq!(safe_filename("lpt9 .tar.gz"), "_lpt9 .tar.gz");
        assert_eq!(safe_filename("console.log"), "console.log");
        assert_eq!(
            safe_filename(&format!("{}. x", "a".repeat(199))),
            "a".repeat(199)
        );
        assert_eq!(
            partial_path(Path::new("/tmp/x/report.pdf")),
            PathBuf::from("/tmp/x/.report.pdf.desk-download")
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_downloaded_file_is_quarantined() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("run.command");
        std::fs::write(&path, "echo hi").unwrap();
        quarantine(&path);
        let mark = xattr::get(&path, "com.apple.quarantine").unwrap().unwrap();
        assert!(String::from_utf8(mark).unwrap().ends_with(";Desk;"));
    }

    #[test]
    fn an_upload_names_what_it_lacks() {
        let mut headers = HeaderMap::new();
        headers.insert(
            "x-desk-filename",
            HeaderValue::from_static("Q3%20report.pdf"),
        );
        assert_eq!(
            upload_header(&headers, "x-desk-filename").unwrap(),
            "Q3 report.pdf"
        );
        assert_eq!(
            upload_header(&headers, "x-desk-channel").unwrap_err(),
            "The upload didn't say its channel."
        );
    }
}
