//! A conversation at a computer, over the relay. A phone hears no turn there
//! as it is written: only that something changed, by which the conversation
//! and the floor are read again. An answer comes whole.

use std::time::{Duration, SystemTime};

use desk_mobile_core::{Unanswered, Why};
use desk_mobile_link::Answer;
use serde::Deserialize;
use serde_json::Value;
use tokio::time::Instant;
use url::form_urlencoded::byte_serialize;
use uuid::Uuid;

use crate::base::Base;
use crate::event::{Asked, End, Event, Step};
use crate::keep::{Needs, PING};
use crate::messages::{Clock, Message, Outgoing, Standing};
use crate::recent::Recent;
use crate::rows::{Came, Row, names};
use crate::talk::{Act, Ask, Input, Reply, Talk, own_words, read_of, unread};

const SIGNALS: &str = "/ws/desk";
/// How often what is awaited is read without a word that it changed.
const READS_EVERY: Duration = Duration::from_secs(3);
const FLOOR_EVERY: Duration = Duration::from_secs(10);
/// How soon a message is sent again under its own id: one the computer holds
/// until its agent is free, one that may not have arrived, and one of too
/// many.
const HELD_FOR: Duration = Duration::from_secs(3);
const FAILED_FOR: Duration = Duration::from_secs(5);
const BUSY_FOR: Duration = Duration::from_secs(15);
/// How long an agent may take to be seen at work on what it has.
const BEGINS_WITHIN: Duration = Duration::from_secs(15);
/// How long it is worth asking for a turn to be stopped.
const STOPS_WITHIN: Duration = Duration::from_secs(20);
const NOT_TAKEN: &str = "It couldn’t be taken.";

/// The message on its way, which may go again under its id.
struct Sending {
    message: Message,
    /// Since when it is being asked, while it is.
    asked_at: Option<Instant>,
    again: Option<Instant>,
    is_stopped: bool,
}

impl Sending {
    /// It as it is left when nothing more is heard of it.
    fn left(&self) -> Message {
        let message = self.message.clone();
        let tried = message.out.tried || self.asked_at.is_some();
        Message {
            out: Outgoing {
                tried,
                ..message.out
            },
            ..message
        }
    }
}

/// A turn that is asked to stop.
struct Stopping {
    id: Uuid,
    /// How long that is worth asking.
    until: Instant,
    /// When it is asked next: none while it is being asked.
    at: Option<Instant>,
    /// Whether the agent was seen at work on it.
    has_begun: bool,
    /// Whether the computer said that nothing ran.
    is_idle: bool,
}

/// The message its agent has, until it is done with it.
struct Turn {
    reply: Reply,
    kept_at: Instant,
    /// Whether the agent was seen at work since.
    has_begun: bool,
    /// When it was seen to be done.
    over_at: Option<Instant>,
}

