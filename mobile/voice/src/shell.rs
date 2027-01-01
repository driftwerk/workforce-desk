use std::collections::HashSet;
use std::future::pending;
use std::panic::AssertUnwindSafe;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use desk_mobile_core::Name;
use desk_mobile_sound::State;
use desk_mobile_talk::{Clock, Conversation, Event, Outgoing, Standing, Way};
use desk_voice::{Cascade, VoiceEngine, VoiceEvents, tones};
use eyre::Result;
use futures_util::FutureExt;
use tokio::runtime::Handle;
use tokio::sync::{mpsc, oneshot, watch};
use tokio::task::{JoinHandle, spawn_blocking};
use tokio::time::{Instant, MissedTickBehavior, interval, sleep_until, timeout};
use uuid::Uuid;

use crate::asked::{Asked, Ending, Page, When};
use crate::cloud::{Computer, HeardIn, Speaking};
use crate::ear::Ear;
use crate::engine::{Knows, Loaded, Opens};
use crate::hears::Hears;
use crate::outbox::{Held, Keeps};
use crate::queue::{Say, Whose};
use crate::refusal::{Refusal, Refused};
use crate::rules::{Act, Heat, Input, Listening, Loop, Person, Voice};
use crate::sound::SharedSound;
use crate::times::{Times, TimesKept};
use crate::view::{Phase, View};

const BEATS_EVERY: Duration = Duration::from_secs(1);
/// A gap longer than this between two beats is one in which the phone slept, or
/// iOS held the app.
const HELD_AFTER: Duration = Duration::from_secs(5);
/// How long the last words may take to be made out once a conversation is over.
const LAST_WORDS: Duration = Duration::from_secs(5);
/// How many of the messages that were kept are still told of: the agent's own
/// conversation has them all.
const KEPT_SHOWN: usize = 10;

const ANOTHER: &str = "Another conversation is going on.";
const NOT_OVER_YET: &str = "The last conversation isn't over yet. Try again in a moment.";
const ENDED_BEFORE: &str = "This conversation was ended before it began.";
const NO_PAGE: &str = "This page isn't there any more.";
const NONE: &str = "No conversation is going on.";

/// Whether the app has run all along.
struct Beats {
    clock: Clock,
    last: Instant,
    /// It was held, and its connection isn't made anew yet.
    must_wake: bool,
    dial: Dial,
}

/// Whether the computer that speaks is to be connected to anew.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
enum Dial {
    #[default]
    Good,
    /// The app was held since it was last in front.
    Due,
    /// It was, and this computer was connected to anew after it.
    Done(Uuid),
}

/// How it was with a conversation while the app was away.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Since {
    /// It has gone on all the while: its connection is as good as it was.
    WentOn,
    /// It was held, or there is none. What the phone is connected to may be
    /// long gone, but for the computer that was `dialed` anew already.
    Held { dialed: Option<Uuid> },
}

impl Beats {
    fn new() -> Self {
        let clock = Clock::default();
        Self {
            last: clock.now(),
            clock,
            must_wake: false,
            dial: Dial::Good,
        }
    }

    fn beat(&mut self) {
        let now = self.clock.now();
        let is_held = now.duration_since(self.last) > HELD_AFTER;
        self.last = now;
        if is_held {
            (self.must_wake, self.dial) = (true, Dial::Due);
        }
    }

    /// Whether `speaker` is to be connected to anew now, which is done once.
    fn dials(&mut self, speaker: Uuid) -> bool {
        let is_due = self.dial == Dial::Due;
        if is_due {
            self.dial = Dial::Done(speaker);
        }
        is_due
    }
}

/// A conversation that is open, or closing.
struct Open {
    place: Uuid,
    agent: String,
    /// When the page last began it.
    begun: When,
    inputs: mpsc::UnboundedSender<Input>,
    sound: SharedSound,
    beats: Arc<Mutex<Beats>>,
    runs: JoinHandle<()>,
}

impl Open {
    /// Whether what the page did at `when` was done to this one, `page` being
    /// the one there is: not to one before it.
    fn is_meant(&self, when: When, page: Option<Uuid>) -> bool {
        match when.page == self.begun.page {
            true => when.at > self.begun.at,
            false => page.is_none_or(|page| page == when.page),
        }
    }
}

/// The phone's sound, which goes off with the conversation, however that ends.
struct Sounding(SharedSound);

