use std::collections::VecDeque;
use std::fs;
use std::io;
use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, SystemTime};

use desk_mobile_talk::Step;
use desk_voice::voices::Provider;
use serde::{Deserialize, Serialize};
use tokio::time::Instant;

/// How many are kept.
const KEPT: usize = 200;

/// How long after the person stopped talking their message came to each step,
/// in milliseconds. Nothing in it says what was said, or to whom.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Times {
    /// The day it was.
    pub on: String,
    pub words: u64,
    pub decided: u64,
    pub judged: Option<u64>,
    pub sent: Option<u64>,
    pub kept: Option<u64>,
    pub first_words: Option<u64>,
    pub first_sentence: Option<u64>,
    pub first_sound: Option<u64>,
    /// Who made the first sentence, and how long that alone took.
    pub voice: Option<Provider>,
    pub made: Option<u64>,
    /// Whether the phone asked for it itself, rather than its computer.
    pub by_phone: Option<bool>,
    /// Who was asked first and couldn't, and how long that took on top.
    pub tried: Option<Provider>,
    pub tried_for: Option<u64>,
    pub is_interrupted: bool,
}

pub fn millis(time: Duration) -> u64 {
    u64::try_from(time.as_millis()).unwrap_or(u64::MAX)
}

impl Times {
    pub fn comes_to(&mut self, step: Step, after: Duration) {
        let at = match step {
            Step::Sent => &mut self.sent,
            Step::Kept => &mut self.kept,
            Step::FirstWords => &mut self.first_words,
            Step::FirstSentence => &mut self.first_sentence,
        };
        *at = Some(millis(after));
    }
}

/// The times of a message that was spoken, as they come.
#[derive(Debug)]
pub struct Timing {
    /// When the person stopped talking.
    pub ended: Instant,
    /// When the message was sent on.
    pub said: Instant,
    pub times: Times,
}

/// The last times there were, in one file.
pub struct TimesKept {
    file: PathBuf,
    one: Mutex<()>,
}

impl TimesKept {
    pub fn at(file: PathBuf) -> Self {
        Self {
            file,
            one: Mutex::default(),
        }
    }

    /// The latest last; none that can't be read.
    pub fn all(&self) -> VecDeque<Times> {
        fs::read(&self.file)
            .ok()
            .and_then(|kept| serde_json::from_slice(&kept).ok())
            .unwrap_or_default()
    }

    pub fn keep(&self, times: Times) {
        let _one = self.one.lock().unwrap_or_else(PoisonError::into_inner);
        let mut all = self.all();
        let day = humantime::format_rfc3339_seconds(SystemTime::now()).to_string();
        all.push_back(Times {
            on: day.chars().take(10).collect(),
            ..times
        });
        all.drain(..all.len().saturating_sub(KEPT));
        if let Err(why) = self.write(&all) {
            tracing::warn!(error = %why, "how long a conversation took wasn't kept");
        }
    }

    fn write(&self, all: &VecDeque<Times>) -> io::Result<()> {
        let whole = self.file.with_extension("new");
        fs::create_dir_all(self.file.parent().unwrap_or(&self.file))?;
        fs::write(&whole, serde_json::to_vec(all)?)?;
        fs::rename(whole, &self.file)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_last_two_hundred_are_kept() {
        let folder = tempfile::tempdir().unwrap();
        let kept = TimesKept::at(folder.path().join("voice/times.json"));
        assert!(kept.all().is_empty());
        for words in 0..205 {
            kept.keep(Times {
                words,
                ..Times::default()
            });
        }
        let all = kept.all();
        assert_eq!(all.len(), KEPT);
        assert_eq!((all[0].words, all[199].words), (5, 204));
        assert_eq!(all[0].on.len(), "2026-12-26".len());
    }
}