#[derive(Default)]
struct Floor {
    is_reading: bool,
    is_stale: bool,
    asked_at: Option<Instant>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Signal {
    #[serde(rename = "type")]
    kind: String,
    agent_id: Option<String>,
}

#[derive(Deserialize)]
struct FloorView {
    #[serde(default)]
    needs: Vec<Value>,
    #[serde(default)]
    working: Vec<Value>,
}

#[derive(Deserialize)]
struct Who {
    kind: String,
    id: String,
}

impl Who {
    fn is(&self, agent: &str) -> bool {
        self.kind == "agent" && self.id == agent
    }
}

#[derive(Deserialize)]
struct Need {
    id: String,
    kind: String,
    who: Who,
    #[serde(default)]
    ask: String,
}

#[derive(Deserialize)]
struct Place {
    kind: String,
    thread: Option<String>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Kept {
    kept: bool,
    paused: Option<String>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Halted {
    stopped: bool,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Refusal {
    said: Option<String>,
    error: Option<String>,
}

pub struct Computer {
    base: Base,
    is_connected: bool,
    floor: Floor,
    sending: Option<Sending>,
    turn: Option<Turn>,
    /// The messages of this conversation, by whether their answers are still
    /// wanted.
    asked: Recent<Uuid, bool>,
    /// What its agent said that was told already.
    given: Recent<String>,
    /// The latest message whose turn is over: what its agent says after may
    /// still be about it.
    latest: Option<Clock>,
    needs: Recent<String>,
    doing: Option<String>,
    stopping: Option<Stopping>,
    hushed_at: Option<Instant>,
    date: SystemTime,
}

impl Computer {
    pub fn new(agent: String, held: Vec<Outgoing>, now: Instant) -> Self {
        Self {
            base: Base::new(agent, held, now),
            is_connected: false,
            floor: Floor::default(),
            sending: None,
            turn: None,
            asked: Recent::default(),
            given: Recent::default(),
            latest: None,
            needs: Recent::default(),
            doing: None,
            stopping: None,
            hushed_at: None,
            date: SystemTime::UNIX_EPOCH,
        }
    }

    fn dm(&self, act: &str) -> String {
        let agent: String = byte_serialize(self.base.agent.as_bytes()).collect();
        format!("/api/desk/dm/{}/{act}", agent.replace('+', "%20"))
    }

    fn read_floor(&mut self, now: Instant) -> Option<Act> {
        if self.floor.is_reading {
            self.floor.is_stale = true;
            return None;
        }
        self.floor.is_reading = true;
        self.floor.asked_at = Some(now);
        let day = humantime::format_rfc3339_seconds(self.date).to_string();
        let day = day.split('T').next().unwrap_or_default();
        let target = format!("/api/desk/floor?day={day}T00%3A00%3A00Z");
        Some(Act::read(Ask::Floor, target))
    }

    fn loses(&mut self) -> Option<Act> {
        std::mem::take(&mut self.is_connected).then_some(Act::Tell(Event::Lost))
    }

    fn hears(&mut self, text: &str, now: Instant) -> Vec<Act> {
        self.base.keep.heard(now);
        let signal = match serde_json::from_str::<Signal>(text) {
            Ok(signal) => signal,
            Err(e) => {
                unread("a signal", &e);
                return Vec::new();
            }
        };
        let is_theirs = signal.agent_id.as_ref() == Some(&self.base.agent);
        match signal.kind.as_str() {
            "hello" => {
                self.base.keep.is_in();
                self.is_connected = true;
                [
                    Some(Act::Tell(Event::Connected)),
                    self.base.read(now),
                    self.read_floor(now),
                ]
                .into_iter()
                .flatten()
                .collect()
            }
            "desk_delivered" if is_theirs => self.base.read(now).into_iter().collect(),
            "floor_changed" => self.read_floor(now).into_iter().collect(),
            _ => Vec::new(),
        }
    }

    /// Sends what is next, once nothing is in its way.
    fn sends(&mut self, now: Instant) -> Vec<Act> {
        let mut acts = Vec::new();
        while self.stopping.is_none()
            && self.sending.is_none()
            && self.turn.is_none()
            && self.can_send()
            && let Some(message) = self.base.messages.take_next()
        {
            self.asked.forget(&message.id());
            let was_there = message.out.tried && self.base.rows.has(message.id());
            let sending = Sending {
                message,
                asked_at: None,
                again: None,
                is_stopped: false,
            };
            match was_there {
                true => acts.extend(self.is_kept(sending, None, now)),
                false => self.sending = Some(sending),
            }
        }
        acts.extend(self.asks_to_take(now));
        acts
    }

    fn asks_to_take(&mut self, now: Instant) -> Option<Act> {
        if !self.is_connected || self.stopping.is_some() {
            return None;
        }
        let target = self.dm("say");
        let sending = self.sending.as_mut().filter(|sending| {
            sending.asked_at.is_none() && sending.again.is_none_or(|again| now >= again)
        })?;
        sending.asked_at = Some(now);
        sending.again = None;
        sending.message.fails_since.get_or_insert(now);
        let message = &sending.message.out;
        self.base.rows.sends(message.id);
        let body = serde_json::json!({ "id": message.id, "text": message.text });
        Some(Act::Ask {
            ask: Ask::Say(message.id),
            method: "POST",
            target,
            body: Some(body.to_string()),
        })
    }

    fn can_send(&self) -> bool {
        self.is_connected && self.base.rows.is_known
    }

    /// What the computer made of the message `id`, unless that was given up.
    fn was_sent(&mut self, id: Uuid, answer: Result<Answer, Unanswered>, now: Instant) -> Vec<Act> {
        let Some(mut sending) = self.sending.take_if(|sending| sending.message.id() == id) else {
            return Vec::new();
        };
        sending.asked_at = None;
        let message = &mut sending.message;
        let answer = match answer {
            Ok(answer) => answer,
            Err(unanswered) => {
                message.out.tried |= unanswered.why == Why::Unknown;
                return match unanswered.why {
                    Why::Unsendable => {
                        vec![Act::Tell(
                            self.base
                                .messages
                                .is_refused(sending.message, unanswered.said),
                        )]
                    }
                    Why::NeverLeft | Why::Unknown | Why::Refused => self.tries_again(sending, now),
                };
            }
        };
        match answer.status {
            200..=299 => {
                let Kept { kept, paused } =
                    serde_json::from_slice(&answer.body).unwrap_or_default();
                message.out.tried = true;
                message.fails_since = None;
                let mut acts: Vec<Act> = message
                    .clock
                    .comes_to(Step::Sent, now)
                    .map(Act::Tell)
                    .into_iter()
                    .collect();
                match kept {
                    true => acts.extend(self.is_kept(sending, paused, now)),
                    false => {
                        message.out.state = Standing::Held;
                        acts.extend(message.is_busy().map(Act::Tell));
                        sending.again = Some(now + HELD_FOR);
                        self.sending = Some(sending);
                    }
                }
                acts
            }
            429 => {
                message.fails_since = None;
                let busy = message.is_busy();
                sending.again = Some(now + BUSY_FOR);
                self.sending = Some(sending);
                busy.map(Act::Tell).into_iter().collect()
            }
            401 | 408 | 500.. => {
                message.out.tried = true;
                self.tries_again(sending, now)
            }
            _ => {
                let refusal: Refusal = serde_json::from_slice(&answer.body).unwrap_or_default();
                let why = [refusal.said, refusal.error]
                    .into_iter()
                    .flatten()
                    .find(|why| !why.trim().is_empty())
                    .unwrap_or_else(|| NOT_TAKEN.to_owned());
                vec![Act::Tell(
                    self.base.messages.is_refused(sending.message, why),
                )]
            }
        }
    }

    fn tries_again(&mut self, mut sending: Sending, now: Instant) -> Vec<Act> {
        sending.again = Some(now + FAILED_FOR);
        self.sending = Some(sending);
        Vec::new()
    }

    fn is_kept(&mut self, sending: Sending, paused: Option<String>, now: Instant) -> Vec<Act> {
        let id = sending.message.id();
        let clock = sending.message.clock.clone();
        self.base.messages.is_kept(sending.message);
        self.asked.put(id, !sending.is_stopped);
        let mut acts = vec![Act::Tell(Event::Kept { id })];
        if sending.is_stopped {
            self.is_to_stop(id, false, now);
        } else {
            acts.extend(self.begins(clock, paused, now));
        }
        acts.extend(self.base.read(now));
        acts.extend(self.read_floor(now));
        acts
    }

    /// The agent has the message of `clock`, and may have answered it by now.
    fn begins(&mut self, mut clock: Clock, paused: Option<String>, now: Instant) -> Vec<Act> {
        let id = clock.id;
        let kept = clock.comes_to(Step::Kept, now).map(Act::Tell);
        let mut acts: Vec<Act> = kept.into_iter().collect();
        if let Some(why) = paused {
            acts.push(Act::Tell(Event::Paused { id, why }));
            self.latest = Some(clock);
        } else {
            self.turn = Some(Turn {
                reply: Reply::new(clock),
                kept_at: now,
                has_begun: false,
                over_at: None,
            });
        }
        let since = self.base.rows.after(id);
        acts.extend(self.tells(since, false, now));
        // An answer that is there and wasn't told was there before this
        // conversation.
        if self.base.rows.is_answered(id)
            && let Some(turn) = self.turn.take()
        {
            acts.push(self.ends(turn, End::Whole));
        }
        acts
    }

    fn stops(&mut self, now: Instant) {
        self.asked
            .values_mut()
            .for_each(|is_wanted| *is_wanted = false);
        for id in self.base.messages.theirs() {
            self.asked.put(id, false);
        }
        self.latest = None;
        self.hushed_at = Some(now);
        if let Some(sending) = &mut self.sending
            && (sending.asked_at.is_some() || sending.message.out.tried)
        {
            sending.is_stopped = true;
            self.asked.put(sending.message.id(), false);
        }
        if let Some(turn) = self.turn.take() {
            self.is_to_stop(turn.reply.clock.id, turn.has_begun, now);
        }
    }

    fn is_to_stop(&mut self, id: Uuid, has_begun: bool, now: Instant) {
        self.stopping = Some(Stopping {
            id,
            until: now + STOPS_WITHIN,
            at: Some(now),
            has_begun,
            is_idle: false,
        });
    }

    /// Asks for what runs to be stopped, until that is so.
    fn asks_to_stop(&mut self, now: Instant) -> Vec<Act> {
        let Some(stopping) = &mut self.stopping else {
            return Vec::new();
        };
        if now >= stopping.until {
            let is_idle = stopping.is_idle;
            return self.has_stopped(is_idle, now);
        }
        let is_due = stopping.at.take_if(|at| now >= *at).is_some();
        is_due.then(|| self.halt()).into_iter().collect()
    }

    fn halt(&self) -> Act {
        Act::Ask {
            ask: Ask::Stop,
            method: "POST",
            target: self.dm("stop"),
            body: None,
        }
    }

    /// No more is asked of the turn that was to stop, which it did or not.
    fn has_stopped(&mut self, is_stopped: bool, now: Instant) -> Vec<Act> {
        let Some(Stopping { id, .. }) = self.stopping.take() else {
            return Vec::new();
        };
        self.hushed_at = Some(now);
        let told = Act::Tell(match is_stopped {
            true => Event::Stopped { id },
            false => Event::NotStopped { id },
        });
        [told].into_iter().chain(self.base.read(now)).collect()
    }

    /// The computer says that nothing runs both of what has ended and of what
    /// hasn't begun: only the first is stopped.
    fn was_stopped(&mut self, answer: Result<Answer, Unanswered>, now: Instant) -> Vec<Act> {
        let Some(stopping) = &mut self.stopping else {
            return Vec::new();
        };
        stopping.at = Some(now + HELD_FOR);
        let Ok(answer) = answer else {
            return Vec::new();
        };
        match answer.status {
            200..=299 => {
                let halted: Halted = serde_json::from_slice(&answer.body).unwrap_or_default();
                stopping.is_idle = !halted.stopped;
                match halted.stopped || stopping.has_begun {
                    true => self.has_stopped(true, now),
                    false => self.base.read(now).into_iter().collect(),
                }
            }
            401 | 408 | 429 | 500.. => Vec::new(),
            _ => self.has_stopped(false, now),
        }
    }

    /// The conversation was read, and has `new` rows.
    fn was_read(&mut self, new: Vec<Row>, now: Instant) -> Vec<Act> {
        let read_at = self.base.rows.read_at();
        let is_hushed = self.hushed_at.is_some() || self.stopping.is_some();
        self.hushed_at.take_if(|at| read_at >= Some(*at));
        let mut acts = self.finds(now);
        acts.extend(self.tells(new, is_hushed, now));
        let rows = &self.base.rows;
        let is_over = |stopping: &Stopping| stopping.is_idle && rows.is_answered(stopping.id);
        if self.stopping.as_ref().is_some_and(is_over) {
            acts.extend(self.has_stopped(true, now));
        }
        let is_read = |turn: &Turn| {
            turn.over_at
                .is_some_and(|over| read_at.is_some_and(|read| read >= over))
        };
        if let Some(turn) = self.turn.take_if(|turn| is_read(turn)) {
            acts.push(self.ends(turn, End::Later));
        }
        acts
    }

    /// Settles what was given up, or may be on its way still, and is in the
    /// conversation. The answer to the request comes first if it can: it says
    /// more.
    fn finds(&mut self, now: Instant) -> Vec<Act> {
        let rows = &self.base.rows;
        let mut acts = Vec::new();
        if let Some(sending) = &mut self.sending
            && rows.has(sending.message.id())
        {
            if sending.asked_at.is_none() {
                sending.again = Some(now);
            } else if sending.asked_at.is_some_and(|at| now >= at + HELD_FOR)
                && let Some(sending) = self.sending.take()
            {
                acts.push(Act::GiveUp(Ask::Say(sending.message.id())));
                acts.extend(self.is_kept(sending, None, now));
            }
        }
        let rows = &self.base.rows;
        for message in self.base.messages.found(|id| rows.has(id)) {
            let id = message.id();
            acts.push(Act::Tell(Event::Kept { id }));
            let is_new = !self.asked.contains(&id);
            if is_new {
                self.asked.put(id, true);
            }
            let is_free = self.turn.is_none() && self.sending.is_none() && self.stopping.is_none();
            match is_new && is_free {
                true => acts.extend(self.begins(message.clock, None, now)),
                false => {
                    let since = self.base.rows.after(id);
                    acts.extend(self.tells(since, true, now));
                }
            }
        }
        acts
    }

    /// Tells what is wanted of `rows`, which the agent is hushed for or not.
    /// What follows a message that isn't known to be kept is left until it is.
    fn tells(&mut self, rows: Vec<Row>, is_hushed: bool, now: Instant) -> Vec<Act> {
        let mut acts = Vec::new();
        for row in rows {
            let is_early = self.sending.as_ref().is_some_and(|sending| {
                self.base.rows.follows(&row, sending.message.id()) == Some(true)
            });
            if is_early || self.given.contains(&row.id) {
                continue;
            }
            let is_of_turn = self.is_of_turn(&row, is_hushed);
            if row.has_failed() {
                if let Some(turn) = self.turn.take_if(|_| is_of_turn) {
                    let id = turn.reply.clock.id;
                    let why = row.text().to_owned();
                    self.given.insert(row.id);
                    acts.push(Act::Tell(Event::Failed { id, why }));
                }
                continue;
            }
            let is_wanted = is_of_turn
                || match row.answers() {
                    None => !is_hushed,
                    Some(asked) => self
                        .wants(asked)
                        .unwrap_or_else(|| self.is_next_to_ours(&row)),
                };
            if !is_wanted || !row.is_said() {
                continue;
            }
            if row.is_aside() {
                acts.extend(own_words(None, row.text(), now));
                self.given.insert(row.id);
                continue;
            }
            match self.turn.take_if(|_| is_of_turn) {
                Some(mut turn) => {
                    acts.extend(own_words(Some(&mut turn.reply.clock), row.text(), now));
                    acts.push(self.ends(turn, End::Whole));
                }
                None => acts.extend(own_words(self.latest.as_mut(), row.text(), now)),
            }
            self.given.insert(row.id);
        }
        acts
    }

    /// Whether `row` answers the turn under way. The computer names no message
    /// in what it keeps of a phone's turn, or the one whose turn the message
    /// joined: the answer is what comes after the message.
    fn is_of_turn(&self, row: &Row, is_hushed: bool) -> bool {
        self.turn.as_ref().is_some_and(|turn| {
            if row.is_aside() {
                return false;
            }
            let id = turn.reply.clock.id;
            match (row.answers(), self.base.rows.follows(row, id)) {
                (Some(asked), _) if names(asked, id) => true,
                (Some(asked), follows) => follows == Some(true) && self.wants(asked).is_none(),
                (None, follows) => follows.unwrap_or(!is_hushed),
            }
        })
    }

    /// Whether the answer to the message kept as `asked` is wanted, if it is
    /// one of this conversation's.
    fn wants(&self, asked: &str) -> Option<bool> {
        self.asked
            .iter()
            .find(|(id, _)| names(asked, *id))
            .map(|(_, is_wanted)| *is_wanted)
    }

    fn is_next_to_ours(&self, row: &Row) -> bool {
        self.asked
            .iter()
            .any(|(id, is_wanted)| *is_wanted && self.base.rows.is_next_to(row, *id))
    }

    fn ends(&mut self, turn: Turn, how: End) -> Act {
        let id = turn.reply.clock.id;
        self.latest = Some(turn.reply.clock);
        Act::Tell(Event::Ended { id, how })
    }

    fn floor_was_read(&mut self, answer: Result<Answer, Unanswered>, now: Instant) -> Vec<Act> {
        self.floor.is_reading = false;
        let is_stale = std::mem::take(&mut self.floor.is_stale);
        let read_at = self.floor.asked_at;
        let view = answer
            .ok()
            .filter(|answer| answer.status == 200)
            .and_then(|answer| {
                serde_json::from_slice::<FloorView>(&answer.body)
                    .inspect_err(|e| unread("the floor", e))
                    .ok()
            });
        let mut acts: Vec<Act> = match view {
            Some(view) => self.sees(view, read_at, now),
            None => Vec::new(),
        };
        if is_stale {
            acts.extend(self.read_floor(now));
        }
        acts
    }

    /// Whether `entry` of the floor has the agent at work in this
    /// conversation; none when it may, and can't be read.
    fn is_at_work(&self, entry: &Value) -> Option<bool> {
        let who: Who = read_of("who works", entry["who"].clone())?;
        if !who.is(&self.base.agent) {
            return Some(false);
        }
        let place: Place = read_of("where it works", entry["place"].clone())?;
        Some(place.kind == "dm" && place.thread.is_none())
    }

    /// The floor stood as in `view` when it was asked for, at `read_at`.
    fn sees(&mut self, view: FloorView, read_at: Option<Instant>, now: Instant) -> Vec<Act> {
        let at_work: Vec<_> = view.working.iter().map(|at| self.is_at_work(at)).collect();
        let is_whole = !at_work.contains(&None);
        let work = at_work
            .iter()
            .position(|is_at_work| *is_at_work == Some(true))
            .map(|at| &view.working[at]);
        let mut acts = Vec::new();
        if let Some(turn) = &mut self.turn
            && read_at >= Some(turn.kept_at)
        {
            turn.has_begun |= work.is_some();
            let is_over = is_whole
                && work.is_none()
                && (turn.has_begun || read_at >= Some(turn.kept_at + BEGINS_WITHIN));
            match is_over {
                true if turn.over_at.is_none() => {
                    turn.over_at = Some(now);
                    acts.extend(self.base.read(now));
                }
                true => {}
                false => turn.over_at = None,
            }
        }
        if let Some(stopping) = &mut self.stopping
            && work.is_some()
        {
            stopping.has_begun = true;
            if stopping.is_idle && stopping.at.is_some() {
                stopping.at = Some(now);
            }
        } else if is_whole
            && let Some(stopping) = &self.stopping
            && stopping.has_begun
            && stopping.is_idle
        {
            acts.extend(self.has_stopped(true, now));
        }
        let doing = work
            .filter(|_| self.turn.is_some())
            .and_then(|work| work["gist"]["now"].as_str().map(str::to_owned))
            .filter(|doing| !doing.trim().is_empty());
        if let Some(doing) = doing.filter(|doing| self.doing.as_ref() != Some(doing)) {
            self.doing = Some(doing.clone());
            acts.push(Act::Tell(Event::Working { doing }));
        }
        let asks = view
            .needs
            .into_iter()
            .filter_map(|need| read_of::<Need>("what is needed", need))
            .filter(|need| need.kind == "approval" && need.who.is(&self.base.agent));
        for need in asks {
            if self.needs.insert(need.id) {
                acts.push(Act::Tell(Event::Asks {
                    what: Asked::Approval,
                    words: need.ask,
                }));
            }
        }
        acts
    }

    fn is_awaiting(&self) -> bool {
        self.is_connected && (self.turn.is_some() || self.stopping.is_some())
    }

    fn rows_due(&self) -> Option<Instant> {
        let hangs = self.is_connected
            && self
                .sending
                .as_ref()
                .is_some_and(|sending| sending.asked_at.is_some());
        let awaited = ((self.is_awaiting() || hangs) && !self.base.rows.is_reading())
            .then(|| self.base.rows.read_at().map(|at| at + READS_EVERY))
            .flatten();
        [awaited, self.base.rows.due()].into_iter().flatten().min()
    }

    fn floor_due(&self) -> Option<Instant> {
        (self.is_awaiting() && !self.floor.is_reading)
            .then(|| self.floor.asked_at.map(|at| at + FLOOR_EVERY))
            .flatten()
    }

    fn leaves(&mut self, now: Instant) -> Vec<Act> {
        let left = self.base.leaves(now);
        left.into_iter().chain(self.loses()).collect()
    }

    fn is_woken(&mut self, now: Instant) -> Vec<Act> {
        let mut acts = Vec::new();
        match self.base.keep.needs(self.base.messages.has_next(), now) {
            Needs::Nothing => {}
            Needs::Opening => acts.push(Act::Open(SIGNALS.to_owned())),
            Needs::Ping => acts.push(Act::Send(PING.to_owned())),
            Needs::Leaving => acts.extend(self.leaves(now)),
        }
        if self.rows_due().is_some_and(|due| now >= due) {
            acts.extend(self.base.read(now));
        }
        if self.floor_due().is_some_and(|due| now >= due) {
            acts.extend(self.read_floor(now));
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
        let given_up = late
            .iter()
            .map(|late| Act::GiveUp(Ask::Say(late.message.id())));
        let mut acts: Vec<Act> = given_up.collect();
        acts.extend(late.map(|late| Act::Tell(self.base.messages.give_up(late.left()))));
        acts
    }
}

impl Talk for Computer {
    fn takes(&mut self, input: Input, now: Instant, date: SystemTime) -> Vec<Act> {
        self.date = date;
        let mut acts = match self.base.takes(input, now) {
            Input::Say(message) => {
                self.base.messages.say(message);
                Vec::new()
            }
            Input::Stop => {
                self.stops(now);
                Vec::new()
            }
            Input::Opened => {
                self.base.keep.opened(now);
                Vec::new()
            }
            Input::Shut { is_refused } => {
                let lost = self.loses();
                let refused = self.base.is_shut(is_refused, now);
                lost.into_iter().chain(refused).collect()
            }
            Input::Awake => self.leaves(now),
            Input::Heard(text) => self.hears(&text, now),
            Input::Answered(Ask::Rows, answer) => match self.base.rows.came(answer, now) {
                Came::Read(new) => self.was_read(new, now),
                Came::None | Came::Failed => Vec::new(),
            },
            Input::Answered(Ask::Say(id), answer) => self.was_sent(id, answer, now),
            Input::Answered(Ask::Stop, answer) => self.was_stopped(answer, now),
            Input::Answered(Ask::Floor, answer) => self.floor_was_read(answer, now),
            Input::Woken => Vec::new(),
        };
        acts.extend(self.is_woken(now));
        acts.extend(self.expires(now));
        acts.extend(self.base.expires(self.can_send(), now));
        acts.extend(self.expires(now));
        acts.extend(self.sends(now));
        acts
    }

    fn due(&self) -> Option<Instant> {
        let sending = self.sending.as_ref();
        let again = sending
            .filter(|_| self.is_connected && self.stopping.is_none())
            .and_then(|sending| sending.again);
        let stops = self.stopping.as_ref().map(|stopping| {
            stopping
                .at
                .map_or(stopping.until, |at| at.min(stopping.until))
        });
        [
            self.base.keep.due(self.base.messages.has_next()),
            again,
            stops,
            self.rows_due(),
            self.floor_due(),
            self.base
                .messages
                .due(sending.map(|sending| &sending.message)),
        ]
        .into_iter()
        .flatten()
        .min()
    }

    fn outbox(&self) -> Vec<Outgoing> {
        let under_way = self.sending.as_ref().map(|sending| {
            let Message { out, .. } = sending.left();
            match sending.is_stopped {
                true => Outgoing {
                    state: Standing::Unsure,
                    ..out
                },
                false => out,
            }
        });
        self.base.messages.as_outbox(under_way)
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

    /// What was on its way as the person stopped it may be at work by now. One
    /// the computer held isn't: what runs then is another's.
    fn still_stops(&mut self, now: Instant) -> Option<Act> {
        if let Some(sending) = &self.sending
            && sending.is_stopped
            && sending.message.out.state != Standing::Held
        {
            self.is_to_stop(sending.message.id(), false, now);
        }
        self.stopping.as_mut()?.at.take()?;
        Some(self.halt())
    }

    fn is_stopping(&self) -> bool {
        self.stopping.is_some()
    }
}
