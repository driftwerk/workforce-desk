//! What a conversation does about all that happens in it. It holds no sound,
//! no connection and no clock.

use std::collections::HashSet;
use std::time::Duration;

use desk_mobile_sound::{Mode, State};
use desk_mobile_talk::{Asked, By, End as Ends, Event, Outgoing};
use desk_voice::personal::Thresholds;
use desk_voice::{ListenMode, Made, StopReason};
use serde::{Deserialize, Serialize};
use tokio::time::Instant;
use uuid::Uuid;

use crate::cloud::Lacks;
use crate::queue::{Queue, Rank, Say, Whose};
use crate::times::{Times, Timing, millis};
use crate::turn::{Stage, Turn};
use crate::view::{
    Connection, End, Everyone, Heard, Interrupts, Microphone, Phase, Reason, View, Waits,
};
use crate::words::{self, Meaning, meaning};

/// How long after an interruption that came to nothing Desk goes on, and after
/// it was asked to wait.
const GOES_ON_AFTER: Duration = Duration::from_secs(1);
const WAITS_FOR: Duration = Duration::from_secs(10);
/// How long a lost connection goes unsaid, and how long it is waited for.
const LOST_AFTER: Duration = Duration::from_secs(5);
const LOST_FOR: Duration = Duration::from_secs(5 * 60);
/// How long what someone said may take to come to anything.
const HEARD_WITHIN: Duration = Duration::from_secs(10);
/// How long the person may hold to talk.
const HOLD_FOR: Duration = Duration::from_secs(60);
/// How long neither the person nor Desk need say anything.
const IDLE_FOR: Duration = Duration::from_secs(15 * 60);
/// How long what is said at the end may take.
const ENDS_WITHIN: Duration = Duration::from_secs(5);
/// After a pause longer than this, an answer of more than so many letters,
/// about half a minute, isn't read out.
const LONG_PAUSE: Duration = Duration::from_secs(2 * 60);
const LONG_ANSWER: usize = 450;
/// How often in a row the person is asked to say it again.
const ASKED_AGAIN: usize = 2;
/// How many messages that are over are remembered.
const REMEMBERED: usize = 50;

#[derive(Debug, Clone)]
pub enum Input {
    Talk(Event),
    Voice(Voice),
    Sound(State),
    Person(Person),
    Heat(Heat),
    /// Whether only the person can be listened to where the phone is now, and
    /// how they are told from others.
    Knows(Result<Thresholds, Everyone>),
    /// Why the built-in voice reads, or that it needn't any more.
    Lacks(Option<Lacks>),
    /// The voice is loaded, and whether it can tell the person from others.
    Ready {
        judges: bool,
    },
    /// It can't be.
    NoVoice,
    /// The voice is gone, with what it had yet to make out.
    Gone,
    /// It is gone, and made out all that it heard.
    HeardOut,
    /// The person let the place go.
    Removed,
    /// The messages as they stand, and whether this phone could keep them.
    Messages(Vec<Outgoing>, bool),
    /// Time has passed.
    Woken,
}

/// What the voice heard, and how it is with what it was given to say.
#[derive(Debug, Clone, PartialEq)]
pub enum Voice {
    /// Someone began to talk, or stopped.
    Hears(bool),
    Early(String),
    Said(Uuid, String, Option<Spoken>),
    /// What was said came to nothing.
    Unclear,
    /// Whose voice it is can't be told in time, so what was said went unheard.
    Lost,
    /// It wasn't the person who talked, or they pressed to and said nothing.
    Nothing,
    Speaks {
        lag: Duration,
        made: Option<Made>,
    },
    Spoke,
    Stopped(StopReason),
    Dropped(usize),
    /// The sound cut short what the voice said, and it goes on once it can.
    Cut,
}

/// How long after the person stopped talking what they said was known; none
/// where they said themselves when they had, by letting go.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Spoken {
    pub words: Duration,
    pub decided: Duration,
    pub judged: Option<Duration>,
    pub ago: Duration,
}

