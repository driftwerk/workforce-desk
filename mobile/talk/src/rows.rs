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

use crate::recent::Recent;
use crate::talk::{read_of, unread};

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
    author: Option<Author>,
    #[serde(default)]
    attachments: Vec<serde_json::Value>,
}

#[derive(Debug, Clone, Deserialize)]
struct Author {
    #[serde(default)]
    kind: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
struct Mark {
    in_reply_to: Option<String>,
    #[serde(default)]
    note: bool,
    #[serde(default)]
    noticed: bool,
    notice: Option<String>,
    /// Why it was said outside any turn, if it was.
    delivery: Option<serde_json::Value>,
    #[serde(default)]
    starts_thread: bool,
    moved: Option<String>,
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

    /// Whether it was said outside any turn, as a quick reply or a reminder
    /// is: it answers nothing.
    pub fn is_aside(&self) -> bool {
        self.mark
            .as_ref()
            .is_some_and(|mark| mark.delivery.is_some())
    }

    fn is_asked(&self) -> bool {
        self.from == "user"
    }

    /// The message it answers; none for what an agent says of itself.
    pub fn answers(&self) -> Option<&str> {
        self.mark.as_ref()?.in_reply_to.as_deref()
    }

    pub fn is_answer_to(&self, id: Uuid) -> bool {
        self.answers().is_some_and(|asked| names(asked, id))
    }
}

/// The person's last message in `rows`, when it is shown without an answer
/// and would show one: the page's rule of the same name.
fn last_unanswered(rows: &[Row]) -> Option<&Row> {
    let at = rows.iter().rposition(Row::is_asked)?;
    let row = &rows[at];
    let is_theirs = row
        .client_id
        .as_deref()
        .is_some_and(|id| id.len() == 36 && id.parse::<Uuid>().is_ok())
        && row
            .author
            .as_ref()
            .is_none_or(|by| !matches!(by.kind.as_str(), "overseer" | "agent"))
        && row.attachments.is_empty()
        && row
            .mark
            .as_ref()
            .is_none_or(|mark| !mark.starts_thread && mark.moved.is_none());
    let is_answer = |row: &Row| {
        row.mark.as_ref().is_none_or(|mark| {
            !mark.failed
                && !mark.note
                && !(mark.noticed && mark.notice.is_some())
                && mark.reacts_to.is_none()
        })
    };
    (is_theirs && !rows[at + 1..].iter().any(is_answer)).then_some(row)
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

#[derive(Default)]
pub struct Rows {
    seen: Recent<String>,
    /// What was there before the conversation began.
    before: HashSet<String>,
    latest: Vec<Row>,
    /// Whether messages may go: what was there before is known, or can't be.
    pub is_known: bool,
    has_baseline: bool,
    /// The messages of this conversation that went before it could be read.
    sent: Vec<Uuid>,
    /// When the latest reading that came to something was begun.
    read_at: Option<Instant>,
    /// When the one under way was.
    reading: Option<Instant>,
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
        self.is_stale = self.is_reading();
        if !self.is_stale {
            self.reading = Some(now);
        }
        !self.is_stale
    }

    /// When the conversation was last read, unless it is being.
    pub fn read_at(&self) -> Option<Instant> {
        self.read_at.filter(|_| !self.is_reading())
    }

    /// The reading under way is given up.
    pub fn forget_reading(&mut self) {
        self.reading = None;
        self.is_stale = false;
    }

    /// The message `id` goes.
    pub fn sends(&mut self, id: Uuid) {
        if !self.has_baseline {
            self.sent.push(id);
        }
    }

    pub fn is_reading(&self) -> bool {
        self.reading.is_some()
    }

    pub fn due(&self) -> Option<Instant> {
        self.again
    }

    pub fn came(&mut self, answer: Result<Answer, Unanswered>, now: Instant) -> Came {
        let read_at = self.reading.take();
        let answer = match answer {
            Ok(answer) if answer.status == 200 => answer,
            Ok(answer) if matches!(answer.status, 403..=405) => {
                self.is_known = true;
                self.read_at = read_at;
                return Came::None;
            }
            _ => return self.failed(now),
        };
        let page = match serde_json::from_slice::<Page>(&answer.body) {
            Ok(page) => page,
            Err(e) => {
                unread("a conversation", &e);
                return self.failed(now);
            }
        };
        self.latest = page
            .messages
            .into_iter()
            .filter_map(|row| read_of("a message", row))
            .collect();
        self.is_known = true;
        self.read_at = read_at;
        if !std::mem::replace(&mut self.has_baseline, true) {
            let is_ours = |row: &Row| self.sent.iter().any(|id| row.is_copy(*id));
            let before = self.latest.iter().take_while(|row| !is_ours(row));
            self.before = before.map(|row| row.id.clone()).collect();
        }
        let new = self
            .latest
            .iter()
            .filter(|row| self.seen.insert(row.id.clone()) && !self.before.contains(&row.id))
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

    /// Whether `row` comes after the message `id` and before any other.
    pub fn is_next_to(&self, row: &Row, id: Uuid) -> bool {
        self.latest
            .iter()
            .take_while(|kept| kept.id != row.id)
            .filter(|kept| kept.is_asked())
            .last()
            .is_some_and(|asked| asked.is_copy(id))
    }

    /// Whether the agent had its say on the message `id`.
    pub fn is_answered(&self, id: Uuid) -> bool {
        self.latest.iter().any(|row| {
            (row.is_said() || row.has_failed())
                && !row.is_aside()
                && (row.is_answer_to(id) || self.is_next_to(row, id))
        })
    }

    /// Whether what the workspace kept as `asked` is still what the person
    /// said last, and nothing answers it.
    pub fn is_unanswered(&self, asked: &str) -> bool {
        last_unanswered(&self.latest).is_some_and(|row| row.id == asked)
    }

    /// Whether the place shows this phone no conversation.
    pub fn is_unreadable(&self) -> bool {
        self.is_known && !self.has_baseline
    }

    pub fn last_id(&self) -> Option<&str> {
        self.latest.last().map(|row| row.id.as_str())
    }

    /// The agent's last word in answer to `id`, or the one kept as `reply`.
    pub fn answer_to(&self, id: Uuid, reply: Option<&str>) -> Option<&Row> {
        self.latest.iter().rev().find(|row| {
            (row.is_said() || row.has_failed())
                && !row.is_aside()
                && (row.is_answer_to(id) || reply == Some(row.id.as_str()))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Deserialize)]
    struct Cases {
        unanswered: Vec<Case>,
    }

    #[derive(Deserialize)]
    struct Case {
        name: String,
        is: Option<String>,
        rows: Vec<Row>,
    }

    #[test]
    fn what_nobody_answered_is_known_as_the_shared_cases_say() {
        let cases = include_str!("../../src/line.cases.json");
        let cases: Cases = serde_json::from_str(cases).unwrap();
        for Case { name, is, rows } in cases.unanswered {
            let unanswered = last_unanswered(&rows).map(|row| row.id.clone());
            assert_eq!(unanswered, is, "{name}");
        }
    }
}