impl Drop for Sounding {
    fn drop(&mut self) {
        self.0.end();
    }
}

/// Whom to talk with and how they are listened to, and what the page's outbox
/// `held` for the agent.
pub struct Start {
    pub place: Uuid,
    pub agent: String,
    /// All the while, unless it is said; one that goes on already stays as it
    /// is.
    pub listens: Option<Listening>,
    pub held: Vec<Outgoing>,
    /// The computer that makes the agent's voice, and what that is kept under
    /// there; none where there is no computer.
    pub speaker: Option<(Arc<dyn Computer>, String)>,
    /// They were told that OpenAI hears what they say as they learn a language.
    pub may_send: bool,
    /// The page knows the agent to be heard in more than English, which may not
    /// have come here yet.
    pub in_more: bool,
    pub when: When,
}

/// The spoken conversations of this phone, one at a time.
pub struct Talks {
    held: Held,
    times: Arc<TimesKept>,
    open: Mutex<Option<Open>>,
    /// The last time a page ended one, which may be known before it began.
    ended: Mutex<Option<When>>,
    heat: Mutex<Heat>,
    /// The page there is, once it follows the conversation.
    page: Mutex<Option<Page>>,
    /// The app was put away, or the phone locked.
    is_away: Mutex<bool>,
    shown: watch::Sender<Option<View>>,
    runtime: Handle,
}

