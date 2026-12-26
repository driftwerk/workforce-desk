//! What the person said that the agent doesn't have yet, in order, and what
//! became of what it was given.

use std::collections::{BTreeSet, HashSet, VecDeque};
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tokio::time::Instant;
use uuid::Uuid;

use crate::event::{Event, Step};

/// How long what was said is still worth sending. The person has moved on
/// after.
pub const WORTH_SENDING: Duration = Duration::from_secs(20);
const NOT_SENT: &str = "Not sent";
const NOT_KNOWN: &str = "Nobody can say whether this was sent.";

/// A message to an agent, as the page's outbox has it (`outbox.ts`), so that
/// each can hand its own to the other. What only the page has of one stays
/// with it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Outgoing {
    pub id: Uuid,
    pub agent: String,
    pub text: String,
    /// When the person said it.
    pub at: String,
    pub state: Standing,
    /// Whether it has left the phone, and so may have arrived.
    pub tried: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub why: Option<String>,
    /// What the workspace keeps the message as that this is sent for again, as
    /// nobody answered it: only while nobody does.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub again: Option<String>,
    #[serde(flatten)]
    pub rest: Map<String, Value>,
}

impl Outgoing {
    /// What the person said now, and is still to go.
    pub fn said(id: Uuid, agent: &str, text: &str) -> Self {
        Self {
            id,
            agent: agent.to_owned(),
            text: text.to_owned(),
            at: humantime::format_rfc3339_millis(SystemTime::now()).to_string(),
            state: Standing::Waiting,
            tried: false,
            why: None,
            again: None,
            rest: Map::new(),
        }
    }

    /// It, once it didn't get there.
    pub fn not_sent(self) -> Self {
        self.settled(Standing::Refused, Some(NOT_SENT.to_owned()))
    }

    /// It, once nobody can say whether it got there.
    pub fn unsure(self) -> Self {
        self.settled(Standing::Unsure, Some(NOT_KNOWN.to_owned()))
    }

