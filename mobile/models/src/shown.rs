use serde::{Deserialize, Serialize};

use crate::set::{Does, Name};

/// What the phone is online over.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Network {
    #[default]
    None,
    /// One that costs the person nothing, as Wi-Fi mostly does.
    Free,
    /// Mobile data.
    Mobile,
    /// A personal hotspot, or one the person has in Low Data Mode.
    Limited,
}

impl Network {
    /// `over` as iOS names it, and whether it says that it costs the person.
    pub fn of(over: &str, costly: bool) -> Self {
        match (over, costly) {
            ("cellular", _) => Self::Mobile,
            (_, true) => Self::Limited,
            (_, false) => Self::Free,
        }
    }

    /// What the person has to have chosen for fetching over it.
    pub(crate) fn takes(self) -> Option<Over> {
        match self {
            Self::None => None,
            Self::Free => Some(Over::Free),
            Self::Limited => Some(Over::Limited),
            Self::Mobile => Some(Over::Mobile),
        }
    }
}

/// What the person has a set fetched over: that, and what is above it here.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Over {
    /// What costs them nothing.
    Free,
    /// A personal hotspot, or a network in Low Data Mode.
    Limited,
    Mobile,
}

/// All of it, for the page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    pub sets: Vec<SetShown>,
    pub network: Network,
    /// The space the models take up, in bytes.
    pub on_disk: u64,
    /// Whether a conversation uses them, so that they can't be removed.
    pub in_use: bool,
    /// The model for more languages is here and couldn't be loaded, and isn't
    /// tried again before the person asks for it, or for a while.
    pub cant_load: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetShown {
    pub name: Name,
    /// How much is downloaded for it in all, and how much of that is here.
    pub bytes: u64,
    pub here: u64,
    pub parts: Vec<Part>,
    /// What the person chose to have it fetched over.
    pub over: Over,
    pub step: Step,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Part {
    pub does: Does,
    pub bytes: u64,
    pub here: bool,
}

/// Where the fetching of a set stands.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Step {
    /// Nobody asked for it, or they thought better of it.
    Missing,
    Fetching,
    /// A model has all come, and is checked and unpacked.
    Settling,
    /// It goes on by itself.
    Waiting {
        why: Wait,
    },
    /// It goes on once the person says so.
    Stopped {
        why: Stop,
    },
    Ready,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Wait {
    Offline,
    /// The network would cost the person, and they didn't choose that one.
    Costly,
    /// The connection ended, or nobody answered: it is tried again.
    Lost,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Stop {
    /// The phone has too little room, by so many bytes.
    Full {
        more: u64,
    },
    Damaged,
    /// Its address has it no longer.
    Gone,
    /// Its server won't give it.
    Refused,
    /// No secure connection could be made, as before one signs in to a network.
    Untrusted,
    Failed,
}
