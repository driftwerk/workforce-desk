//! A conversation at a computer, over the relay. One socket there tells the
//! turns as they are written and where each message stands; what the person
//! says and stops is asked for by the message's id.

use std::time::{Duration, SystemTime};

use desk_mobile_core::{Unanswered, Why};
use desk_mobile_link::Answer;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::time::Instant;
use url::form_urlencoded::byte_serialize;
use uuid::Uuid;

use crate::base::Base;
use crate::event::{Asked, By, End, Event, Step};
use crate::keep::{Needs, PING};
use crate::messages::{Clock, Message, Outgoing, Standing};
use crate::recent::Recent;
use crate::rows::{Came, Row};
use crate::stood::{Stand, Stood, Told};
use crate::talk::{Act, Ask, Input, Reply, Talk, own_words, read_of, unread};
use crate::written::Written;

const SIGNALS: &str = "/ws/desk";
const LISTENS: &str = "desk.phone_listen";
/// How a computer closes a socket this phone may not hear any more.
const NOT_ALLOWED: u16 = 1008;
/// The most messages it says the stand of on being asked.
const NAMED: usize = 50;
/// How soon a message is sent again under its own id: one the computer holds
/// until its agent is free, one that may not have arrived, and one of too
/// many.
const HELD_FOR: Duration = Duration::from_secs(3);
const FAILED_FOR: Duration = Duration::from_secs(5);
const BUSY_FOR: Duration = Duration::from_secs(15);
/// How long new words wait for a turn to stop.
const STOPS_WITHIN: Duration = Duration::from_secs(3);
/// How soon a stop that came to nothing is asked for again, and how soon once
/// nothing waits for it.
const STOPS_AGAIN: Duration = Duration::from_secs(1);
const STOPS_LATER: Duration = Duration::from_secs(5);
/// How long after a hold what lifts it may have been told before it.
const LATE_BY: Duration = Duration::from_secs(3);
/// How long a kept message may go without a word of where it stands.
const TOLD_WITHIN: Duration = Duration::from_secs(10);
/// How soon an agent this phone may not hear is asked for again, once
/// something changed there and by itself.
const CHANGED_AGAIN: Duration = Duration::from_secs(15);
const UNHEARD_AGAIN: Duration = Duration::from_secs(60);
/// How long an answer that was missed is looked for.
const FOUND_WITHIN: Duration = Duration::from_secs(20);
const NOT_TAKEN: &str = "It couldn’t be taken.";
const NOT_FINISHED: &str = "The agent couldn’t finish its answer.";

/// What the computer is connected to for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Door {
    /// To know whether its Desk tells a phone of the turns.
    Asks,
    /// To know when what this phone may hear changes, as it may not hear this
    /// agent.
    Waits,
    Listens,
}

/// The message on its way, which may go again under its id.
struct Sending {
    message: Message,
    is_asked: bool,
    again: Option<Instant>,
}

impl Sending {
    /// Whether it may have arrived.
    fn has_left(&self) -> bool {
        self.is_asked || self.message.out.tried
    }

    /// It as it is left when nothing more is heard of it.
    fn left(&self) -> Message {
        let message = self.message.clone();
        let tried = self.has_left();
        Message {
            out: Outgoing {
                tried,
                ..message.out
            },
            ..message
        }
    }
}

/// How this conversation has a message it sent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    /// Its answer is awaited, and what is said next waits for it.
    Open,
    /// It is answered once something lifts.
    Held { since: Instant },
    /// Its answer was given. What more its agent says of it is said.
    Over,
    /// The person interrupted it: nothing of its turn is said. One that is
    /// held since may have another.
    Hushed { held_since: Option<Instant> },
}

struct Sent {
    clock: Clock,
    phase: Phase,
    kept_at: Option<Instant>,
    /// What was told too soon after a hold to be known to lift it.
    late: Option<Stood>,
    is_said_busy: bool,
    is_said_failed: bool,
    /// By when the computer is to say where it stands.
    told_by: Option<Instant>,
}

impl Sent {
    fn held_since(&self) -> Option<Instant> {
        match self.phase {
            Phase::Held { since } => Some(since),
            Phase::Hushed { held_since } => held_since,
            Phase::Open | Phase::Over => None,
        }
    }

    /// When what was told too soon after a hold counts.
    fn resumes(&self) -> Option<Instant> {
        self.late
            .as_ref()
            .and(self.held_since())
            .map(|since| since + LATE_BY)
    }
}

/// A message that is asked to stop.
struct Stopping {
    id: Uuid,
    /// It, while it isn't known to be kept.
    message: Option<Message>,
    /// When it is asked next: none while it is being asked.
    at: Option<Instant>,
    /// Until when what is said next waits for it.
    holds_until: Option<Instant>,
    /// When the person is told that it may run on.
    told_at: Option<Instant>,
}

/// A turn as it is heard, whomever it answers: a message that joins it is
/// answered by what comes after.
struct Turn {
    written: Written,
    names: Vec<Uuid>,
    /// Whether it is said.
    is_said: bool,
}