    fn settled(self, state: Standing, why: Option<String>) -> Self {
        Self {
            state,
            tried: state != Standing::Refused,
            why,
            ..self
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Standing {
    Waiting,
    Sending,
    /// The computer has it, until its agent is free.
    Held,
    Kept,
    /// It didn't get there.
    Refused,
    /// Nobody can say whether it did.
    Unsure,
    /// The person stopped it before it was kept, and its place takes it no
    /// more under its id.
    Stopped,
}

impl Standing {
    /// Whether it is the person's to say what becomes of it.
    pub fn is_theirs(self) -> bool {
        matches!(self, Self::Refused | Self::Unsure)
    }
}

/// A message on its way.
#[derive(Debug, Clone)]
pub struct Message {
    pub out: Outgoing,
    /// Said aloud, rather than typed.
    pub is_spoken: bool,
    pub clock: Clock,
    /// Since when sending it has failed.
    pub fails_since: Option<Instant>,
    pub is_said_busy: bool,
    /// Whether the person sends it again, whatever became of it before.
    pub is_again: bool,
}

impl Message {
    pub fn new(out: Outgoing, is_spoken: bool, now: Instant) -> Self {
        Self {
            clock: Clock::new(out.id, now),
            out,
            is_spoken,
            fails_since: None,
            is_said_busy: false,
            is_again: false,
        }
    }

    pub fn id(&self) -> Uuid {
        self.out.id
    }

    /// When it isn't worth sending any more, if it can't be sent since
    /// `stuck_since`. What was typed stays worth it.
    fn expires(&self, stuck_since: Option<Instant>) -> Option<Instant> {
        let since = match (stuck_since, self.fails_since) {
            (Some(stuck), Some(fails)) => stuck.min(fails),
            (since, None) | (None, since) => since?,
        };
        self.is_spoken
            .then(|| since.max(self.clock.said_at) + WORTH_SENDING)
    }

    /// It is said to wait, once.
    pub fn is_busy(&mut self) -> Option<Event> {
        let is_first = !std::mem::replace(&mut self.is_said_busy, true);
        is_first.then(|| Event::Busy { id: self.id() })
    }
}

/// How long after it was said a message came to each step.
#[derive(Debug, Clone)]
pub struct Clock {
    pub id: Uuid,
    pub said_at: Instant,
    came_to: BTreeSet<Step>,
}

impl Clock {
    pub fn new(id: Uuid, said_at: Instant) -> Self {
        Self {
            id,
            said_at,
            came_to: BTreeSet::new(),
        }
    }

    pub fn comes_to(&mut self, step: Step, now: Instant) -> Option<Event> {
        self.came_to.insert(step).then(|| Event::Timed {
            id: self.id,
            step,
            after: now.duration_since(self.said_at),
        })
    }
}

/// The messages of one conversation.
#[derive(Debug, Default)]
pub struct Messages {
    waiting: VecDeque<Message>,
    /// Those the agent has, and those that are the person's to settle, with
    /// what the page has wait behind one.
    done: Vec<Message>,
    known: HashSet<Uuid>,
    /// Since when nothing can be sent.
    pub stuck_since: Option<Instant>,
}

impl Messages {
    pub fn new(held: Vec<Outgoing>, now: Instant) -> Self {
        let known = held.iter().map(|out| out.id).collect();
        let theirs = held.iter().position(|out| out.state.is_theirs());
        let goes = |(at, out): &(usize, Outgoing)| {
            !matches!(out.state, Standing::Kept | Standing::Stopped)
                && theirs.is_none_or(|theirs| *at < theirs)
        };
        let (waiting, done): (Vec<_>, Vec<_>) = held.into_iter().enumerate().partition(goes);
        let messages = |held: Vec<(usize, Outgoing)>| {
            held.into_iter()
                .map(move |(_, out)| Message::new(out, false, now))
        };
        Self {
            waiting: messages(waiting).collect(),
            done: messages(done).collect(),
            known,
            stuck_since: Some(now),
        }
    }

    /// Takes `message` after those before it. One it has already is taken
    /// again only once it is the person's to send again.
    pub fn say(&mut self, message: Message) {
        let id = message.id();
        let is_new = self.known.insert(id);
        let was = self.done.iter().position(|done| done.id() == id);
        let message = match (is_new, was) {
            (true, _) => message,
            (false, Some(was)) if self.done[was].out.state.is_theirs() => {
                let Message { out, .. } = self.done.remove(was);
                let out = Outgoing {
                    state: Standing::Waiting,
                    why: None,
                    ..out
                };
                Message {
                    out,
                    is_again: true,
                    ..message
                }
            }
            _ => return,
        };
        self.waiting.push_back(message);
    }

    pub fn take_next(&mut self) -> Option<Message> {
        self.waiting.pop_front()
    }

    pub fn next(&self) -> Option<&Message> {
        self.waiting.front()
    }

    pub fn has_next(&self) -> bool {
        !self.waiting.is_empty()
    }

    /// `message` waits still, before all others.
    pub fn put_back(&mut self, message: Message) {
        self.waiting.push_front(message);
    }

    pub fn is_kept(&mut self, message: Message) {
        self.settle(message, |out| out.settled(Standing::Kept, None));
    }

    /// Those that are the person's to settle.
    pub fn theirs(&self) -> impl Iterator<Item = Uuid> {
        self.done
            .iter()
            .filter(|done| done.out.state.is_theirs())
            .map(Message::id)
    }

    /// Those that may have arrived, for all that is known.
    pub fn doubted(&self) -> impl Iterator<Item = Uuid> {
        let waiting = self.waiting.iter().filter(|message| message.out.tried);
        waiting.map(Message::id).chain(self.theirs())
    }

    /// Those that are the person's to settle and that a place `has` after
    /// all, which are kept.
    pub fn found(&mut self, has: impl Fn(Uuid) -> bool) -> Vec<Message> {
        self.done
            .iter_mut()
            .filter(|done| done.out.state.is_theirs() && has(done.id()))
            .map(|done| {
                done.out.state = Standing::Kept;
                done.out.tried = true;
                done.out.why = None;
                done.clone()
            })
            .collect()
    }

    pub fn is_refused(&mut self, message: Message, why: String) -> Event {
        let id = message.id();
        let said = Some(why.clone());
        self.settle(message, |out| out.settled(Standing::Refused, said));
        Event::Refused { id, why }
    }

    pub fn is_unsure(&mut self, message: Message) -> Event {
        let id = message.id();
        self.settle(message, Outgoing::unsure);
        Event::Unsure { id }
    }

    fn settle(&mut self, message: Message, how: impl FnOnce(Outgoing) -> Outgoing) {
        self.done.push(Message {
            out: how(message.out),
            ..message
        });
    }

    /// Whether `message` isn't worth sending any more.
    pub fn is_too_late(&self, message: &Message, now: Instant) -> bool {
        message
            .expires(self.stuck_since)
            .is_some_and(|expires| now >= expires)
    }

    /// Leaves `message`, which wasn't sent in time, to the person.
    pub fn give_up(&mut self, message: Message) -> Event {
        let id = message.id();
        match message.out.tried {
            true => self.is_unsure(message),
            false => {
                self.settle(message, Outgoing::not_sent);
                Event::NotSent { id }
            }
        }
    }

    /// Gives up what was said and can't be sent now, as there is no later.
    pub fn close(&mut self) {
        let (said, waiting): (Vec<_>, Vec<_>) = std::mem::take(&mut self.waiting)
            .into_iter()
            .partition(|message| message.is_spoken && self.stuck_since.is_some());
        self.waiting = waiting.into();
        for message in said {
            self.give_up(message);
        }
    }

    /// Gives up all that waits and isn't worth sending any more.
    pub fn expire(&mut self, now: Instant) -> Vec<Event> {
        let (late, waiting): (Vec<_>, Vec<_>) = std::mem::take(&mut self.waiting)
            .into_iter()
            .partition(|message| self.is_too_late(message, now));
        self.waiting = waiting.into();
        late.into_iter()
            .map(|message| self.give_up(message))
            .collect()
    }

    /// When the next of them, or `other`, isn't worth sending any more.
    pub fn due(&self, other: Option<&Message>) -> Option<Instant> {
        self.waiting
            .iter()
            .chain(other)
            .filter_map(|message| message.expires(self.stuck_since))
            .min()
    }

    /// All of them as the page's outbox has them, with `under_way` before
    /// what waits.
    pub fn as_outbox(&self, under_way: impl IntoIterator<Item = Outgoing>) -> Vec<Outgoing> {
        let out = |message: &Message| message.out.clone();
        self.done
            .iter()
            .map(out)
            .chain(under_way)
            .chain(self.waiting.iter().map(out))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_message_goes_back_to_the_page_with_all_it_had() {
        let said = serde_json::json!({
            "id": "3f0c1e2a-0000-4000-8000-000000000001",
            "agent": "scout",
            "text": "Hi",
            "at": "2026-12-25T21:00:00.000Z",
            "state": "held",
            "tried": true,
            "triedAt": "2026-12-25T21:00:01.000Z",
            "after": null,
            "again": "row-1",
        });
        let message: Outgoing = serde_json::from_value(said.clone()).unwrap();
        assert_eq!(message.state, Standing::Held);
        assert_eq!(message.again.as_deref(), Some("row-1"));
        assert_eq!(serde_json::to_value(message).unwrap(), said);
    }
}
