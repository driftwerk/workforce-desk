//! What a computer tells of an agent's conversation to a phone that listens
//! (`desk.phone_listen`): the turns as they are written, and where each of the
//! phone's messages stands.

use serde::{Deserialize, Deserializer};
use serde_json::Value;
use uuid::Uuid;

use crate::event::By;
use crate::line::Frame;
use crate::talk::read_of;

/// What a boss notes for itself.
const NOTE: &str = "note";

/// Where a message stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Stand {
    /// The computer has no such message.
    Unknown,
    Waiting,
    /// It isn't answered until something lifts.
    Held,
    Answering,
    Answered,
    /// Its turn ended well, and told the person nothing.
    Unanswered,
    Failed,
    Stopped,
    /// Something a newer Desk says.
    #[serde(other)]
    Other,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Stood {
    pub id: Uuid,
    #[serde(rename = "state")]
    pub stand: Stand,
    /// Whether the agent's conversation holds it.
    #[serde(default)]
    pub kept: bool,
    #[serde(default, deserialize_with = "known")]
    pub by: Option<By>,
    pub why: Option<String>,
    /// The rows that answer it.
    #[serde(default)]
    pub replies: Vec<String>,
}

impl Stood {
    /// Whether its turn is over, or it will have none.
    pub fn is_over(&self) -> bool {
        match self.stand {
            Stand::Stopped => true,
            Stand::Answered | Stand::Unanswered | Stand::Failed => self.kept,
            Stand::Unknown | Stand::Waiting | Stand::Held | Stand::Answering | Stand::Other => {
                false
            }
        }
    }
}

/// Whose doing it is, unless a newer Desk says something else.
fn known<'de, D: Deserializer<'de>>(by: D) -> Result<Option<By>, D::Error> {
    Value::deserialize(by).map(|by| serde_json::from_value(by).ok())
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Told {
    #[serde(flatten)]
    pub frame: Frame,
    speakable: bool,
    /// The messages of the person's it answers.
    answers: Vec<String>,
    /// Whether it is the answer to them, rather than said beside it.
    pub answer: bool,
    #[serde(rename = "kind")]
    aside: Option<String>,
    pub tool_name: Option<String>,
    pub connect_prompt: Option<Connect>,
    messages: Option<Vec<Value>>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Connect {
    pub reason: String,
}

impl Told {
    /// Whether it is the agent's words to the person. Only what carries words
    /// is marked so.
    pub fn is_speech(&self) -> bool {
        self.speakable && self.aside.as_deref() != Some(NOTE)
    }

    /// The messages it is about, the one that began its turn first.
    pub fn names(&self) -> Vec<Uuid> {
        let began = self.frame.turn_ref.iter();
        let named = began.chain(&self.answers).filter_map(|id| id.parse().ok());
        named.fold(Vec::new(), |mut names, id| {
            if !names.contains(&id) {
                names.push(id);
            }
            names
        })
    }

    /// Whether it says itself whom its turn answers.
    pub fn says_whom(&self) -> bool {
        !self.answers.is_empty()
    }

    /// Where the phone's messages stand: none while that can't be read there.
    pub fn stood(&mut self) -> Option<Vec<Stood>> {
        let messages = self.messages.take()?;
        let read = messages.into_iter();
        Some(
            read.filter_map(|one| read_of("where a message stands", one))
                .collect(),
        )
    }
}
