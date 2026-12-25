//! A conversation at a workspace, over its own connection.

use std::collections::{HashMap, HashSet};
use std::time::{Duration, SystemTime};

use tokio::time::Instant;
use uuid::Uuid;

use crate::event::{End, Event, Step};
use crate::keep::{Keep, Needs, PING};
use crate::line::{Frame, Line, State, Word, cancels, is_to_read, path, sent_as, word_of};
use crate::messages::{Clock, Message, Messages, Outgoing, Standing};
use crate::rows::{Came, Row, Rows, names};
use crate::talk::{Act, Ask, Input, Reply, Talk, own_words};

/// How long after connecting a turn left running may take to say that it is.
const SETTLES_AFTER: Duration = Duration::from_secs(15);
/// How long a turn may say nothing before it's asked whether it still runs.
const QUIET_FOR: Duration = Duration::from_secs(120);
/// How long a message may be sent without a word of its turn.
const UNHEARD_FOR: Duration = Duration::from_secs(20);
/// How long a workspace may take to have a message in its conversation.
const KEEPS_WITHIN: Duration = Duration::from_secs(5);
/// How long it is looked for there.
const DOUBTED_FOR: Duration = Duration::from_secs(20);
/// How soon a message that wasn't taken is tried again.
const BUSY_FOR: Duration = Duration::from_secs(3);

/// How far a message sent has got.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stage {
    Sent {
        at: Instant,
        /// Whether the workspace said anything of it.
        is_heard: bool,
    },
    /// The connection went before the workspace said that it kept it.
    Doubted {
        since: Instant,
    },
    Kept,
}

/// The one message whose turn it is.
struct Turn {
    message: Message,
    reference: String,
    stage: Stage,
    reply: Reply,
    /// What its answer is kept as.
    reply_id: Option<String>,
    doing: Option<String>,
    /// Whether some of its answer may have been missed.
    is_behind: bool,
    /// When the workspace said that it is over.
    over_at: Option<Instant>,
    is_stopped: bool,
    /// Whether it left the phone before this conversation began.
    is_handed_over: bool,
    /// Why the workspace failed it before it said that it kept it.
    refused: Option<String>,
}

/// What became of a message that has had its turn, for what is kept in answer
/// to it later.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Past {
    /// Its answer was given, or isn't wanted.
    Over,
    /// Its answer comes in its own time.
    Awaited,
}

pub struct Hub {
    agent: String,
    keep: Keep,
    line: Line,
    messages: Messages,
    rows: Rows,
    turn: Option<Turn>,
    past: HashMap<Uuid, Past>,
    /// The latest message answered in its own time.
    awaited: Option<Clock>,
    /// What answers were kept as that were given already.
    given: HashSet<String>,
    /// The turns nothing more is to be heard of.
    stopped: HashSet<String>,
    /// When the person interrupted: what came to the conversation before isn't
    /// said.
    hushed_at: Option<Instant>,
    asked: HashSet<String>,
    settles_at: Option<Instant>,
    heard_at: Instant,
    tries_at: Option<Instant>,
    began_at: Instant,
    date: SystemTime,
}

impl Hub {
    pub fn new(agent: String, held: Vec<Outgoing>, now: Instant) -> Self {
        Self {
            agent,
            keep: Keep::new(now),
            line: Line::default(),
            messages: Messages::new(held, now),
            rows: Rows::default(),
            turn: None,
            past: HashMap::new(),
            awaited: None,
            given: HashSet::new(),
            stopped: HashSet::new(),
            hushed_at: None,
            asked: HashSet::new(),
            settles_at: None,
            heard_at: now,
            tries_at: None,
            began_at: now,
            date: SystemTime::UNIX_EPOCH,
        }
    }

    fn read(&mut self, now: Instant) -> Option<Act> {
        self.rows
            .ask(now)
            .then(|| Act::read(Ask::Rows, Rows::target(&self.agent)))
    }

    fn can_send(&self) -> bool {
        self.line.confirms() && self.rows.is_known
    }

