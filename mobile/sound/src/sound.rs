use std::collections::VecDeque;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use tokio::sync::watch;

use crate::ear::{Ear, locked};
use crate::keeper::{Act, Event, Facts, Keeper, Seen};
use crate::state::State;
use crate::{Converts, Done, Ended, Hears};

/// The rate all speech is played at. The player keeps to one, since changing
/// it drops what waits to be played.
pub const SPEAKER_RATE: u32 = 48_000;
/// How long Desk has to have had nothing to say before other apps' music comes
/// back, so that it doesn't between two sentences.
const BREATH: Duration = Duration::from_secs(1);
/// How many stretches there are to a second of speech. Each is turned to
/// [`SPEAKER_RATE`] and played before the next, so that a long sentence is
/// begun as soon as a short one.
const STRETCHES: u32 = 10;
/// How often a sentence is taken up again where iOS stopped it, with nothing
/// more of it played in between.
const TAKEN_UP: u32 = 3;

/// The phone's own part. None of it waits: the phone does as it is asked in
/// turn, and says what came of it to [`Sound::said`].
pub trait Phone: Send + Sync {
    /// Asks for the microphone if the person hasn't said yet, then says
    /// [`Event::Allowed`] or [`Event::Refused`].
    fn ask(&self);
    /// Has [`Event::CarryOn`] said.
    fn carry_on(&self);
    /// Has [`Event::Close`] said.
    fn close(&self);
    /// Plays `samples`, at [`SPEAKER_RATE`], after what is playing, and then
    /// says so to [`Sound::played`]; or nothing, if [`Sound::wants`] says that
    /// they aren't wanted when their turn comes.
    fn play(&self, id: u64, samples: &[f32]);
    /// Plays nothing more of what it was given.
    fn hush(&self);
    /// What turns speech at `rate` to [`SPEAKER_RATE`].
    fn converts(&self, rate: u32) -> Converts;
}

