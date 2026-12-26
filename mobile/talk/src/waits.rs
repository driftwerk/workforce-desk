//! What waits for the person at a computer, as its Desk lists it.

use std::time::{Duration, SystemTime};

use desk_mobile_core::Unanswered;
use desk_mobile_link::Answer;
use serde::Deserialize;

use crate::talk::{read_of, unread};

/// How far back the day is said to have begun, which has no part in what waits:
/// a computer answers for no day that is ahead of its own clock.
const DAY_BEGAN: Duration = Duration::from_secs(12 * 60 * 60);

/// What one answer settles of the approvals an agent waits for.
pub struct Waiting {
    /// Which they are, as the agent's conversation names them.
    pub which: Vec<String>,
    pub ask: String,
}

#[derive(Deserialize)]
struct Floor {
    #[serde(default)]
    needs: Vec<serde_json::Value>,
}

#[derive(Deserialize)]
struct Need {
    who: Who,
    ask: String,
    answer: At,
}

#[derive(Deserialize)]
struct Who {
    kind: String,
    id: String,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct At {
    at: Request,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Request {
    request_id: Option<String>,
    request_ids: Vec<String>,
}

pub fn target(date: SystemTime) -> String {
    let day = humantime::format_rfc3339_seconds(date - DAY_BEGAN);
    format!("/api/desk/floor?day={day}")
}

/// The approvals of `agent` that the `answer` says still wait, unless it
/// couldn't be read.
pub fn on(agent: &str, answer: Result<Answer, Unanswered>) -> Option<Vec<Waiting>> {
    let Some(answer) = answer.ok().filter(|answer| answer.status == 200) else {
        tracing::debug!("what waits for the person couldn't be read");
        return None;
    };
    let floor = serde_json::from_slice::<Floor>(&answer.body)
        .inspect_err(|e| unread("what waits for the person", e))
        .ok()?;
    let waiting = floor
        .needs
        .into_iter()
        .filter_map(|need| read_of::<Need>("something that waits for the person", need))
        .filter(|need| need.who.kind == "agent" && need.who.id == agent)
        .map(|Need { ask, answer, .. }| Waiting {
            which: answer
                .at
                .request_id
                .into_iter()
                .chain(answer.at.request_ids)
                .collect(),
            ask,
        });
    Some(waiting.collect())
}
