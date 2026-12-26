use std::time::Duration;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// What happens in a conversation, in order. `id` is the message it is about.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    Connected,
    /// The connection went. It is tried again by itself.
    Lost,
    /// The place doesn't let this phone in. Said once, until it does.
    RefusesPhone,
    /// The computer lets this phone in, and not hear this agent. Said once,
    /// until it may.
    MayNotHear,
    /// The computer's Desk is too old to be talked with: nothing is sent
    /// there. Said once, until it was updated.
    UpdateDesk,
    /// The workspace can't say of a message whether it has it, so none is
    /// sent there.
    TooOld,
    /// The agent has the message.
    Kept {
        id: Uuid,
    },
    /// The message waits, as its agent works on something else.
    Busy {
        id: Uuid,
    },
    /// The message wasn't taken, and is the person's to settle.
    Refused {
        id: Uuid,
        why: String,
    },
    /// It didn't get there in time, and won't be sent by itself.
    NotSent {
        id: Uuid,
    },
    /// Nobody can say whether it got there. It won't be sent by itself.
    Unsure {
        id: Uuid,
    },
    /// The agent has the message, and answers it only once something lifts:
    /// it may, long after. What is said next goes all the same, and leaves it
    /// held or lifts that; only the person's stop takes it back.
    Paused {
        id: Uuid,
        /// Whose doing it is, where that is known: the person's own stop has
        /// an agent that runs as one conversation wait.
        by: Option<By>,
        why: String,
    },
    /// What held the message lifted, and it is answered after all.
    Resumed {
        id: Uuid,
    },
    /// What the agent is doing, by its tool's name.
    Working {
        doing: String,
    },
    /// What it has written on in answer to `id`, or all of it, written anew.
    Words {
        id: Uuid,
        text: String,
        is_anew: bool,
    },
    /// Something whole to say aloud: `id` is none for what the agent says of
    /// its own accord.
    Sentence {
        id: Option<Uuid>,
        text: String,
    },
    /// It waits for the person, who can't answer it here.
    Asks {
        what: Asked,
        /// The tool it wants to use, where that is known.
        tool: Option<String>,
        words: OnScreen,
    },
    Ended {
        id: Uuid,
        how: End,
    },
    /// Its turn failed after the message was kept, which a computer may say
    /// only after it said that the turn ended.
    Failed {
        id: Uuid,
        why: String,
    },
    /// The person stopped it, and it doesn't run. One that wasn't kept by
    /// then never will be, and is no more.
    Stopped {
        id: Uuid,
    },
    /// The person stopped it, and it may run on: its place couldn't be asked
    /// yet, or didn't stop it, as it doesn't once newer words joined its turn.
    /// Nothing more is said for it.
    NotStopped {
        id: Uuid,
    },
    /// It was to go again for one that nobody answered, and doesn't: that was
    /// answered since, or the person went on. The message is no more.
    GoneOn {
        id: Uuid,
    },
    /// How long after it was said `id` came to `step`.
    Timed {
        id: Uuid,
        step: Step,
        after: Duration,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum By {
    Person,
    Hub,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Asked {
    Approval,
    SignIn,
}

/// Words for the person's eyes alone, which are never said aloud: they may hold
/// what isn't for others' ears.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(transparent)]
pub struct OnScreen(String);

impl OnScreen {
    pub fn new(words: impl Into<String>) -> Self {
        Self(words.into())
    }
}

/// How a turn ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum End {
    /// All of its answer was given.
    Whole,
    /// It is over, and what it still came to couldn't be had.
    Partial,
    /// The agent has it, and answers in its own time if at all: as a boss
    /// does.
    Later,
    /// The workspace answered it itself, and keeps neither.
    Command,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Step {
    Sent,
    Kept,
    FirstWords,
    FirstSentence,
}