/// What the person asks for on the screen.
#[derive(Debug, Clone, PartialEq)]
pub enum Person {
    End,
    Interrupt,
    Mute(bool),
    CarryOn,
    Hold(bool),
    /// They hold no longer, and what they said since they did isn't wanted.
    LetGo,
    Listen(Listening),
    Typed(Outgoing),
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Listening {
    #[default]
    Open,
    /// Only while the person holds to talk.
    Held,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Heat {
    #[default]
    Fine,
    Serious,
    Critical,
}

/// What is done about it, in order.
#[derive(Debug, Clone, PartialEq)]
pub enum Act {
    /// Sends what the person said.
    Say(Uuid, String),
    /// Sends what they typed.
    Type(Outgoing),
    /// Leaves what they said to them, as not sent.
    Leave(String),
    /// Has the agent stop.
    Stop,
    /// Gives the voice something to say, and whose words they are.
    Speak(Say, Whose),
    /// Has the voice drop all it was given.
    Hush,
    /// Whether the voice is given what the microphone hears.
    Hear(bool),
    Mode(ListenMode),
    /// Hears only the person, judged by these, or with none everyone.
    Judge(Option<Thresholds>),
    Hold(bool),
    /// No longer holds, and drops what was held.
    LetGo,
    Mute(bool),
    CarryOn,
    Time(Times),
    End,
}

/// The person's turn to talk: until what they say is known whole.
#[derive(Debug, Default)]
struct Talking {
    so_far: String,
    /// When they were last heard to stop.
    quiet_at: Option<Instant>,
    /// It is left to them, whole: a call cut it short, or they held for too
    /// long.
    is_left: bool,
}

/// A turn whose words didn't come in time, and what becomes of them if they
/// come yet. They are never sent.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
enum GivenUp {
    #[default]
    No,
    /// What was known of it was left to the person: the rest comes to nothing.
    Known,
    /// Nothing was known of it: it is left to the person.
    Unknown,
}

/// What becomes of a hold that the conversation's end was the end of. The voice
/// answers in turn, so what was held is the last it makes out.
#[derive(Debug, Default, PartialEq)]
enum LastHold {
    /// There was none, or it is left to the person as all else they said.
    #[default]
    Left,
    /// It is left to them, unless they take it back yet.
    MayBeTakenBack,
    /// It comes to nothing. This is what was made out last, which is it unless
    /// more comes.
    TakenBack(Option<String>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Course {
    Goes,
    /// Desk says why it ends, until then at the latest.
    Ends(End, Instant),
    Over(End),
}

pub struct Loop {
    place: Uuid,
    agent: String,
    /// Whether only the person can be listened to, for all that the setup says.
    knows: Result<Thresholds, Everyone>,
    /// The voice can tell the person from others.
    judges: bool,
    /// That fell behind: it isn't trusted again here.
    is_behind: bool,
    heat: Heat,
    /// Only the person was listened to and can't be any more, so nobody is but
    /// while they hold to talk.
    is_put_off: bool,
    course: Course,
    is_ready: bool,
    sound: State,
    paused_at: Option<Instant>,
    lost_at: Option<Instant>,
    was_connected: bool,
    mode: Listening,
    /// Since when the person holds to talk.
    held_since: Option<Instant>,
    last_hold: LastHold,
    /// Whether the voice is given what the microphone hears.
    is_hearing: bool,
    /// Whether someone talks.
    hears: bool,
    talking: Option<Talking>,
    given_up: GivenUp,
    /// The person cut Desk short, and what they said isn't known yet or came
    /// to nothing.
    is_interrupted: bool,
    goes_on_at: Option<Instant>,
    /// The voice was told to drop what it has, and hasn't said that it did.
    is_hushing: bool,
    queue: Queue,
    turns: Vec<Turn>,
    spoke_at: Instant,
    once: HashSet<&'static str>,
    asked_again: usize,
    heard: Option<Heard>,
    doing: Option<String>,
    asks: Vec<Waits>,
    notice: Option<String>,
    lacks: Option<Lacks>,
    messages: Vec<Outgoing>,
    acts: Vec<Act>,
}

impl Loop {
    pub fn new(place: Uuid, agent: &str, mode: Listening, now: Instant) -> Self {
        Self {
            place,
            agent: agent.to_owned(),
            knows: Err(Everyone::Off),
            judges: true,
            is_behind: false,
            heat: Heat::Fine,
            is_put_off: false,
            course: Course::Goes,
            is_ready: false,
            sound: State::Starting,
            paused_at: None,
            lost_at: Some(now),
            was_connected: false,
            mode,
            held_since: None,
            last_hold: LastHold::default(),
            is_hearing: false,
            hears: false,
            talking: None,
            given_up: GivenUp::No,
            is_interrupted: false,
            goes_on_at: None,
            is_hushing: false,
            queue: Queue::default(),
            turns: Vec::new(),
            spoke_at: now,
            once: HashSet::new(),
            asked_again: 0,
            heard: None,
            doing: None,
            asks: Vec::new(),
            notice: None,
            lacks: None,
            messages: Vec::new(),
            acts: Vec::new(),
        }
    }

    pub fn takes(&mut self, input: Input, now: Instant) -> Vec<Act> {
        if let Input::Messages(messages, is_kept) = input {
            self.messages = messages;
            if !is_kept {
                self.notice = Some(words::NOT_KEPT.to_owned());
            }
            return Vec::new();
        }
        match self.course {
            Course::Over(_) => {
                self.meets_after_the_end(input, now);
                return std::mem::take(&mut self.acts);
            }
            Course::Ends(why, _) => self.goes_to_its_end(why, input, now),
            Course::Goes => self.meets(input, now),
        }
        self.passes(now);
        self.gives();
        self.times();
        std::mem::take(&mut self.acts)
    }

    fn meets(&mut self, input: Input, now: Instant) {
        match input {
            Input::Talk(event) => self.is_told(event, now),
            Input::Voice(voice) => self.hears_of(voice, now),
            Input::Sound(state) => self.sounds(state, now),
            Input::Person(asks) => self.is_asked(asks, now),
            Input::Heat(heat) => {
                self.tells_apart(now, |it| it.heat = heat);
                match heat {
                    Heat::Fine => {}
                    Heat::Serious => self.notice = Some(words::IS_HOT.to_owned()),
                    Heat::Critical => self.ends(End::TooHot, words::TOO_HOT, now),
                }
            }
            Input::Knows(knows) => self.tells_apart(now, |it| it.knows = knows),
            Input::Lacks(lacks) => self.lacks = lacks,
            Input::Ready { judges } => {
                self.is_ready = true;
                if let Some(judging) = self.judging() {
                    self.does(Act::Judge(Some(judging)));
                }
                self.tells_apart(now, |it| it.judges = judges);
                // It was so before it could be said.
                if self.knows.is_ok() {
                    self.puts_off(now);
                }
                self.sets_mode();
                self.queue.meanwhile(Say::Tone);
                self.listens(now);
            }
            Input::NoVoice => self.is_over(End::NoVoice, now),
            Input::Gone => self.is_over(End::Failed, now),
            Input::Removed => self.is_over(End::Removed, now),
            Input::HeardOut | Input::Messages(..) | Input::Woken => {}
        }
    }

    /// Only what is being said matters any more, and what the person was
    /// saying.
    fn goes_to_its_end(&mut self, why: End, input: Input, now: Instant) {
        match input {
            Input::Voice(Voice::Spoke) => {
                self.spoke();
                if self.queue.is_empty() {
                    self.is_over(why, now);
                }
            }
            Input::Voice(Voice::Dropped(count)) => self.dropped(count),
            Input::Person(Person::End)
            | Input::Removed
            | Input::Gone
            | Input::Voice(Voice::Cut)
            | Input::Sound(State::Off | State::Paused { .. }) => self.is_over(why, now),
            Input::Sound(state) => self.sound = state,
            input => self.meets_after_the_end(input, now),
        }
    }

    /// Nothing the person said, typed or asked for is lost for its coming as
    /// the conversation ends.
    fn meets_after_the_end(&mut self, input: Input, now: Instant) {
        match input {
            Input::Voice(voice @ (Voice::Hears(_) | Voice::Early(_))) => self.hears_of(voice, now),
            Input::Voice(Voice::Said(_, text, _)) => {
                let is_theirs = self.ends_turn().is_some() && meaning(&text) == Meaning::Message;
                self.made_out(is_theirs.then_some(text));
            }
            Input::Voice(Voice::Nothing | Voice::Lost) => {
                self.talking = None;
                self.made_out(None);
            }
            Input::Voice(Voice::Unclear) => {
                let begun = self.what_was_begun();
                self.made_out(begun);
            }
            Input::Gone | Input::HeardOut => {
                // The last that was made out wasn't what they held, then.
                if matches!(input, Input::Gone) {
                    self.made_out(None);
                }
                let begun = self.what_was_begun();
                self.acts.extend(begun.map(Act::Leave));
            }
            // They let go of it as it ended, though the end was known first.
            Input::Person(asks @ (Person::Hold(false) | Person::LetGo))
                if self.last_hold == LastHold::MayBeTakenBack =>
            {
                self.last_hold = match asks {
                    Person::LetGo => LastHold::TakenBack(None),
                    _ => LastHold::Left,
                };
            }
            Input::Person(Person::Typed(message)) => self.types(message, now),
            Input::Person(Person::Interrupt) => self.does(Act::Stop),
            _ => {}
        }
    }

    /// Leaves the `message` that was made out, if it was one, to the person;
    /// where they took back what they held, only once it is known not to be that.
    fn made_out(&mut self, message: Option<String>) {
        let is_left = match &mut self.last_hold {
            LastHold::TakenBack(last) => std::mem::replace(last, message),
            _ => message,
        };
        self.acts.extend(is_left.map(Act::Leave));
    }

    fn does(&mut self, act: Act) {
        self.acts.push(act);
    }

    // What the person says.

    fn hears_of(&mut self, voice: Voice, now: Instant) {
        match voice {
            Voice::Hears(hears) => {
                self.hears = hears;
                if hears {
                    self.begins_turn();
                }
                if let Some(talking) = &mut self.talking {
                    talking.quiet_at = (!hears).then_some(now);
                }
            }
            Voice::Early(_) if self.given_up != GivenUp::No => {}
            Voice::Early(text) => {
                self.talking
                    .get_or_insert_default()
                    .so_far
                    .clone_from(&text);
                self.heard = Some(Heard {
                    text,
                    is_final: false,
                });
            }
            Voice::Said(id, text, spoken) => self.is_said(id, text, spoken, now),
            Voice::Unclear => self.is_unclear(now),
            Voice::Lost => {
                self.is_nothing(now);
                self.tells_apart(now, |it| it.is_behind = true);
            }
            Voice::Nothing => self.is_nothing(now),
            Voice::Speaks { lag, made } => self.speaks(now + lag, made),
            Voice::Spoke => {
                if self.spoke() {
                    self.spoke_at = now;
                }
            }
            Voice::Stopped(StopReason::Asked) => {}
            Voice::Stopped(StopReason::BargeIn | StopReason::PushToTalk) => {
                self.begins_turn();
                self.is_interrupted = true;
                if let Some(timing) = self.spoken_of().and_then(|turn| turn.timing.as_mut()) {
                    timing.times.is_interrupted = true;
                }
            }
            Voice::Dropped(count) => {
                self.dropped(count);
                // Given just as the person began.
                if self.talking.is_some() {
                    self.hushes();
                }
            }
            Voice::Cut => self.hushes(),
        }
    }

    /// The message whose answer is being said.
    fn spoken_of(&mut self) -> Option<&mut Turn> {
        let id = self.queue.now()?.answers()?;
        self.turn(id)
    }

    fn turn(&mut self, id: Uuid) -> Option<&mut Turn> {
        self.turns.iter_mut().find(|turn| turn.id == id)
    }

    fn speaks(&mut self, heard_at: Instant, made: Option<Made>) {
        if let Some(Timing { ended, times, .. }) =
            self.spoken_of().and_then(|turn| turn.timing.as_mut())
            && times.first_sound.is_none()
        {
            times.first_sound = Some(millis(heard_at.duration_since(*ended)));
            times.voice = made.map(|made| made.by);
            times.made = made.map(|made| millis(made.took));
            let tried = made.and_then(|made| made.tried);
            times.tried = tried.map(|(by, _)| by);
            times.tried_for = tried.map(|(_, took)| millis(took));
        }
    }

    /// Whether what has been said was more than what fills a wait.
    fn spoke(&mut self) -> bool {
        let line = self.queue.said();
        self.is_hushing &= self.queue.is_given();
        line.is_some_and(|line| !line.is_meanwhile)
    }

    fn dropped(&mut self, count: usize) {
        self.is_hushing = false;
        self.queue.dropped(count);
    }

    fn hushes(&mut self) {
        if self.queue.is_given() && !std::mem::replace(&mut self.is_hushing, true) {
            self.does(Act::Hush);
        }
    }

    fn begins_turn(&mut self) -> &mut Talking {
        self.given_up = GivenUp::No;
        let talking = self.talking.get_or_insert_default();
        talking.is_left |= matches!(self.sound, State::Paused { .. });
        talking
    }

    /// The turn whose words are known now; none if they were left to the
    /// person already.
    fn ends_turn(&mut self) -> Option<Talking> {
        match (self.talking.take(), std::mem::take(&mut self.given_up)) {
            (Some(talking), _) => Some(talking),
            (None, GivenUp::Known) => None,
            (None, given_up) => Some(Talking {
                is_left: given_up == GivenUp::Unknown,
                ..Talking::default()
            }),
        }
    }

    /// Someone talked, and it says nothing to the agent: Desk goes on.
    fn is_nothing(&mut self, now: Instant) {
        self.talking = None;
        self.heard = None;
        if self.is_interrupted {
            self.goes_on_at = self.goes_on_at.max(Some(now + GOES_ON_AFTER));
        }
    }

    fn is_unclear(&mut self, now: Instant) {
        self.is_nothing(now);
        self.notice = Some(words::NOT_MADE_OUT.to_owned());
        if self.knows_you() && self.asked_again < ASKED_AGAIN {
            self.asked_again += 1;
            self.queue.push(Rank::First, Whose::Desk, words::SAY_AGAIN);
        }
    }

    fn is_said(&mut self, id: Uuid, text: String, spoken: Option<Spoken>, now: Instant) {
        let speaks = self.is_interrupted || !self.queue.is_empty();
        let works = self.turns.iter().any(|turn| turn.stage != Stage::Over);
        let meaning = match meaning(&text) {
            Meaning::Nothing => return self.is_unclear(now),
            meaning if speaks || works => meaning,
            _ => Meaning::Message,
        };
        let Some(Talking { is_left, .. }) = self.ends_turn() else {
            return;
        };
        self.asked_again = 0;
        self.notice = None;
        self.heard = Some(Heard {
            text: text.clone(),
            is_final: true,
        });
        match meaning {
            Meaning::Wait => self.goes_on_at = Some(now + WAITS_FOR),
            Meaning::Quiet => {
                self.drops();
                let turns = self.turns.iter_mut();
                for turn in turns.filter(|turn| turn.stage != Stage::Over) {
                    turn.is_hushed = true;
                    turn.is_heard_of();
                }
            }
            Meaning::Stop | Meaning::Cancel if works => {
                self.drops();
                self.stops(speaks);
            }
            Meaning::Stop => {
                self.drops();
            }
            Meaning::Nothing | Meaning::Cancel | Meaning::Message => match self.sound {
                State::Running { .. } if !is_left => self.sends(id, text, spoken, now),
                _ => self.leaves(text),
            },
        }
    }

    /// Leaves what the person said to them. What it cut short goes on.
    fn leaves(&mut self, text: String) {
        self.is_interrupted = false;
        self.goes_on_at = None;
        self.does(Act::Leave(text));
        self.says_left();
    }

    fn says_left(&mut self) {
        if matches!(self.sound, State::Running { .. }) {
            self.queue.push(Rank::First, Whose::Desk, words::LEFT);
        }
    }

    fn sends(&mut self, id: Uuid, text: String, spoken: Option<Spoken>, now: Instant) {
        let is_theirs = self.knows_you() || spoken.is_none();
        let is_cut = self.is_interrupted;
        let answered = if is_cut { self.drops() } else { Vec::new() };
        self.goes_on_at = None;
        let runs = |turn: &Turn| turn.stage == Stage::Open && answered.contains(&turn.id);
        let is_running = self.turns.iter().any(runs);
        let do_any_wait = self.turns.iter().any(|turn| turn.stage == Stage::Waits);
        if is_theirs && is_running && !do_any_wait {
            self.stops(true);
        }
        let ago = spoken.map(|spoken| spoken.ago).unwrap_or_default();
        let times = spoken.map_or_else(Times::default, |spoken| Times {
            words: millis(spoken.words),
            decided: millis(spoken.decided),
            judged: spoken.judged.map(millis),
            ..Times::default()
        });
        let ended = now.checked_sub(ago).unwrap_or(now);
        let timing = Timing {
            ended,
            said: now,
            times,
        };
        self.awaits(Turn::new(id, Some(timing)), now);
        self.does(Act::Say(id, text));
    }

    /// One sent again under its id begins anew.
    fn awaits(&mut self, mut turn: Turn, now: Instant) {
        self.turns.retain(|before| before.id != turn.id);
        self.fills_no_wait();
        turn.waits_from(now);
        self.turns.push(turn);
        self.spoke_at = now;
    }

    /// One wait is filled at a time: that of the latest message.
    fn fills_no_wait(&mut self) {
        self.turns.iter_mut().for_each(Turn::is_heard_of);
    }

    /// Says nothing more of what there is to say: the messages it answered.
    fn drops(&mut self) -> Vec<Uuid> {
        let answered = self.queue.clear();
        self.hushes();
        self.is_interrupted = false;
        self.goes_on_at = None;
        for turn in &mut self.turns {
            turn.is_hushed |= answered.contains(&turn.id);
        }
        answered
    }

    /// Stops the agent. They hear that it did, unless Desk `spoke`: it no
    /// longer does.
    fn stops(&mut self, spoke: bool) {
        self.does(Act::Stop);
        for turn in &mut self.turns {
            turn.is_known_stopped |= spoke;
            turn.is_heard_of();
        }
    }

    // What the person asks for on the screen.

    fn is_asked(&mut self, asks: Person, now: Instant) {
        match asks {
            Person::End => self.is_over(End::Asked, now),
            Person::Interrupt => {
                let speaks = self.is_interrupted || !self.queue.is_empty();
                self.drops();
                self.stops(speaks);
            }
            Person::Mute(on) => self.does(Act::Mute(on)),
            Person::CarryOn => self.does(Act::CarryOn),
            Person::Hold(on) => self.holds(on, now),
            Person::LetGo => self.drops_held(now),
            Person::Listen(mode) if mode != self.listening() || self.is_put_off => {
                self.mode = mode;
                self.is_put_off = false;
                match mode {
                    Listening::Open => {
                        self.sets_mode();
                        self.listens(now);
                    }
                    // What was being said ends first, and is sent.
                    Listening::Held => {
                        self.listens(now);
                        self.sets_mode();
                    }
                }
            }
            Person::Listen(_) => {}
            Person::Typed(message) => self.types(message, now),
        }
    }

    fn types(&mut self, message: Outgoing, now: Instant) {
        self.awaits(Turn::new(message.id, None), now);
        self.does(Act::Type(message));
    }

    fn sets_mode(&mut self) {
        self.does(Act::Mode(match self.listening() {
            Listening::Open => ListenMode::Open,
            Listening::Held => ListenMode::Held,
        }));
    }

    fn holds(&mut self, on: bool, now: Instant) {
        let can_hold = self.is_ready && matches!(self.sound, State::Running { muted: false, .. });
        match (on, self.held_since) {
            (true, None) if can_hold => {
                self.held_since = Some(now);
                self.begins_turn().quiet_at = None;
                self.does(Act::Hold(true));
                self.listens(now);
            }
            (false, Some(_)) => self.releases(Act::Hold(false), now),
            _ => {}
        }
    }

    /// They hold no longer, and didn't let go to have it sent.
    fn drops_held(&mut self, now: Instant) {
        if self.held_since.is_some() {
            self.releases(Act::LetGo, now);
        }
    }

    /// The person no longer holds, and the voice is told so by `act`.
    fn releases(&mut self, act: Act, now: Instant) {
        self.held_since = None;
        self.begins_turn().quiet_at = Some(now);
        self.does(act);
        self.listens(now);
        self.opens_again(now);
    }

    // Whom it listens to.

    /// Why everyone is heard; none while only the person is.
    fn everyone(&self) -> Option<Everyone> {
        match self.knows {
            Err(why) => Some(why),
            Ok(_) if !self.judges => Some(Everyone::NotStarted),
            Ok(_) if self.is_behind => Some(Everyone::Behind),
            Ok(_) if self.heat != Heat::Fine => Some(Everyone::TooHot),
            Ok(_) => None,
        }
    }

    fn judging(&self) -> Option<Thresholds> {
        self.knows.ok().filter(|_| self.knows_you())
    }

    fn knows_you(&self) -> bool {
        self.everyone().is_none()
    }

    /// How the person is listened to now, whatever they asked for.
    fn listening(&self) -> Listening {
        match self.is_put_off {
            true => Listening::Held,
            false => self.mode,
        }
    }

    /// Does what follows for whom is listened to of what `changes`. Who was
    /// promised that only they are is never left with everyone heard.
    fn tells_apart(&mut self, now: Instant, changes: impl FnOnce(&mut Self)) {
        let before = self.judging();
        changes(self);
        let judging = self.judging();
        if before == judging {
            return;
        }
        self.puts_off(now);
        self.does(Act::Judge(judging));
        self.opens_again(now);
    }

    /// Listens only while they hold, and says so, if it would hear everyone.
    fn puts_off(&mut self, now: Instant) {
        let is_open = self.is_ready && self.listening() == Listening::Open;
        if let Some(why) = self.everyone().filter(|_| is_open) {
            self.is_put_off = true;
            self.listens(now);
            self.sets_mode();
            self.queue
                .push(Rank::First, Whose::Desk, words::cant_tell(why));
        }
    }

    /// Listens all the while again once only the person is heard, but never
    /// takes the hold away from under what they are saying.
    fn opens_again(&mut self, now: Instant) {
        if self.is_put_off && self.held_since.is_none() && self.knows_you() {
            self.is_put_off = false;
            self.sets_mode();
            self.listens(now);
        }
    }

    // The sound.

    fn sounds(&mut self, state: State, now: Instant) {
        self.sound = state;
        match state {
            State::Off => return self.is_over(End::Asked, now),
            State::Paused { .. } => {
                self.paused_at.get_or_insert(now);
            }
            State::Running { .. } => {
                if let Some(paused_at) = self.paused_at.take() {
                    self.spoke_at = now;
                    self.is_back(now.duration_since(paused_at));
                }
            }
            State::Starting => {}
        }
        if !matches!(state, State::Running { muted: false, .. }) {
            self.drops_held(now);
        }
        self.listens(now);
        if let (State::Paused { .. }, Some(talking)) = (state, &mut self.talking) {
            talking.is_left = true;
        }
    }

    fn is_back(&mut self, after: Duration) {
        let letters = self.queue.agents();
        if after > LONG_PAUSE && letters > LONG_ANSWER {
            self.drops();
            self.queue
                .push(Rank::First, Whose::Desk, words::IN_THE_CHAT);
        } else if letters > 0 {
            self.queue
                .push(Rank::First, Whose::Desk, words::WHERE_WERE_WE);
        }
    }

    fn listens(&mut self, now: Instant) {
        let is_open = self.listening() == Listening::Open || self.held_since.is_some();
        self.hears_them(
            self.course == Course::Goes
                && self.is_ready
                && is_open
                && matches!(self.sound, State::Running { muted: false, .. }),
            now,
        );
    }

    /// As it no longer does, what was being said is over, and soon known.
    fn hears_them(&mut self, on: bool, now: Instant) {
        if std::mem::replace(&mut self.is_hearing, on) == on {
            return;
        }
        self.does(Act::Hear(on));
        if let Some(talking) = self.talking.as_mut().filter(|_| !on) {
            talking.quiet_at.get_or_insert(now);
        }
    }

    // What the agent and its place say.

    fn is_told(&mut self, event: Event, now: Instant) {
        match event {
            Event::Connected => {
                self.lost_at = None;
                self.was_connected = true;
                for says in [words::LOST, words::NOT_REACHED] {
                    if !self.once.contains(says) {
                        continue;
                    }
                    if self.queue.takes_back(says) {
                        self.once.remove(says);
                    } else {
                        self.says_once(words::BACK);
                    }
                }
            }
            Event::Lost => self.lost_at = Some(now),
            Event::RefusesPhone => self.ends(End::RefusesPhone, words::REFUSES_PHONE, now),
            Event::MayNotHear => self.ends(End::MayNotHear, words::MAY_NOT_HEAR, now),
            Event::UpdateDesk => self.ends(End::UpdateDesk, words::UPDATE_DESK, now),
            Event::TooOld => self.ends(End::TooOld, words::TOO_OLD, now),
            Event::Kept { id } => {
                if let Some(turn) = self.turn(id).filter(|turn| turn.stage == Stage::Waits) {
                    turn.stage = Stage::Open;
                }
            }
            Event::Busy { id } => {
                self.comes_to(id, Stage::Waits);
                self.says(words::BUSY);
            }
            Event::Refused { id, why } => {
                self.is_left(id, words::NOT_THERE);
                self.notice = Some(why);
            }
            Event::NotSent { id } => self.is_left(id, words::NOT_THERE),
            Event::Unsure { id } => self.is_left(id, words::UNSURE),
            Event::Paused { id, by, why } => {
                self.comes_to(id, Stage::Waits);
                if by != Some(By::Person) {
                    self.says_once(words::ON_HOLD);
                }
                self.notice = Some(why);
            }
            Event::Resumed { id } => {
                self.fills_no_wait();
                self.known(id).waits_from(now);
                self.notice = None;
            }
            Event::Working { doing } => {
                self.doing = Some(doing);
                self.asks.clear();
            }
            Event::Words { .. } => {}
            Event::Sentence { id: None, text } => {
                self.queue.push(Rank::Last, Whose::Agent(None), &text);
            }
            Event::Sentence { id: Some(id), text } => {
                let turn = self.known(id);
                turn.is_heard_of();
                turn.is_answered = true;
                if !turn.is_hushed {
                    self.queue.push(Rank::InTurn, Whose::Agent(Some(id)), &text);
                }
            }
            Event::Asks { what, tool, words } => {
                self.turns.iter_mut().for_each(Turn::is_heard_of);
                match what {
                    Asked::Approval => self.says(&words::needs_approval(tool.as_deref())),
                    Asked::SignIn => self.says(words::SIGN_IN),
                }
                self.asks.push(Waits { what, words });
            }
            Event::Ended { id, how } => {
                let turn = self.is_done(id);
                match (how, turn.is_hushed, turn.is_answered) {
                    (_, true, _) | (Ends::Whole, _, true) => {}
                    (Ends::Whole, _, false) => self.says(words::NOTHING_TO_READ),
                    (Ends::Partial, ..) => self.says(words::MORE),
                    (Ends::Later, ..) => {
                        self.says_once(words::LATER);
                        self.notice = Some(words::LATER.to_owned());
                    }
                    (Ends::Command, ..) => self.says(words::DONE),
                }
            }
            Event::Failed { id, why } => {
                if !self.is_done(id).is_hushed {
                    self.says(words::FAILED);
                }
                self.notice = Some(why);
            }
            Event::Stopped { id } => {
                if !std::mem::replace(&mut self.is_done(id).is_known_stopped, true) {
                    let turns = self.turns.iter_mut();
                    turns.for_each(|turn| turn.is_known_stopped = true);
                    self.says(words::STOPPED);
                }
            }
            Event::NotStopped { id } => {
                self.is_done(id).is_hushed = true;
                self.says(words::NOT_STOPPED);
            }
            Event::GoneOn { id } => self.turns.retain(|turn| turn.id != id),
            Event::Timed { id, step, after } => {
                if let Some(Timing { ended, said, times }) =
                    self.turn(id).and_then(|turn| turn.timing.as_mut())
                {
                    times.comes_to(step, said.duration_since(*ended) + after);
                }
            }
        }
    }

    /// The message `id`, which may have been sent before this conversation.
    fn known(&mut self, id: Uuid) -> &mut Turn {
        let at = self.turns.iter().position(|turn| turn.id == id);
        let at = at.unwrap_or_else(|| {
            self.turns.push(Turn::new(id, None));
            self.turns.len() - 1
        });
        &mut self.turns[at]
    }

    fn comes_to(&mut self, id: Uuid, stage: Stage) {
        self.known(id).comes_to(stage);
    }

    /// The message `id` didn't get to the agent for all that is known.
    fn is_left(&mut self, id: Uuid, says: &str) {
        self.comes_to(id, Stage::Over);
        self.says(says);
    }

    /// The agent is done with the message `id`.
    fn is_done(&mut self, id: Uuid) -> &mut Turn {
        self.doing = None;
        self.asks.clear();
        let turn = self.known(id);
        turn.comes_to(Stage::Over);
        turn
    }

    fn says(&mut self, words: &str) {
        self.queue.push(Rank::InTurn, Whose::Desk, words);
    }

    fn says_once(&mut self, words: &'static str) {
        if self.once.insert(words) {
            self.says(words);
        }
    }

    // Time, and what may be said now.

    fn can_speak(&self) -> bool {
        self.is_ready && !self.is_hushing && matches!(self.sound, State::Running { .. })
    }

    /// Whether it is Desk's turn.
    fn may_speak(&self) -> bool {
        self.can_speak()
            && (self.course != Course::Goes
                || self.talking.is_none() && self.held_since.is_none() && self.goes_on_at.is_none())
    }

    /// Whether a wait for an answer may be filled.
    fn may_fill(&self) -> bool {
        self.course == Course::Goes && self.may_speak() && self.queue.is_empty()
    }

    fn passes(&mut self, now: Instant) {
        if let Course::Ends(why, by) = self.course
            && now >= by
        {
            return self.is_over(why, now);
        }
        if self.course != Course::Goes {
            return;
        }
        if let Some(lost_at) = self.lost_at {
            if now >= lost_at + LOST_FOR {
                return self.ends(End::Lost, words::GIVES_UP, now);
            }
            if now >= lost_at + LOST_AFTER {
                self.says_once(self.lost_words());
            }
        }
        if now >= self.spoke_at + IDLE_FOR {
            return self.ends(End::Idle, words::IDLE, now);
        }
        if self.held_until().is_some_and(|until| now >= until) {
            self.holds(false, now);
            self.begins_turn().is_left = true;
            self.queue.push(Rank::First, Whose::Desk, words::HELD_LONG);
        }
        if self.heard_by().is_some_and(|by| now >= by) {
            self.given_up = match self.what_was_begun() {
                Some(begun) => {
                    self.does(Act::Leave(begun));
                    self.says_left();
                    GivenUp::Known
                }
                None => GivenUp::Unknown,
            };
            self.is_nothing(now);
        }
        if self.goes_on().is_some_and(|at| now >= at) {
            self.goes_on_at = None;
            self.is_interrupted = false;
        }
        if self.may_fill() {
            let doing = self.doing.as_deref();
            let mut turns = self.turns.iter_mut().rev();
            if let Some(fills) = turns.find_map(|turn| turn.fills(now, doing)) {
                self.queue.meanwhile(fills);
            }
        }
    }

    /// When what someone said must have come to nothing.
    fn heard_by(&self) -> Option<Instant> {
        let is_held = self.held_since.is_some();
        let talking = self.talking.as_ref().filter(|_| !is_held)?;
        talking.quiet_at.map(|at| at + HEARD_WITHIN)
    }

    fn held_until(&self) -> Option<Instant> {
        self.held_since.map(|since| since + HOLD_FOR)
    }

    /// When Desk goes on by itself.
    fn goes_on(&self) -> Option<Instant> {
        self.goes_on_at.filter(|_| self.talking.is_none())
    }

    fn lost_words(&self) -> &'static str {
        match self.was_connected {
            true => words::LOST,
            false => words::NOT_REACHED,
        }
    }

    /// When it is to be [`Input::Woken`], if nothing happens before.
    pub fn due(&self) -> Option<Instant> {
        match self.course {
            Course::Over(_) => None,
            Course::Ends(_, by) => Some(by),
            Course::Goes => {
                let is_lost_said = self.once.contains(self.lost_words());
                let lost = self.lost_at.map(|at| match is_lost_said {
                    true => at + LOST_FOR,
                    false => at + LOST_AFTER,
                });
                let fills = self
                    .may_fill()
                    .then(|| self.turns.iter().filter_map(Turn::due).min())
                    .flatten();
                let idle = Some(self.spoke_at + IDLE_FOR);
                let (held, heard) = (self.held_until(), self.heard_by());
                [lost, fills, held, heard, self.goes_on(), idle]
                    .into_iter()
                    .flatten()
                    .min()
            }
        }
    }

    /// Gives the voice what it may say now.
    fn gives(&mut self) {
        while self.may_speak()
            && let Some(line) = self.queue.give()
        {
            self.does(Act::Speak(line.say, line.whose));
        }
    }

    /// Hands out how long each message took, once all of its answer was said.
    fn times(&mut self) {
        let queue = &self.queue;
        let is_over = |turn: &&mut Turn| turn.stage == Stage::Over && !queue.answers(turn.id);
        let over = self.turns.iter_mut().filter(is_over);
        let times = over.filter_map(|turn| turn.timing.take());
        self.acts
            .extend(times.map(|timing| Act::Time(timing.times)));
        let over = self.turns.len().saturating_sub(REMEMBERED);
        self.turns.drain(..over);
    }

    // The end.

    /// Ends it once `says` was said, if it can be.
    fn ends(&mut self, why: End, says: &str, now: Instant) {
        if !self.is_ready || !matches!(self.sound, State::Running { .. }) {
            return self.is_over(why, now);
        }
        self.stops_listening(now);
        self.drops();
        self.does(Act::Mute(true));
        self.queue.push(Rank::First, Whose::Desk, says);
        self.course = Course::Ends(why, now + ENDS_WITHIN);
    }

    fn is_over(&mut self, why: End, now: Instant) {
        self.stops_listening(now);
        self.course = Course::Over(why);
        self.does(Act::End);
    }

    /// Hears nobody any more. What they were saying is yet to be known whole.
    fn stops_listening(&mut self, now: Instant) {
        if self.held_since.take().is_some() {
            self.last_hold = LastHold::MayBeTakenBack;
            self.does(Act::Hold(false));
        }
        self.hears_them(false, now);
    }

    /// What is known of what the person was saying, which is over.
    fn what_was_begun(&mut self) -> Option<String> {
        let so_far = self.talking.take().map(|talking| talking.so_far);
        so_far.filter(|so_far| meaning(so_far) == Meaning::Message)
    }

    // What the page is told.

    fn phase(&self) -> Phase {
        let speaks = self.queue.now().is_some_and(|line| line.words().is_some());
        match (self.course, self.sound) {
            (Course::Over(_), _) => Phase::Ended,
            (_, State::Paused { .. }) => Phase::Paused,
            (_, State::Off | State::Starting) => Phase::Starting,
            _ if !self.is_ready => Phase::Starting,
            _ if speaks => Phase::Speaking,
            _ if self.turns.iter().any(|turn| turn.stage == Stage::Open) => Phase::Thinking,
            _ => Phase::Listening,
        }
    }

    /// One that is only being made isn't lost, until Desk says that the place
    /// can't be reached.
    fn connection(&self) -> Connection {
        let is_missed = self.was_connected || self.once.contains(words::NOT_REACHED);
        match self.lost_at {
            Some(_) if is_missed => Connection::Lost,
            _ => Connection::There,
        }
    }

    pub fn view(&self) -> View {
        let is_over = matches!(self.course, Course::Over(_));
        View {
            place: self.place,
            agent: self.agent.clone(),
            phase: self.phase(),
            microphone: match self.sound {
                State::Running { muted: true, .. } if !is_over => Microphone::Muted,
                State::Running { .. } if !is_over => Microphone::On,
                _ => Microphone::Off,
            },
            mode: match self.sound {
                State::Running { mode, .. } => mode,
                _ => Mode::Without,
            },
            listens: self.listening(),
            everyone: self.everyone(),
            is_held: self.held_since.is_some(),
            connection: self.connection(),
            hears: self.hears && !is_over,
            interrupts: match (self.sound, self.listening()) {
                (
                    State::Running {
                        hears_desk: false, ..
                    },
                    Listening::Open,
                ) => Interrupts::ByVoice,
                _ => Interrupts::ByTap,
            },
            heard: self.heard.clone(),
            saying: self
                .queue
                .now()
                .and_then(|line| line.words().map(str::to_owned)),
            doing: self.doing.as_ref().map(|tool| {
                let doing = words::doing(tool).unwrap_or(tool);
                doing.to_owned()
            }),
            asks: self.asks.clone(),
            notice: self.notice.clone(),
            lacks: self.lacks.filter(|_| !is_over),
            why: match (self.course, self.sound) {
                (Course::Over(why) | Course::Ends(why, _), _) => Some(Reason::Ended(why)),
                (_, State::Paused { why, .. }) => Some(Reason::Paused(why)),
                _ => None,
            },
            needs_tap: matches!(
                self.sound,
                State::Paused {
                    needs_tap: true,
                    ..
                }
            ) && !is_over,
            messages: self.messages.clone(),
        }
    }
}

#[cfg(test)]
mod tests;
