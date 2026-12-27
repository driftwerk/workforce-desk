//! A conversation at a workspace, over its own connection.

use std::time::{Duration, SystemTime};

use tokio::time::Instant;
use uuid::Uuid;

use crate::base::Base;
use crate::event::{End, Event, OnScreen, Step};
use crate::keep::{Needs, PING};
use crate::line::{Frame, Line, State, Word, cancels, is_to_read, path, sent_as, word_of};
use crate::messages::{Clock, Message, Outgoing, Standing};
use crate::recent::Recent;
use crate::rows::{Came, Row, names};
use crate::talk::{Act, Ask, Input, Reply, Talk, own_words, unread};
use crate::written::Written;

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
/// How long new words wait for a turn to stop that couldn't be asked to.
const STOPS_WITHIN: Duration = Duration::from_secs(3);
const UNTOLD: &str = "Nobody can say whether this was answered.";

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
    answer: Written,
    /// When the workspace said that it is over.
    over_at: Option<Instant>,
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

/// A stop that couldn't be asked for as the person interrupted.
#[derive(Debug, Clone, Copy)]
enum Owed {
    OnceConnected,
    /// What was to stop says by then whether it runs, if it does.
    Until(Instant),
}

/// What becomes of the message that is next.
enum Fate {
    Goes,
    GoneOn,
    Untold,
}

pub struct Hub {
    base: Base,
    line: Line,
    turn: Option<Turn>,
    past: Recent<Uuid, Past>,
    /// The latest message answered in its own time.
    awaited: Option<Clock>,
    /// What answers were kept as that were given already.
    given: Recent<String>,
    /// The turns whose answers were read, of which nothing more is to be heard
    /// unless one says that it runs still.
    finished: Recent<String>,
    /// The turns the person stopped, which are stopped again if they run
    /// still.
    stopped: Recent<String>,
    /// When the person interrupted: what came to the conversation before isn't
    /// said.
    hushed_at: Option<Instant>,
    owed: Option<Owed>,
    asked: Recent<String>,
    settles_at: Option<Instant>,
    heard_at: Instant,
    tries_at: Option<Instant>,
    began_at: Instant,
    date: SystemTime,
}

impl Hub {
    pub fn new(agent: String, held: Vec<Outgoing>, now: Instant) -> Self {
        Self {
            base: Base::new(agent, held, now),
            line: Line::default(),
            turn: None,
            past: Recent::default(),
            awaited: None,
            given: Recent::default(),
            finished: Recent::default(),
            stopped: Recent::default(),
            hushed_at: None,
            owed: None,
            asked: Recent::default(),
            settles_at: None,
            heard_at: now,
            tries_at: None,
            began_at: now,
            date: SystemTime::UNIX_EPOCH,
        }
    }

    fn can_send(&self) -> bool {
        self.line.confirms() && self.base.rows.is_known
    }

    /// The connection is gone.
    fn loses(&mut self, now: Instant) -> Option<Act> {
        let was_connected = self.line.features.is_some();
        self.line.lose();
        self.owed = self.owed.map(|_| Owed::OnceConnected);
        self.settles_at = None;
        if let Some(turn) = &mut self.turn {
            turn.answer.is_behind = true;
            if let Stage::Sent { .. } = turn.stage {
                turn.stage = Stage::Doubted { since: now };
                turn.message.out.tried = true;
                self.line.let_go(&turn.reference);
            }
        }
        was_connected.then_some(Act::Tell(Event::Lost))
    }

    fn leaves(&mut self, now: Instant) -> Vec<Act> {
        let left = self.base.leaves(now);
        left.into_iter().chain(self.loses(now)).collect()
    }

