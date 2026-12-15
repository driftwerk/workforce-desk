//! What a face on screen needs to look like it's the one talking, and
//! listening: the shape of its mouth for what is about to be heard, read from
//! the speech as it's queued to play (so every engine and voice is covered,
//! with no round trip), when the person starts and stops speaking, and how
//! loud they are meanwhile. The face wraps the audio an engine opens
//! ([`Face::tap`]); nothing is read or said while it's hidden.
//!
//! Mouths are placed on the wall clock at the moment they'll be heard. A
//! queued chunk starts when the chunk before it ends; when it's heard is
//! learnt from the speaker's own word that it has been ([`Timeline`]), which
//! covers the output's latency (Bluetooth's can be a fifth of a second).

mod lips;

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use eyre::Result;
use serde::Serialize;

pub use lips::{Lips, Mouth, STEP_MS};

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
pub struct Timeline {
    /// When what's queued so far will have been played out.
    end: Option<Instant>,
    latency: Duration,
    /// When each chunk not yet heard was expected to end.
    expected: HashMap<u64, Instant>,
}

/// Where a queued chunk lies.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Placed {
    /// When it starts to play.
    pub start: Instant,
    /// It follows straight on from the chunk before.
    pub follows: bool,
}

impl Timeline {
    pub fn queue(&mut self, id: u64, now: Instant, length: Duration) -> Placed {
        let (start, follows) = match self.end {
            Some(end) if end > now => (end, true),
            _ => (now, false),
        };
        let end = start + length;
        self.end = Some(end);
        self.expected.insert(id, end);
        Placed { start, follows }
    }

    /// Chunk `id` was heard to its end `at`. How late that was, against
    /// when it was due, is the speaker's latency; a chunk cut short, or one
    /// that was never played, says nothing.
    pub fn played(&mut self, id: u64, at: Instant) {
        let Some(due) = self.expected.remove(&id) else {
            return;
        };
        let Some(late) = at
            .checked_duration_since(due)
            .filter(|l| *l <= MOST_LATENCY)
        else {
            return;
        };
        self.latency = self
            .latency
            .mul_f64(1.0 - LATENCY_WEIGHT)
            .saturating_add(late.mul_f64(LATENCY_WEIGHT));
    }

    /// Drops everything queued; whether anything was still to be heard.
    pub fn hush(&mut self) -> bool {
        self.end = None;
        let waiting = !self.expected.is_empty();
        self.expected.clear();
        waiting
    }

    pub fn latency(&self) -> Duration {
        self.latency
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
    Hearing(bool),
    Level(f32, Instant),
}

type Sink = Box<dyn Fn(&FaceEvent) + Send>;

/// Turns what the audio does into what the face is told, on a thread of its
/// own: nothing is told from the audio threads.
struct Worker {
    sink: Sink,
    shown: Arc<AtomicBool>,
    timeline: Timeline,
    lips: Option<Lips>,
    /// When the next mouth starts to play.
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
            Signal::Hearing(speaking) if speaking != self.hearing => {
                self.hearing = speaking;
                self.loudest = 0.0;
                self.told = None;
                self.tell(&FaceEvent::Hearing { speaking });
            }
            Signal::Hearing(_) => {}
            Signal::Level(level, at) => {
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
        if samples.is_empty() || rate == 0 {
            return;
        }
        let length = Duration::from_secs_f64(samples.len() as f64 / f64::from(rate));
        let placed = self.timeline.queue(id, at, length);
        let lips = match &mut self.lips {
            Some(lips) if placed.follows && lips.rate() == rate => lips,
            slot => {
                self.next = placed.start;
                slot.insert(Lips::new(rate))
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
/// audio it taps.
pub struct Face {
    tx: Sender<Signal>,
    shown: Arc<AtomicBool>,
    ids: AtomicU64,
}

impl Face {
    /// Tells `sink` what the face should do, from a thread of its own.
    pub fn start(sink: impl Fn(&FaceEvent) + Send + 'static) -> Arc<Self> {
        let shown = Arc::new(AtomicBool::new(false));
        let (tx, rx) = channel();
        let mut worker = Worker::new(Box::new(sink), Arc::clone(&shown));
        if let Err(e) = std::thread::Builder::new()
            .name("voice-face".into())
            .spawn(move || rx.into_iter().for_each(|s| worker.handle(s)))
        {
            tracing::warn!("voice: the face can't start: {e}");
        }
        Arc::new(Self {
            tx,
            shown,
            ids: AtomicU64::new(0),
        })
    }

    /// Whether a face is on screen: only then is anything read or told.
    pub fn show(&self, on: bool) {
        self.shown.store(on, Ordering::Relaxed);
    }

    fn shown(&self) -> bool {
        self.shown.load(Ordering::Relaxed)
    }

    fn send(&self, signal: Signal) {
        let _ = self.tx.send(signal);
    }

    /// The person started (`true`) or stopped speaking.
    pub fn hearing(&self, speaking: bool) {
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
            if face.shown() && !samples.is_empty() {
                let rms =
                    (samples.iter().map(|s| s * s).sum::<f32>() / samples.len() as f32).sqrt();
                face.send(Signal::Level(rms, Instant::now()));
            }
            input(samples, rate);
        }))?;
        Ok(Arc::new(Tapped {
            out,
            face: Arc::clone(self),
        }))
    }
}

/// An engine's speaker, as the face sees it.
struct Tapped {
    out: SharedAudioOut,
    face: Arc<Face>,
}

impl AudioOut for Tapped {
    fn play(&self, samples: &[f32], rate: u32, done: Box<dyn FnOnce() + Send>) {
        let id = self.face.ids.fetch_add(1, Ordering::Relaxed);
        if self.face.shown() {
            self.face.send(Signal::Queued {
                id,
                samples: samples.to_vec(),
                rate,
                at: Instant::now(),
            });
        }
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
        self.face.send(Signal::Hush);
        self.out.stop();
    }

    fn lag(&self) -> Duration {
        self.out.lag()
    }
}

/// An engine that stops hears nobody any more, whatever its last word was.
impl Drop for Tapped {
    fn drop(&mut self) {
        self.face.hearing(false);
    }
}

#[cfg(test)]
mod tests;
