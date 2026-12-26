//! How the messages of a conversation at a computer are stopped.

use std::time::Duration;

use desk_mobile_core::Unanswered;
use desk_mobile_link::Answer;
use serde::Deserialize;
use serde_json::Value;
use tokio::time::Instant;
use uuid::Uuid;

use super::{CHANGED_AGAIN, Computer, Phase, UNHEARD_AGAIN};
use crate::event::Event;
use crate::messages::Message;
use crate::stood::{Stand, Stood};
use crate::talk::{Act, Ask, read_of};

/// How long new words wait for a turn to stop.
pub const STOPS_WITHIN: Duration = Duration::from_secs(3);
/// How soon a stop that came to nothing is asked for again, and how soon once
/// nothing waits for it.
const STOPS_AGAIN: Duration = Duration::from_secs(1);
const STOPS_LATER: Duration = Duration::from_secs(5);

/// A message that is asked to stop.
pub struct Stopping {
    pub id: Uuid,
    /// It, while it isn't known to be kept.
    pub message: Option<Message>,
    /// When it is asked next: none while it is being asked.
    pub at: Option<Instant>,
    /// Until when what is said next waits for it.
    pub holds_until: Option<Instant>,
    /// When the person is told that it may run on.
    pub told_at: Option<Instant>,
    /// Whether it was refused since the person was told so.
    pub is_refused: bool,
    /// Whether another was stopped since it was asked: with that, the turn it
    /// may be in.
    pub is_outdated: bool,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Halted {
    stopped: Option<bool>,
    message: Option<Value>,
}

impl Computer {
    pub fn is_stopping(&self, id: Uuid) -> bool {
        self.stopping.iter().any(|stopping| stopping.id == id)
    }

    /// The person interrupts: what may be answered is asked to stop, each by
    /// its id, also what is held, and what they missed of it isn't said any
    /// more.
    pub fn stops(&mut self, now: Instant) -> Vec<Act> {
        let missed = std::mem::take(&mut self.missed);
        let missed = missed.into_iter().flat_map(|missed| missed.rows);
        for row in missed.chain(std::mem::take(&mut self.unfound).into_keys()) {
            self.given.insert(row);
        }
        let hushed = Phase::Hushed { held_since: None };
        let theirs: Vec<Uuid> = self.base.messages.theirs().collect();
        theirs.into_iter().for_each(|id| self.comes_to(id, hushed));
        let waits = self.sending.take_if(|sending| !sending.has_left());
        let waiting = waits.as_ref().map(|sending| sending.message.id());
        let (mut message, asked) = self.arrives().unzip();
        self.sending = waits;
        let may_run = |phase| match phase {
            Phase::Open | Phase::Held { .. } => true,
            Phase::Hushed { held_since } => held_since.is_some(),
            Phase::Over => false,
        };
        let running: Vec<Uuid> = self
            .sent
            .iter()
            .filter(|(id, sent)| may_run(sent.phase) && Some(*id) != waiting)
            .map(|(id, _)| *id)
            .collect();
        for id in running {
            self.comes_to(id, hushed);
            self.stopping.push(Stopping {
                id,
                message: message.take_if(|message| message.id() == id),
                at: Some(now),
                holds_until: Some(now + STOPS_WITHIN),
                told_at: Some(now + STOPS_WITHIN),
                is_refused: false,
                is_outdated: false,
            });
        }
        let mut acts: Vec<Act> = asked.flatten().into_iter().collect();
        if self.is_too_old {
            acts.extend(self.settles_all());
        }
        acts
    }

    /// Asks for the message `id` alone to be stopped: a computer that can't do
    /// that refuses it, and stops nothing else in its place.
    pub fn asks_for_stop(&self, id: Uuid) -> Act {
        Act::Ask {
            ask: Ask::Stop(id),
            method: "POST",
            target: self.dm(&format!("stop/{id}")),
            body: None,
        }
    }

    /// Asks for each that is due to be stopped, and tells the person which
    /// isn't in time. It is asked for still, whatever is said next: a computer
    /// stops no turn that newer words are in.
    pub fn asks_to_stop(&mut self, now: Instant) -> Vec<Act> {
        let is_connected = self.is_connected;
        let mut due = Vec::new();
        let mut acts = Vec::new();
        for stopping in &mut self.stopping {
            let id = stopping.id;
            due.extend(stopping.at.take_if(|at| now >= *at).map(|_| id));
            if stopping.told_at.take_if(|at| now >= *at).is_some() {
                acts.push(Act::Tell(Event::NotStopped { id }));
            }
            stopping
                .holds_until
                .take_if(|until| is_connected && now >= *until);
        }
        let asked = due.into_iter().map(|id| self.asks_for_stop(id));
        asked.chain(acts).collect()
    }

    pub fn is_stop_awaited(&self) -> bool {
        self.stopping
            .iter()
            .any(|stopping| stopping.holds_until.is_some())
    }