    fn hears(&mut self, text: &str, now: Instant) -> Vec<Act> {
        self.base.keep.heard(now);
        let said = match serde_json::from_str::<Frame>(text) {
            Ok(said) => said,
            Err(e) => {
                unread("a frame", &e);
                return Vec::new();
            }
        };
        let reference = said.turn_ref.as_deref().unwrap_or_default();
        let runs_still = said.kind == "turn_snapshot";
        if runs_still {
            self.finished.forget(reference);
        }
        let is_stopped = self.stopped.contains(reference);
        if is_stopped && (runs_still || said.is_end()) {
            self.owed = None;
        }
        if is_stopped && runs_still {
            return vec![Act::Send(cancels(&self.line, &self.base.agent).to_string())];
        }
        if is_stopped || self.finished.contains(reference) {
            return match said.is_end() {
                true => self.base.read(now).into_iter().collect(),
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
                    turn.answer.is_behind = true;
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
            acts.extend(self.base.read(now));
        }
        self.line
            .turns
            .retain(|_, turn| matches!(turn.state, State::Live | State::Stalled));
        acts
    }

    fn connected(&mut self, now: Instant) -> Act {
        self.base.keep.is_in();
        self.owed = self.owed.map(|_| Owed::Until(now + STOPS_WITHIN));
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
            .then(|| {
                Act::Tell(Event::Asks {
                    what,
                    tool: None,
                    words: OnScreen::new(words),
                })
            })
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
                self.base.messages.put_back(turn.message);
                return acts;
            }
            Some(Word::Lost) => {
                turn.answer.is_behind = true;
                self.line.is_settled = false;
                self.settles_at = Some(now + SETTLES_AFTER);
                if !is_kept {
                    turn.message.out.tried = true;
                    turn.stage = Stage::Doubted { since: now };
                }
            }
            Some(Word::Refused(why)) if is_kept => {
                let id = turn.message.id();
                self.past.put(id, Past::Over);
                acts.push(Act::Tell(Event::Failed { id, why }));
                return acts;
            }
            // It may have failed after it was kept, which only the
            // conversation says.
            Some(Word::Refused(why)) => {
                self.line.let_go(&turn.reference);
                turn.message.out.tried = true;
                turn.stage = Stage::Doubted { since: now };
                turn.answer.is_behind = true;
                turn.refused = Some(why);
                self.turn = Some(turn);
                acts.extend(self.base.read(now));
                return acts;
            }
            Some(Word::Begun | Word::Ended | Word::Command) => {
                acts.extend(self.is_kept(&mut turn, now));
                acts.extend(turn.answer.hears(said, now));
            }
        }
        match word_ends(said) {
            Some(End::Whole) if turn.answer.is_behind => {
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
        self.base.messages.is_kept(turn.message.clone());
        let id = turn.message.id();
        [
            Some(Event::Kept { id }),
            turn.answer.reply.clock.comes_to(Step::Kept, now),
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
            End::Whole if !turn.answer.reply.speech.has_words() => End::Later,
            how => how,
        };
        self.line.let_go(&turn.reference);
        let past = match how {
            End::Later => {
                self.awaited = Some(turn.answer.reply.clock);
                Past::Awaited
            }
            _ => Past::Over,
        };
        self.past.put(id, past);
        if let Some(kept) = turn.answer.id {
            self.given.insert(kept);
        }
        vec![Act::Tell(Event::Ended { id, how })]
    }

    fn stops(&mut self, now: Instant) -> Vec<Act> {
        let is_connected = self.line.features.is_some() && !self.base.keep.is_silent(now);
        let mut acts = Vec::new();
        let runs = self
            .line
            .live()
            .any(|live| !live.is_empty() || self.awaited.is_some());
        match runs || self.turn.is_some() {
            true if is_connected => {
                acts.push(Act::Send(cancels(&self.line, &self.base.agent).to_string()));
            }
            true => self.owed = Some(Owed::OnceConnected),
            false => {}
        }
        let references: Vec<String> = self.line.turns.keys().cloned().collect();
        for reference in references {
            self.line.let_go(&reference);
            if !reference.is_empty() {
                self.stopped.insert(reference);
            }
        }
        self.past.values_mut().for_each(|past| *past = Past::Over);
        for id in self.base.messages.theirs() {
            self.past.put(id, Past::Over);
        }
        self.awaited = None;
        self.hushed_at = Some(now);
        if let Some(turn) = self.turn.take() {
            let id = turn.message.id();
            self.past.put(id, Past::Over);
            // Whether it is kept is found out as the conversation is read.
            if turn.stage != Stage::Kept {
                self.base.messages.is_unsure(turn.message);
            }
            self.stopped.insert(turn.reference);
            acts.push(Act::Tell(match is_connected {
                true => Event::Stopped { id },
                false => Event::NotStopped { id },
            }));
        }
        acts.extend(self.base.read(now));
        acts
    }

    /// The conversation was read, and has `new` rows.
    fn was_read(&mut self, new: Vec<Row>, now: Instant) -> Vec<Act> {
        let mut acts = self.finds(now);
        acts.extend(self.catches_up(now));
        let read_at = self.base.rows.read_at();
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
            if !is_awaited || is_hushed || !row.is_said() || self.given.contains(&row.id) {
                continue;
            }
            let asked = self.awaited.as_mut().filter(|_| !row.is_aside());
            acts.extend(own_words(asked, row.text(), now));
            self.given.insert(row.id);
        }
        acts
    }