/// Rows that answer the message `id` and weren't heard.
struct Missed {
    id: Uuid,
    rows: Vec<String>,
    since: Instant,
    /// Whether the computer said that they answer it.
    is_sure: bool,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Kept {
    kept: bool,
    stopped: bool,
    paused: Option<String>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Halted {
    stopped: Option<bool>,
    message: Option<Value>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Refusal {
    said: Option<String>,
    error: Option<String>,
}

pub struct Computer {
    base: Base,
    door: Door,
    is_connected: bool,
    /// Whether all there was before this conversation is known.
    has_begun: bool,
    is_too_old: bool,
    is_unheard: bool,
    /// When this phone was last not let hear the agent, and whether something
    /// may have changed there since.
    refused_at: Instant,
    has_changed: bool,
    sending: Option<Sending>,
    sent: Recent<Uuid, Sent>,
    /// Where the messages stand, as last told.
    stood: Recent<Uuid, Stood>,
    stopping: Vec<Stopping>,
    turns: Recent<String, Turn>,
    missed: Vec<Missed>,
    /// The rows that were said, or aren't to be.
    given: Recent<String>,
    /// Those heard and not said, as they answer none of ours for all that is
    /// known.
    passed: Recent<String>,
    /// Those that answer a message and couldn't be read: said once they can
    /// be, unless the person interrupts.
    unfound: Recent<String>,
    needs: Recent<String>,
    /// What went wrong, until it is told for which message.
    failure: Option<String>,
}

impl Computer {
    pub fn new(agent: String, held: Vec<Outgoing>, now: Instant) -> Self {
        Self {
            base: Base::new(agent, held, now),
            door: Door::Asks,
            is_connected: false,
            has_begun: false,
            is_too_old: false,
            is_unheard: false,
            refused_at: now,
            has_changed: false,
            sending: None,
            sent: Recent::default(),
            stood: Recent::default(),
            stopping: Vec::new(),
            turns: Recent::default(),
            missed: Vec::new(),
            given: Recent::default(),
            passed: Recent::default(),
            unfound: Recent::default(),
            needs: Recent::default(),
            failure: None,
        }
    }

    fn dm(&self, act: &str) -> String {
        let agent: String = byte_serialize(self.base.agent.as_bytes()).collect();
        format!("/api/desk/dm/{}/{act}", agent.replace('+', "%20"))
    }

    fn target(&self) -> String {
        if self.door != Door::Listens {
            return SIGNALS.to_owned();
        }
        let named: Vec<String> = self
            .open()
            .chain(self.base.messages.doubted())
            .take(NAMED)
            .map(|id| id.to_string())
            .collect();
        let listens = self.dm("listen");
        match named.is_empty() {
            true => listens,
            false => format!("{listens}?messages={}", named.join(",")),
        }
    }

    /// The messages whose answers are awaited.
    fn open(&self) -> impl Iterator<Item = Uuid> {
        let open = self.sent.iter();
        open.filter(|(_, sent)| sent.phase == Phase::Open)
            .map(|(id, _)| *id)
    }

    fn phase(&self, id: Uuid) -> Option<Phase> {
        self.sent.get(&id).map(|sent| sent.phase)
    }

    fn comes_to(&mut self, id: Uuid, phase: Phase) {
        if let Some(sent) = self.sent.get_mut(&id) {
            sent.phase = phase;
            sent.told_by = None;
            sent.late = None;
        }
    }

    fn is_sending(&self, id: Uuid) -> bool {
        self.sending
            .as_ref()
            .is_some_and(|sending| sending.message.id() == id)
    }

    fn is_stopping(&self, id: Uuid) -> bool {
        self.stopping.iter().any(|stopping| stopping.id == id)
    }

    /// Of the messages something `names`, the one to say it for: one that
    /// awaits its answer before one that had it, and the latest of them.
    fn wanted(&self, names: &[Uuid]) -> Option<Uuid> {
        let latest = |is_it: fn(Phase) -> bool| {
            let mut names = names.iter().rev().copied();
            names.find(|id| self.phase(*id).is_some_and(is_it))
        };
        latest(|phase| phase == Phase::Open)
            .or_else(|| latest(|phase| matches!(phase, Phase::Held { .. } | Phase::Over)))
    }

    /// Whether something that `names` messages is of an interrupted turn, and
    /// of none that is still wanted.
    fn is_hushed(&self, names: &[Uuid]) -> bool {
        self.wanted(names).is_none()
            && names
                .iter()
                .any(|id| matches!(self.phase(*id), Some(Phase::Hushed { .. })))
    }

    fn loses(&mut self) -> Option<Act> {
        std::mem::take(&mut self.is_connected).then_some(Act::Tell(Event::Lost))
    }

    fn leaves(&mut self, now: Instant) -> Vec<Act> {
        self.has_changed = true;
        let left = self.base.leaves(now);
        left.into_iter().chain(self.loses()).collect()
    }

    /// The connection is gone, or wasn't made. One to an agent that may not be
    /// heard is made again only after a while.
    fn is_shut(&mut self, is_refused: bool, code: Option<u16>, now: Instant) -> Vec<Act> {
        let lost = self.loses();
        let is_unheard = self.door == Door::Listens && (is_refused || code == Some(NOT_ALLOWED));
        // What changed meanwhile wasn't heard.
        self.has_changed = !is_unheard;
        if is_unheard {
            self.door = Door::Waits;
            self.refused_at = now;
        }
        let refused = self.base.is_shut(is_refused && !is_unheard, now);
        lost.into_iter().chain(refused).collect()
    }

    fn hears(&mut self, text: &str, now: Instant) -> Vec<Act> {
        self.base.keep.heard(now);
        let told = match serde_json::from_str::<Told>(text) {
            Ok(told) => told,
            Err(e) => {
                unread("a frame", &e);
                return Vec::new();
            }
        };
        match (self.door, told.frame.kind.as_str()) {
            (Door::Asks | Door::Waits, "hello") => self.is_let_in(&told, now),
            (Door::Waits, "floor_changed") => {
                self.has_changed = true;
                Vec::new()
            }
            (Door::Asks | Door::Waits, _) => Vec::new(),
            (Door::Listens, "message_state") => serde_json::from_str(text)
                .inspect_err(|e| unread("where a message stands", e))
                .map(|stood| self.stands(stood, now))
                .unwrap_or_default(),
            (Door::Listens, _) => self.is_told(told, now),
        }
    }

    /// The computer lets this phone in, and says what it can.
    fn is_let_in(&mut self, told: &Told, now: Instant) -> Vec<Act> {
        self.base.keep.is_in();
        let features = told.frame.features.as_ref();
        let is_too_old = features.is_none_or(|features| !features.contains(LISTENS));
        let was_too_old = std::mem::replace(&mut self.is_too_old, is_too_old);
        let says = |event, is_said| match is_said {
            true => Vec::new(),
            false => vec![Act::Tell(event)],
        };
        match self.door {
            _ if is_too_old => {
                self.door = Door::Asks;
                says(Event::UpdateDesk, was_too_old)
            }
            Door::Waits => {
                let was_unheard = std::mem::replace(&mut self.is_unheard, true);
                says(Event::MayNotHear, was_unheard)
            }
            Door::Asks | Door::Listens => self.listens(now),
        }
    }

    fn listens(&mut self, now: Instant) -> Vec<Act> {
        self.door = Door::Listens;
        self.base.leaves(now).into()
    }

    /// When an agent this phone may not hear is asked for again.
    fn listens_again(&self) -> Option<Instant> {
        let after = match self.has_changed {
            true => CHANGED_AGAIN,
            false => UNHEARD_AGAIN,
        };
        (self.door == Door::Waits).then(|| self.refused_at + after)
    }

    fn is_told(&mut self, mut told: Told, now: Instant) -> Vec<Act> {
        match told.frame.kind.as_str() {
            "connected" => {
                let messages = told.stood();
                self.is_connected = true;
                self.is_unheard = false;
                for stopping in &mut self.stopping {
                    let held = stopping.holds_until.as_mut();
                    held.into_iter()
                        .for_each(|until| *until = now + STOPS_WITHIN);
                }
                let mut acts = vec![Act::Tell(Event::Connected)];
                acts.extend(self.stands_anew(messages, now));
                acts
            }
            "resync" => {
                let messages = told.stood();
                self.stands_anew(messages, now)
            }
            "permission_prompt" | "connect_prompt" => self.asks(&told).into_iter().collect(),
            "error" => {
                let names = told.names();
                if names.is_empty() || self.wanted(&names).is_some() {
                    self.failure = told.frame.content;
                }
                Vec::new()
            }
            "message" if !self.is_of_a_turn(&told) => self.tells(&told, now),
            "typing" | "stream_start" | "stream_delta" | "stream_end" | "stream_discard"
            | "tool_start" | "message" | "turn_snapshot" | "turn_alive" | "turn_end" => {
                self.goes_on(&told, now)
            }
            _ => Vec::new(),
        }
    }

    fn asks(&mut self, told: &Told) -> Option<Act> {
        let (what, words) = match &told.connect_prompt {
            Some(asked) => (Asked::SignIn, asked.reason.clone()),
            None => (Asked::Approval, told.tool_name.clone().unwrap_or_default()),
        };
        let which = told.frame.request_id.as_ref().unwrap_or(&words);
        self.needs
            .insert(format!("{what:?} {which}"))
            .then_some(Act::Tell(Event::Asks { what, words }))
    }

    /// The computer says anew where the messages stand, as something may have
    /// been missed; none while it can't tell. What was there before this
    /// conversation began isn't said.
    fn stands_anew(&mut self, messages: Option<Vec<Stood>>, now: Instant) -> Vec<Act> {
        self.turns
            .values_mut()
            .for_each(|turn| turn.written.is_behind = true);
        let Some(messages) = messages else {
            for (_, sent) in self.sent.iter_mut() {
                sent.told_by = (sent.phase == Phase::Open).then_some(now + TOLD_WITHIN);
            }
            return Vec::new();
        };
        if !std::mem::replace(&mut self.has_begun, true) {
            let before = messages
                .iter()
                .filter(|stood| !self.sent.contains(&stood.id));
            for row in before.flat_map(|stood| &stood.replies) {
                self.given.insert(row.clone());
            }
        }
        let untold: Vec<Uuid> = self
            .open()
            .filter(|id| !self.is_sending(*id) && !messages.iter().any(|stood| stood.id == *id))
            .collect();
        let mut acts: Vec<Act> = messages
            .into_iter()
            .flat_map(|stood| self.stands(stood, now))
            .collect();
        for id in untold {
            if !self.is_just_kept(id, now) {
                acts.push(self.ends(id, End::Partial));
            }
        }
        let sent = &self.sent;
        let is_awaited = |id: &Uuid| sent.get(id).is_some_and(|sent| sent.phase != Phase::Over);
        let unfound = &self.unfound;
        let is_unfound = |id: &String| unfound.contains(id);
        self.turns.retain(|turn| {
            turn.names.iter().any(is_awaited) || turn.written.id.as_ref().is_some_and(is_unfound)
        });
        acts
    }

    /// Whether the message `id` was kept so lately that the computer may have
    /// looked before: it is asked again then.
    fn is_just_kept(&mut self, id: Uuid, now: Instant) -> bool {
        let Some(sent) = self.sent.get_mut(&id) else {
            return false;
        };
        let by = sent.kept_at.map(|at| at + TOLD_WITHIN);
        let by = by.filter(|by| now < *by);
        if by.is_some() && sent.phase == Phase::Open {
            sent.told_by = by;
        }
        by.is_some()
    }

    /// The computer says where a message stands, which may be up to seconds
    /// after what is heard of its turn.
    fn stands(&mut self, stood: Stood, now: Instant) -> Vec<Act> {
        let id = stood.id;
        if self.is_stopping(id) {
            // One that is held may yet be taken back, which the stop's own
            // answer says.
            return match stood.is_over() {
                true => self.has_stopped(stood, now),
                false => Vec::new(),
            };
        }
        let mut acts = Vec::new();
        if self.is_sending(id) {
            if !stood.kept {
                return match stood.stand {
                    Stand::Stopped => self.is_taken_back(),
                    Stand::Waiting => self.is_busy(id).into_iter().collect(),
                    _ => Vec::new(),
                };
            }
            acts.extend(self.is_kept(None, now));
        } else if stood.kept {
            let found = self.base.messages.found(|found| found == id);
            let kept = found.iter().map(|_| Act::Tell(Event::Kept { id }));
            acts.extend(kept);
        }
        if stood.stand == Stand::Unknown && self.is_just_kept(id, now) {
            return acts;
        }
        let Some(sent) = self.sent.get_mut(&id) else {
            self.stood.put(id, stood);
            return acts;
        };
        if let Some(since) = sent.held_since()
            && stood.stand != Stand::Held
        {
            let is_resumed = matches!(stood.stand, Stand::Waiting | Stand::Answering);
            if is_resumed && now < since + LATE_BY {
                sent.late = Some(stood);
                return acts;
            }
            sent.phase = Phase::Open;
            acts.extend(is_resumed.then_some(Act::Tell(Event::Resumed { id })));
        }
        sent.late = None;
        sent.told_by = None;
        let phase = sent.phase;
        let is_news = self.stood.get(&id).map(|stood| stood.stand) != Some(stood.stand);
        self.stood.put(id, stood.clone());
        if let Phase::Hushed { .. } = phase {
            let stops = matches!(stood.stand, Stand::Held | Stand::Stopped);
            if stops && is_news {
                acts.push(self.is_hushed_for(stood, now));
            }
            return acts;
        }
        let is_answered = !stood.replies.is_empty();
        let rows: Vec<String> = stood
            .replies
            .into_iter()
            .filter(|row| !self.given.contains(row))
            .collect();
        if !rows.is_empty() {
            acts.extend(self.misses(id, rows, true, now));
            return acts;
        }
        // How a turn failed may be told only here, after its end.
        if phase != Phase::Open && stood.stand != Stand::Failed {
            return acts;
        }
        match stood.stand {
            Stand::Held => {
                let why = stood.why.unwrap_or_default();
                acts.push(self.is_held(id, stood.by, why, now));
            }
            Stand::Failed => {
                let why = stood
                    .why
                    .or_else(|| self.failure.take())
                    .unwrap_or_else(|| NOT_FINISHED.to_owned());
                acts.extend(self.fails(id, why));
            }
            Stand::Stopped => {
                self.comes_to(id, Phase::Over);
                acts.push(Act::Tell(Event::Stopped { id }));
            }
            Stand::Unknown => acts.push(self.ends(id, End::Partial)),
            Stand::Unanswered => acts.push(self.ends(id, End::Later)),
            _ if is_answered => acts.push(self.ends(id, End::Whole)),
            Stand::Answered | Stand::Other => acts.push(self.ends(id, End::Later)),
            Stand::Waiting => acts.extend(self.is_busy(id)),
            Stand::Answering => {}
        }
        acts
    }

    fn is_busy(&mut self, id: Uuid) -> Option<Act> {
        let sent = self.sent.get_mut(&id)?;
        let is_first = !std::mem::replace(&mut sent.is_said_busy, true);
        is_first.then_some(Act::Tell(Event::Busy { id }))
    }

    fn is_held(&mut self, id: Uuid, by: Option<By>, why: String, now: Instant) -> Act {
        self.comes_to(id, Phase::Held { since: now });
        Act::Tell(Event::Paused { id, by, why })
    }

    fn ends(&mut self, id: Uuid, how: End) -> Act {
        self.comes_to(id, Phase::Over);
        self.failure = None;
        Act::Tell(Event::Ended { id, how })
    }

    fn fails(&mut self, id: Uuid, why: String) -> Option<Act> {
        self.comes_to(id, Phase::Over);
        self.failure = None;
        let sent = self.sent.get_mut(&id)?;
        let is_first = !std::mem::replace(&mut sent.is_said_failed, true);
        is_first.then_some(Act::Tell(Event::Failed { id, why }))
    }

    /// Reads `rows`, which answer the message `id` and weren't heard.
    fn misses(&mut self, id: Uuid, rows: Vec<String>, is_sure: bool, now: Instant) -> Option<Act> {
        match self.missed.iter_mut().find(|missed| missed.id == id) {
            Some(missed) => {
                missed.is_sure |= is_sure;
                let new = rows.into_iter().filter(|row| !missed.rows.contains(row));
                let new: Vec<String> = new.collect();
                if new.is_empty() {
                    return None;
                }
                missed.rows.extend(new);
                missed.since = now;
            }
            None => self.missed.push(Missed {
                id,
                rows,
                since: now,
                is_sure,
            }),
        }
        self.base.read(now)
    }

    /// Says what was missed and is there, and goes on without what isn't once
    /// it would be.
    fn catches_up(&mut self, can_read: bool, now: Instant) -> Vec<Act> {
        let read_at = self.base.rows.read_at();
        let (ready, left): (Vec<_>, Vec<_>) = std::mem::take(&mut self.missed)
            .into_iter()
            .partition(|missed| {
                !can_read || now >= missed.since + FOUND_WITHIN || read_at >= Some(missed.since)
            });
        self.missed = left;
        ready
            .into_iter()
            .flat_map(|missed| self.finds(missed, now))
            .collect()
    }

    fn finds(&mut self, missed: Missed, now: Instant) -> Vec<Act> {
        let Missed {
            id, rows, is_sure, ..
        } = missed;
        let mut acts = Vec::new();
        let mut how = End::Later;
        let mut failure = None;
        for name in rows {
            if self.given.contains(&name) {
                how = End::Whole;
                continue;
            }
            let row = self.base.rows.row(&name).cloned();
            match &row {
                Some(_) => self.given.insert(name.clone()),
                None => self.unfound.insert(name.clone()),
            };
            match row {
                Some(row) if row.has_failed() => failure = Some(row.text().to_owned()),
                Some(row) if row.is_said() => {
                    how = End::Whole;
                    acts.extend(self.says(id, &row, now));
                }
                Some(_) => {}
                None => {
                    let (said, has_words) = self.breaks_off(&name, now);
                    acts.extend(said);
                    if is_sure || has_words {
                        how = End::Partial;
                    }
                }
            }
        }
        if self.phase(id) == Some(Phase::Open) {
            acts.extend(match failure {
                Some(why) => self.fails(id, why),
                None => Some(self.ends(id, how)),
            });
        }
        acts
    }

    /// Says `row`, which answers the message `id`, from where it was heard to.
    fn says(&mut self, id: Uuid, row: &Row, now: Instant) -> Vec<Act> {
        let Some(sent) = self.sent.get_mut(&id) else {
            return Vec::new();
        };
        let mut turns = self.turns.values_mut();
        let Some(turn) = turns.find(|turn| turn.written.id.as_ref() == Some(&row.id)) else {
            return own_words(Some(&mut sent.clock), row.text(), now);
        };
        turn.written.is_behind = false;
        if !turn.is_said {
            turn.written.reply.speech.kept_as(row.text());
            return own_words(Some(&mut sent.clock), row.text(), now);
        }
        turn.written.reply.clock = sent.clock.clone();
        let acts = turn
            .written
            .reply
            .goes_on(now, |speech| speech.kept_as(row.text()));
        sent.clock = turn.written.reply.clock.clone();
        acts
    }

    /// Says what was heard of the row `name` to its end, as no more comes, and
    /// whether that was anything.
    fn breaks_off(&mut self, name: &str, now: Instant) -> (Vec<Act>, bool) {
        let mut turns = self.turns.values_mut();
        let turn = turns.find(|turn| turn.is_said && turn.written.id.as_deref() == Some(name));
        turn.map_or((Vec::new(), false), |turn| {
            let reply = &mut turn.written.reply;
            let said = reply.goes_on(now, |speech| speech.pauses());
            (said, reply.speech.has_words())
        })
    }

    /// Which turn it is of, by what that is known by here.
    fn reference(&self, told: &Told) -> String {
        let of_row = || {
            let id = told.frame.id.as_ref()?;
            let mut turns = self.turns.iter();
            let turn = turns.find(|(_, turn)| turn.written.id.as_ref() == Some(id));
            turn.map(|(reference, _)| reference.clone())
        };
        let reference = told.frame.turn_ref.clone();
        reference.or_else(of_row).unwrap_or_default()
    }

    /// Whether a message is part of a turn's answer as it is written, rather
    /// than one whole and kept by itself.
    fn is_of_a_turn(&self, told: &Told) -> bool {
        told.frame.turn_ref.is_some() || told.frame.id.is_none() || !self.reference(told).is_empty()
    }

    /// Something whole is said to the person: an answer, which ends what it
    /// answers, or something beside it, which ends nothing.
    fn tells(&mut self, told: &Told, now: Instant) -> Vec<Act> {
        let Some(row) = told.frame.id.clone().filter(|_| told.is_speech()) else {
            return Vec::new();
        };
        let names = told.names();
        if self.is_hushed(&names) {
            // Said again, should the hold that comes of the stop lift, unless
            // it was said before that.
            if names.iter().any(|id| self.is_stopping(*id)) {
                self.given.insert(row);
            }
            return Vec::new();
        }
        if self.given.contains(&row) {
            return Vec::new();
        }
        let text = told.frame.content.as_deref().unwrap_or_default();
        let is_answer = told.answer && told.says_whom();
        let is_ours = |id: &Uuid| self.sent.contains(id) || self.stood.contains(id);
        if !is_answer
            && !self.passed.contains(&row)
            && (!told.says_whom() || names.iter().any(is_ours))
        {
            self.given.insert(row);
            return own_words(None, text, now);
        }
        let wanted = self.wanted(&names).filter(|_| is_answer);
        let Some(sent) = wanted.and_then(|id| self.sent.get_mut(&id)) else {
            self.passed.insert(row);
            return Vec::new();
        };
        self.given.insert(row);
        let mut acts = own_words(Some(&mut sent.clock), text, now);
        acts.extend(self.are_over(&names, End::Whole, now));
        acts
    }

    /// The turn that answers `names` is over for them.
    fn are_over(&mut self, names: &[Uuid], how: End, now: Instant) -> Vec<Act> {
        let mut acts = Vec::new();
        for id in self.still_open(names) {
            acts.extend(self.is_there(id, now));
            acts.push(self.ends(id, how));
        }
        acts
    }

    fn still_open(&self, names: &[Uuid]) -> Vec<Uuid> {
        self.open().filter(|id| names.contains(id)).collect()
    }

    /// The message `id` had a turn, and so was kept.
    fn is_there(&mut self, id: Uuid, now: Instant) -> Vec<Act> {
        match self.is_sending(id) {
            true => self.is_kept(None, now),
            false => Vec::new(),
        }
    }

    /// A turn is written on.
    fn goes_on(&mut self, told: &Told, now: Instant) -> Vec<Act> {
        let reference = self.reference(told);
        let mut turn = self.turns.take(&reference).unwrap_or_else(|| Turn {
            written: Written::new(Reply::new(Clock::new(Uuid::nil(), now))),
            names: Vec::new(),
            is_said: false,
        });
        if told.says_whom() || turn.names.is_empty() {
            turn.names = told.names();
        }
        for id in &turn.names {
            if let Some(sent) = self.sent.get_mut(id) {
                sent.told_by = None;
            }
        }
        // One that was read whole by now isn't said over.
        let row = told.frame.id.as_ref().filter(|_| !turn.is_said);
        let is_given = row.is_some_and(|row| self.given.contains(row));
        let wanted = self.wanted(&turn.names).filter(|_| !is_given);
        let sent = wanted.and_then(|id| self.sent.get_mut(&id));
        if !std::mem::replace(&mut turn.is_said, sent.is_some()) {
            turn.written.reply.speech.passes_over();
        }
        if let Some(sent) = &sent {
            turn.written.reply.clock = sent.clock.clone();
        }
        let is_note =
            matches!(told.frame.kind.as_str(), "stream_delta" | "message") && !told.is_speech();
        let said = match is_note {
            true => Vec::new(),
            false => turn.written.hears(&told.frame, now),
        };
        // What isn't to be said counts as said, for one that joins the turn.
        let mut acts = match sent {
            Some(sent) => {
                sent.clock = turn.written.reply.clock.clone();
                said
            }
            None => Vec::new(),
        };
        match told.frame.kind == "turn_end" {
            true => acts.extend(self.turn_ends(reference, turn, told, now)),
            false => {
                self.turns.put(reference, turn);
            }
        }
        acts
    }

    fn turn_ends(&mut self, reference: String, turn: Turn, told: &Told, now: Instant) -> Vec<Act> {
        let row = told.frame.id.clone().or_else(|| turn.written.id.clone());
        let names = turn.names.clone();
        let open = self.still_open(&names);
        let is_command = told.frame.command == Some(true);
        let has_words = turn.written.reply.speech.has_words();
        let is_missed = turn.written.is_behind || (!has_words && !is_command);
        if !open.is_empty()
            && let Some(why) = self.failure.take()
        {
            let kept = open.into_iter().filter(|id| !self.is_sending(*id));
            let kept: Vec<Uuid> = kept.collect();
            let failed = kept
                .into_iter()
                .filter_map(|id| self.fails(id, why.clone()));
            return failed.collect();
        }
        // What failed was a turn that answers none of ours.
        self.failure = None;
        if let Some(row) = row.clone().filter(|_| !open.is_empty() && is_missed) {
            self.turns.put(reference, turn);
            let mut acts = Vec::new();
            for id in open {
                acts.extend(self.is_there(id, now));
                acts.extend(self.misses(id, vec![row.clone()], false, now));
            }
            return acts;
        }
        if let Some(row) = row {
            match turn.is_said {
                true if turn.written.is_behind || !has_words => false,
                true => self.given.insert(row),
                false => self.passed.insert(row),
            };
        }
        let how = match (is_command, has_words) {
            (true, _) => End::Command,
            (false, true) => End::Whole,
            (false, false) => End::Later,
        };
        self.are_over(&names, how, now)
    }

    /// Sends what is next, once nothing is in its way.
    fn sends(&mut self, now: Instant) -> Vec<Act> {
        let mut acts = Vec::new();
        if !self.is_connected || self.is_stop_awaited() {
            return acts;
        }
        while self.sending.is_none()
            && self.open().next().is_none()
            && let Some(message) = self.base.messages.take_next()
        {
            let id = message.id();
            self.sent.forget(&id);
            self.sent.put(
                id,
                Sent {
                    clock: message.clock.clone(),
                    phase: Phase::Open,
                    kept_at: None,
                    late: None,
                    is_said_busy: false,
                    is_said_failed: false,
                    told_by: None,
                },
            );
            self.failure = None;
            self.sending = Some(Sending {
                message,
                is_asked: false,
                again: None,
            });
            let stood = self.stood.get(&id).cloned();
            if let Some(stood) = stood.filter(|stood| stood.kept) {
                acts.extend(self.stands(stood, now));
            }
        }
        acts.extend(self.asks_to_take(now));
        acts
    }

    fn asks_to_take(&mut self, now: Instant) -> Vec<Act> {
        let target = self.dm("say");
        let Some(sending) = self
            .sending
            .as_mut()
            .filter(|sending| !sending.is_asked && sending.again.is_none_or(|again| now >= again))
        else {
            return Vec::new();
        };
        sending.is_asked = true;
        sending.again = None;
        sending.message.fails_since.get_or_insert(now);
        let message = &sending.message;
        let mut body = json!({ "id": message.id(), "text": message.out.text });
        if message.is_spoken {
            body["spoken"] = true.into();
        }
        let takes = Act::Ask {
            ask: Ask::Say(message.id()),
            method: "POST",
            target,
            body: Some(body.to_string()),
        };
        vec![takes]
    }

    /// What the computer made of the message `id`, unless that was given up.
    fn was_sent(&mut self, id: Uuid, answer: Result<Answer, Unanswered>, now: Instant) -> Vec<Act> {
        let Some(sending) = self
            .sending
            .as_mut()
            .filter(|sending| sending.message.id() == id)
        else {
            return Vec::new();
        };
        sending.is_asked = false;
        let message = &mut sending.message;
        let answer = match answer {
            Ok(answer) => answer,
            Err(unanswered) => {
                message.out.tried |= unanswered.why == Why::Unknown;
                sending.again = Some(now + FAILED_FOR);
                return match unanswered.why {
                    Why::Unsendable => self.is_refused(unanswered.said),
                    Why::NeverLeft | Why::Unknown | Why::Refused => Vec::new(),
                };
            }
        };
        match answer.status {
            200..=299 => {
                let said: Kept = serde_json::from_slice(&answer.body).unwrap_or_default();
                message.out.tried = true;
                message.fails_since = None;
                sending.again = Some(now + HELD_FOR);
                let sent = self.sent.get_mut(&id);
                let timed = sent.and_then(|sent| sent.clock.comes_to(Step::Sent, now));
                let mut acts: Vec<Act> = timed.map(Act::Tell).into_iter().collect();
                if said.kept {
                    acts.extend(self.is_kept(said.paused, now));
                } else if said.stopped {
                    acts.extend(self.is_taken_back());
                } else {
                    message.out.state = Standing::Held;
                    acts.extend(self.is_busy(id));
                }
                acts
            }
            429 => {
                message.fails_since = None;
                sending.again = Some(now + BUSY_FOR);
                self.is_busy(id).into_iter().collect()
            }
            401 | 408 | 500.. => {
                message.out.tried = true;
                sending.again = Some(now + FAILED_FOR);
                Vec::new()
            }
            _ => {
                let refusal: Refusal = serde_json::from_slice(&answer.body).unwrap_or_default();
                let why = [refusal.said, refusal.error]
                    .into_iter()
                    .flatten()
                    .find(|why| !why.trim().is_empty());
                self.is_refused(why.unwrap_or_else(|| NOT_TAKEN.to_owned()))
            }
        }
    }

    /// The message on its way is no more on it: it, and what gives up asking.
    fn arrives(&mut self) -> Option<(Message, Option<Act>)> {
        let Sending {
            message, is_asked, ..
        } = self.sending.take()?;
        let asked = is_asked.then_some(Act::GiveUp(Ask::Say(message.id())));
        Some((message, asked))
    }

    fn is_refused(&mut self, why: String) -> Vec<Act> {
        let Some((message, asked)) = self.arrives() else {
            return Vec::new();
        };
        self.sent.forget(&message.id());
        let refused = Act::Tell(self.base.messages.is_refused(message, why));
        asked.into_iter().chain([refused]).collect()
    }

    /// The person stopped the message on its way before, and it is never said.
    fn is_taken_back(&mut self) -> Vec<Act> {
        let Some((message, asked)) = self.arrives() else {
            return Vec::new();
        };
        let id = message.id();
        self.sent.forget(&id);
        let stopped = Act::Tell(Event::Stopped { id });
        asked.into_iter().chain([stopped]).collect()
    }

    /// The agent has the message on its way, and may not answer it yet as it
    /// is `paused`.
    fn is_kept(&mut self, paused: Option<String>, now: Instant) -> Vec<Act> {
        let Some((message, asked)) = self.arrives() else {
            return Vec::new();
        };
        let id = message.id();
        self.base.messages.is_kept(message);
        let mut acts: Vec<Act> = asked.into_iter().collect();
        acts.push(Act::Tell(Event::Kept { id }));
        if let Some(sent) = self.sent.get_mut(&id) {
            sent.kept_at = Some(now);
            sent.told_by = Some(now + TOLD_WITHIN);
            acts.extend(sent.clock.comes_to(Step::Kept, now).map(Act::Tell));
        }
        acts.extend(paused.map(|why| self.is_held(id, None, why, now)));
        acts
    }

    /// The person interrupts: what may be answered is asked to stop, each by
    /// its id, also what is held, and what they missed of it isn't said any
    /// more.
    fn stops(&mut self, now: Instant) -> Vec<Act> {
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
            });
        }
        asked.flatten().into_iter().collect()
    }

