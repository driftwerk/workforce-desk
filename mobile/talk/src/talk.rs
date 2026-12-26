use std::time::SystemTime;

use desk_mobile_core::Unanswered;
use desk_mobile_link::Answer;
use serde::de::DeserializeOwned;
use serde_json::Value;
use tokio::time::Instant;
use uuid::Uuid;

use crate::event::{Event, Step};
use crate::messages::{Clock, Message, Outgoing};
use crate::speech::Speech;

/// What happens to a conversation.
pub enum Input {
    Say(Message),
    /// The person's own stop. It is for all that may still be answered: also a
    /// message that is held, whoever's doing that is, which is taken back. New
    /// words alone never take one back.
    Stop,
    Opened,
    /// The connection is gone, or was never made: this phone may have been
    /// refused, or the place said by a `code` why it closed it.
    Shut {
        is_refused: bool,
        code: Option<u16>,
    },
    Heard(String),
    Answered(Ask, Result<Answer, Unanswered>),
    /// The app was held or the phone slept: no connection is to be trusted.
    Awake,
    /// Time has passed.
    Woken,
}

/// What a place is asked for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ask {
    Rows,
    /// For what waits for the person.
    Waits,
    /// To take a message, by its id.
    Say(Uuid),
    /// To stop one, by its id.
    Stop(Uuid),
}

/// What a conversation does about it, in order.
#[derive(Debug, Clone, PartialEq)]
pub enum Act {
    Tell(Event),
    Open(String),
    Shut,
    Send(String),
    Ask {
        ask: Ask,
        method: &'static str,
        target: String,
        body: Option<String>,
    },
    /// Not to be asked any more.
    GiveUp(Ask),
}

impl Act {
    pub fn read(ask: Ask, target: String) -> Self {
        Self::Ask {
            ask,
            method: "GET",
            target,
            body: None,
        }
    }
}

/// The rules of a conversation with an agent at one kind of place, which
/// hold no connection and no clock.
pub trait Talk: Send {
    fn takes(&mut self, input: Input, now: Instant, date: SystemTime) -> Vec<Act>;

    /// When it is to be [`Input::Woken`], if nothing happens before.
    fn due(&self) -> Option<Instant>;

    /// Every message it was given or that was said, and how it stands.
    fn outbox(&self) -> Vec<Outgoing>;

    /// The same as it is handed back for good: what was said and can't be sent
    /// now isn't sent later.
    fn closes(&mut self) -> Vec<Outgoing>;

    /// What is still to be asked of a turn that was stopped, before all else
    /// ends.
    fn still_stops(&mut self) -> Vec<Act> {
        Vec::new()
    }
}

/// Something `read` from a place, unless it is odd.
pub fn read_of<T: DeserializeOwned>(what: &str, read: Value) -> Option<T> {
    serde_json::from_value(read)
        .inspect_err(|e| unread(what, e))
        .ok()
}

/// Says that `what` a place sent couldn't be read, and nothing of what is in
/// it, which the error may name.
pub fn unread(what: &str, e: &serde_json::Error) {
    let (line, column) = (e.line(), e.column());
    tracing::debug!(what, kind = ?e.classify(), line, column, "a place sent something odd");
}

/// An answer as it is given to the person.
#[derive(Debug)]
pub struct Reply {
    pub clock: Clock,
    pub speech: Speech,
}

impl Reply {
    pub fn new(clock: Clock) -> Self {
        Self {
            clock,
            speech: Speech::default(),
        }
    }

    /// Has the answer go on by `how`, and what comes of it.
    pub fn goes_on(
        &mut self,
        now: Instant,
        how: impl FnOnce(&mut Speech) -> Vec<String>,
    ) -> Vec<Act> {
        let said = how(&mut self.speech);
        let id = self.clock.id;
        let words = self
            .speech
            .news()
            .map(|(text, is_anew)| Event::Words { id, text, is_anew });
        let first_words = (self.speech.has_words() || !said.is_empty())
            .then(|| self.clock.comes_to(Step::FirstWords, now))
            .flatten();
        let first_sentence = (!said.is_empty())
            .then(|| self.clock.comes_to(Step::FirstSentence, now))
            .flatten();
        let sentences = said
            .into_iter()
            .map(|text| Event::Sentence { id: Some(id), text });
        first_words
            .into_iter()
            .chain(words)
            .chain(sentences)
            .chain(first_sentence)
            .map(Act::Tell)
            .collect()
    }
}

/// What an agent says at once and in its own time, `asked` for or not.
pub fn own_words(asked: Option<&mut Clock>, text: &str, now: Instant) -> Vec<Act> {
    match asked {
        Some(clock) => {
            let mut reply = Reply::new(clock.clone());
            let acts = reply.goes_on(now, |speech| speech.tells(text));
            *clock = reply.clock;
            acts
        }
        None => Speech::default()
            .tells(text)
            .into_iter()
            .map(|text| Act::Tell(Event::Sentence { id: None, text }))
            .collect(),
    }
}