    /// Settles what was given up and is in the conversation after all.
    fn finds(&mut self, now: Instant) -> Vec<Act> {
        let rows = &self.base.rows;
        let found = self.base.messages.found(|id| rows.has(id));
        found
            .into_iter()
            .flat_map(|message| self.is_found(message, now))
            .collect()
    }

    fn is_found(&mut self, message: Message, now: Instant) -> Vec<Act> {
        let id = message.id();
        let kept = Act::Tell(Event::Kept { id });
        if self.past.get(&id) == Some(&Past::Over) {
            return vec![kept];
        }
        let mut reply = Reply::new(message.clock);
        let answer = self.base.rows.answer_to(id, None).cloned();
        let Some(row) = answer else {
            self.past.put(id, Past::Awaited);
            self.awaited.get_or_insert(reply.clock);
            return vec![kept];
        };
        self.past.put(id, Past::Over);
        if self.base.rows.was_before(&row) {
            return vec![kept];
        }
        let text = row.text().to_owned();
        let (said, ends) = match row.has_failed() {
            true => (Vec::new(), Event::Failed { id, why: text }),
            false => (
                reply.goes_on(now, |speech| speech.kept_as(&text)),
                Event::Ended {
                    id,
                    how: End::Whole,
                },
            ),
        };
        self.given.insert(row.id);
        [kept]
            .into_iter()
            .chain(said)
            .chain([Act::Tell(ends)])
            .collect()
    }

    /// Finds out from the conversation, as last read, what became of the
    /// turn under way while nothing was heard of it.
    fn catches_up(&mut self, now: Instant) -> Vec<Act> {
        let Some(mut turn) = self.turn.take_if(|turn| turn.answer.is_behind) else {
            return Vec::new();
        };
        let id = turn.message.id();
        let mut acts = Vec::new();
        if let Stage::Doubted { since } = turn.stage {
            if self.base.rows.has(id) && turn.is_handed_over {
                self.base.messages.is_kept(turn.message);
                self.past.put(id, Past::Awaited);
                acts.push(Act::Tell(Event::Kept { id }));
                return acts;
            } else if self.base.rows.has(id) {
                acts.extend(self.is_kept(&mut turn, now));
                if let Some(why) = turn.refused {
                    self.past.put(id, Past::Over);
                    acts.push(Act::Tell(Event::Failed { id, why }));
                    return acts;
                }
            } else if let Some(why) = turn.refused.take_if(|_| self.is_read_since(Some(since))) {
                self.past.put(id, Past::Over);
                acts.push(Act::Tell(self.base.messages.is_refused(turn.message, why)));
                return acts;
            } else if self.is_nowhere(since)
                && turn.is_handed_over
                && turn.message.out.again.is_some()
            {
                turn.message.out.tried = false;
                self.base.messages.put_back(turn.message);
                return acts;
            } else if self.is_nowhere(since) || now >= since + DOUBTED_FOR {
                acts.push(Act::Tell(self.base.messages.is_unsure(turn.message)));
                return acts;
            } else {
                self.turn = Some(turn);
                return acts;
            }
        }
        let answer = self
            .base
            .rows
            .answer_to(id, turn.answer.id.as_deref())
            .map(|row| (row.id.clone(), row.has_failed(), row.text().to_owned()));
        let is_live = self.line.live().any(|live| live == turn.reference);
        match answer {
            Some((_, true, why)) => {
                self.line.let_go(&turn.reference);
                self.past.put(id, Past::Over);
                acts.push(Act::Tell(Event::Failed { id, why }));
            }
            Some((row, false, text)) => {
                self.given.insert(row);
                acts.extend(
                    turn.answer
                        .reply
                        .goes_on(now, |speech| speech.kept_as(&text)),
                );
                self.finished.insert(turn.reference.clone());
                acts.extend(self.ends(turn, End::Whole));
            }
            None if !is_live && (self.has_settled() || self.is_read_since(turn.over_at)) => {
                let how = match turn.answer.reply.speech.has_words() {
                    true => End::Partial,
                    false => End::Later,
                };
                acts.extend(turn.answer.reply.goes_on(now, |speech| speech.pauses()));
                acts.extend(self.ends(turn, how));
            }
            None => self.turn = Some(turn),
        }
        acts
    }