    /// Asks for each that is due to be stopped, and tells the person which
    /// isn't in time. It is asked for still, whatever is said next: a computer
    /// stops no turn that newer words are in.
    fn asks_to_stop(&mut self, now: Instant) -> Vec<Act> {
        let target = self.dm("stop");
        let is_connected = self.is_connected;
        let mut acts = Vec::new();
        for stopping in &mut self.stopping {
            let id = stopping.id;
            if stopping.at.take_if(|at| now >= *at).is_some() {
                acts.push(asks_to_stop(id, target.clone()));
            }
            if stopping.told_at.take_if(|at| now >= *at).is_some() {
                acts.push(Act::Tell(Event::NotStopped { id }));
            }
            stopping
                .holds_until
                .take_if(|until| is_connected && now >= *until);
        }
        acts
    }

    fn is_stop_awaited(&self) -> bool {
        self.stopping
            .iter()
            .any(|stopping| stopping.holds_until.is_some())
    }

    fn was_stopped(
        &mut self,
        id: Uuid,
        answer: Result<Answer, Unanswered>,
        now: Instant,
    ) -> Vec<Act> {
        let again = |talk: &mut Self| {
            let asked = talk.stopping.iter_mut().find(|asked| asked.id == id);
            asked.into_iter().for_each(|asked| {
                let after = match asked.told_at {
                    Some(_) => STOPS_AGAIN,
                    None => STOPS_LATER,
                };
                asked.at = Some(now + after);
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
                    Some((false, stood)) => self.runs_on(id, stood.kept),
                }
            }
            Ok(Answer {
                status: 401 | 408 | 429 | 500..,
                ..
            })
            | Err(_) => again(self),
            Ok(_) => self.runs_on(id, false),
        }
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

    /// It is certain what became of a message that was asked to stop.
    fn has_stopped(&mut self, stood: Stood, now: Instant) -> Vec<Act> {
        let id = stood.id;
        let Some(Stopping { message, .. }) = self.settles(id) else {
            return Vec::new();
        };
        let mut acts = vec![Act::GiveUp(Ask::Stop(id))];
        if let Some(message) = message.filter(|_| stood.kept) {
            self.base.messages.is_kept(message);
            acts.push(Act::Tell(Event::Kept { id }));
        }
        self.stood.put(id, stood.clone());
        acts.push(self.is_hushed_for(stood, now));
        acts
    }

    /// A message the person interrupted doesn't run, for good or until what
    /// holds it lifts.
    fn is_hushed_for(&mut self, stood: Stood, now: Instant) -> Act {
        let id = stood.id;
        // What it was answered by then was interrupted with it.
        for row in stood.replies {
            self.given.insert(row);
        }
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

    /// When the computer is to have said where each message stands.
    fn told_by(&self) -> Option<Instant> {
        let sent = self.sent.iter().filter(|_| self.is_connected);
        sent.filter_map(|(_, sent)| sent.told_by).min()
    }

    fn is_woken(&mut self, now: Instant) -> Vec<Act> {
        let mut acts = Vec::new();
        if self.told_by().is_some_and(|by| now >= by) {
            for (_, sent) in self.sent.iter_mut() {
                sent.told_by = None;
            }
            acts.extend(self.leaves(now));
        }
        let resumed: Vec<Stood> = self
            .sent
            .iter_mut()
            .filter(|(_, sent)| sent.resumes().is_some_and(|at| now >= at))
            .filter_map(|(_, sent)| sent.late.take())
            .collect();
        acts.extend(
            resumed
                .into_iter()
                .flat_map(|stood| self.stands(stood, now)),
        );
        if self.listens_again().is_some_and(|at| now >= at) {
            acts.extend(self.listens(now));
        }
        match self.base.keep.needs(self.base.messages.has_next(), now) {
            Needs::Nothing => {}
            Needs::Opening => acts.push(Act::Open(self.target())),
            Needs::Ping => acts.push(Act::Send(PING.to_owned())),
            Needs::Leaving => acts.extend(self.leaves(now)),
        }
        let is_missed = |missed: &Missed| now >= missed.since + FOUND_WITHIN;
        if self.missed.iter().any(is_missed) {
            acts.extend(self.catches_up(true, now));
        }
        let rows = &self.base.rows;
        let is_due = match rows.due() {
            Some(due) => now >= due,
            None => !rows.is_reading(),
        };
        if is_due && !self.missed.is_empty() {
            acts.extend(self.base.read(now));
        }
        acts.extend(self.asks_to_stop(now));
        acts
    }

    /// Gives up what isn't worth sending any more. What is being sent may
    /// have arrived.
    fn expires(&mut self, now: Instant) -> Vec<Act> {
        let late = self
            .sending
            .take_if(|sending| self.base.messages.is_too_late(&sending.message, now));
        let Some(late) = late else {
            return Vec::new();
        };
        let message = late.left();
        let id = message.id();
        self.comes_to(id, Phase::Over);
        let given_up = Act::Tell(self.base.messages.give_up(message));
        vec![Act::GiveUp(Ask::Say(id)), given_up]
    }
}

fn asks_to_stop(id: Uuid, target: String) -> Act {
    Act::Ask {
        ask: Ask::Stop(id),
        method: "POST",
        target,
        body: Some(json!({ "id": id }).to_string()),
    }
}

impl Talk for Computer {
    fn takes(&mut self, input: Input, now: Instant, _date: SystemTime) -> Vec<Act> {
        let mut acts = match self.base.takes(input, now) {
            Input::Say(message) => {
                self.base.messages.say(message);
                Vec::new()
            }
            Input::Stop => self.stops(now),
            Input::Opened => {
                self.base.keep.opened(now);
                Vec::new()
            }
            Input::Shut { is_refused, code } => self.is_shut(is_refused, code, now),
            Input::Awake => self.leaves(now),
            Input::Heard(text) => self.hears(&text, now),
            Input::Answered(Ask::Rows, answer) => match self.base.rows.came(answer, now) {
                Came::Read(_) => self.catches_up(true, now),
                Came::None => self.catches_up(false, now),
                Came::Failed => Vec::new(),
            },
            Input::Answered(Ask::Say(id), answer) => self.was_sent(id, answer, now),
            Input::Answered(Ask::Stop(id), answer) => self.was_stopped(id, answer, now),
            Input::Woken => Vec::new(),
        };
        acts.extend(self.is_woken(now));
        acts.extend(self.expires(now));
        acts.extend(self.base.expires(self.is_connected, now));
        acts.extend(self.expires(now));
        acts.extend(self.sends(now));
        acts
    }

    fn due(&self) -> Option<Instant> {
        let sending = self.sending.as_ref();
        let again = sending
            .filter(|_| self.is_connected && !self.is_stop_awaited())
            .and_then(|sending| sending.again);
        let stops = self.stopping.iter().flat_map(|stopping| {
            let holds_until = stopping.holds_until.filter(|_| self.is_connected);
            [stopping.at, stopping.told_at, holds_until]
        });
        let missed = self.missed.iter().map(|missed| missed.since + FOUND_WITHIN);
        [
            self.base.keep.due(self.base.messages.has_next()),
            again,
            self.base.rows.due().filter(|_| !self.missed.is_empty()),
            missed.min(),
            self.told_by(),
            self.listens_again(),
            self.sent
                .iter()
                .filter_map(|(_, sent)| sent.resumes())
                .min(),
            self.base
                .messages
                .due(sending.map(|sending| &sending.message)),
        ]
        .into_iter()
        .chain(stops)
        .flatten()
        .min()
    }

    fn outbox(&self) -> Vec<Outgoing> {
        let stopping = self.stopping.iter().filter_map(|stopping| {
            stopping.message.as_ref().map(|message| Outgoing {
                state: Standing::Unsure,
                tried: true,
                ..message.out.clone()
            })
        });
        let sending = self.sending.iter().map(|sending| sending.left().out);
        self.base.messages.as_outbox(stopping.chain(sending))
    }

    fn closes(&mut self) -> Vec<Outgoing> {
        let is_stuck = self.base.messages.stuck_since.is_some();
        let said = self
            .sending
            .take_if(|sending| sending.message.is_spoken && is_stuck);
        if let Some(said) = said {
            self.base.messages.give_up(said.left());
        }
        self.base.messages.close();
        self.outbox()
    }

    fn still_stops(&mut self) -> Vec<Act> {
        let target = self.dm("stop");
        self.stopping
            .iter_mut()
            .filter_map(|stopping| {
                stopping.at.take()?;
                Some(asks_to_stop(stopping.id, target.clone()))
            })
            .collect()
    }
}
