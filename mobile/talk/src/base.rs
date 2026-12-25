use tokio::time::Instant;

use crate::event::Event;
use crate::keep::Keep;
use crate::messages::{Messages, Outgoing};
use crate::rows::Rows;
use crate::talk::{Act, Ask, Input};

/// What a conversation has wherever it is held.
pub struct Base {
    pub agent: String,
    pub keep: Keep,
    pub messages: Messages,
    pub rows: Rows,
}

impl Base {
    pub fn new(agent: String, held: Vec<Outgoing>, now: Instant) -> Self {
        Self {
            agent,
            keep: Keep::new(now),
            messages: Messages::new(held, now),
            rows: Rows::default(),
        }
    }

    /// What `input` comes to: a connection that was silent for too long is
    /// gone, whatever still comes over it.
    pub fn takes(&self, input: Input, now: Instant) -> Input {
        match input {
            Input::Heard(_) if self.keep.is_silent(now) => Input::Awake,
            input => input,
        }
    }

    pub fn read(&mut self, now: Instant) -> Option<Act> {
        self.rows
            .ask(now)
            .then(|| Act::read(Ask::Rows, Rows::target(&self.agent)))
    }

    /// The connection is left for a new one, and what was asked for meanwhile
    /// is asked for again then.
    pub fn leaves(&mut self, now: Instant) -> [Act; 2] {
        self.keep.leave(now);
        self.rows.forget_reading();
        [Act::GiveUp(Ask::Rows), Act::Shut]
    }

    pub fn is_shut(&mut self, is_refused: bool, now: Instant) -> Option<Act> {
        if !is_refused {
            self.keep.shut(now);
            return None;
        }
        self.keep
            .refused(now)
            .then_some(Act::Tell(Event::RefusesPhone))
    }

    /// Gives up what isn't worth sending any more: first what wasn't while
    /// nothing could be sent, though it can be now.
    pub fn expires(&mut self, can_send: bool, now: Instant) -> Vec<Act> {
        let mut given_up = self.messages.expire(now);
        self.messages.stuck_since = match can_send {
            true => None,
            false => self
                .messages
                .stuck_since
                .or(Some(self.keep.heard_at().min(now))),
        };
        given_up.extend(self.messages.expire(now));
        given_up.into_iter().map(Act::Tell).collect()
    }
}