    pub fn was_stopped(
        &mut self,
        id: Uuid,
        answer: Result<Answer, Unanswered>,
        now: Instant,
    ) -> Vec<Act> {
        let is_refused = matches!(&answer, Ok(answer) if matches!(answer.status, 403 | 404));
        let again = |talk: &mut Self| {
            let asked = talk.stopping.iter_mut().find(|asked| asked.id == id);
            asked.into_iter().for_each(|asked| {
                let after = match asked.told_at {
                    Some(_) => STOPS_AGAIN,
                    None if !is_refused => STOPS_LATER,
                    None if std::mem::replace(&mut asked.is_refused, true) => UNHEARD_AGAIN,
                    None => CHANGED_AGAIN,
                };
                asked.at = Some(match std::mem::take(&mut asked.is_outdated) {
                    true => now,
                    false => now + after,
                });
            });
            Vec::new()
        };
        match answer {
            Ok(answer) if answer.status == 200 => {
                let halted: Halted = serde_json::from_slice(&answer.body).unwrap_or_default();
                let stood = halted
                    .message
                    .and_then(|stood| read_of::<Stood>("where a message stands", stood))
                    .filter(|stood| stood.id == id);
                match halted.stopped.zip(stood) {
                    None => again(self),
                    Some((true, stood)) => self.has_stopped(stood, now),
                    Some((false, stood)) if stood.is_over() => self.has_stopped(stood, now),
                    // Newer words are in its turn, which are stopped too.
                    Some((false, _)) if self.is_stopping_newer(id) => again(self),
                    Some((false, stood)) => self.runs_on(id, stood.kept),
                }
            }
            // A copy of the hub that doesn't know the request yet refuses it. A
            // phone that is let in no more is told so by its connection.
            Ok(Answer {
                status: 401 | 403 | 404 | 408 | 429 | 500..,
                ..
            })
            | Err(_) => again(self),
            Ok(_) => self.runs_on(id, false),
        }
    }

    /// Whether what was said after the message `id` is being stopped, or
    /// something was since that was last asked to stop.
    fn is_stopping_newer(&self, id: Uuid) -> bool {
        let mut stopping = self.stopping.iter();
        let sent = self.sent.iter().map(|(sent, _)| *sent);
        let mut since = sent.skip_while(|sent| *sent != id).skip(1);
        stopping.any(|asked| asked.id == id && asked.is_outdated)
            || since.any(|newer| self.is_stopping(newer))
    }

    fn settles(&mut self, id: Uuid) -> Option<Stopping> {
        let at = self
            .stopping
            .iter()
            .position(|stopping| stopping.id == id)?;
        Some(self.stopping.remove(at))
    }

    /// A message that was asked to stop isn't stopped, for good: its turn has
    /// newer words, or the computer wouldn't.
    fn runs_on(&mut self, id: Uuid, is_kept: bool) -> Vec<Act> {
        let Some(Stopping {
            message, told_at, ..
        }) = self.settles(id)
        else {
            return Vec::new();
        };
        let kept = match message {
            Some(message) if is_kept => {
                self.base.messages.is_kept(message);
                Some(Event::Kept { id })
            }
            Some(message) => {
                self.base.messages.is_unsure(message);
                None
            }
            None => None,
        };
        let told = told_at.map(|_| Event::NotStopped { id });
        kept.into_iter().chain(told).map(Act::Tell).collect()
    }

    /// The computer is too old to be asked for any of it: what was asked to
    /// stop may run on.
    pub fn settles_all(&mut self) -> Vec<Act> {
        let ids: Vec<Uuid> = self.stopping.iter().map(|stopping| stopping.id).collect();
        let settled = ids.into_iter().flat_map(|id| {
            let runs_on = self.runs_on(id, false);
            [Act::GiveUp(Ask::Stop(id))].into_iter().chain(runs_on)
        });
        settled.collect()
    }

    /// Adds `rows` to those that aren't said for the message `id`.
    pub fn is_unsaid(&mut self, id: Uuid, rows: impl IntoIterator<Item = String>) {
        if let Some(sent) = self.sent.get_mut(&id) {
            sent.unsaid.extend(rows);
        }
    }

    /// It is certain what became of a message that was asked to stop.
    pub fn has_stopped(&mut self, stood: Stood, now: Instant) -> Vec<Act> {
        let id = stood.id;
        let Some(Stopping { message, .. }) = self.settles(id) else {
            return Vec::new();
        };
        let mut acts = vec![Act::GiveUp(Ask::Stop(id))];
        if let Some(message) = message.filter(|_| stood.kept) {
            self.base.messages.is_kept(message);
            acts.push(Act::Tell(Event::Kept { id }));
        }
        for other in &mut self.stopping {
            match &mut other.at {
                Some(at) => *at = now,
                None => other.is_outdated = true,
            }
        }
        self.stood.put(id, stood.clone());
        acts.push(self.is_hushed_for(stood, now));
        acts
    }

    /// A message the person interrupted doesn't run, for good or until what
    /// holds it lifts.
    pub fn is_hushed_for(&mut self, stood: Stood, now: Instant) -> Act {
        let id = stood.id;
        // What it was answered by then was interrupted with it.
        self.is_unsaid(id, stood.replies);
        let is_held = stood.stand == Stand::Held;
        let held_since = is_held.then_some(now);
        self.comes_to(id, Phase::Hushed { held_since });
        Act::Tell(match is_held {
            true => Event::Paused {
                id,
                by: stood.by,
                why: stood.why.unwrap_or_default(),
            },
            false => Event::Stopped { id },
        })
    }
}