    /// The connection is gone.
    fn loses(&mut self, now: Instant) -> Option<Act> {
        let was_connected = self.line.features.is_some();
        self.line.lose();
        self.settles_at = None;
        if let Some(turn) = &mut self.turn {
            turn.is_behind = true;
            if let Stage::Sent { .. } = turn.stage {
                turn.stage = Stage::Doubted { since: now };
                turn.message.out.tried = true;
                self.line.let_go(&turn.reference);
            }
        }
        was_connected.then_some(Act::Tell(Event::Lost))
    }

    fn leaves(&mut self, now: Instant) -> Vec<Act> {
        self.keep.leave(now);
        [Act::Shut].into_iter().chain(self.loses(now)).collect()
    }

    fn hears(&mut self, text: &str, now: Instant) -> Vec<Act> {
        self.keep.heard(now);
        let Ok(said) = serde_json::from_str::<Frame>(text) else {
            return Vec::new();
        };
        let reference = said.turn_ref.as_deref().unwrap_or_default();
        if self.stopped.contains(reference) {
            let runs_still = said.kind == "turn_snapshot";
            return match runs_still {
                true => vec![Act::Send(cancels(&self.line, &self.agent).to_string())],
                false => Vec::new(),
            };
        }
        let was = self.line.clone();
        if self.line.hear(&said) {
            self.heard_at = now;
        }
        let mut acts = Vec::new();
        match said.kind.as_str() {
            "connected" => acts.push(self.connected(now)),
            "resync" => {
                self.settles_at = Some(now + SETTLES_AFTER);
                if let Some(turn) = &mut self.turn {
                    turn.is_behind = true;
                }
            }
            _ => {}
        }
        let is_ours = self
            .turn
            .as_ref()
            .is_some_and(|turn| turn.reference == reference);
        let word = word_of(&said).filter(|_| is_ours);
        let is_busy = word == Some(Word::Busy);
        if is_ours {
            acts.extend(self.goes_on(&said, word, now));
        }
        acts.extend(self.asks(&said));
        if !is_busy && is_to_read(&was, &self.line, &said) {
            acts.extend(self.read(now));
        }
        self.line
            .turns
            .retain(|_, turn| matches!(turn.state, State::Live | State::Stalled));
        acts
    }

    fn connected(&mut self, now: Instant) -> Act {
        self.keep.is_in();
        self.settles_at = Some(now + SETTLES_AFTER);
        Act::Tell(match self.line.confirms() {
            true => Event::Connected,
            false => Event::TooOld,
        })
    }

    fn asks(&mut self, said: &Frame) -> Option<Act> {
        let what = match said.kind.as_str() {
            "permission_prompt" | "connect_prompt" => self.line.asked?,
            _ => return None,
        };
        let words = said.content.clone().unwrap_or_default();
        let which = said.request_id.clone().unwrap_or_else(|| words.clone());
        self.asked
            .insert(format!("{} {which}", said.kind))
            .then_some(Act::Tell(Event::Asks { what, words }))
    }