    /// Whether a message doubted `since` would be in the conversation by the
    /// time it was last read.
    fn is_nowhere(&self, since: Instant) -> bool {
        self.base
            .rows
            .read_at()
            .is_some_and(|at| at >= since + KEEPS_WITHIN)
    }

    /// Whether the conversation was read since every turn that runs has said
    /// so.
    fn has_settled(&self) -> bool {
        self.line.is_settled && (self.settles_at.is_none() || self.is_read_since(self.settles_at))
    }

    fn is_read_since(&self, at: Option<Instant>) -> bool {
        at.is_some() && self.base.rows.read_at() >= at
    }

    /// Sends what is next, once nothing is in its way.
    fn sends(&mut self, now: Instant) -> Vec<Act> {
        let mut acts = Vec::new();
        while self.can_send()
            && self.turn.is_none()
            && !self.line.is_taken()
            && self.owed.is_none()
            && self.tries_at.is_none_or(|at| now >= at)
        {
            let next = self.base.messages.next();
            let Some(fate) = next.and_then(|next| self.fate_of(next)) else {
                break;
            };
            let Some(message) = self.base.messages.take_next() else {
                break;
            };
            match fate {
                Fate::GoneOn => acts.push(Act::Tell(Event::GoneOn { id: message.id() })),
                Fate::Untold => acts.push(Act::Tell(
                    self.base.messages.is_refused(message, UNTOLD.to_owned()),
                )),
                Fate::Goes if message.out.tried && !message.is_again => {
                    acts.extend(self.looks_for(message, now));
                }
                Fate::Goes => acts.extend(self.sends_one(message, now)),
            }
        }
        acts
    }

    /// What is to become of `next`: one that goes again for another only goes
    /// while nobody answers that. None while that can't be told yet.
    fn fate_of(&self, next: &Message) -> Option<Fate> {
        let Some(asked) = next.out.again.as_ref().filter(|_| !next.out.tried) else {
            return Some(Fate::Goes);
        };
        let rows = &self.base.rows;
        if rows.is_unreadable() {
            return Some(Fate::Untold);
        }
        let is_known =
            self.line.is_idle() && self.has_settled() && !rows.is_reading() && rows.due().is_none();
        is_known.then(|| match rows.is_unanswered(asked) {
            true => Fate::Goes,
            false => Fate::GoneOn,
        })
    }

