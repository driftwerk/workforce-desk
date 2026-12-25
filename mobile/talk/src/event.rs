use std::time::Duration;

use uuid::Uuid;

/// What happens in a conversation, in order. `id` is the message it is about.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    Connected,
    /// The connection went. It is tried again by itself.
    Lost,
    /// The place doesn't let this phone in. Said once, until it does.
    RefusesPhone,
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
    /// The agent has the message, and answers it only once its Desk resumes it.
    Paused {
        id: Uuid,
        why: String,
    },
    /// What the agent is doing: a tool's name at a hub, and words at a
    /// computer.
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
        words: String,
    },
    Ended {
        id: Uuid,
        how: End,
    },
    /// Its turn failed after the message was kept.
    Failed {
        id: Uuid,
        why: String,
    },
    /// The person stopped it, and it doesn't run.
    Stopped {
        id: Uuid,
    },
    /// The person stopped it, and it may run on: its place couldn't be asked,
    /// or wouldn't stop it. Nothing more of it is said.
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Asked {
    Approval,
    SignIn,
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
