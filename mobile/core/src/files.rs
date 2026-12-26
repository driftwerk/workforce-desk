//! What the person attaches to a message: kept here, encrypted, until its
//! place has it, and the files that agents send.

use bytes::Bytes;
use desk_mobile_link::Answer;
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use serde::Serialize;
use serde_json::Value;
use url::form_urlencoded;
use uuid::Uuid;

use crate::places::Places;
use crate::saved::{DataKey, Saved};
use crate::wire::{Unanswered, Why};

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
    /// that is what it `answered`.
    Later { answered: bool },
}

impl Upload {
    fn of(answer: &Answer) -> Self {
        let said: Option<Value> = serde_json::from_slice(&answer.body).ok();
        match (answer.status, said) {
            (200..=299, Some(file)) if file["artifact_id"].is_string() => Self::Done { file },
            (200..=299, _) | (404 | 405, None) => Self::TooOld,
            (401, _) => Self::Later { answered: false },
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
        if !self.is_hub(id) {
            return Ok(Upload::TooOld);
        }
        let Some(door) = self.hubs.page_door(id) else {
            return Ok(Upload::Later { answered: false });
        };
        let query = form_urlencoded::Serializer::new(String::new())
            .append_pair("channel", "desk")
            .append_pair("filename", name)
            .finish();
        let target = format!("{}?{query}", files_of(agent));
        let answer = door.upload(&target, kind, Bytes::from(bytes)).await;
        Ok(answer
            .as_ref()
            .map_or(Upload::Later { answered: false }, Upload::of))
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
            return Err(Unanswered::new(
                Why::Unsendable,
                "Files of a computer can't be opened here.",
            ));
        }
        let door = self
            .hubs
            .page_door(id)
            .ok_or_else(|| Unanswered::new(Why::NeverLeft, "The workspace hasn't answered yet."))?;
        let target = format!("{}/{}", files_of(agent), segment(artifact));
        Ok(door.download(&target, most).await?)
    }
}

fn files_of(agent: &str) -> String {
    format!("/api/agents/{}/attachments", segment(agent))
}

fn segment(name: &str) -> String {
    utf8_percent_encode(name, NON_ALPHANUMERIC).to_string()
}
