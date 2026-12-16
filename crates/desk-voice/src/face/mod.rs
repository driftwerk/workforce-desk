//! What a face on screen needs to look like it's the one talking, and
//! listening: the shape of its mouth for what is about to be heard, read from
//! the speech as it's queued to play (so every engine and voice is covered,
//! with no round trip), when the person starts and stops speaking, and how
//! loud they are meanwhile. The face wraps the audio an engine opens
//! ([`Face::tap`]); nothing is read or said while its setting is off.
//!
//! Mouths are placed on the wall clock at the moment they'll be heard. A
//! queued chunk starts when the chunk before it ends; when it's heard is
//! learnt from the speaker's own word that it has been ([`Timeline`]). On
//! macOS that word comes once the device has played it, so it covers the
//! output's latency (Bluetooth's can be a fifth of a second); elsewhere it
//! comes as the device takes it, so a device's own latency isn't covered.

mod lips;

use std::collections::HashMap;
use std::num::NonZeroU32;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use eyre::Result;
use serde::Serialize;

pub use lips::{Lips, Mouth, STEP_MS};

use crate::mix::rms;
use crate::{AudioIn, AudioOut, SharedAudioOut};

/// How often, at most, the person's loudness is told while they speak.
const LEVEL_EVERY: Duration = Duration::from_millis(60);
/// The most output latency believed: more is a stall, not the speaker.
const MOST_LATENCY: Duration = Duration::from_millis(500);
/// How much each new measure of the output's latency counts.
const LATENCY_WEIGHT: f64 = 0.3;

/// What the face is told (`voice-face`).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum FaceEvent {
    /// Mouths, one every `step` ms, the first heard at `at` (ms since the
    /// Unix epoch).
    Speak {
        at: u64,
        step: u32,
        mouths: Vec<Mouth>,
    },
    /// What was to be heard was stopped: the mouth closes now.
    Hush,
    /// The person started or stopped speaking.
    Hearing { speaking: bool },
    /// How loud the person is (root mean square, 0 to 1) while they speak.
    Level { level: f32 },
}

/// When queued speech will be heard: each chunk after the one before it,
/// late by what the speaker has shown its latency to be.
#[derive(Debug, Default)]
pub(crate) struct Timeline {
    end: Option<Instant>,
    /// None until the speaker has shown it once.
    latency: Option<Duration>,
    /// When each chunk not yet heard was expected to end; none for one placed
    /// blind, whose lateness isn't the speaker's.
    expected: HashMap<u64, Option<Instant>>,
    /// Speech the face never saw queued may still be playing.
    unseen: bool,
    /// The run under way started while some was.
    blind: bool,
}

/// Where a queued chunk lies.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Placed {
    pub start: Instant,
    /// It follows straight on from the chunk before.
    pub follows: bool,
}

impl Timeline {
    pub(crate) fn queue(&mut self, id: u64, now: Instant, length: Duration) -> Placed {
        let (start, follows) = match self.end {
            Some(end) if end > now => (end, true),
            _ => (now, false),
        };
        if !follows {
            self.blind = std::mem::take(&mut self.unseen);
        }
        let end = start + length;
        self.end = Some(end);
        self.expected.insert(id, (!self.blind).then_some(end));
        Placed { start, follows }
    }

    /// Chunk `id` was heard to its end `at`. How late that was, against
    /// when it was due, is the speaker's latency; a chunk cut short, one
    /// placed blind, or one that was never played, says nothing.
    pub(crate) fn played(&mut self, id: u64, at: Instant) {
        let Some(Some(due)) = self.expected.remove(&id) else {
            return;
        };
        let Some(late) = at
            .checked_duration_since(due)
            .filter(|l| *l <= MOST_LATENCY)
        else {
            return;
        };
        self.latency = Some(self.latency.map_or(late, |latency| {
            latency
                .mul_f64(1.0 - LATENCY_WEIGHT)
                .saturating_add(late.mul_f64(LATENCY_WEIGHT))
        }));
    }

    /// Drops everything queued; whether anything was still to be heard.
    pub(crate) fn hush(&mut self) -> bool {
        self.end = None;
        self.unseen = false;
        self.blind = false;
        let waiting = !self.expected.is_empty();
        self.expected.clear();
        waiting
    }

    /// The face is shown again: what it knew may be stale, and when speech
    /// was `missed`, some it never saw queued may still be playing.
    pub(crate) fn reveal(&mut self, missed: bool) {
        self.hush();
        self.unseen = missed;
    }

    pub(crate) fn latency(&self) -> Duration {
        self.latency.unwrap_or_default()
    }
}