    /// The workspace `said` something of the turn under way, which means
    /// `word` for its message.
    fn goes_on(&mut self, said: &Frame, word: Option<Word>, now: Instant) -> Vec<Act> {
        let Some(mut turn) = self.turn.take_if(|turn| turn.refused.is_none()) else {
            return Vec::new();
        };
        if let Stage::Sent { is_heard, .. } = &mut turn.stage {
            *is_heard = true;
        }
        let is_kept = turn.stage == Stage::Kept;
        let mut acts = Vec::new();
        match word {
            None => {}
            Some(Word::Busy) => {
                self.line.let_go(&turn.reference);
                self.tries_at = Some(now + BUSY_FOR);
                turn.message.out.tried = false;
                acts.extend(turn.message.is_busy().map(Act::Tell));
                self.messages.put_back(turn.message);
                return acts;
            }
            Some(Word::Lost) => {
                turn.is_behind = true;
                self.line.is_settled = false;
                self.settles_at = Some(now + SETTLES_AFTER);
                if !is_kept {
                    turn.message.out.tried = true;
                    turn.stage = Stage::Doubted { since: now };
                }
            }
            Some(Word::Refused(why)) if is_kept => {
                let id = turn.message.id();
                self.past.insert(id, Past::Over);
                acts.push(Act::Tell(Event::Failed { id, why }));
                return acts;
            }
            // It may have failed after it was kept, which only the
            // conversation says.
            Some(Word::Refused(why)) => {
                self.line.let_go(&turn.reference);
                turn.message.out.tried = true;
                turn.stage = Stage::Doubted { since: now };
                turn.is_behind = true;
                turn.refused = Some(why);
                self.turn = Some(turn);
                acts.extend(self.read(now));
                return acts;
            }
            Some(Word::Begun | Word::Ended | Word::Command) => {
                acts.extend(self.is_kept(&mut turn, now));
                acts.extend(turn.hears(said, now));
            }
        }
        match word_ends(said) {
            Some(End::Whole) if turn.is_behind => {
                turn.over_at = Some(now);
                self.turn = Some(turn);
            }
            Some(how) => acts.extend(self.ends(turn, how)),
            None => self.turn = Some(turn),
        }
        acts
    }

    fn is_kept(&mut self, turn: &mut Turn, now: Instant) -> Vec<Act> {
        if turn.stage == Stage::Kept {
            return Vec::new();
        }
        turn.stage = Stage::Kept;
        self.messages.is_kept(turn.message.out.clone());
        let id = turn.message.id();
        [
            Some(Event::Kept { id }),
            turn.reply.clock.comes_to(Step::Kept, now),
        ]
        .into_iter()
        .flatten()
        .map(Act::Tell)
        .collect()
    }

    /// `turn` is over: one that said nothing is answered later, if at all.
    fn ends(&mut self, turn: Turn, how: End) -> Vec<Act> {
        let id = turn.message.id();
        let how = match how {
            End::Whole if !turn.reply.speech.has_words() => End::Later,
            how => how,
        };
        self.line.let_go(&turn.reference);
        let past = match how {
            End::Later => {
                self.awaited = Some(turn.reply.clock);
                Past::Awaited
            }
            _ => Past::Over,
        };
        self.past.insert(id, past);
        self.given.extend(turn.reply_id);
        vec![Act::Tell(Event::Ended { id, how })]
    }

    fn stops(&mut self, now: Instant) -> Vec<Act> {
        let is_connected = self.line.features.is_some();
        let mut acts = Vec::new();
        let runs = self
            .line
            .live()
            .any(|live| !live.is_empty() || self.awaited.is_some());
        if is_connected && (runs || self.turn.is_some()) {
            acts.push(Act::Send(cancels(&self.line, &self.agent).to_string()));
        }
        let references: Vec<String> = self.line.turns.keys().cloned().collect();
        for reference in references {
            self.line.let_go(&reference);
            if !reference.is_empty() {
                self.stopped.insert(reference);
            }
        }
        self.past.values_mut().for_each(|past| *past = Past::Over);
        self.awaited = None;
        self.hushed_at = Some(now);
        if let Some(mut turn) = self.turn.take() {
            let id = turn.message.id();
            self.stopped.insert(turn.reference.clone());
            match turn.stage {
                Stage::Doubted { .. } => {
                    turn.is_stopped = true;
                    self.turn = Some(turn);
                }
                Stage::Sent { .. } | Stage::Kept => {
                    self.past.insert(id, Past::Over);
                    if turn.stage != Stage::Kept {
                        self.messages.is_kept(turn.message.out);
                    }
                    acts.push(Act::Tell(Event::Stopped { id }));
                }
            }
        }
        acts.extend(self.read(now));
        acts
    }