fn locked<T>(what: &Mutex<T>) -> MutexGuard<'_, T> {
    what.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Talks {
    /// `times` is the file that how long each message took is kept in. What
    /// takes long is done on `runtime`.
    pub fn new(keeps: Arc<dyn Keeps>, times: PathBuf, runtime: Handle) -> Arc<Self> {
        Arc::new(Self {
            held: Held::new(keeps),
            times: Arc::new(TimesKept::at(times)),
            open: Mutex::default(),
            ended: Mutex::default(),
            heat: Mutex::default(),
            page: Mutex::default(),
            is_away: Mutex::default(),
            shown: watch::Sender::new(None),
            runtime,
        })
    }

    /// The conversation there is, or the last there was; none before any.
    pub fn shown(&self) -> watch::Receiver<Option<View>> {
        self.shown.subscribe()
    }

    /// Begins to talk, `way` being how the agent is reached. The microphone is
    /// opened first, by `opens` and before this is back, as iOS lets only an app
    /// in front do that; then `loads` loads the voice on a thread of its own, and
    /// asks there what the agent is heard in. One with the same agent that goes
    /// on already does, and listens as is said.
    pub fn start(
        self: &Arc<Self>,
        start: Start,
        way: Arc<dyn Way>,
        opens: impl FnOnce() -> Result<SharedSound, String>,
        loads: impl FnOnce(Knows, Arc<dyn VoiceEvents>, Opens) -> Result<Loaded> + Send + 'static,
    ) -> Result<(), Refusal> {
        let Start {
            place,
            agent,
            listens,
            held,
            speaker,
            may_send,
            in_more,
            when,
        } = start;
        let mut open = locked(&self.open);
        if locked(&self.ended).is_some_and(|ended| when.is_before(ended)) {
            return Err(Refusal::new(Refused::Ended, ENDED_BEFORE));
        }
        if let Some(open) = open.as_mut().filter(|open| !open.runs.is_finished()) {
            let not_over = || Refusal::new(Refused::NotOver, NOT_OVER_YET);
            if open.inputs.is_closed() {
                return Err(not_over());
            }
            if open.place != place || open.agent != agent {
                return Err(Refusal::new(Refused::Another, ANOTHER));
            }
            open.begun = when;
            return match listens.map(|how| Input::Person(Person::Listen(how))) {
                Some(listens) => open.inputs.send(listens).map_err(|_| not_over()),
                None => Ok(()),
            };
        }
        let _in = self.runtime.enter();
        let sound = opens().map_err(|why| Refusal::new(Refused::NoSound, why))?;
        let (inputs, given) = mpsc::unbounded_channel();
        // Closed once the voice is gone, so that all it heard is known by then.
        let (tells, heard) = mpsc::unbounded_channel();
        let cuts = tells.clone();
        let ear = Ear::on(Arc::clone(&sound), move || {
            let _ = cuts.send(Voice::Cut);
        });
        let events = Arc::new(Hears::new(tells, Arc::clone(&ear)));
        let out = Arc::clone(&ear);
        let speaking = speaker.map(|(computer, place)| {
            let runtime = self.runtime.clone();
            Speaking::begins(computer, place, agent.clone(), may_send, runtime)
        });
        let heard_in = speaking.as_ref().map(|speaking| speaking.heard_in(in_more));
        let runtime = self.runtime.clone();
        let state = sound.state();
        let loading = spawn_blocking(move || {
            let knows: Knows = Box::new(move || {
                let mut heard_in = match heard_in {
                    Some(heard_in) => runtime.block_on(heard_in),
                    None => HeardIn::english(),
                };
                heard_in.hears_desk = Box::new(move || {
                    !matches!(
                        *state.borrow(),
                        State::Running {
                            hears_desk: false,
                            ..
                        }
                    )
                });
                heard_in
            });
            let opens: Opens = Box::new(move |input| {
                out.gives(input);
                Ok(out)
            });
            loads(knows, events, opens)
        });

        let heat = *locked(&self.heat);
        if heat != Heat::Fine {
            let _ = inputs.send(Input::Heat(heat));
        }
        let held = self.held.takes(place, &agent, held);
        let (conversation, told) = Conversation::open(way, &agent, held.clone());
        let beats = Arc::new(Mutex::new(Beats::new()));
        let now = locked(&beats).clock.now();
        let mut rules = Loop::new(place, &agent, listens.unwrap_or_default(), false, now);
        rules.takes(Input::Messages(held, true), locked(&beats).last);
        self.shown.send_replace(Some(rules.view()));
        let shell = Shell {
            talks: Arc::clone(self),
            place,
            agent: agent.clone(),
            rules,
            conversation,
            speaking,
            sound: Sounding(Arc::clone(&sound)),
            ear,
            voice: None,
            beats: Arc::clone(&beats),
            spoken: HashSet::new(),
            left: Vec::new(),
            shown: Vec::new(),
            saved: None,
        };
        *open = Some(Open {
            place,
            agent,
            begun: when,
            inputs,
            sound,
            beats,
            runs: self.runtime.spawn(shell.runs(given, heard, told, loading)),
        });
        Ok(())
    }

    fn tells(&self, input: Input) -> Result<(), String> {
        let open = locked(&self.open);
        let open = open.as_ref().ok_or(NONE)?;
        open.inputs.send(input).map_err(|_| NONE.to_owned())
    }

    pub fn asks(&self, person: Person) -> Result<(), String> {
        self.tells(Input::Person(person))
    }

    /// `page` is there, and from now on it alone is listened to.
    pub fn follows(&self, page: Uuid) {
        let mut now = locked(&self.page);
        if now.as_ref().is_none_or(|now| now.id != page) {
            *now = Some(Page::new(page));
        }
    }

    /// The page is gone, and what it asked for that still comes is nobody's.
    pub fn page_goes(&self) {
        *locked(&self.page) = None;
        self.lets_go();
    }

    /// Does what `page` asks for that wasn't done yet. While the app is away
    /// nobody can be pressing.
    pub fn page_asks(&self, page: Uuid, asks: Vec<Asked>) -> Result<(), String> {
        let is_away = locked(&self.is_away);
        let mut now = locked(&self.page);
        let now = now.as_mut().filter(|now| now.id == page);
        now.ok_or(NO_PAGE)?.asks(asks, |person| match person {
            Person::Hold(true) if *is_away => Ok(()),
            person => self.asks(person),
        })
    }

    /// The app is put away or the phone locked, or it is back.
    pub fn goes_away(&self, is_away: bool) {
        let mut was_away = locked(&self.is_away);
        *was_away = is_away;
        if is_away {
            self.lets_go();
        }
    }

    /// Ends the conversation, if it is the one that was meant. The microphone is
    /// off once this is back, whatever still runs. What wasn't answered yet is
    /// done first: once the loop knows of the end, it can come too late.
    pub fn end(&self, Ending { when, asks }: Ending) {
        if let Some(when) = when {
            let mut ended = locked(&self.ended);
            *ended = Some(ended.filter(|last| when.is_before(*last)).unwrap_or(when));
        }
        let page = locked(&self.page).as_ref().map(|page| page.id);
        let is_meant = |open: &&Open| {
            !open.inputs.is_closed() && when.is_none_or(|when| open.is_meant(when, page))
        };
        let ends = |open: &Open| (open.sound.clone(), open.inputs.clone());
        let open = locked(&self.open).as_ref().filter(is_meant).map(ends);
        let Some((sound, inputs)) = open else {
            return;
        };
        if let Some(when) = when {
            let _ = self.page_asks(when.page, asks);
        }
        sound.end();
        let _ = inputs.send(Input::Person(Person::End));
    }

    /// The person can't be holding to talk any more. What they said until then
    /// is dropped.
    fn lets_go(&self) {
        let _ = self.asks(Person::LetGo);
    }

    /// How hot the phone is, whether there is a conversation or not.
    pub fn is_heated(&self, heat: Heat) {
        *locked(&self.heat) = heat;
        let _ = self.tells(Input::Heat(heat));
    }

    /// The person lets `place` go, with all that is kept of it.
    pub fn removes(&self, place: Uuid) {
        self.held.forgets(place);
        if locked(&self.open)
            .as_ref()
            .is_some_and(|open| open.place == place)
        {
            let _ = self.tells(Input::Removed);
        }
    }

    /// The app is in front again. Whoever asks connects anew to all that was
    /// held.
    pub fn returns(&self) -> Since {
        let open = locked(&self.open);
        let Some(open) = open.as_ref().filter(|open| !open.inputs.is_closed()) else {
            return Since::Held { dialed: None };
        };
        let mut beats = locked(&open.beats);
        beats.beat();
        match std::mem::take(&mut beats.dial) {
            Dial::Good => Since::WentOn,
            Dial::Due => Since::Held { dialed: None },
            Dial::Done(speaker) => Since::Held {
                dialed: Some(speaker),
            },
        }
    }

    pub fn read(&self, place: Uuid, name: Name) -> Result<Option<String>, String> {
        self.held.read(place, name)
    }

    pub fn save(&self, place: Uuid, name: Name, value: &str) -> Result<(), String> {
        self.held.save(place, name, value)
    }

    /// The page has the messages back that the last conversation left.
    pub fn taken_back(&self) {
        self.held.taken_back();
    }

    /// Gives the page back the messages of a conversation that something went
    /// wrong in, with what was `typed` in it since, and tells it so.
    async fn breaks_off(self: Arc<Self>, place: Uuid, agent: String, typed: Vec<Outgoing>) {
        let talks = Arc::clone(&self);
        let gives_back = move || {
            let mut now = talks.held.stood(place, &agent);
            now.retain(|had| typed.iter().all(|typed| typed.id != had.id));
            now.extend(typed);
            was_kept(&talks.held.leaves(place, &agent, now.clone()));
            now
        };
        let now = spawn_blocking(gives_back).await.unwrap_or_default();
        self.shown
            .send_modify(|shown| *shown = shown.take().map(|view| view.broken_off(now)));
    }

    /// How long the last messages took, the latest last.
    pub fn times(&self) -> Vec<Times> {
        self.times.all().into()
    }
}