/// `at` on the wall clock, in ms since the Unix epoch, given that `now` is
/// `wall`.
fn epoch_ms(at: Instant, now: Instant, wall: SystemTime) -> u64 {
    let wall = match at.checked_duration_since(now) {
        Some(ahead) => wall + ahead,
        None => wall - now.duration_since(at),
    };
    wall.duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

enum Signal {
    Queued {
        id: u64,
        samples: Vec<f32>,
        rate: u32,
        at: Instant,
    },
    Played {
        id: u64,
        at: Instant,
    },
    Hush,
    Shown {
        missed: bool,
    },
    Hearing(bool),
    Level {
        level: f32,
        at: Instant,
    },
}

type Sink = Box<dyn Fn(&FaceEvent) + Send>;

/// Turns what the audio does into what the face is told, on a thread of its
/// own: nothing is told from the audio threads.
struct Worker {
    sink: Sink,
    shown: Arc<AtomicBool>,
    timeline: Timeline,
    lips: Option<Lips>,
    next: Instant,
    hearing: bool,
    loudest: f32,
    told: Option<Instant>,
}

impl Worker {
    fn new(sink: Sink, shown: Arc<AtomicBool>) -> Self {
        Self {
            sink,
            shown,
            timeline: Timeline::default(),
            lips: None,
            next: Instant::now(),
            hearing: false,
            loudest: 0.0,
            told: None,
        }
    }

    fn tell(&self, event: &FaceEvent) {
        if self.shown.load(Ordering::Relaxed) {
            (self.sink)(event);
        }
    }

    fn handle(&mut self, signal: Signal) {
        match signal {
            Signal::Queued {
                id,
                samples,
                rate,
                at,
            } => self.queued(id, &samples, rate, at),
            Signal::Played { id, at } => self.timeline.played(id, at),
            Signal::Hush => {
                self.lips = None;
                if self.timeline.hush() {
                    self.tell(&FaceEvent::Hush);
                }
            }
            Signal::Shown { missed } => {
                self.lips = None;
                self.timeline.reveal(missed);
            }
            Signal::Hearing(speaking) if speaking != self.hearing => {
                self.hearing = speaking;
                self.loudest = 0.0;
                self.told = None;
                self.tell(&FaceEvent::Hearing { speaking });
            }
            Signal::Hearing(_) => {}
            Signal::Level { level, at } => {
                if !self.hearing {
                    return;
                }
                self.loudest = self.loudest.max(level);
                if self
                    .told
                    .is_some_and(|t| at.duration_since(t) < LEVEL_EVERY)
                {
                    return;
                }
                let level = (self.loudest * 1000.0).round() / 1000.0;
                self.tell(&FaceEvent::Level { level });
                self.loudest = 0.0;
                self.told = Some(at);
            }
        }
    }

    fn queued(&mut self, id: u64, samples: &[f32], rate: u32, at: Instant) {
        let Some(hz) = NonZeroU32::new(rate).filter(|_| !samples.is_empty()) else {
            return;
        };
        let length = Duration::from_secs_f64(samples.len() as f64 / f64::from(rate));
        let placed = self.timeline.queue(id, at, length);
        let lips = match &mut self.lips {
            Some(lips) if placed.follows && lips.rate() == hz => lips,
            slot => {
                self.next = placed.start;
                slot.insert(Lips::new(hz))
            }
        };
        let mouths = lips.feed(samples);
        if mouths.is_empty() {
            return;
        }
        let step = Duration::from_millis(u64::from(STEP_MS));
        let first = self.next + self.timeline.latency();
        self.next += step * mouths.len() as u32;
        self.tell(&FaceEvent::Speak {
            at: epoch_ms(first, Instant::now(), SystemTime::now()),
            step: STEP_MS,
            mouths,
        });
    }
}

/// The face's side of voice: one for the app, outliving the engines whose
/// audio it taps. Until its setting first turns it on it has no thread, and
/// while the setting is off the audio passes it by.
pub struct Face {
    worker: Mutex<Option<Worker>>,
    tx: OnceLock<Sender<Signal>>,
    shown: Arc<AtomicBool>,
    /// The person is speaking: only then is how loud they are wanted.
    hearing: AtomicBool,
    /// When speech played past it while its setting was off will have
    /// ended, in ms after `born`.
    unseen_until: AtomicU64,
    born: Instant,
    ids: AtomicU64,
}

impl Face {
    /// A face that tells `sink` what to do, from a thread of its own.
    pub fn new(sink: impl Fn(&FaceEvent) + Send + 'static) -> Arc<Self> {
        let shown = Arc::new(AtomicBool::new(false));
        Arc::new(Self {
            worker: Mutex::new(Some(Worker::new(Box::new(sink), Arc::clone(&shown)))),
            tx: OnceLock::new(),
            shown,
            hearing: AtomicBool::new(false),
            unseen_until: AtomicU64::new(0),
            born: Instant::now(),
            ids: AtomicU64::new(0),
        })
    }

    /// Whether the talking head's setting is on: only then is anything read
    /// or told.
    pub fn show(&self, on: bool) {
        if on && !self.shown.swap(true, Ordering::Relaxed) {
            self.tx.get_or_init(|| self.spawn());
            self.send(Signal::Shown {
                missed: self.unseen_until.load(Ordering::Relaxed) > self.age_ms(),
            });
        } else if !on {
            self.shown.store(false, Ordering::Relaxed);
        }
    }

    fn spawn(&self) -> Sender<Signal> {
        let (tx, rx) = channel();
        let worker = self
            .worker
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        if let Some(mut worker) = worker
            && let Err(e) = std::thread::Builder::new()
                .name("voice-face".into())
                .spawn(move || rx.into_iter().for_each(|s| worker.handle(s)))
        {
            tracing::warn!("voice: the face can't start: {e}");
        }
        tx
    }

    fn age_ms(&self) -> u64 {
        self.born.elapsed().as_millis() as u64
    }

    /// Speech of `length` ms is to play past it, after any already queued.
    fn unseen(&self, length: u64) {
        let now = self.age_ms();
        self.unseen_until
            .update(Ordering::Relaxed, Ordering::Relaxed, |end| {
                end.max(now) + length
            });
    }

    fn shown(&self) -> bool {
        self.shown.load(Ordering::Relaxed)
    }

    fn send(&self, signal: Signal) {
        if let Some(tx) = self.tx.get() {
            let _ = tx.send(signal);
        }
    }

    /// What was queued is dropped: told when shown, else nothing unseen is
    /// playing any more.
    fn hush(&self) {
        if self.shown() {
            self.send(Signal::Hush);
        } else {
            self.unseen_until.store(0, Ordering::Relaxed);
        }
    }

    /// The person started (`true`) or stopped speaking.
    pub fn hearing(&self, speaking: bool) {
        self.hearing.store(speaking, Ordering::Relaxed);
        self.send(Signal::Hearing(speaking));
    }

    /// Opens audio with `open`, the microphone still going to `input`, so
    /// that the face hears both sides of it.
    pub fn tap(
        self: &Arc<Self>,
        input: AudioIn,
        open: impl FnOnce(AudioIn) -> Result<SharedAudioOut>,
    ) -> Result<SharedAudioOut> {
        let face = Arc::clone(self);
        let out = open(Box::new(move |samples, rate| {
            if face.shown() && face.hearing.load(Ordering::Relaxed) {
                face.send(Signal::Level {
                    level: rms(samples),
                    at: Instant::now(),
                });
            }
            input(samples, rate);
        }))?;
        Ok(Arc::new(Tapped {
            out,
            face: Arc::clone(self),
        }))
    }
}

struct Tapped {
    out: SharedAudioOut,
    face: Arc<Face>,
}

impl AudioOut for Tapped {
    fn play(&self, samples: &[f32], rate: u32, done: Box<dyn FnOnce() + Send>) {
        if !self.face.shown() {
            self.face
                .unseen((samples.len() as u64 * 1000).div_ceil(u64::from(rate.max(1))));
            return self.out.play(samples, rate, done);
        }
        let id = self.face.ids.fetch_add(1, Ordering::Relaxed);
        self.face.send(Signal::Queued {
            id,
            samples: samples.to_vec(),
            rate,
            at: Instant::now(),
        });
        let face = Arc::clone(&self.face);
        self.out.play(
            samples,
            rate,
            Box::new(move || {
                face.send(Signal::Played {
                    id,
                    at: Instant::now(),
                });
                done();
            }),
        );
    }

    /// Hushed first: stopping answers what was queued as played, which
    /// mustn't be taken for having been heard.
    fn stop(&self) {
        self.face.hush();
        self.out.stop();
    }

    fn lag(&self) -> Duration {
        self.out.lag()
    }
}

/// An engine that lets its audio go hears nobody any more and says nothing
/// more, whatever it was doing.
impl Drop for Tapped {
    fn drop(&mut self) {
        self.face.hearing(false);
        self.face.hush();
    }
}

#[cfg(test)]
mod tests;