    /// The conversation was read, and has `new` rows.
    fn was_read(&mut self, new: Vec<Row>, now: Instant) -> Vec<Act> {
        let mut acts = self.catches_up(now);
        let read_at = self.rows.read_at();
        let is_hushed = self.hushed_at.is_some();
        self.hushed_at.take_if(|at| read_at >= Some(*at));
        for row in new {
            let is_awaited = match row.answers() {
                None => true,
                Some(asked) => self
                    .past
                    .iter()
                    .any(|(id, past)| *past == Past::Awaited && names(asked, *id)),
            };
            if is_awaited && !is_hushed && row.is_said() && !self.given.contains(&row.id) {
                acts.extend(own_words(self.awaited.as_mut(), row.text(), now));
            }
        }
        acts
    }

    /// Finds out from the conversation, as last read, what became of the
    /// turn under way while nothing was heard of it.
    fn catches_up(&mut self, now: Instant) -> Vec<Act> {
        let Some(mut turn) = self.turn.take_if(|turn| turn.is_behind) else {
            return Vec::new();
        };
        let id = turn.message.id();
        let mut acts = Vec::new();
        if let Stage::Doubted { since } = turn.stage {
            if self.rows.has(id) && turn.is_handed_over {
                self.messages.is_kept(turn.message.out);
                let (past, event) = match turn.is_stopped {
                    true => (Past::Over, Event::Stopped { id }),
                    false => (Past::Awaited, Event::Kept { id }),
                };
                self.past.insert(id, past);
                acts.push(Act::Tell(event));
                return acts;
            } else if self.rows.has(id) {
                acts.extend(self.is_kept(&mut turn, now));
                if turn.is_stopped {
                    self.past.insert(id, Past::Over);
                    acts.push(Act::Tell(Event::Stopped { id }));
                    return acts;
                }
                if let Some(why) = turn.refused {
                    self.past.insert(id, Past::Over);
                    acts.push(Act::Tell(Event::Failed { id, why }));
                    return acts;
                }
            } else if let Some(why) = turn.refused.take_if(|_| self.is_read_since(Some(since))) {
                self.past.insert(id, Past::Over);
                acts.push(Act::Tell(self.messages.is_refused(turn.message.out, why)));
                return acts;
            } else if self.is_nowhere(since) || now >= since + DOUBTED_FOR {
                acts.push(Act::Tell(self.messages.is_unsure(turn.message.out)));
                return acts;
            } else {
                self.turn = Some(turn);
                return acts;
            }
        }
        let answer = self
            .rows
            .answer_to(id, turn.reply_id.as_deref())
            .map(|row| (row.id.clone(), row.has_failed(), row.text().to_owned()));
        let is_live = self.line.live().any(|live| live == turn.reference);
        match answer {
            Some((_, true, why)) => {
                self.line.let_go(&turn.reference);
                self.past.insert(id, Past::Over);
                acts.push(Act::Tell(Event::Failed { id, why }));
            }
            Some((row, false, text)) => {
                self.given.insert(row);
                acts.extend(turn.reply.goes_on(now, |speech| speech.kept_as(&text)));
                self.stopped.insert(turn.reference.clone());
                acts.extend(self.ends(turn, End::Whole));
            }
            None if !is_live && (self.has_settled() || self.is_read_since(turn.over_at)) => {
                let how = match turn.reply.speech.has_words() {
                    true => End::Partial,
                    false => End::Later,
                };
                acts.extend(turn.reply.goes_on(now, |speech| speech.pauses()));
                acts.extend(self.ends(turn, how));
            }
            None => self.turn = Some(turn),
        }
        acts
    }

    /// Whether a message doubted `since` would be in the conversation by the
    /// time it was last read.
    fn is_nowhere(&self, since: Instant) -> bool {
        self.rows
            .read_at()
            .is_some_and(|at| at >= since + KEEPS_WITHIN)
    }

    /// Whether the conversation was read since every turn that runs has said
    /// so.
    fn has_settled(&self) -> bool {
        self.line.is_settled && (self.settles_at.is_none() || self.is_read_since(self.settles_at))
    }

    fn is_read_since(&self, at: Option<Instant>) -> bool {
        at.is_some() && self.rows.read_at() >= at
    }