/// `message` as it should be found if the app is killed now: nothing that was
/// said aloud goes out by itself long after.
fn as_found(message: &Outgoing, spoken: &HashSet<Uuid>) -> Outgoing {
    let is_on_its_way = matches!(
        message.state,
        Standing::Waiting | Standing::Sending | Standing::Held
    );
    match is_on_its_way && spoken.contains(&message.id) {
        true => message.clone().unsure(),
        false => message.clone(),
    }
}

/// `message` as the page has it back once the conversation is over: nothing
/// that was said aloud goes out by itself any more.
fn given_back(message: Outgoing, spoken: &HashSet<Uuid>) -> Outgoing {
    match message.state {
        _ if !spoken.contains(&message.id) => message,
        Standing::Waiting if !message.tried => message.not_sent(),
        Standing::Waiting | Standing::Sending | Standing::Held => message.unsure(),
        _ => message,
    }
}

/// `messages` but for those kept long since.
fn that_matter(mut messages: Vec<Outgoing>) -> Vec<Outgoing> {
    let is_kept = |message: &Outgoing| message.state == Standing::Kept;
    let kept = messages.iter().filter(|message| is_kept(message)).count();
    let mut spare = kept.saturating_sub(KEPT_SHOWN);
    messages.retain(|message| {
        let goes = spare > 0 && is_kept(message);
        spare -= usize::from(goes);
        !goes
    });
    messages
}