    /// `message` left the phone before this conversation began: it is looked
    /// for as long as one sent as that began, and never sent again.
    fn looks_for(&mut self, message: Message, now: Instant) -> Vec<Act> {
        let mut answer = Written::new(Reply::new(message.clock.clone()));
        answer.is_behind = true;
        self.turn = Some(Turn {
            reference: Uuid::new_v4().to_string(),
            stage: Stage::Doubted {
                since: self.began_at,
            },
            answer,
            message,
            over_at: None,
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
            .or_insert_with(|| self.base.rows.last_shown().flatten().into());
        let reference = Uuid::new_v4().to_string();
        let frame = sent_as(
            &self.line,
            &self.base.agent,
            message.id(),
            (&message.out.text, &message.out.files),
            &reference,
            message.is_spoken,
        );
        self.base.rows.sends(message.id());
        self.past.forget(&message.id());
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
            answer: Written::new(reply),
            message,
            over_at: None,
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
            && !self.base.rows.is_reading()
            && self.base.rows.due().is_none()
    }

    fn is_woken(&mut self, now: Instant) -> Vec<Act> {
        let mut acts = Vec::new();
        match self.base.keep.needs(self.base.messages.has_next(), now) {
            Needs::Nothing => {}
            Needs::Opening => acts.push(Act::Open(path(&self.base.agent))),
            Needs::Ping => acts.push(Act::Send(PING.to_owned())),
            Needs::Leaving => acts.extend(self.leaves(now)),
        }
        self.owed
            .take_if(|owed| matches!(owed, Owed::Until(at) if now >= *at));
        if self.settles_at.is_some_and(|at| now >= at) && !self.line.is_settled {
            self.line.settle();
            acts.extend(self.base.read(now));
        }
        if self.turn_due().is_some_and(|due| now >= due) {
            match self.turn.as_ref().map(|turn| turn.stage) {
                Some(Stage::Doubted { since }) if now >= since + DOUBTED_FOR => {
                    acts.extend(self.catches_up(now));
                }
                Some(Stage::Doubted { .. }) => acts.extend(self.base.read(now)),
                _ => acts.extend(self.leaves(now)),
            }
        }
        if self.base.rows.due().is_some_and(|due| now >= due) {
            acts.extend(self.base.read(now));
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

impl Talk for Hub {
    fn takes(&mut self, input: Input, now: Instant, date: SystemTime) -> Vec<Act> {
        self.date = date;
        let mut acts = match self.base.takes(input, now) {
            Input::Say(mut message) => {
                if let Some(last) = self.base.rows.last_shown() {
                    let rest = &mut message.out.rest;
                    rest.entry("after").or_insert_with(|| last.into());
                }
                self.base.messages.say(message);
                Vec::new()
            }
            Input::Stop => self.stops(now),
            Input::Opened => {
                self.base.keep.opened(now);
                Vec::new()
            }
            Input::Shut { is_refused, .. } => {
                let lost = self.loses(now);
                let refused = self.base.is_shut(is_refused, now);
                lost.into_iter().chain(refused).collect()
            }
            Input::Awake => self.leaves(now),
            Input::Heard(text) => self.hears(&text, now),
            Input::Answered(Ask::Rows, answer) => match self.base.rows.came(answer, now) {
                Came::Read(new) => self.was_read(new, now),
                Came::None => self.catches_up(now),
                Came::Failed => Vec::new(),
            },
            Input::Answered(..) | Input::Woken => Vec::new(),
        };
        acts.extend(self.is_woken(now));
        acts.extend(self.base.expires(self.can_send(), now));
        self.base
            .messages
            .free(|out| out.tried || out.is_recent(date));
        acts.extend(self.sends(now));
        acts
    }

    fn due(&self) -> Option<Instant> {
        let settles = self.settles_at.filter(|_| !self.line.is_settled);
        let owed = match self.owed {
            Some(Owed::Until(at)) => Some(at),
            _ => None,
        };
        let tries = self
            .tries_at
            .filter(|_| self.base.messages.has_next() && self.can_send() && self.turn.is_none());
        [
            self.base.keep.due(self.base.messages.has_next()),
            settles,
            owed,
            tries,
            self.turn_due(),
            self.base.rows.due(),
            self.base.messages.due(None),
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
        self.base.messages.as_outbox(under_way)
    }

    fn closes(&mut self) -> Vec<Outgoing> {
        self.base.messages.close();
        self.outbox()
    }
}