/// What the phone is to do about what it said.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Answer {
    pub act: Act,
    /// Whether other apps' music is to be low now.
    pub lowers_music: bool,
    /// Whether [`Event::Look`] is to be said every second.
    pub looks: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum NotOpened {
    #[error("the phone's sound is already in a conversation")]
    InUse,
    #[error("there is no thread to listen on: {0}")]
    NoThread(#[from] std::io::Error),
}

struct Stretch {
    id: u64,
    samples: Vec<f32>,
}

/// What was given to be said at once.
struct Sentence {
    id: u64,
    /// What hasn't been played to its end, oldest first.
    left: VecDeque<Stretch>,
    /// Whether all there is of it has been in `left`.
    whole: bool,
    /// Whether the phone has begun on it, and how often it has had to again.
    begun: bool,
    taken_up: u32,
    done: Done,
}

struct Inner {
    keeper: Keeper,
    /// The one conversation that has the sound, by its number.
    holder: Option<u64>,
    state: Shown,
    latency: Duration,
    /// Oldest first.
    speech: VecDeque<Sentence>,
    /// How often what was to be said has been dropped.
    dropped: u64,
    /// The sound was last started by making it anew, and nothing has been
    /// played since.
    anew: bool,
    /// The last number given to anything.
    last: u64,
    /// When there was last something to say.
    spoke: Option<Instant>,
}

/// What one conversation is shown of the state.
type Shown = Arc<watch::Sender<State>>;

impl Inner {
    fn number(&mut self) -> u64 {
        self.last += 1;
        self.last
    }

    /// Makes what the phone has been given to play so far unwanted, to be given
    /// again under other names.
    fn rename(&mut self) {
        for stretch in self.speech.iter_mut().flat_map(|s| &mut s.left) {
            self.last += 1;
            stretch.id = self.last;
        }
    }

    /// The sound is about to be started, `anew` or again. iOS stops one with
    /// echo cancelling just after it was made: starting that again is part of
    /// the same try.
    fn starts(&mut self, anew: bool) {
        self.rename();
        let settles = std::mem::replace(&mut self.anew, anew) && !anew;
        if let Some(first) = self.speech.front_mut() {
            first.taken_up += u32::from(first.begun && !settles);
        }
    }

    /// Has what is left to say begin again, less a sentence that iOS has
    /// stopped too often already.
    fn take_up(&mut self) -> Option<Done> {
        self.rename();
        let over = self.speech.pop_front_if(|s| s.taken_up > TAKEN_UP);
        self.dropped += u64::from(over.is_some());
        if let Some(first) = self.speech.front_mut() {
            first.begun = true;
        }
        over.map(|sentence| sentence.done)
    }

    /// Takes out the sentences that have been said to their end.
    fn said(&mut self) -> Vec<Done> {
        let mut said = Vec::new();
        while let Some(sentence) = self
            .speech
            .pop_front_if(|first| first.whole && first.left.is_empty())
        {
            said.push(sentence.done);
        }
        if let Some(first) = self.speech.front_mut() {
            first.begun |= self.keeper.is_going();
        }
        said
    }

    fn drop_speech(&mut self) -> Vec<Done> {
        self.dropped += 1;
        self.speech.drain(..).map(|s| s.done).collect()
    }
}

fn run(done: impl IntoIterator<Item = Done>, how: Ended) {
    done.into_iter().for_each(|done| done(how));
}

/// The phone's one microphone and speaker, which one conversation at a time
/// has.
pub struct Sound<P> {
    phone: P,
    ear: OnceLock<Arc<Ear>>,
    inner: Mutex<Inner>,
}

impl<P: Phone> Sound<P> {
    pub fn new(phone: P) -> Self {
        Self {
            phone,
            ear: OnceLock::new(),
            inner: Mutex::new(Inner {
                keeper: Keeper::new(),
                holder: None,
                state: Shown::new(watch::Sender::new(State::Off)),
                latency: Duration::ZERO,
                speech: VecDeque::new(),
                dropped: 0,
                anew: false,
                last: 0,
                spoke: None,
            }),
        }
    }

    /// Begins a conversation's sound, which goes on until what this gives is
    /// ended or dropped. It is to be called with the app in front, or iOS refuses the
    /// microphone. It doesn't wait: [`Conversation::state`] says how it goes.
    pub fn open(self: &Arc<Self>) -> Result<Conversation<P>, NotOpened> {
        let mut inner = locked(&self.inner);
        if inner.holder.is_some() {
            return Err(NotOpened::InUse);
        }
        let ear = match self.ear.get() {
            Some(ear) => Arc::clone(ear),
            None => {
                let ear = Ear::new()?;
                Arc::clone(self.ear.get_or_init(|| ear))
            }
        };
        let id = inner.number();
        inner.holder = Some(id);
        inner.state = Shown::new(watch::Sender::new(State::Off));
        inner.keeper.open();
        let state = Arc::clone(&inner.state);
        drop(inner);
        ear.begin(id);
        self.phone.ask();
        self.show(&state);
        Ok(Conversation {
            sound: Arc::clone(self),
            ear,
            id,
            state,
            converts: Mutex::default(),
            muting: Mutex::new(()),
        })
    }

    /// What the microphone gave. Called on iOS's own thread, it neither waits
    /// nor allocates.
    pub fn heard(&self, samples: &[f32], rate: u32) {
        if let Some(ear) = self.ear.get() {
            ear.take(samples, rate);
        }
    }

    /// What happened to the phone's sound, and how it is now. The phone does
    /// as the answer has it, then says what came of it, before it says
    /// anything else.
    pub fn said(&self, event: Event, facts: Facts) -> Answer {
        let now = Instant::now();
        let heard = self.ear.get().map(|e| e.heard()).unwrap_or_default();
        let mut inner = locked(&self.inner);
        let speaking = !inner.speech.is_empty();
        let spoke = if speaking { Some(now) } else { inner.spoke };
        inner.latency = facts.latency;
        let act = inner.keeper.step(
            event,
            &Seen {
                facts,
                heard,
                spoke,
                now,
            },
        );
        let (mut cut, mut whole) = (Vec::new(), Vec::new());
        if matches!(act, Act::Start | Act::Again) {
            inner.starts(act == Act::Start);
        } else if event == Event::Started && inner.keeper.is_going() {
            cut.extend(inner.take_up());
            whole = inner.said();
            for stretch in inner.speech.iter().flat_map(|s| &s.left) {
                self.phone.play(stretch.id, &stretch.samples);
            }
        } else if speaking && !inner.keeper.speaks() {
            cut = inner.drop_speech();
            self.phone.hush();
        }
        if !inner.speech.is_empty() {
            inner.spoke = Some(now);
        }
        let answer = Answer {
            act,
            lowers_music: inner.keeper.is_going()
                && inner.spoke.is_some_and(|at| now - at < BREATH),
            looks: inner.keeper.looks(),
        };
        if let Some(ear) = self.ear.get() {
            ear.open(inner.keeper.hears());
        }
        let state = Arc::clone(&inner.state);
        drop(inner);
        self.show(&state);
        run(cut, Ended::Cut);
        run(whole, Ended::Whole);
        answer
    }

    /// Whether speech given to [`Phone::play`] is still to be played.
    pub fn wants(&self, id: u64) -> bool {
        let inner = locked(&self.inner);
        let mut left = inner.speech.iter().flat_map(|s| &s.left);
        left.any(|stretch| stretch.id == id)
    }

    pub fn played(&self, id: u64) {
        let said = {
            let mut inner = locked(&self.inner);
            let found = inner.speech.iter_mut().find_map(|sentence| {
                let at = sentence.left.iter().position(|s| s.id == id)?;
                sentence.taken_up = 0;
                sentence.left.remove(at)
            });
            if found.is_none() {
                return;
            }
            inner.spoke = Some(Instant::now());
            inner.anew = false;
            inner.said()
        };
        run(said, Ended::Whole);
    }

    /// Shows a conversation's `state` as it is by now. Nothing else may be
    /// locked: whoever reads it holds it, and may be asking for something of
    /// ours.
    fn show(&self, state: &Shown) {
        state.send_if_modified(|shown| {
            let inner = locked(&self.inner);
            // Another conversation's is none of this one's.
            let now = if Arc::ptr_eq(&inner.state, state) {
                inner.keeper.state()
            } else {
                State::Off
            };
            std::mem::replace(shown, now) != now
        });
    }
}

/// What turns speech to [`SPEAKER_RATE`], and where it is with it.
struct Converter {
    rate: u32,
    /// How often speech had been dropped as it began: what it has left of a
    /// sentence nobody hears any more isn't put before another.
    dropped: u64,
    converts: Converts,
}

/// A conversation's hold on the phone's sound, which goes when it is ended or
/// dropped.
pub struct Conversation<P: Phone> {
    sound: Arc<Sound<P>>,
    ear: Arc<Ear>,
    id: u64,
    state: Shown,
    /// Held as long as a sentence is being turned, so that they stay in order.
    converts: Mutex<Option<Converter>>,
    /// Held while it is muted or no more, so that one is done before the next.
    muting: Mutex<()>,
}

impl<P: Phone> Conversation<P> {
    pub fn state(&self) -> watch::Receiver<State> {
        self.state.subscribe()
    }

    /// Gives `hears` what the microphone hears from now on, in place of whoever
    /// had it. It is called on a thread of its own, which must not end, mute
    /// or drop this.
    pub fn hear(&self, hears: Hears) {
        self.ear.give(self.id, Some(hears));
    }

    /// The person asked for it to go on ([`State::Paused`]).
    pub fn carry_on(&self) {
        if self.has_the_sound(&locked(&self.sound.inner)) {
            self.sound.phone.carry_on();
        }
    }

    /// Whether nobody is to be given what the microphone hears, until this is
    /// asked for otherwise. Once it is back none is, and [`State::Running`]
    /// says so; none of what was heard meanwhile is given after. Speech goes
    /// on, and nothing is started or stopped.
    ///
    /// So the microphone stays on and iOS goes on showing its orange light:
    /// iOS refuses to turn on a microphone for an app that isn't in front, and
    /// one turned off to mute couldn't be had back while the phone is locked.
    pub fn mute(&self, muted: bool) {
        let _one = locked(&self.muting);
        if muted {
            self.ear.mute(self.id);
        }
        {
            let mut inner = locked(&self.sound.inner);
            if !self.has_the_sound(&inner) {
                return;
            }
            inner.keeper.mute(muted, Instant::now());
        }
        self.sound.show(&self.state);
        if !muted {
            self.ear.unmute(self.id);
        }
    }

    /// Gives the microphone and the speaker back at once, whoever else still
    /// holds this. Nothing asked of it after does anything, but that `done` is
    /// run.
    pub fn end(&self) {
        let unsaid = {
            let mut inner = locked(&self.sound.inner);
            if !self.has_the_sound(&inner) {
                return;
            }
            inner.holder = None;
            inner.spoke = None;
            inner.keeper.close();
            self.ear.open(false);
            self.sound.phone.hush();
            self.sound.phone.close();
            inner.drop_speech()
        };
        self.ear.give(self.id, None);
        self.sound.show(&self.state);
        run(unsaid, Ended::Cut);
    }

    fn has_the_sound(&self, inner: &Inner) -> bool {
        inner.holder == Some(self.id)
    }

    /// Says `samples` after what is already to be said, and then runs `done`
    /// with whether they were played to their end. While the sound is paused
    /// they are dropped, and `done` runs before this is back.
    pub fn play(&self, samples: &[f32], rate: u32, done: Done) {
        match self.say(samples, rate, done) {
            Ok(said) => run(said, Ended::Whole),
            Err(refused) => refused(Ended::Cut),
        }
    }

    /// Gives what has been said to its end by then, to be told of once nothing
    /// is locked, or `done` if this can't be said.
    fn say(&self, samples: &[f32], rate: u32, done: Done) -> Result<Vec<Done>, Done> {
        let mut converter = locked(&self.converts);
        let (sentence, dropped) = {
            let mut inner = locked(&self.sound.inner);
            if !self.has_the_sound(&inner) || !inner.keeper.speaks() {
                return Err(done);
            }
            let id = inner.number();
            inner.speech.push_back(Sentence {
                id,
                left: VecDeque::new(),
                whole: false,
                begun: false,
                taken_up: 0,
                done,
            });
            (id, inner.dropped)
        };
        let kept = converter
            .take()
            .filter(|c| c.rate == rate && c.dropped == dropped);
        let converter = converter.insert(kept.unwrap_or_else(|| Converter {
            rate,
            dropped,
            converts: self.sound.phone.converts(rate),
        }));
        let stretch = (rate / STRETCHES).max(1) as usize;
        let wanted = samples
            .chunks(stretch)
            .all(|samples| self.add(sentence, (converter.converts)(samples)));
        if !wanted {
            return Ok(Vec::new());
        }
        let mut inner = locked(&self.sound.inner);
        if let Some(sentence) = inner.speech.iter_mut().find(|s| s.id == sentence) {
            sentence.whole = true;
        }
        Ok(inner.said())
    }

    /// Has `samples` played as the next of `sentence`, unless that has been
    /// dropped.
    fn add(&self, sentence: u64, samples: Vec<f32>) -> bool {
        let mut inner = locked(&self.sound.inner);
        let id = inner.number();
        let begins = inner.keeper.is_going();
        let Some(at) = inner.speech.iter().position(|s| s.id == sentence) else {
            return false;
        };
        if !samples.is_empty() {
            self.sound.phone.play(id, &samples);
            let sentence = &mut inner.speech[at];
            sentence.begun |= begins && at == 0;
            sentence.left.push_back(Stretch { id, samples });
        }
        true
    }

    /// Drops all that is to be said, without waiting for a sentence that is
    /// still being turned.
    pub fn stop(&self) {
        let unsaid = {
            let mut inner = locked(&self.sound.inner);
            if !self.has_the_sound(&inner) {
                return;
            }
            self.sound.phone.hush();
            inner.drop_speech()
        };
        run(unsaid, Ended::Cut);
    }

    /// How long a stretch of sound iOS really gives at once, whatever it was
    /// asked for: each waits that long before any of it is heard.
    pub fn block(&self) -> Duration {
        self.ear.heard().block
    }

    /// How long after it was played the last of any speech may still be on its
    /// way to whoever hears.
    pub fn lag(&self) -> Duration {
        locked(&self.sound.inner).latency + self.ear.delay()
    }
}

impl<P: Phone> Drop for Conversation<P> {
    fn drop(&mut self) {
        self.end();
    }
}

#[cfg(test)]
mod tests;
