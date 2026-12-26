use std::time::Duration;

use tokio::time::Instant;
use uuid::Uuid;

use crate::queue::Say;
use crate::times::Times;
use crate::words;

/// How long an answer may take before Desk makes a soft sound, and before it
/// says that the agent is still on it.
const SOUNDS_AFTER: Duration = Duration::from_millis(1_500);
const SAYS_AFTER: Duration = Duration::from_secs(6);

/// How a message stands with its agent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stage {
    /// It is on its way, or answered.
    Open,
    /// The agent has it and answers it later.
    Waits,
    Over,
}

/// The wait for the first of an answer.
#[derive(Debug, Clone, Copy)]
struct Wait {
    since: Instant,
    is_sounded: bool,
}

/// A message, from being sent until all of its answer was said.
#[derive(Debug)]
pub struct Turn {
    pub id: Uuid,
    pub stage: Stage,
    pub is_answered: bool,
    /// The person cut its answer short: nothing more of it is said.
    pub is_hushed: bool,
    /// The person knows that it was stopped.
    pub is_known_stopped: bool,
    /// How long it took, and since when that is counted; none for a message
    /// that wasn't spoken.
    pub times: Option<(Instant, Times)>,
    wait: Option<Wait>,
}

impl Turn {
    pub fn new(id: Uuid, times: Option<(Instant, Times)>) -> Self {
        Self {
            id,
            stage: Stage::Open,
            is_answered: false,
            is_hushed: false,
            is_known_stopped: false,
            times,
            wait: None,
        }
    }

    /// Its answer is waited for from now on.
    pub fn waits_from(&mut self, now: Instant) {
        self.stage = Stage::Open;
        self.wait = Some(Wait {
            since: now,
            is_sounded: false,
        });
    }

    /// Nothing more need fill the wait for its answer.
    pub fn is_heard_of(&mut self) {
        self.wait = None;
    }

    pub fn comes_to(&mut self, stage: Stage) {
        self.stage = stage;
        self.wait = None;
    }

    /// When the wait is next to be filled.
    pub fn due(&self) -> Option<Instant> {
        let Wait { since, is_sounded } = self.wait?;
        Some(match is_sounded {
            false => since + SOUNDS_AFTER,
            true => since + SAYS_AFTER,
        })
    }

    /// What fills the wait by now, once each.
    pub fn fills(&mut self, now: Instant, doing: Option<&str>) -> Option<Say> {
        let wait = self.wait.as_mut()?;
        if now >= wait.since + SAYS_AFTER {
            self.wait = None;
            return Some(Say::Words(words::still_on_it(doing)));
        }
        let sounds = now >= wait.since + SOUNDS_AFTER;
        (sounds && !std::mem::replace(&mut wait.is_sounded, true)).then_some(Say::Tone)
    }
}
