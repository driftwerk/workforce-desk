//! What the person attaches to a message: kept here, encrypted, until its
//! place has it, and the files that agents send.

use bytes::{Bytes, BytesMut};
use desk_mobile_link::{Answer, Failed, Link};
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use ring::digest::{SHA256, digest};
use serde::Serialize;
use serde_json::Value;
use url::form_urlencoded;
use uuid::Uuid;

use crate::places::Places;
use crate::saved::{DataKey, Saved};
use crate::wire::{Unanswered, Why};

/// How much of a file a computer is given at once, and asked for: what it
/// takes in one request, and what comes within one's time.
const GIVEN_AT_ONCE: usize = 192 * 1024;
const ASKED_AT_ONCE: usize = 512 * 1024;

/// What came of giving a place a file.
#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Upload {
    /// The place has it, as `file`: on no message yet.
    Done { file: Value },
    /// It won't have it, for what it says.
    Refused { status: u16, words: Option<String> },
    /// It takes no files.
    TooOld,
    /// The phone has it no more.
    Gone,
    /// It couldn't be asked, or can't say: it may be asked again, and whether
    /// that is what it `answered`, rather than what stands before it.
    Later { answered: bool },
}

impl Upload {
    fn of(answer: &Answer) -> Self {
        let said: Option<Value> = serde_json::from_slice(&answer.body).ok();
        match (answer.status, said) {
            (200..=299, Some(file)) if file["artifact_id"].is_string() => Self::Done { file },
            (200..=299, _) | (404 | 405, None) => Self::TooOld,
            (401, _) => Self::Later { answered: false },
            (502 | 504, _) => Self::Later { answered: false },
            (408 | 429 | 500.., _) => Self::Later { answered: true },
            (status @ 400..=499, said) => Self::Refused {
                status,
                words: said.and_then(|said| said["error"].as_str().map(str::to_owned)),
            },
            _ => Self::Later { answered: false },
        }
    }
}

impl Places {
    /// Where what is attached at the place `id` is kept, and under what.
    fn keeps(&self, id: Uuid) -> Result<(&Saved, DataKey), String> {
        match self.is_hub(id) {
            true => self.hubs.keeps(id),
            false => self.computers.keeps(id),
        }
    }

    /// Keeps what the person attached at the place `id` as `file`, unless that
    /// is let go of meanwhile: a big one takes a while, and holds up nothing.
    pub fn keep_file(&self, id: Uuid, file: Uuid, bytes: Vec<u8>) -> Result<(), String> {
        let (saved, key) = self.keeps(id)?;
        saved
            .write_file(id, file, &key, bytes)
            .map_err(|why| why.to_string())?;
        let is_kept = self.keeps(id).is_ok_and(|(_, now)| now == key);
        match is_kept {
            true => Ok(()),
            false => {
                saved.drop_file(id, file).map_err(|why| why.to_string())?;
                Err("That was let go of meanwhile.".into())
            }
        }
    }

    pub fn read_file(&self, id: Uuid, file: Uuid) -> Result<Option<Vec<u8>>, String> {
        match self.is_hub(id) {
            true => self.hubs.read_file(id, file),
            false => self.computers.read_file(id, file),
        }
    }

    pub fn drop_files(&self, id: Uuid, files: &[Uuid]) -> Result<(), String> {
        let (saved, _) = self.keeps(id)?;
        files
            .iter()
            .try_for_each(|file| saved.drop_file(id, *file))
            .map_err(|why| why.to_string())
    }

    /// Deletes what was attached at the place `id` but for `files`.
    pub fn keep_only(&self, id: Uuid, files: &[Uuid]) -> Result<(), String> {
        let (saved, _) = self.keeps(id)?;
        saved.keep_only(id, files).map_err(|why| why.to_string())
    }

    /// Gives `agent`'s place what was attached as `file`, called `name`. The
    /// place shows it nowhere until a message has it, so it may be given twice.
    pub async fn upload(
        &self,
        id: Uuid,
        agent: &str,
        file: Uuid,
        (name, kind): (&str, &str),
    ) -> Result<Upload, String> {
        let Some(bytes) = self.read_file(id, file)? else {
            return Ok(Upload::Gone);
        };
        let bytes = Bytes::from(bytes);
        if !self.is_hub(id) {
            return Ok(match self.computers.link_to(id) {
                Ok(link) => given(&link, &in_dm(agent, &file.to_string()), name, &bytes).await,
                Err(_) => Upload::Later { answered: false },
            });
        }
        let Some(door) = self.hubs.page_door(id) else {
            return Ok(Upload::Later { answered: false });
        };
        let query = form_urlencoded::Serializer::new(String::new())
            .append_pair("channel", "desk")
            .append_pair("filename", name)
            .finish();
        let target = format!("{}?{query}", files_of(agent));
        let answer = door.upload(&target, kind, bytes).await;
        Ok(answer
            .as_ref()
            .map_or(Upload::Later { answered: false }, Upload::of))
    }

