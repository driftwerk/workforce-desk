//! What waits for the person at a computer, as its Desk lists it.

use std::time::SystemTime;

use desk_mobile_core::Unanswered;
use desk_mobile_link::Answer;
use serde::Deserialize;

use crate::talk::{read_of, unread};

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
    let day = humantime::format_rfc3339_seconds(date);
    format!("/api/desk/floor?day={day}")
}

/// The approvals of `agent` that the `answer` says still wait: none where it
/// can't be had.
pub fn on(agent: &str, answer: Result<Answer, Unanswered>) -> Vec<Waiting> {
    let Some(answer) = answer.ok().filter(|answer| answer.status == 200) else {
        tracing::debug!("what waits for the person couldn't be read");
        return Vec::new();
    };
    let floor = serde_json::from_slice::<Floor>(&answer.body)
        .inspect_err(|e| unread("what waits for the person", e));
    let needs = floor.map_or_else(|_| Vec::new(), |floor| floor.needs);
    needs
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
        })
        .collect()
}
