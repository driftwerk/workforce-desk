//! What the person said that the agent doesn't have yet, in order, and what
//! became of what it was given.

use std::collections::{BTreeSet, HashMap, VecDeque};
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tokio::time::Instant;
use uuid::Uuid;

use crate::event::{Event, Step};

/// How long what was said is still worth sending. The person has moved on
/// after.
pub const WORTH_SENDING: Duration = Duration::from_secs(20);
/// How long ago a message may have been written to go to a workspace unasked,
/// as the page has it (`outbox.ts`), and how far ahead of the clock.
const RECENT: Duration = Duration::from_secs(24 * 60 * 60);
const AHEAD: Duration = Duration::from_secs(5 * 60);
const NOT_SENT: &str = "Not sent";
const NOT_KNOWN: &str = "Nobody can say whether this was sent.";

/// A file a message carries, which its place has already.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Carried {
    /// What this phone gave its place the file as, which a computer goes by.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<Uuid>,
    pub artifact_id: String,
    pub media_type: String,
    pub filename: String,
    #[serde(flatten)]
    pub rest: Map<String, Value>,
}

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
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<Carried>,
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
            files: Vec::new(),
            rest: Map::new(),
        }
    }

    /// Whether it says or carries anything.
    pub fn is_something(&self) -> bool {
        !self.text.trim().is_empty() || !self.files.is_empty()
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

    /// Whether it was written so lately that it may go unasked: the person may
    /// have said it elsewhere since.
    pub fn is_recent(&self, date: SystemTime) -> bool {
        humantime::parse_rfc3339(&self.at).is_ok_and(|at| match date.duration_since(at) {
            Ok(age) => age < RECENT,
            Err(ahead) => ahead.duration() < AHEAD,
        })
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
    /// What the page handed over and may not go yet.
    behind: Vec<Message>,
    /// Those the agent has, and those that are the person's to settle.
    done: Vec<Message>,
    /// All of them, by when they came: the page's in its order.
    known: HashMap<Uuid, usize>,
    /// Since when nothing can be sent.
    pub stuck_since: Option<Instant>,
}

impl Messages {
    pub fn new(held: Vec<Outgoing>, now: Instant) -> Self {
        let known = held.iter().zip(0..).map(|(out, at)| (out.id, at)).collect();
        let (done, behind) = held
            .into_iter()
            .map(|out| Message::new(out, false, now))
            .partition(|message| {
                let state = message.out.state;
                state.is_theirs() || matches!(state, Standing::Kept | Standing::Stopped)
            });
        Self {
            waiting: VecDeque::new(),
            behind,
            done,
            known,
            stuck_since: Some(now),
        }
    }

    /// Takes `message` after those before it. One it has already is taken
    /// again only once it is the person's to send again.
    pub fn say(&mut self, message: Message) {
        let id = message.id();
        let is_new = !self.known.contains_key(&id);
        let was = self.done.iter().position(|done| done.id() == id);
        let message = match (is_new, was) {
            (true, _) => {
                self.known.insert(id, self.known.len());
                message
            }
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
        self.waits(message);
    }

    /// `message` waits to be sent, before those that came after it.
    fn waits(&mut self, message: Message) {
        let came = self.came(message.id());
        let mut waiting = self.waiting.iter();
        let before = waiting.position(|other| self.came(other.id()) > came);
        let at = before.unwrap_or(self.waiting.len());
        self.waiting.insert(at, message);
    }

    fn came(&self, id: Uuid) -> usize {
        self.known.get(&id).copied().unwrap_or(usize::MAX)
    }

    /// Lets go of what the page handed over, in its order: what waits behind
    /// one that is the person's to settle only once that is settled, and none
    /// that isn't to go by itself any more, which the page gives back.
    pub fn free(&mut self, may_go: impl Fn(&Outgoing) -> bool) {
        let theirs = self.theirs().map(|id| self.came(id)).min();
        let (free, behind): (Vec<_>, Vec<_>) = std::mem::take(&mut self.behind)
            .into_iter()
            .partition(|message| {
                theirs.is_none_or(|theirs| self.came(message.id()) < theirs) && may_go(&message.out)
            });
        self.behind = behind;
        free.into_iter().for_each(|message| self.waits(message));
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

    /// All of them as the page's outbox has them, in the order they came, with
    /// those `under_way`.
    pub fn as_outbox(&self, under_way: impl IntoIterator<Item = Outgoing>) -> Vec<Outgoing> {
        let still = self.done.iter().chain(&self.behind).chain(&self.waiting);
        let still = still.map(|message| message.out.clone());
        let mut all: Vec<Outgoing> = still.chain(under_way).collect();
        all.sort_by_key(|out| self.came(out.id));
        all
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_recent_one_goes_unasked_by_a_clock_that_may_be_a_little_off() {
        let now = SystemTime::now();
        let written = |at: SystemTime| Outgoing {
            at: humantime::format_rfc3339_millis(at).to_string(),
            ..crate::place::typed("Hi")
        };
        let minutes = |minutes: u64| Duration::from_secs(minutes * 60);
        for (at, is_recent) in [
            (now - minutes(23 * 60), true),
            (now - minutes(25 * 60), false),
            (now + minutes(4), true),
            (now + minutes(6), false),
        ] {
            assert_eq!(written(at).is_recent(now), is_recent, "{at:?}");
        }
        let undated = Outgoing {
            at: "yesterday".into(),
            ..written(now)
        };
        assert!(!undated.is_recent(now));
    }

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
            "files": [{ "id": "3f0c1e2a-0000-4000-8000-000000000002", "artifact_id": "a", "media_type": "image/jpeg", "filename": "Dog.jpeg", "size": 3 }],
        });
        let message: Outgoing = serde_json::from_value(said.clone()).unwrap();
        assert_eq!(message.state, Standing::Held);
        assert_eq!(message.again.as_deref(), Some("row-1"));
        assert_eq!(serde_json::to_value(message).unwrap(), said);
    }
}
