//! One connection, kept: opened again when it goes, and known to be gone when
//! nothing comes over it.

use std::time::Duration;

use tokio::time::Instant;

const PINGS_EVERY: Duration = Duration::from_secs(30);
/// How often while words wait: how long they do is told by when the place was
/// last heard.
const PINGS_WAITING: Duration = Duration::from_secs(5);
const SILENT_FOR: Duration = Duration::from_secs(45);
const FIRST_AGAIN: Duration = Duration::from_secs(1);
/// The person waits for it as they speak.
const LAST_AGAIN: Duration = Duration::from_secs(5);
/// How long a connection lasts that was worth having.
const LASTS: Duration = Duration::from_secs(10);
/// A place that refuses this phone may come to know it, but not at once.
const REFUSED_AGAIN: Duration = Duration::from_secs(15);

pub const PING: &str = r#"{"type":"ping"}"#;

#[derive(Debug)]
enum State {
    Shut { again: Instant },
    Opening,
    Open { since: Instant, pinged: Instant },
}

#[derive(Debug)]
pub struct Keep {
    state: State,
    /// When the place was last known to be there.
    heard: Instant,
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
            heard: now,
            tries: 0,
            is_refused: false,
        }
    }

    pub fn opened(&mut self, now: Instant) {
        self.heard = now;
        self.state = State::Open {
            since: now,
            pinged: now,
        };
    }

    pub fn heard(&mut self, now: Instant) {
        if let State::Open { .. } = self.state {
            self.heard = now;
        }
    }

    pub fn heard_at(&self) -> Instant {
        self.heard
    }

    /// Whether nothing came over it for so long that it must be gone.
    pub fn is_silent(&self, now: Instant) -> bool {
        matches!(self.state, State::Open { .. }) && now >= self.heard + SILENT_FOR
    }

    /// The place has said that this phone is in.
    pub fn is_in(&mut self) {
        self.is_refused = false;
    }

    /// It is gone, and tried again soon, but ever less often while it doesn't
    /// last.
    pub fn shut(&mut self, now: Instant) {
        if let State::Open { since, .. } = self.state
            && now >= since + LASTS
        {
            self.tries = 0;
        }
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

    fn pings(pinged: Instant, do_words_wait: bool) -> Instant {
        pinged
            + match do_words_wait {
                true => PINGS_WAITING,
                false => PINGS_EVERY,
            }
    }

    pub fn due(&self, do_words_wait: bool) -> Option<Instant> {
        match self.state {
            State::Shut { again } => Some(again),
            State::Opening => None,
            State::Open { pinged, .. } => {
                Some(Self::pings(pinged, do_words_wait).min(self.heard + SILENT_FOR))
            }
        }
    }

    pub fn needs(&mut self, do_words_wait: bool, now: Instant) -> Needs {
        if self.is_silent(now) {
            return Needs::Leaving;
        }
        match &mut self.state {
            State::Shut { again } if now >= *again => {
                self.state = State::Opening;
                Needs::Opening
            }
            State::Open { pinged, .. } if now >= Self::pings(*pinged, do_words_wait) => {
                *pinged = now;
                Needs::Ping
            }
            _ => Needs::Nothing,
        }
    }
}