struct Shell {
    talks: Arc<Talks>,
    place: Uuid,
    agent: String,
    rules: Loop,
    conversation: Conversation,
    speaking: Option<Speaking>,
    sound: Sounding,
    ear: Arc<Ear>,
    voice: Option<Loaded>,
    beats: Arc<Mutex<Beats>>,
    /// The messages that were said aloud here.
    spoken: HashSet<Uuid>,
    /// What the person said that was never sent, for them to settle.
    left: Vec<Outgoing>,
    shown: Vec<Outgoing>,
    /// None while what is saved isn't what it should be.
    saved: Option<Vec<Outgoing>>,
}

impl Shell {
    async fn runs(
        self,
        mut given: mpsc::UnboundedReceiver<Input>,
        heard: mpsc::UnboundedReceiver<Voice>,
        told: mpsc::UnboundedReceiver<Event>,
        loading: JoinHandle<Result<Loaded>>,
    ) {
        let (talks, place) = (Arc::clone(&self.talks), self.place);
        let agent = self.agent.clone();
        let goes = AssertUnwindSafe(self.goes(&mut given, heard, told, loading));
        if goes.catch_unwind().await.is_ok() {
            return;
        }
        tracing::error!("a conversation broke off");
        given.close();
        let mut typed = Vec::new();
        while let Some(input) = given.recv().await {
            if let Input::Person(Person::Typed(message)) = input {
                typed.push(message);
            }
        }
        talks.breaks_off(place, agent, typed).await;
    }

    async fn goes(
        mut self,
        given: &mut mpsc::UnboundedReceiver<Input>,
        mut heard: mpsc::UnboundedReceiver<Voice>,
        mut told: mpsc::UnboundedReceiver<Event>,
        loading: JoinHandle<Result<Loaded>>,
    ) {
        let mut loading = Some(loading);
        let mut state = self.sound.0.state();
        let mut lacks = self.speaking.as_ref().map(Speaking::lacks);
        let mut only_english = self.speaking.as_ref().map(Speaking::only_english);
        let mut heard_there = self.speaking.as_ref().map(Speaking::hears);
        let mut beats = interval(BEATS_EVERY);
        beats.set_missed_tick_behavior(MissedTickBehavior::Delay);
        self.stands(None).await;
        let first = *state.borrow_and_update();
        let mut goes_on = self.takes(Input::Sound(first)).await;
        while goes_on {
            let due = {
                let clock = &locked(&self.beats).clock;
                self.rules.due().map(|due| clock.timer(due))
            };
            let wakes = async {
                match due {
                    Some(due) => sleep_until(due).await,
                    None => pending().await,
                }
            };
            let loaded = async {
                match &mut loading {
                    Some(loading) => loading.await,
                    None => pending().await,
                }
            };
            let input = tokio::select! {
                biased;
                // First, as what the person asks for next goes by it.
                Ok(()) = state.changed() => Input::Sound(*state.borrow_and_update()),
                Some(input) = given.recv() => input,
                Some(voice) = heard.recv() => Input::Voice(voice),
                Some(event) = told.recv() => Input::Talk(event),
                lacks = next(&mut lacks) => Input::Lacks(lacks),
                why = next(&mut only_english) => Input::OnlyEnglish(why),
                on = next(&mut heard_there) => Input::HeardThere(on),
                loaded = loaded => {
                    loading = None;
                    self.has(loaded.map_err(eyre::Report::from).flatten())
                }
                _ = beats.tick() => {
                    let (must_wake, dials) = {
                        let mut beats = locked(&self.beats);
                        beats.beat();
                        let speaking = self.speaking.as_ref();
                        let dials = speaking.filter(|to| beats.dials(to.computer()));
                        (std::mem::take(&mut beats.must_wake), dials)
                    };
                    if let Some(speaking) = dials {
                        speaking.wakes();
                    }
                    if must_wake {
                        self.conversation.wake();
                    }
                    match &self.voice {
                        Some(voice) if !voice.voice.is_running() => Input::Gone,
                        _ => Input::Woken,
                    }
                }
                () = wakes => Input::Woken,
            };
            goes_on = self.takes(input).await;
        }
        self.closes(given, heard, loading).await;
    }