    /// Has a computer let go of `files` it was given for `agent`, which no
    /// message carries. It does by itself in a while, as any place does.
    pub async fn take_back(&self, id: Uuid, agent: &str, files: &[Uuid]) -> Result<(), Unanswered> {
        if self.is_hub(id) {
            return Ok(());
        }
        let link = self
            .computers
            .link_to(id)
            .map_err(|why| Unanswered::new(Why::Refused, why))?;
        for file in files {
            link.request("DELETE", &in_dm(agent, &file.to_string()), None)
                .await?;
        }
        Ok(())
    }

    /// The file `artifact` of the person's conversation with `agent`, if it has
    /// no more than `most` bytes.
    pub async fn file(
        &self,
        id: Uuid,
        agent: &str,
        artifact: &str,
        most: usize,
    ) -> Result<Answer, Unanswered> {
        if !self.is_hub(id) {
            let link = self
                .computers
                .link_to(id)
                .map_err(|why| Unanswered::new(Why::Refused, why))?;
            return Ok(read(&link, &in_dm(agent, artifact), most).await?);
        }
        let door = self
            .hubs
            .page_door(id)
            .ok_or_else(|| Unanswered::new(Why::NeverLeft, "The workspace hasn't answered yet."))?;
        let target = format!("{}/{}", files_of(agent), segment(artifact));
        Ok(door.download(&target, most).await?)
    }
}

/// Gives a computer `bytes` as the file at `target`, called `name`, from where
/// it has them to.
async fn given(link: &Link, target: &str, name: &str, bytes: &Bytes) -> Upload {
    let query = form_urlencoded::Serializer::new(String::new())
        .append_pair("name", name)
        .append_pair("size", &bytes.len().to_string())
        .append_pair("sha256", &sha256(bytes))
        .finish();
    let mut at = 0;
    let mut piece = Bytes::new();
    loop {
        let is_asked = piece.is_empty();
        let Ok(answer) = link.give(&format!("{target}?{query}&at={at}"), piece).await else {
            return Upload::Later { answered: false };
        };
        let said: Value = serde_json::from_slice(&answer.body).unwrap_or_default();
        if said["file"]["artifact_id"].is_string() {
            return Upload::Done {
                file: said["file"].clone(),
            };
        }
        let had = said["had"].as_u64().and_then(|had| had.try_into().ok());
        match had.filter(|had| *had < bytes.len()) {
            Some(had) if had > at || is_asked => at = had,
            Some(_) => return Upload::Later { answered: true },
            None => return Upload::of(&answer),
        }
        piece = bytes.slice(at..bytes.len().min(at + GIVEN_AT_ONCE));
    }
}

fn sha256(bytes: &[u8]) -> String {
    let hash = digest(&SHA256, bytes);
    hash.as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

/// The file at `target` of a computer, if it has no more than `most` bytes.
async fn read(link: &Link, target: &str, most: usize) -> Result<Answer, Failed> {
    let mut whole = BytesMut::new();
    let mut content_type = None;
    loop {
        let answer = link.part(target, whole.len(), ASKED_AT_ONCE).await?;
        let is_over = match answer.status {
            206 => answer.body.len() < ASKED_AT_ONCE,
            416 => true,
            _ => return Ok(answer),
        };
        if answer.status == 206 {
            whole.extend_from_slice(&answer.body);
            content_type = answer.content_type;
        }
        if whole.len() > most {
            return Err(Failed::TooLong);
        }
        if is_over {
            return Ok(Answer {
                status: 200,
                content_type,
                body: whole.freeze(),
            });
        }
    }
}

/// Where a computer has `file` of the person's conversation with `agent`.
fn in_dm(agent: &str, file: &str) -> String {
    format!("/api/desk/dm/{}/files/{}", segment(agent), segment(file))
}

fn files_of(agent: &str) -> String {
    format!("/api/agents/{}/attachments", segment(agent))
}

fn segment(name: &str) -> String {
    utf8_percent_encode(name, NON_ALPHANUMERIC).to_string()
}