    /// Sends what is next, once nothing is in its way.
    fn sends(&mut self, now: Instant) -> Vec<Act> {
        let mut acts = Vec::new();
        while self.can_send()
            && self.turn.is_none()
            && !self.line.is_taken()
            && self.tries_at.is_none_or(|at| now >= at)
        {
            let Some(message) = self.messages.take_next() else {
                break;
            };
            acts.extend(match message.out.tried && !message.is_again {
                true => self.looks_for(message, now),
                false => self.sends_one(message, now),
            });
        }
        acts
    }

    /// `message` left the phone before this conversation began: it is looked
    /// for as long as one sent as that began, and never sent again.
    fn looks_for(&mut self, message: Message, now: Instant) -> Vec<Act> {
        self.turn = Some(Turn {
            reference: Uuid::new_v4().to_string(),
            stage: Stage::Doubted {
                since: self.began_at,
            },
            reply: Reply::new(message.clock.clone()),
            message,
            reply_id: None,
            doing: None,
            is_behind: true,
            over_at: None,
            is_stopped: false,
            is_handed_over: true,
            refused: None,
        });
        self.catches_up(now)
    }

    fn sends_one(&mut self, mut message: Message, now: Instant) -> Vec<Act> {
        let date = humantime::format_rfc3339_millis(self.date).to_string();
        let rest = &mut message.out.rest;
        rest.insert("triedAt".into(), date.into());
        rest.entry("after")
            .or_insert_with(|| self.rows.last_id().into());
        let reference = Uuid::new_v4().to_string();
        let frame = sent_as(
            &self.line,
            &self.agent,
            message.id(),
            &message.out.text,
            &reference,
            message.is_spoken,
        );
        self.tries_at = None;
        self.heard_at = now;
        self.line.begin(&reference);
        let mut reply = Reply::new(message.clock.clone());
        let timed = reply.clock.comes_to(Step::Sent, now);
        self.turn = Some(Turn {
            reference,
            stage: Stage::Sent {
                at: now,
                is_heard: false,
            },
            reply,
            message,
            reply_id: None,
            doing: None,
            is_behind: false,
            over_at: None,
            is_stopped: false,
            is_handed_over: false,
            refused: None,
        });
        [Act::Send(frame.to_string())]
            .into_iter()
            .chain(timed.map(Act::Tell))
            .collect()
    }

    /// When the turn under way is to be looked after.
    fn turn_due(&self) -> Option<Instant> {
        let turn = self.turn.as_ref();
        let of_turn = turn.and_then(|turn| match turn.stage {
            Stage::Sent {
                at,
                is_heard: false,
            } => Some(at + UNHEARD_FOR),
            Stage::Doubted { since } if self.is_reading_due(since) => Some(since + KEEPS_WITHIN),
            Stage::Doubted { since } => Some(since + DOUBTED_FOR),
            _ => None,
        });
        let runs = self.line.features.is_some() && self.line.live().next().is_some();
        let quiet = runs.then(|| self.heard_at + QUIET_FOR);
        [of_turn, quiet].into_iter().flatten().min()
    }

    fn is_reading_due(&self, since: Instant) -> bool {
        self.line.features.is_some()
            && !self.is_nowhere(since)
            && !self.rows.is_reading()
            && self.rows.due().is_none()
    }

    fn is_woken(&mut self, now: Instant) -> Vec<Act> {
        let mut acts = Vec::new();
        match self.keep.needs(now) {
            Needs::Nothing => {}
            Needs::Opening => acts.push(Act::Open(path(&self.agent))),
            Needs::Ping => acts.push(Act::Send(PING.to_owned())),
            Needs::Leaving => acts.extend(self.leaves(now)),
        }
        if self.settles_at.is_some_and(|at| now >= at) && !self.line.is_settled {
            self.line.settle();
            acts.extend(self.read(now));
        }
        if self.turn_due().is_some_and(|due| now >= due) {
            match self.turn.as_ref().map(|turn| turn.stage) {
                Some(Stage::Doubted { since }) if now >= since + DOUBTED_FOR => {
                    acts.extend(self.catches_up(now));
                }
                Some(Stage::Doubted { .. }) => acts.extend(self.read(now)),
                _ => acts.extend(self.leaves(now)),
            }
        }
        if self.rows.due().is_some_and(|due| now >= due) {
            acts.extend(self.read(now));
        }
        acts
    }
}