    fn has(&mut self, voice: Result<Loaded>) -> Input {
        match voice {
            Ok(voice) => {
                self.voice = Some(voice);
                Input::Ready
            }
            Err(why) => {
                tracing::warn!(error = %why, "the voice couldn't be loaded");
                Input::NoVoice
            }
        }
    }

    /// Does what follows of `input`; whether the conversation goes on.
    async fn takes(&mut self, input: Input) -> bool {
        let is_told = matches!(input, Input::Talk(_));
        let is_cut = matches!(
            input,
            Input::Sound(State::Paused { .. })
                | Input::Voice(Voice::Stopped(_) | Voice::Dropped(_) | Voice::Cut)
        );
        if let Some(speaking) = self.speaking.as_ref().filter(|_| is_cut) {
            speaking.falls_silent();
        }
        let now = locked(&self.beats).clock.now();
        for act in self.rules.takes(input, now) {
            if act == Act::End {
                return false;
            }
            self.does(act).await;
        }
        if is_told {
            self.stands(None).await;
        }
        self.shows(self.rules.view());
        true
    }

    fn shows(&self, view: View) {
        self.talks.shown.send_if_modified(|shown| {
            let differs = shown.as_ref() != Some(&view);
            *shown = Some(view);
            differs
        });
    }

    async fn does(&mut self, act: Act) {
        match act {
            Act::Say(id, text) => {
                self.spoken.insert(id);
                // Kept before it may leave, or it could go twice.
                self.stands(Some(Outgoing::said(id, &self.agent, &text)))
                    .await;
                self.conversation.say(id, &text);
                self.stands(None).await;
            }
            Act::Type(message) => {
                self.left.retain(|left| left.id != message.id);
                self.spoken.remove(&message.id);
                self.conversation.typed(message);
                self.stands(None).await;
            }
            Act::Leave(text) => {
                self.left.push(left_of(&self.agent, &text));
                self.stands(None).await;
            }
            Act::Stop => self.conversation.stop(),
            Act::Hear(on) => {
                self.ear.listens(on);
                if !on {
                    self.tells_voice(Cascade::cut_off);
                }
            }
            Act::Mute(on) => self.sound.0.mute(on),
            Act::CarryOn => self.sound.0.carry_on(),
            Act::Time(times) => {
                let kept = Arc::clone(&self.talks.times);
                spawn_blocking(move || kept.keep(times));
            }
            Act::Speak(Say::Tone, _) => self.tells_voice(|voice| voice.play(tones::soft())),
            Act::Speak(Say::Words(words), Whose::Desk) => {
                self.tells_voice(|voice| voice.speak(words, None));
            }
            Act::Speak(Say::Words(words), Whose::Agent(reply)) => self.reads(words, reply),
            Act::Hush => self.tells_voice(VoiceEngine::stop_speaking),
            Act::Mode(mode) => self.tells_voice(|voice| voice.set_mode(mode)),
            Act::Hold(on) => {
                self.ear.is_held(on);
                self.tells_voice(|voice| voice.push_to_talk(on));
            }
            Act::LetGo => {
                self.ear.is_held(false);
                self.tells_voice(Cascade::let_go);
            }
            Act::End => {}
        }
    }

    /// Says the agent's `words`, of the answer to the message `reply`, in its
    /// own voice.
    fn reads(&self, words: String, reply: Option<Uuid>) {
        let own = self.speaking.as_ref().and_then(|speaking| {
            let voice = speaking.voice()?;
            let is_cloud = voice.provider.is_cloud_speech();
            Some((is_cloud.then(|| speaking.of(reply)), voice))
        });
        self.tells_voice(|voice| match own {
            Some((Some(cloud), own)) => voice.speak_by(words, own, cloud),
            Some((None, own)) => voice.speak(words, Some(own)),
            None => voice.speak(words, None),
        });
    }

    fn tells_voice(&self, tells: impl FnOnce(&Cascade)) {
        if let Some(voice) = &self.voice {
            tells(&voice.voice);
        }
    }

