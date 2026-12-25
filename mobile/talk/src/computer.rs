//! A conversation at a computer, over the relay. A phone hears no turn there
//! as it is written: only that something changed, by which the conversation
//! and the floor are read again. An answer comes whole.

use std::collections::{HashMap, HashSet};
use std::time::{Duration, SystemTime};

use desk_mobile_core::{Unanswered, Why};
use desk_mobile_link::Answer;
use serde::Deserialize;
use tokio::time::Instant;
use url::form_urlencoded::byte_serialize;
use uuid::Uuid;

use crate::event::{Asked, End, Event, Step};
use crate::keep::{Keep, Needs, PING};
use crate::messages::{Clock, Message, Messages, Outgoing, Standing};
use crate::rows::{Came, Row, Rows, names};
use crate::talk::{Act, Ask, Input, Reply, Talk, own_words};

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
    is_asked: bool,
    again: Option<Instant>,
    is_stopped: bool,
}

impl Sending {
    /// It as it is left when nothing more is heard of it.
    fn left(&self) -> Outgoing {
        let out = &self.message.out;
        Outgoing {
            tried: out.tried || self.is_asked,
            ..out.clone()
        }
    }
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
    needs: Vec<Need>,
    #[serde(default)]
    working: Vec<Work>,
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
struct Work {
    who: Who,
    place: Place,
    gist: Option<Gist>,
}

#[derive(Deserialize)]
struct Place {
    kind: String,
    thread: Option<String>,
}

#[derive(Deserialize)]
struct Gist {
    now: Option<String>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Kept {
    kept: bool,
    paused: Option<String>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Refusal {
    said: Option<String>,
    error: Option<String>,
}

pub struct Computer {
    agent: String,
    keep: Keep,
    is_connected: bool,
    messages: Messages,
    rows: Rows,
    floor: Floor,
    sending: Option<Sending>,
    turn: Option<Turn>,
    /// The messages of this conversation, by whether their answers are still
    /// wanted.
    asked: HashMap<Uuid, bool>,
    /// What its agent said that was told already.
    given: HashSet<String>,
    /// The latest message whose turn is over: what its agent says after may
    /// still be about it.
    latest: Option<Clock>,
    needs: HashSet<String>,
    doing: Option<String>,
    /// Until when a turn is asked to stop, and when that is asked next.
    stops: Option<(Instant, Instant)>,
    is_stopping: bool,
    hushed_at: Option<Instant>,
    date: SystemTime,
}

impl Computer {
    pub fn new(agent: String, held: Vec<Outgoing>, now: Instant) -> Self {
        Self {
            agent,
            keep: Keep::new(now),
            is_connected: false,
            messages: Messages::new(held, now),
            rows: Rows::default(),
            floor: Floor::default(),
            sending: None,
            turn: None,
            asked: HashMap::new(),
            given: HashSet::new(),
            latest: None,
            needs: HashSet::new(),
            doing: None,
            stops: None,
            is_stopping: false,
            hushed_at: None,
            date: SystemTime::UNIX_EPOCH,
        }
    }

    fn dm(&self, act: &str) -> String {
        let agent: String = byte_serialize(self.agent.as_bytes()).collect();
        format!("/api/desk/dm/{}/{act}", agent.replace('+', "%20"))
    }

    fn read(&mut self, now: Instant) -> Option<Act> {
        self.rows
            .ask(now)
            .then(|| Act::read(Ask::Rows, Rows::target(&self.agent)))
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
        self.keep.heard(now);
        let Ok(signal) = serde_json::from_str::<Signal>(text) else {
            return Vec::new();
        };
        let is_theirs = signal.agent_id.as_ref() == Some(&self.agent);
        match signal.kind.as_str() {
            "hello" => {
                self.keep.is_in();
                self.is_connected = true;
                [
                    Some(Act::Tell(Event::Connected)),
                    self.read(now),
                    self.read_floor(now),
                ]
                .into_iter()
                .flatten()
                .collect()
            }
            "desk_delivered" if is_theirs => self.read(now).into_iter().collect(),
            "floor_changed" => self.read_floor(now).into_iter().collect(),
            _ => Vec::new(),
        }
    }

    /// Sends what is next, once nothing is in its way.
    fn sends(&mut self, now: Instant) -> Option<Act> {
        if self.is_stopping || self.stops.is_some() {
            return None;
        }
        if self.sending.is_none() && self.turn.is_none() && self.can_send() {
            self.sending = self.messages.take_next().map(|message| Sending {
                message,
                is_asked: false,
                again: None,
                is_stopped: false,
            });
        }
        let target = self.dm("say");
        let is_connected = self.is_connected;
        let sending = self.sending.as_mut().filter(|sending| {
            is_connected && !sending.is_asked && sending.again.is_none_or(|again| now >= again)
        })?;
        sending.is_asked = true;
        sending.again = None;
        sending.message.fails_since.get_or_insert(now);
        let message = &sending.message.out;
        let body = serde_json::json!({ "id": message.id, "text": message.text });
        Some(Act::Ask {
            ask: Ask::Say(message.id),
            method: "POST",
            target,
            body: Some(body.to_string()),
        })
    }

    fn can_send(&self) -> bool {
        self.is_connected && self.rows.is_known
    }

    /// What the computer made of the message `id`, unless that was given up.
    fn was_sent(&mut self, id: Uuid, answer: Result<Answer, Unanswered>, now: Instant) -> Vec<Act> {
        let Some(mut sending) = self.sending.take_if(|sending| sending.message.id() == id) else {
            return Vec::new();
        };
        sending.is_asked = false;
        let message = &mut sending.message;
        let answer = match answer {
            Ok(answer) => answer,
            Err(unanswered) => {
                message.out.tried |= unanswered.why == Why::Unknown;
                return match unanswered.why {
                    Why::Unsendable => {
                        vec![Act::Tell(
                            self.messages
                                .is_refused(sending.message.out, unanswered.said),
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
                    self.messages.is_refused(sending.message.out, why),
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
        let Message { out, clock, .. } = sending.message;
        let id = out.id;
        self.messages.is_kept(out);
        let mut reply = Reply::new(clock);
        let mut events = vec![Event::Kept { id }];
        events.extend(reply.clock.comes_to(Step::Kept, now));
        self.asked.insert(id, !sending.is_stopped);
        let is_wanted = !sending.is_stopped;
        if sending.is_stopped {
            self.stops = Some((now + STOPS_WITHIN, now));
            events.push(Event::Stopped { id });
        } else if let Some(why) = paused {
            events.push(Event::Paused { id, why });
            self.latest = Some(reply.clock);
        } else {
            self.turn = Some(Turn {
                reply,
                kept_at: now,
                has_begun: false,
                over_at: None,
            });
        }
        let mut acts: Vec<Act> = events.into_iter().map(Act::Tell).collect();
        if is_wanted {
            let since = self.rows.after(id);
            acts.extend(self.tells(since, false, now));
        }
        acts.extend(self.read(now));
        acts.extend(self.read_floor(now));
        acts
    }

    fn stops(&mut self, now: Instant) -> Vec<Act> {
        self.asked
            .values_mut()
            .for_each(|is_wanted| *is_wanted = false);
        self.latest = None;
        self.hushed_at = Some(now);
        if let Some(sending) = &mut self.sending {
            sending.is_stopped = sending.is_asked || sending.message.out.tried;
        }
        let turn = self.turn.take();
        if turn.is_some() {
            self.stops = Some((now + STOPS_WITHIN, now));
        }
        turn.map(|turn| {
            Act::Tell(Event::Stopped {
                id: turn.reply.clock.id,
            })
        })
        .into_iter()
        .collect()
    }

    /// Asks for what runs to be stopped, until that is answered.
    fn asks_to_stop(&mut self, now: Instant) -> Option<Act> {
        let (until, at) = self.stops?;
        if self.is_stopping || now < at {
            return None;
        }
        if now >= until {
            self.stops = None;
            return None;
        }
        self.is_stopping = true;
        Some(Act::Ask {
            ask: Ask::Stop,
            method: "POST",
            target: self.dm("stop"),
            body: None,
        })
    }

    fn was_stopped(&mut self, answer: &Result<Answer, Unanswered>, now: Instant) -> Vec<Act> {
        self.is_stopping = false;
        let is_done = answer
            .as_ref()
            .is_ok_and(|answer| answer.status < 500 && !matches!(answer.status, 401 | 408 | 429));
        self.stops = self
            .stops
            .filter(|_| !is_done)
            .map(|(until, _)| (until, now + HELD_FOR));
        self.hushed_at = Some(now);
        self.read(now).into_iter().collect()
    }

    /// The conversation was read, and has `new` rows.
    fn was_read(&mut self, new: Vec<Row>, now: Instant) -> Vec<Act> {
        let read_at = self.rows.read_at();
        let is_hushed = self.hushed_at.is_some();
        self.hushed_at.take_if(|at| read_at >= Some(*at));
        if let Some(sending) = &mut self.sending
            && sending.message.out.state == Standing::Held
            && sending.again.is_some()
            && self.rows.has(sending.message.id())
        {
            sending.again = Some(now);
        }
        let mut acts = self.tells(new, is_hushed, now);
        let is_read = |turn: &Turn| {
            turn.over_at
                .is_some_and(|over| read_at.is_some_and(|read| read >= over))
        };
        if let Some(turn) = self.turn.take_if(|turn| is_read(turn)) {
            acts.push(self.ends(turn, End::Later));
        }
        acts
    }

    /// Tells what is wanted of `rows`, which the agent is hushed for or not.
    /// What follows a message that isn't known to be kept is left until it is.
    fn tells(&mut self, rows: Vec<Row>, is_hushed: bool, now: Instant) -> Vec<Act> {
        let mut acts = Vec::new();
        for row in rows {
            let is_early = self
                .sending
                .as_ref()
                .is_some_and(|sending| self.rows.follows(&row, sending.message.id()) == Some(true));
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
                    Some(asked) => self.wants(asked) == Some(true),
                };
            if !is_wanted || !row.is_said() {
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
            let id = turn.reply.clock.id;
            match (row.answers(), self.rows.follows(row, id)) {
                (Some(asked), _) if names(asked, id) => true,
                (Some(asked), follows) => follows == Some(true) && self.wants(asked) != Some(false),
                (None, follows) => follows.unwrap_or(!is_hushed),
            }
        })
    }

    /// Whether the answer to the message kept as `asked` is wanted, if it is
    /// one of this conversation's.
    fn wants(&self, asked: &str) -> Option<bool> {
        self.asked
            .iter()
            .find(|(id, _)| names(asked, **id))
            .map(|(_, is_wanted)| *is_wanted)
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
            .and_then(|answer| serde_json::from_slice::<FloorView>(&answer.body).ok());
        let mut acts: Vec<Act> = match view {
            Some(view) => self.sees(view, read_at, now),
            None => Vec::new(),
        };
        if is_stale {
            acts.extend(self.read_floor(now));
        }
        acts
    }

    /// The floor stood as in `view` when it was asked for, at `read_at`.
    fn sees(&mut self, view: FloorView, read_at: Option<Instant>, now: Instant) -> Vec<Act> {
        let work = view.working.iter().find(|work| {
            work.who.is(&self.agent) && work.place.kind == "dm" && work.place.thread.is_none()
        });
        let mut acts = Vec::new();
        if let Some(turn) = &mut self.turn
            && read_at >= Some(turn.kept_at)
        {
            turn.has_begun |= work.is_some();
            let is_over =
                work.is_none() && (turn.has_begun || read_at >= Some(turn.kept_at + BEGINS_WITHIN));
            match is_over {
                true if turn.over_at.is_none() => {
                    turn.over_at = Some(now);
                    acts.extend(self.read(now));
                }
                true => {}
                false => turn.over_at = None,
            }
        }
        let doing = work
            .filter(|_| self.turn.is_some())
            .and_then(|work| work.gist.as_ref()?.now.clone())
            .filter(|doing| !doing.trim().is_empty());
        if let Some(doing) = doing.filter(|doing| self.doing.as_ref() != Some(doing)) {
            self.doing = Some(doing.clone());
            acts.push(Act::Tell(Event::Working { doing }));
        }
        let asks = view
            .needs
            .into_iter()
            .filter(|need| need.kind == "approval" && need.who.is(&self.agent));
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

    fn rows_due(&self) -> Option<Instant> {
        let awaited = (self.is_connected && self.turn.is_some() && !self.rows.is_reading())
            .then(|| self.rows.read_at().map(|at| at + READS_EVERY))
            .flatten();
        [awaited, self.rows.due()].into_iter().flatten().min()
    }

    fn floor_due(&self) -> Option<Instant> {
        (self.is_connected && self.turn.is_some() && !self.floor.is_reading)
            .then(|| self.floor.asked_at.map(|at| at + FLOOR_EVERY))
            .flatten()
    }

    fn is_woken(&mut self, now: Instant) -> Vec<Act> {
        let mut acts = Vec::new();
        match self.keep.needs(now) {
            Needs::Nothing => {}
            Needs::Opening => acts.push(Act::Open(SIGNALS.to_owned())),
            Needs::Ping => acts.push(Act::Send(PING.to_owned())),
            Needs::Leaving => {
                self.keep.leave(now);
                acts.push(Act::Shut);
                acts.extend(self.loses());
            }
        }
        if self.rows_due().is_some_and(|due| now >= due) {
            acts.extend(self.read(now));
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
            .take_if(|sending| self.messages.is_too_late(&sending.message, now));
        let given_up = late
            .iter()
            .map(|late| Act::GiveUp(Ask::Say(late.message.id())));
        let mut acts: Vec<Act> = given_up.collect();
        acts.extend(late.map(|late| Act::Tell(self.messages.give_up(late.left()))));
        acts.extend(self.messages.expire(now).into_iter().map(Act::Tell));
        acts
    }
}

impl Talk for Computer {
    fn takes(&mut self, input: Input, now: Instant, date: SystemTime) -> Vec<Act> {
        self.date = date;
        let mut acts = match input {
            Input::Say(message) => {
                self.messages.say(message);
                Vec::new()
            }
            Input::Stop => self.stops(now),
            Input::Opened => {
                self.keep.opened(now);
                Vec::new()
            }
            Input::Shut { is_refused } => {
                let lost = self.loses();
                let refused = match is_refused {
                    true => self.keep.refused(now),
                    false => {
                        self.keep.shut(now);
                        false
                    }
                };
                lost.into_iter()
                    .chain(refused.then_some(Act::Tell(Event::RefusesPhone)))
                    .collect()
            }
            Input::Heard(text) => self.hears(&text, now),
            Input::Answered(Ask::Rows, answer) => match self.rows.came(answer, now) {
                Came::Read(new) => self.was_read(new, now),
                Came::None | Came::Failed => Vec::new(),
            },
            Input::Answered(Ask::Say(id), answer) => self.was_sent(id, answer, now),
            Input::Answered(Ask::Stop, answer) => self.was_stopped(&answer, now),
            Input::Answered(Ask::Floor, answer) => self.floor_was_read(answer, now),
            Input::Woken => Vec::new(),
        };
        acts.extend(self.is_woken(now));
        self.messages.stuck_since = match self.can_send() {
            true => None,
            false => self.messages.stuck_since.or(Some(now)),
        };
        acts.extend(self.expires(now));
        acts.extend(self.sends(now));
        acts
    }

    fn due(&self) -> Option<Instant> {
        let sending = self.sending.as_ref();
        let again = sending
            .filter(|sending| self.is_connected && !sending.is_asked && self.stops.is_none())
            .and_then(|sending| sending.again);
        let stops = self
            .stops
            .filter(|_| !self.is_stopping)
            .map(|(until, at)| at.min(until));
        [
            self.keep.due(),
            again,
            stops,
            self.rows_due(),
            self.floor_due(),
            self.messages.due(sending.map(|sending| &sending.message)),
        ]
        .into_iter()
        .flatten()
        .min()
    }

    fn outbox(&self) -> Vec<Outgoing> {
        let under_way = self.sending.as_ref().map(Sending::left);
        self.messages.as_outbox(under_way)
    }

    fn closes(&mut self) -> Vec<Outgoing> {
        let is_stuck = self.messages.stuck_since.is_some();
        let said = self
            .sending
            .take_if(|sending| sending.message.is_spoken && is_stuck);
        if let Some(said) = said {
            self.messages.give_up(said.left());
        }
        self.messages.close();
        self.outbox()
    }
}
