use std::collections::VecDeque;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use tokio::sync::watch;

use crate::ear::{Ear, locked};
use crate::keeper::{Act, Event, Facts, Keeper, Seen};
use crate::state::State;
use crate::{Done, Hears};

/// The rate all speech is played at. The player keeps to one, since changing
/// it drops what waits to be played.
pub const SPEAKER_RATE: u32 = 48_000;
/// How long Desk has to have had nothing to say before other apps' music comes
/// back, so that it doesn't between two sentences.
const BREATH: Duration = Duration::from_secs(1);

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

struct Speech {
    id: u64,
    samples: Vec<f32>,
    done: Done,
}

struct Inner {
    keeper: Keeper,
    in_use: bool,
    latency: Duration,
    /// What was given to be played and hasn't been to its end, oldest first.
    speech: VecDeque<Speech>,
    next: u64,
    /// When there was last something to say.
    spoke: Option<Instant>,
}

impl Inner {
    fn next_id(&mut self) -> u64 {
        self.next += 1;
        self.next
    }

    /// Makes what the phone has been given to play so far unwanted, to be given
    /// again under other names.
    fn rename(&mut self) {
        let first = self.next + 1;
        self.next += self.speech.len() as u64;
        for (id, speech) in (first..).zip(&mut self.speech) {
            speech.id = id;
        }
    }

    fn take_speech(&mut self) -> Vec<Done> {
        self.speech.drain(..).map(|s| s.done).collect()
    }
}

/// The phone's one microphone and speaker, which one conversation at a time
/// has.
pub struct Sound<P> {
    phone: P,
    ear: OnceLock<Arc<Ear>>,
    inner: Mutex<Inner>,
    state: watch::Sender<State>,
}

impl<P: Phone> Sound<P> {
    pub fn new(phone: P) -> Self {
        Self {
            phone,
            ear: OnceLock::new(),
            inner: Mutex::new(Inner {
                keeper: Keeper::new(),
                in_use: false,
                latency: Duration::ZERO,
                speech: VecDeque::new(),
                next: 0,
                spoke: None,
            }),
            state: watch::Sender::new(State::Off),
        }
    }

    /// Begins a conversation's sound, which goes on until what this gives is
    /// dropped. It is to be called with the app in front, or iOS refuses the
    /// microphone. It doesn't wait: [`Conversation::state`] says how it goes.
    pub fn open(self: &Arc<Self>) -> Result<Conversation<P>, NotOpened> {
        let mut inner = locked(&self.inner);
        if inner.in_use {
            return Err(NotOpened::InUse);
        }
        let ear = match self.ear.get() {
            Some(ear) => Arc::clone(ear),
            None => {
                let ear = Ear::new()?;
                Arc::clone(self.ear.get_or_init(|| ear))
            }
        };
        inner.in_use = true;
        inner.keeper.open();
        self.phone.ask();
        drop(inner);
        self.show();
        Ok(Conversation {
            sound: Arc::clone(self),
            ear,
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
        let mut unsaid = Vec::new();
        if matches!(act, Act::Start | Act::Again) {
            inner.rename();
        } else if event == Event::Started && inner.keeper.is_going() {
            inner.rename();
            for speech in &inner.speech {
                self.phone.play(speech.id, &speech.samples);
            }
        } else if speaking && !inner.keeper.speaks() {
            unsaid = inner.take_speech();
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
        drop(inner);
        self.show();
        unsaid.into_iter().for_each(|done| done());
        answer
    }

    /// Whether speech given to [`Phone::play`] is still to be played.
    pub fn wants(&self, id: u64) -> bool {
        locked(&self.inner).speech.iter().any(|s| s.id == id)
    }

    pub fn played(&self, id: u64) {
        let speech = {
            let mut inner = locked(&self.inner);
            let at = inner.speech.iter().position(|s| s.id == id);
            inner.spoke = at.map_or(inner.spoke, |_| Some(Instant::now()));
            at.and_then(|at| inner.speech.remove(at))
        };
        if let Some(speech) = speech {
            (speech.done)();
        }
    }

    /// Shows the state as it is by now. Nothing else may be locked: whoever
    /// reads the state holds it, and may be asking for something of ours.
    fn show(&self) {
        self.state.send_if_modified(|shown| {
            let now = locked(&self.inner).keeper.state();
            std::mem::replace(shown, now) != now
        });
    }
}

/// A conversation's hold on the phone's sound, which goes when it is dropped.
pub struct Conversation<P: Phone> {
    sound: Arc<Sound<P>>,
    ear: Arc<Ear>,
}

impl<P: Phone> Conversation<P> {
    pub fn state(&self) -> watch::Receiver<State> {
        self.sound.state.subscribe()
    }

    /// Gives `hears` what the microphone hears from now on, in place of whoever
    /// had it. It is called on a thread of its own, which must not drop this.
    pub fn hear(&self, hears: Hears) {
        self.ear.give(Some(hears));
    }

    /// The person asked for it to go on ([`State::Paused`]).
    pub fn carry_on(&self) {
        self.sound.phone.carry_on();
    }

    /// Plays `samples`, at [`SPEAKER_RATE`], after what is already to be said.
    /// While the sound is paused they are dropped, and `done` is given back for
    /// the caller to run.
    #[must_use]
    pub fn play(&self, samples: Vec<f32>, done: Done) -> Option<Done> {
        let mut inner = locked(&self.sound.inner);
        if samples.is_empty() || !inner.keeper.speaks() {
            return Some(done);
        }
        let id = inner.next_id();
        self.sound.phone.play(id, &samples);
        inner.speech.push_back(Speech { id, samples, done });
        None
    }

    pub fn stop(&self) {
        let unsaid = {
            let mut inner = locked(&self.sound.inner);
            self.sound.phone.hush();
            inner.take_speech()
        };
        unsaid.into_iter().for_each(|done| done());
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
        self.ear.give(None);
        let unsaid = {
            let mut inner = locked(&self.sound.inner);
            inner.in_use = false;
            inner.spoke = None;
            inner.keeper.close();
            self.sound.phone.hush();
            self.sound.phone.close();
            inner.take_speech()
        };
        self.sound.show();
        unsaid.into_iter().for_each(|done| done());
    }
}

#[cfg(test)]
mod tests;