/// How a turn ends with what the workspace `said` of it, if it does.
fn word_ends(said: &Frame) -> Option<End> {
    match (said.kind.as_str(), said.command) {
        ("turn_end", Some(true)) => Some(End::Command),
        ("turn_end", _) => Some(End::Whole),
        _ => None,
    }
}

impl Turn {
    /// Takes in what was `said` of an answer that is being written.
    fn hears(&mut self, said: &Frame, now: Instant) -> Vec<Act> {
        if said.id.is_some() {
            self.reply_id.clone_from(&said.id);
        }
        let content = said.content.as_deref().unwrap_or_default();
        match said.kind.as_str() {
            "stream_start" => self.reply.goes_on(now, |speech| speech.starts()),
            "stream_delta" if !self.is_behind => {
                self.reply.goes_on(now, |speech| speech.adds(content))
            }
            "stream_discard" => self.reply.goes_on(now, |speech| {
                speech.takes_back();
                Vec::new()
            }),
            "stream_end" => self.reply.goes_on(now, |speech| speech.pauses()),
            "message" => self.reply.goes_on(now, |speech| speech.tells(content)),
            "turn_snapshot" => {
                self.is_behind = false;
                let text = said.text.as_deref().unwrap_or_default();
                self.reply.goes_on(now, |speech| speech.stands_at(text))
            }
            "turn_end" if !self.is_behind => self.reply.goes_on(now, |speech| speech.pauses()),
            "tool_start" => {
                let mut acts = match self.is_behind {
                    true => Vec::new(),
                    false => self.reply.goes_on(now, |speech| speech.pauses()),
                };
                let doing = tool_name(content);
                if !doing.is_empty() && self.doing.as_deref() != Some(&doing) {
                    self.doing = Some(doing.clone());
                    acts.push(Act::Tell(Event::Working { doing }));
                }
                acts
            }
            _ => Vec::new(),
        }
    }
}

/// A tool's name, from the line a turn shows it by: `exec.run: Lists files`,
/// to which a heartbeat adds ` · 12s`.
fn tool_name(line: &str) -> String {
    let name = line.split_once(": ").map_or(line, |(name, _)| name);
    name.split_once(" · ")
        .map_or(name, |(name, _)| name)
        .trim()
        .to_owned()
}

impl Talk for Hub {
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
                let lost = self.loses(now);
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
                Came::None => self.catches_up(now),
                Came::Failed => Vec::new(),
            },
            Input::Answered(..) | Input::Woken => Vec::new(),
        };
        acts.extend(self.is_woken(now));
        self.messages.stuck_since = match self.can_send() {
            true => None,
            false => self.messages.stuck_since.or(Some(now)),
        };
        acts.extend(self.messages.expire(now).into_iter().map(Act::Tell));
        acts.extend(self.sends(now));
        acts
    }

    fn due(&self) -> Option<Instant> {
        let settles = self.settles_at.filter(|_| !self.line.is_settled);
        let tries = self
            .tries_at
            .filter(|_| self.messages.has_next() && self.can_send() && self.turn.is_none());
        [
            self.keep.due(),
            settles,
            tries,
            self.turn_due(),
            self.rows.due(),
            self.messages.due(None),
        ]
        .into_iter()
        .flatten()
        .min()
    }

    /// The page looks for one that was typed itself, before it sends it again.
    fn outbox(&self) -> Vec<Outgoing> {
        let under_way = self
            .turn
            .as_ref()
            .filter(|turn| turn.stage != Stage::Kept)
            .map(|turn| Outgoing {
                state: match turn.message.is_spoken {
                    true => Standing::Unsure,
                    false => Standing::Waiting,
                },
                tried: true,
                ..turn.message.out.clone()
            });
        self.messages.as_outbox(under_way)
    }

    fn closes(&mut self) -> Vec<Outgoing> {
        self.messages.close();
        self.outbox()
    }
}
