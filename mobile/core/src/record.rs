use std::time::{Duration, SystemTime};

use desk_mobile_link::{Greeting, Known, Reason, State, shown_name};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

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
    /// What the person calls it here, and what it calls itself.
    named: Option<String>,
    called: Option<String>,
    may_run: Option<bool>,
    seen_at: Option<SystemTime>,
    silence: Silence,
    /// Set as its data starts to be erased, since it removed this phone: how
    /// many messages it never got.
    pub(crate) unsent: Option<Unsent>,
}

impl Record {
    pub(crate) fn new(known: Known, called: Option<String>, now: SystemTime) -> Self {
        Self {
            id: Uuid::new_v4(),
            known: Some(known),
            key: DataKey::generate(),
            named: None,
            called: called.and_then(|name| shown_name(&name).ok()),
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
        self.named.clone_from(&old.named);
    }

    pub(crate) fn greeted(&mut self, greeting: &Greeting, now: SystemTime) {
        self.may_run = Some(greeting.may_run);
        if let Some(name) = greeting
            .computer
            .as_deref()
            .and_then(|n| shown_name(n).ok())
        {
            self.called = Some(name);
        }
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
        let named = shown_name(name).ok();
        let fits = named.is_some();
        self.named = named.or(self.named.take());
        fits
    }

    pub(crate) fn shown(&self, link: LinkState) -> Computer {
        let Unsent { never, unsure } = self.unsent.unwrap_or_default();
        Computer {
            id: self.id,
            name: self
                .named
                .as_ref()
                .or(self.called.as_ref())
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
