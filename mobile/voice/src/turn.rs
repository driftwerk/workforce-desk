use std::time::Duration;

use tokio::time::Instant;
use uuid::Uuid;

use crate::queue::Say;
use crate::times::Timing;
use crate::words;

/// How long an answer may take before Desk says that the agent is still on it.
/// Until then the wait is quiet: most answers take a second or two, and a sound
/// at each of them is heard as a beep at every turn.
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
    /// How long it took; none for a message that wasn't spoken.
    pub timing: Option<Timing>,
    /// Since when the first of its answer is waited for.
    waited_since: Option<Instant>,
}

impl Turn {
    pub fn new(id: Uuid, timing: Option<Timing>) -> Self {
        Self {
            id,
            stage: Stage::Open,
            is_answered: false,
            is_hushed: false,
            is_known_stopped: false,
            timing,
            waited_since: None,
        }
    }

    /// Its answer is waited for from now on.
    pub fn waits_from(&mut self, now: Instant) {
        self.stage = Stage::Open;
        self.waited_since = Some(now);
    }

    /// Nothing more need fill the wait for its answer.
    pub fn is_heard_of(&mut self) {
        self.waited_since = None;
    }

    pub fn comes_to(&mut self, stage: Stage) {
        self.stage = stage;
        self.waited_since = None;
    }

    /// When the wait is next to be filled.
    pub fn due(&self) -> Option<Instant> {
        self.waited_since.map(|since| since + SAYS_AFTER)
    }

    /// What fills the wait by now, once.
    pub fn fills(&mut self, now: Instant, doing: Option<&str>) -> Option<Say> {
        self.due().filter(|due| now >= *due)?;
        self.waited_since = None;
        Some(Say::Words(words::still_on_it(doing)))
    }
}
