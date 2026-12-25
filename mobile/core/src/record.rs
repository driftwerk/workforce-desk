use std::time::{Duration, SystemTime};

use desk_mobile_link::{Greeting, Known, Reason, State};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::names::Names;
use crate::saved::DataKey;

const DAY: Duration = Duration::from_secs(24 * 60 * 60);
/// How long what came from a computer is kept without hearing from it.
const KEPT: Duration = Duration::from_secs(14 * 24 * 60 * 60);
const UNNAMED: &str = "My computer";

/// Where the link to a computer stands, as the page has it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LinkState {
    Connecting,
    Online,
    Offline,
    Asleep,
    Unreachable,
    Refused,
    UpdatePhone,
    UpdateDesk,
    Removed,
}

impl From<&State> for LinkState {
    fn from(state: &State) -> Self {
        match state {
            State::Connecting => Self::Connecting,
            State::Online(_) => Self::Online,
            State::Down(Reason::Away) => Self::Asleep,
            State::Down(Reason::Refused) => Self::Refused,
            State::Down(_) => Self::Unreachable,
            State::UpdatePhone => Self::UpdatePhone,
            State::UpdateComputer => Self::UpdateDesk,
            State::Removed => Self::Removed,
        }
    }
}

/// A computer as the page is told of it: nothing that lets anyone in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Computer {
    pub id: Uuid,
    pub name: String,
    pub link: LinkState,
    pub may_run: Option<bool>,
    pub seen_at: Option<String>,
    pub unsent: u32,
    pub unsure: u32,
}

/// How many of the person's messages a computer that removed this phone may
/// not have.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Unsent {
    /// Those that never left the phone.
    pub(crate) never: u32,
    /// Those sent without an answer.
    pub(crate) unsure: u32,
}

/// How long nothing was heard, counted rather than subtracted: the phone's
/// clock may be wrong, or jump.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
struct Silence {
    lasted: Duration,
    counted_at: SystemTime,
}

/// All that is kept of a computer in the vault.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Record {
    pub(crate) id: Uuid,
    /// None once it removed this phone.
    pub(crate) known: Option<Known>,
    pub(crate) key: DataKey,
    #[serde(flatten)]
    names: Names,
    may_run: Option<bool>,
    seen_at: Option<SystemTime>,
    silence: Silence,
    /// Set as its data starts to be erased, since it removed this phone: how
    /// many messages it never got.
    pub(crate) unsent: Option<Unsent>,
}

impl Record {
    pub(crate) fn new(known: Known, called: Option<String>, now: SystemTime) -> Self {
        let mut names = Names::default();
        names.hear(called.as_deref());
        Self {
            id: Uuid::new_v4(),
            known: Some(known),
            key: DataKey::generate(),
            names,
            may_run: None,
            seen_at: None,
            silence: Silence {
                lasted: Duration::ZERO,
                counted_at: now,
            },
            unsent: None,
        }
    }

    /// How it is reached, unless it removed this phone.
    pub(crate) fn paired(&self) -> Option<&Known> {
        self.known.as_ref().filter(|_| self.unsent.is_none())
    }

    /// Keeps the name the person gave `old`, the same computer before it was
    /// paired again.
    pub(crate) fn take_over(&mut self, old: &Self) {
        self.names.keep_the_persons(&old.names);
    }

    pub(crate) fn greeted(&mut self, greeting: &Greeting, now: SystemTime) {
        self.may_run = Some(greeting.may_run);
        self.names.hear(greeting.computer.as_deref());
        self.seen(now);
    }

    pub(crate) fn seen(&mut self, now: SystemTime) {
        self.seen_at = Some(now);
        self.silence = Silence {
            lasted: Duration::ZERO,
            counted_at: now,
        };
    }

    /// Counts the time since it was last counted, a day at most and never
    /// less than none: whether what came from it has been kept long enough.
    pub(crate) fn count(&mut self, now: SystemTime) -> bool {
        let passed = now
            .duration_since(self.silence.counted_at)
            .unwrap_or_default()
            .min(DAY);
        self.silence = Silence {
            lasted: self.silence.lasted + passed,
            counted_at: now,
        };
        self.silence.lasted >= KEPT
    }

    pub(crate) fn rename(&mut self, name: &str) -> bool {
        self.names.rename(name)
    }

    pub(crate) fn shown(&self, link: LinkState) -> Computer {
        let Unsent { never, unsure } = self.unsent.unwrap_or_default();
        Computer {
            id: self.id,
            name: self
                .names
                .shown()
                .map_or_else(|| UNNAMED.to_owned(), Clone::clone),
            link,
            may_run: self.may_run,
            seen_at: self.seen_at.map(|at| {
                humantime::format_rfc3339_millis(at.max(SystemTime::UNIX_EPOCH)).to_string()
            }),
            unsent: never,
            unsure,
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    /// A computer as version 4.1 of the app kept it.
    const KEPT_BY_4_1: &str = r#"{
            "id": "853f49cf-2a0f-4bb5-9dfc-8e6d46cebadd",
            "known": {
                "relay": "https://relay.example",
                "room": "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc",
                "key": "ktWkPyto2tZDDRddqYsDjqGTT20_VeI1pS9-lLjmrlQ",
                "phone": "c6ea378e-5e67-40db-91e8-a2b2949352f3",
                "pass": "J8swsPOVSYcHM0wVLWjJQDhy01kELVxekRTIjy9j7JI",
                "keys": "hUHsz6VwWwbvoP98jt9d1DHUkCDvd5EcScQd5Mcyijc"
            },
            "key": "01AYA9SGkr7r-n_MfE0O_m9WJ5QR_U-zndsBwzGa2us",
            "named": "At home",
            "called": "Sam's MacBook",
            "mayRun": true,
            "seenAt": {
                "secs_since_epoch": 1790000000,
                "nanos_since_epoch": 0
            },
            "silence": {
                "lasted": {
                    "secs": 0,
                    "nanos": 0
                },
                "counted_at": {
                    "secs_since_epoch": 1790000000,
                    "nanos_since_epoch": 0
                }
            },
            "unsent": null
        }"#;

    #[test]
    fn a_computer_kept_by_an_older_app_is_read_and_kept_the_same() {
        let named: Value = serde_json::from_str(KEPT_BY_4_1).unwrap();
        let mut unnamed = named.clone();
        for name in ["named", "called"] {
            unnamed[name] = json!(null);
        }
        for (kept, name) in [(named, "At home"), (unnamed, UNNAMED)] {
            let record: Record = serde_json::from_value(kept.clone()).unwrap();
            assert!(record.paired().is_some());
            let shown = record.shown(LinkState::Online);
            assert_eq!((shown.name.as_str(), shown.may_run), (name, Some(true)));
            assert_eq!(serde_json::to_value(&record).unwrap(), kept);
        }
    }
}
