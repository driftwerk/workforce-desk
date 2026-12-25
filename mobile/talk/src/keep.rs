//! One connection, kept: opened again when it goes, and known to be gone when
//! nothing comes over it.

use std::time::Duration;

use tokio::time::Instant;

const PINGS_EVERY: Duration = Duration::from_secs(30);
const SILENT_FOR: Duration = Duration::from_secs(45);
const FIRST_AGAIN: Duration = Duration::from_secs(1);
/// The person waits for it as they speak.
const LAST_AGAIN: Duration = Duration::from_secs(5);
/// A place that refuses this phone may come to know it, but not at once.
const REFUSED_AGAIN: Duration = Duration::from_secs(15);

pub const PING: &str = r#"{"type":"ping"}"#;

#[derive(Debug)]
enum State {
    Shut { again: Instant },
    Opening,
    Open { heard: Instant, pings: Instant },
}

#[derive(Debug)]
pub struct Keep {
    state: State,
    tries: u32,
    is_refused: bool,
}

/// What a connection needs now.
#[derive(Debug, PartialEq, Eq)]
pub enum Needs {
    Nothing,
    Opening,
    Ping,
    /// It says nothing any more.
    Leaving,
}

impl Keep {
    pub fn new(now: Instant) -> Self {
        Self {
            state: State::Shut { again: now },
            tries: 0,
            is_refused: false,
        }
    }

    pub fn opened(&mut self, now: Instant) {
        self.state = State::Open {
            heard: now,
            pings: now + PINGS_EVERY,
        };
    }

    pub fn heard(&mut self, now: Instant) {
        if let State::Open { heard, .. } = &mut self.state {
            *heard = now;
        }
    }

    /// The place has said that this phone is in.
    pub fn is_in(&mut self) {
        self.tries = 0;
        self.is_refused = false;
    }

    /// It is gone, and tried again soon.
    pub fn shut(&mut self, now: Instant) {
        let again = FIRST_AGAIN * 2_u32.saturating_pow(self.tries.min(8));
        self.tries += 1;
        self.state = State::Shut {
            again: now + again.min(LAST_AGAIN),
        };
    }

    /// The place didn't let this phone in: whether it did before.
    pub fn refused(&mut self, now: Instant) -> bool {
        self.state = State::Shut {
            again: now + REFUSED_AGAIN,
        };
        !std::mem::replace(&mut self.is_refused, true)
    }

    /// It is left, and opened again at once.
    pub fn leave(&mut self, now: Instant) {
        self.state = State::Shut { again: now };
    }

    pub fn due(&self) -> Option<Instant> {
        match self.state {
            State::Shut { again } => Some(again),
            State::Opening => None,
            State::Open { heard, pings } => Some(pings.min(heard + SILENT_FOR)),
        }
    }

    pub fn needs(&mut self, now: Instant) -> Needs {
        match &mut self.state {
            State::Shut { again } if now >= *again => {
                self.state = State::Opening;
                Needs::Opening
            }
            State::Open { heard, .. } if now >= *heard + SILENT_FOR => Needs::Leaving,
            State::Open { pings, .. } if now >= *pings => {
                *pings = now + PINGS_EVERY;
                Needs::Ping
            }
            _ => Needs::Nothing,
        }
    }
}