    /// Shows and keeps how the messages stand, with `next`, which is about to
    /// be sent.
    async fn stands(&mut self, next: Option<Outgoing>) {
        let now = self.conversation.outbox().await;
        let now: Vec<Outgoing> = now
            .into_iter()
            .chain(next)
            .chain(self.left.clone())
            .collect();
        let now = that_matter(now);
        let saved: Vec<Outgoing> = now.iter().map(|m| as_found(m, &self.spoken)).collect();
        let mut is_kept = true;
        if self.saved.as_ref() != Some(&saved) {
            let (talks, place) = (Arc::clone(&self.talks), self.place);
            let (agent, next) = (self.agent.clone(), saved.clone());
            let keeps = move || was_kept(&talks.held.stands(place, &agent, next));
            is_kept = spawn_blocking(keeps).await.unwrap_or(false);
            self.saved = is_kept.then_some(saved);
        }
        if self.shown != now || !is_kept {
            self.shown.clone_from(&now);
            let at = locked(&self.beats).last;
            self.rules.takes(Input::Messages(now, is_kept), at);
        }
    }

    /// Ends all of it: the microphone first, and the page has the messages back
    /// before it is told.
    async fn closes(
        mut self,
        given: &mut mpsc::UnboundedReceiver<Input>,
        mut heard: mpsc::UnboundedReceiver<Voice>,
        loading: Option<JoinHandle<Result<Loaded>>>,
    ) {
        self.sound.0.end();
        let speaking = self.speaking.as_ref();
        // On top of what the phone has to hear them itself, as it may have to.
        let last_words = LAST_WORDS + speaking.map_or(Duration::ZERO, Speaking::ends);
        given.close();
        let ending = View {
            phase: self
                .talks
                .shown
                .borrow()
                .as_ref()
                .map_or(Phase::Ended, |view| view.phase),
            ..self.rules.view()
        };
        self.shows(ending);
        let now = locked(&self.beats).last;
        while let Some(input) = given.recv().await {
            for act in self.rules.takes(input, now) {
                self.does(act).await;
            }
        }
        let Self {
            talks,
            place,
            agent,
            mut rules,
            conversation,
            ear,
            voice,
            spoken,
            left,
            ..
        } = self;
        drop(ear);
        let has_heard = voice.is_some();
        let (tells, is_whole) = oneshot::channel();
        // It waits for its threads, and one that still loads has to be whole.
        let voice = tokio::spawn(async move {
            let loaded = match loading {
                Some(loading) => loading.await.ok().and_then(Result::ok),
                None => voice,
            };
            let finishes = move |loaded: Loaded| {
                loaded.finish(|is_whole| {
                    let _ = tells.send(is_whole);
                });
            };
            let _ = spawn_blocking(move || loaded.map(finishes)).await;
        });
        let hears_out = async {
            let mut acts = Vec::new();
            let mut ends = Input::HeardOut;
            if has_heard {
                let hears = async {
                    while let Some(voice) = heard.recv().await {
                        acts.extend(rules.takes(Input::Voice(voice), now));
                    }
                    is_whole.await
                };
                if timeout(last_words, hears).await != Ok(Ok(true)) {
                    tracing::warn!("the last words weren't all made out");
                    ends = Input::Gone;
                }
            }
            acts.extend(rules.takes(ends, now));
            acts
        };
        let (sent, acts) = tokio::join!(conversation.close(), hears_out);
        let last = acts.into_iter().filter_map(|act| match act {
            Act::Leave(text) => Some(left_of(&agent, &text)),
            _ => None,
        });
        let back = sent.into_iter().map(|message| given_back(message, &spoken));
        let messages = that_matter(back.chain(left).chain(last).collect());
        let (keeps, leaves) = (Arc::clone(&talks), messages.clone());
        let is_kept = move || was_kept(&keeps.held.leaves(place, &agent, leaves));
        let is_kept = spawn_blocking(is_kept).await.unwrap_or(false);
        rules.takes(Input::Messages(messages, is_kept), now);
        talks.shown.send_replace(Some(rules.view()));
        let _ = voice.await;
    }
}

/// What `of` says next; nothing ever where there is none.
async fn next<T: Copy>(of: &mut Option<watch::Receiver<T>>) -> T {
    if let Some(of) = of
        && of.changed().await.is_ok()
    {
        return *of.borrow_and_update();
    }
    pending().await
}

/// What the person said that was never sent, for them to settle.
fn left_of(agent: &str, text: &str) -> Outgoing {
    Outgoing::said(Uuid::new_v4(), agent, text).not_sent()
}

fn was_kept(saved: &Result<(), String>) -> bool {
    if let Err(why) = saved {
        tracing::warn!(error = %why, "the messages of a conversation weren't kept");
    }
    saved.is_ok()
}

#[cfg(test)]
mod tests;
