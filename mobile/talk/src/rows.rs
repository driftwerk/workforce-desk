//! The conversation as the place keeps it, read again whenever it may have
//! something new.

use std::collections::HashSet;
use std::time::Duration;

use desk_mobile_core::Unanswered;
use desk_mobile_link::Answer;
use serde::Deserialize;
use tokio::time::Instant;
use url::form_urlencoded::byte_serialize;
use uuid::Uuid;

/// How soon it is read again when that failed.
const AGAIN: Duration = Duration::from_secs(3);
const PAGE: usize = 50;

#[derive(Debug, Clone, Deserialize)]
pub struct Row {
    pub id: String,
    #[serde(default)]
    from: String,
    text: Option<String>,
    content: Option<String>,
    client_id: Option<String>,
    mark: Option<Mark>,
}

#[derive(Debug, Clone, Default, Deserialize)]
struct Mark {
    in_reply_to: Option<String>,
    #[serde(default)]
    note: bool,
    #[serde(default)]
    noticed: bool,
    reacts_to: Option<serde_json::Value>,
    #[serde(default)]
    failed: bool,
}

impl Row {
    pub fn text(&self) -> &str {
        self.text
            .as_deref()
            .or(self.content.as_deref())
            .unwrap_or_default()
    }

    /// Whether it is the message sent as `id`: a computer keeps it under the
    /// id with a mark of its own before it.
    fn is_copy(&self, id: Uuid) -> bool {
        self.client_id
            .as_deref()
            .is_some_and(|kept| names(kept, id))
    }

    /// Whether the agent says it to the person, rather than noting it for
    /// itself.
    pub fn is_said(&self) -> bool {
        self.from != "user"
            && self.mark.as_ref().is_none_or(|mark| {
                !mark.note && !mark.noticed && mark.reacts_to.is_none() && !mark.failed
            })
            && !self.text().trim().is_empty()
    }

    pub fn has_failed(&self) -> bool {
        self.from != "user" && self.mark.as_ref().is_some_and(|mark| mark.failed)
    }

    /// The message it answers; none for what an agent says of itself.
    pub fn answers(&self) -> Option<&str> {
        self.mark.as_ref()?.in_reply_to.as_deref()
    }

    pub fn is_answer_to(&self, id: Uuid) -> bool {
        self.answers().is_some_and(|asked| names(asked, id))
    }
}

/// Whether `kept` is what a place calls the message `id`.
pub fn names(kept: &str, id: Uuid) -> bool {
    kept.rsplit(':')
        .next()
        .and_then(|kept| kept.parse().ok())
        .is_some_and(|kept: Uuid| kept == id)
}

/// What a reading came to.
#[derive(Debug)]
pub enum Came {
    /// These are new since the last, oldest first.
    Read(Vec<Row>),
    /// The place keeps no conversation for this phone.
    None,
    Failed,
}

#[derive(Debug, Default)]
pub struct Rows {
    seen: HashSet<String>,
    /// What was there before the conversation began.
    before: HashSet<String>,
    latest: Vec<Row>,
    /// Whether what was there before the conversation began is known.
    pub is_known: bool,
    asked_at: Option<Instant>,
    is_reading: bool,
    is_stale: bool,
    again: Option<Instant>,
}

#[derive(Deserialize)]
struct Page {
    #[serde(default)]
    messages: Vec<serde_json::Value>,
}

impl Rows {
    pub fn target(agent: &str) -> String {
        let agent: String = byte_serialize(agent.as_bytes()).collect();
        let agent = agent.replace('+', "%20");
        format!("/api/desk/conversations/{agent}?limit={PAGE}&channel=desk")
    }

    /// Whether to read it now, as it may have changed. One being read is read
    /// again after.
    pub fn ask(&mut self, now: Instant) -> bool {
        self.again = None;
        if self.is_reading {
            self.is_stale = true;
            return false;
        }
        self.is_reading = true;
        self.asked_at = Some(now);
        true
    }

    /// When the latest reading was begun.
    pub fn read_at(&self) -> Option<Instant> {
        self.asked_at.filter(|_| !self.is_reading)
    }

    pub fn is_reading(&self) -> bool {
        self.is_reading
    }

    pub fn due(&self) -> Option<Instant> {
        self.again
    }

    pub fn came(&mut self, answer: Result<Answer, Unanswered>, now: Instant) -> Came {
        self.is_reading = false;
        let answer = match answer {
            Ok(answer) if answer.status == 200 => answer,
            Ok(answer) if matches!(answer.status, 403..=405) => {
                self.is_known = true;
                return Came::None;
            }
            _ => return self.failed(now),
        };
        let Ok(page) = serde_json::from_slice::<Page>(&answer.body) else {
            return self.failed(now);
        };
        self.latest = page
            .messages
            .into_iter()
            .filter_map(|row| serde_json::from_value(row).ok())
            .collect();
        let is_first = !std::mem::replace(&mut self.is_known, true);
        if is_first {
            self.before = self.latest.iter().map(|row| row.id.clone()).collect();
        }
        let new = self
            .latest
            .iter()
            .filter(|row| self.seen.insert(row.id.clone()) && !is_first)
            .cloned()
            .collect();
        if std::mem::take(&mut self.is_stale) {
            self.again = Some(now);
        }
        Came::Read(new)
    }

    fn failed(&mut self, now: Instant) -> Came {
        self.is_stale = false;
        self.again = Some(now + AGAIN);
        Came::Failed
    }

    pub fn has(&self, id: Uuid) -> bool {
        self.latest.iter().any(|row| row.is_copy(id))
    }

    /// Whether `row` comes after the message `id`; unknown when that isn't
    /// among the latest.
    pub fn follows(&self, row: &Row, id: Uuid) -> Option<bool> {
        let asked = self.latest.iter().position(|kept| kept.is_copy(id))?;
        let at = self.latest.iter().position(|kept| kept.id == row.id);
        Some(at.is_some_and(|at| at > asked))
    }

    /// What came after the message `id` in this conversation.
    pub fn after(&self, id: Uuid) -> Vec<Row> {
        self.latest
            .iter()
            .filter(|row| !self.before.contains(&row.id) && self.follows(row, id) == Some(true))
            .cloned()
            .collect()
    }

    pub fn last_id(&self) -> Option<&str> {
        self.latest.last().map(|row| row.id.as_str())
    }

    /// The agent's last word in answer to `id`, or the one kept as `reply`.
    pub fn answer_to(&self, id: Uuid, reply: Option<&str>) -> Option<&Row> {
        self.latest.iter().rev().find(|row| {
            (row.is_said() || row.has_failed())
                && (row.is_answer_to(id) || reply == Some(row.id.as_str()))
        })
    }
}
