//! Audio that keeps going: the platform's microphone and speaker, built on
//! the devices the person chose (or the system's), and built again whenever
//! that stops being right — a device unplugged or plugged back in, the
//! system's default changing, the system stopping the audio after a
//! configuration change, or the person choosing differently. What's
//! listening keeps the same [`AudioOut`] throughout, so a conversation goes
//! on over the change rather than going silent.
//!
//! The microphone is always the one chosen: when it isn't connected or won't
//! start, Desk says so and offers the choice, and never listens on another
//! in its place. Opening never hangs: each way of opening runs within a
//! deadline ([`super::deadline`]), and opening is tried once more before
//! it's given up.
//!
//! Everything the microphone hears passes through one place ([`Hearing`]),
//! which measures it for the level meter (and to tell a microphone that
//! hears nothing at all), quiets it while Desk speaks when there's no echo
//! canceller, holds it back unless push to talk is held when that's how the
//! person listens, and records it for Test.

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use eyre::{Result, eyre};
use serde::Serialize;

use super::deadline::AUDIO;
use super::devices::{self, Device, Devices, Resolved};
use super::gate::Speaking;
use super::prefs::{self, AudioPrefs, DeviceChoice};
use super::{SharedIn, platform};
use crate::{Audio, AudioIn, AudioOut, SharedAudioOut};

pub(crate) type Done = Box<dyn FnOnce() + Send>;

/// One way of opening the audio, tried in turn ([`attempts`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Attempt {
    /// The microphone's device id; `None` is the system's. Unused unless
    /// `listen`.
    pub input: Option<String>,
    pub output: Option<String>,
    pub listen: bool,
    /// The platform's echo canceller (macOS voice processing).
    pub cancel_echo: bool,
}

/// A microphone and speaker as the platform opened them.
pub(crate) trait Backend: Send + Sync {
    fn play(&self, samples: &[f32], rate: u32, done: Done);
    fn stop(&self);
    fn lag(&self) -> Duration {
        Duration::ZERO
    }
    /// False once the system stopped it or its device went away.
    fn healthy(&self) -> bool;
}

/// The ways to try, best first: the chosen speaker with the echo canceller,
/// then without it (quiet while Desk speaks), then the same on the system's
/// speaker. The microphone is `input` in every one: another is never tried
/// in its place.
pub(crate) fn attempts(
    input: Option<&str>,
    output: Option<&str>,
    listen: bool,
    echo_cancel: bool,
    has_canceller: bool,
) -> Vec<Attempt> {
    let canceller = listen && echo_cancel && has_canceller;
    std::iter::once(output)
        .chain(output.is_some().then_some(None))
        .flat_map(|speaker| {
            [true, false]
                .into_iter()
                .filter(move |vp| !vp || canceller)
                .map(move |cancel_echo| Attempt {
                    input: input.filter(|_| listen).map(str::to_string),
                    output: speaker.map(str::to_string),
                    listen,
                    cancel_echo,
                })
        })
        .collect()
}

/// What kept the audio from opening as wanted, in the person's words.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Trouble {
    /// The chosen microphone isn't connected.
    Away(String),
    /// None is chosen, and the system has none.
    NoMicrophone,
    /// The microphone is there but won't start.
    WontStart(String),
    /// The system's audio stopped answering.
    NotAnswering,
    /// No speaker would open.
    Speaker,
}

impl Trouble {
    /// Whether trying again may help: not while a device isn't there.
    fn passing(&self) -> bool {
        matches!(
            self,
            Trouble::WontStart(_) | Trouble::NotAnswering | Trouble::Speaker
        )
    }
}

impl std::fmt::Display for Trouble {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Trouble::Away(mic) => write!(
                f,
                "{mic} isn’t connected: plug it in, or choose another microphone."
            ),
            Trouble::NoMicrophone => f.write_str(
                "Desk can’t find a microphone: plug one in, or choose one in Settings › Voice.",
            ),
            Trouble::WontStart(mic) => write!(
                f,
                "{mic} won’t start: unplug it and plug it back in, or choose another microphone."
            ),
            Trouble::NotAnswering => f.write_str(
                "This computer’s audio isn’t answering, so the microphone and speaker can’t start. Try again in a moment.",
            ),
            Trouble::Speaker => f.write_str(
                "No speaker or headphones would start: check they’re connected, or choose another speaker.",
            ),
        }
    }
}

/// The microphone to open: the chosen one, or the system's when none is
/// chosen. Never another in the chosen one's place.
fn microphone(chosen: Option<&DeviceChoice>, mic: &Resolved) -> Result<Option<String>, Trouble> {
    match (mic, chosen) {
        (Resolved::Chosen(d), _) => Ok(Some(d.id.clone())),
        (Resolved::System(_), Some(c)) => Err(Trouble::Away(c.name.clone())),
        (Resolved::System(Some(_)), None) => Ok(None),
        (Resolved::System(None), None) => Err(Trouble::NoMicrophone),
    }
}

/// Why no way of opening worked.
enum Failed {
    NotAnswering,
    Refused(eyre::Report),
}

/// What the person sees of the audio in use.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioStatus {
    /// A microphone is open.
    pub listening: bool,
    pub input: Option<Device>,
    pub output: Option<Device>,
    /// The echo canceller is removing Desk's voice from the microphone.
    pub echo_cancelled: bool,
    /// The microphone goes quiet while Desk speaks (no echo canceller).
    pub quiet_while_speaking: bool,
    /// The open microphone has heard nothing at all for a while: it's muted,
    /// switched off, or not being worn.
    pub hears_nothing: bool,
    /// Why the microphone isn't open, in the person's words.
    pub problem: Option<String>,
    /// What isn't as chosen, in the person's words.
    pub notes: Vec<String>,
}

/// The status of audio opened with `attempt` for what was wanted, and what
/// kept the microphone from it, if anything did.
fn describe(
    attempt: &Attempt,
    wanted: &AudioPrefs,
    devices: &Devices,
    trouble: Option<&Trouble>,
) -> AudioStatus {
    let find = |list: &[Device], id: Option<&str>| match id {
        Some(id) => list.iter().find(|d| d.id == id).cloned(),
        None => list.iter().find(|d| d.is_default).cloned(),
    };
    let mic = attempt
        .listen
        .then(|| find(&devices.inputs, attempt.input.as_deref()))
        .flatten();
    let speaker = find(&devices.outputs, attempt.output.as_deref());
    let echo = (attempt.listen
        && wanted.echo_cancel
        && platform::HAS_ECHO_CANCELLER
        && !attempt.cancel_echo)
        .then(|| {
            format!(
                "Echo cancelling won’t work with {}, so Desk quiets the microphone while it speaks.",
                mic.as_ref()
                    .map_or("this microphone", |d| d.name.as_str())
            )
        });
    let notes = echo
        .into_iter()
        .chain(speaker_note(
            wanted.output.as_ref(),
            devices,
            speaker.as_ref(),
        ))
        .collect();
    AudioStatus {
        listening: attempt.listen,
        input: mic,
        output: speaker,
        echo_cancelled: attempt.cancel_echo,
        quiet_while_speaking: quiet_while_speaking(attempt, wanted),
        hears_nothing: false,
        problem: trouble.map(Trouble::to_string),
        notes,
    }
}

/// What to say of the speaker in use when it isn't the one chosen.
fn speaker_note(
    chosen: Option<&DeviceChoice>,
    devices: &Devices,
    in_use: Option<&Device>,
) -> Option<String> {
    let chosen = chosen?;
    let playing = in_use.map_or("the system’s speaker", |d| d.name.as_str());
    match devices.output(Some(chosen)) {
        Resolved::Chosen(d) if in_use.is_some_and(|u| u.id == d.id) => None,
        Resolved::Chosen(_) => Some(format!(
            "{} wouldn’t open, so Desk is playing on {playing}.",
            chosen.name
        )),
        Resolved::System(_) => Some(format!(
            "{} isn’t connected, so Desk is playing on {playing} until it’s back.",
            chosen.name
        )),
    }
}

/// Without an echo canceller, the microphone goes quiet while Desk speaks:
/// if the person wants echo kept out, and the microphone is open.
fn quiet_while_speaking(attempt: &Attempt, wanted: &AudioPrefs) -> bool {
    attempt.listen && wanted.echo_cancel && !attempt.cancel_echo
}

/// What the devices and choices come to: the ids to open (`None`, the
/// system's) and the devices they are now. Audio is built again when this
/// changes.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Target {
    input: Option<String>,
    input_is: Option<String>,
    output: Option<String>,
    output_is: Option<String>,
}

impl Target {
    fn of(input: &Resolved, output: &Resolved) -> Self {
        Self {
            input: input.id().map(str::to_string),
            input_is: input.device().map(|d| d.id.clone()),
            output: output.id().map(str::to_string),
            output_is: output.device().map(|d| d.id.clone()),
        }
    }
}

// ── The level meter ──────────────────────────────────────────────────────

static LEVEL: AtomicU32 = AtomicU32::new(0);
static LEVEL_AT: AtomicU64 = AtomicU64::new(0);

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// Keeps how loud `samples` are (root mean square) for the level meter.
fn measure(samples: &[f32]) {
    if samples.is_empty() {
        return;
    }
    let rms = (samples.iter().map(|s| s * s).sum::<f32>() / samples.len() as f32).sqrt();
    LEVEL.store(rms.to_bits(), Ordering::Relaxed);
    LEVEL_AT.store(now_ms(), Ordering::Relaxed);
}

/// No sample louder than this (−80 dBFS) is nothing at all: a microphone
/// that's muted, switched off or not being worn. A worn one in a quiet room
/// still peaks around 1e-3.
const SILENT_PEAK: f32 = 1e-4;

/// Whether `samples` hold any sound.
fn sound(samples: &[f32]) -> bool {
    samples.iter().any(|s| s.abs() >= SILENT_PEAK)
}
/// How long an open microphone hears nothing before Desk says so.
const SILENT_FOR: Duration = Duration::from_secs(8);

/// Whether a microphone that last heard something at `last_sound` (or was
/// opened then) has heard nothing at all since, for a while. Not while
/// Desk speaks: the echo canceller may quiet everything then.
fn hears_nothing(last_sound: u64, speaking: bool, now: u64) -> bool {
    !speaking && now.saturating_sub(last_sound) >= SILENT_FOR.as_millis() as u64
}

/// How loud the open microphone is now (root mean square, 0 to 1), before
/// anything quiets it; 0 when no microphone is open.
pub fn level() -> f32 {
    if now_ms().saturating_sub(LEVEL_AT.load(Ordering::Relaxed)) > 500 {
        return 0.0;
    }
    f32::from_bits(LEVEL.load(Ordering::Relaxed))
}

// ── What the microphone hears ────────────────────────────────────────────

#[derive(Default)]
struct Recording {
    samples: Vec<f32>,
    rate: u32,
    seconds: f32,
    /// Desk spoke while it recorded, so its own voice may be in it.
    desk_spoke: bool,
    /// The microphone's rate changed, so it started again part-way.
    restarted: bool,
}

impl Recording {
    fn full(&self) -> bool {
        self.rate > 0 && self.samples.len() as f32 >= self.seconds * self.rate as f32
    }
}

/// Where the platform's microphone samples go.
struct Hearing {
    to: Option<SharedIn>,
    speaking: Arc<Speaking>,
    /// No echo canceller: quiet while Desk speaks.
    gated: AtomicBool,
    /// Test is recording or playing back: what's heard isn't for anyone.
    testing: AtomicBool,
    recording: Mutex<Option<Recording>>,
    /// When the microphone last heard more than silence, or was opened.
    last_sound: AtomicU64,
}

impl Hearing {
    fn hear(&self, samples: &[f32], rate: u32) {
        measure(samples);
        if sound(samples) || self.speaking.now() {
            self.last_sound.store(now_ms(), Ordering::Relaxed);
        }
        if self.testing.load(Ordering::SeqCst)
            && let Some(r) = lock(&self.recording).as_mut().filter(|r| !r.full())
        {
            if r.rate != rate {
                r.restarted |= r.rate != 0;
                r.samples.clear();
                r.rate = rate;
            }
            r.samples.extend_from_slice(samples);
            r.desk_spoke |= self.speaking.now();
        }
        let Some(to) = &self.to else { return };
        let quiet = self.testing.load(Ordering::SeqCst)
            || (self.gated.load(Ordering::SeqCst) && self.speaking.now())
            || !prefs::hearing();
        if quiet {
            SILENCE.with(|s| {
                let mut s = s.borrow_mut();
                s.clear();
                s.resize(samples.len(), 0.0);
                to(&s, rate);
            });
        } else {
            to(samples, rate);
        }
    }
}

thread_local! {
    static SILENCE: std::cell::RefCell<Vec<f32>> = const { std::cell::RefCell::new(Vec::new()) };
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

// ── The audio that keeps going ───────────────────────────────────────────

struct Current {
    backend: Box<dyn Backend>,
    target: Target,
    prefs: AudioPrefs,
    /// What kept the microphone from opening: only the speaker is.
    trouble: Option<Trouble>,
}

struct Inner {
    listen: bool,
    hearing: Arc<Hearing>,
    speaking: Arc<Speaking>,
    current: Mutex<Option<Current>>,
    status: Mutex<AudioStatus>,
    /// Held while building, so dropping waits for a build under way.
    building: Mutex<()>,
    alive: AtomicBool,
}

/// The microphone (when listening) and speaker, kept on the right devices.
pub struct Live {
    inner: Arc<Inner>,
}

/// The audio with the microphone open, if any: what the meter and Test use
/// rather than opening the microphone a second time.
static MIC: Mutex<Option<Weak<Inner>>> = Mutex::new(None);
/// The microphone opened only for the meter, while nothing else has it.
static METER: Mutex<Option<Live>> = Mutex::new(None);

/// How often the supervisor checks the audio is still running.
const TICK: Duration = Duration::from_millis(250);
/// The longest it waits between attempts while nothing will open.
const MOST_BACKOFF: Duration = Duration::from_secs(10);
const STOPPED: &str = "the audio device stopped";
const MIC_RETRY: &str = "the microphone wasn’t open";
/// More stops than this within the window, and it waits a while.
const STOPS_ALLOWED: usize = 3;
const STOPS_WINDOW: Duration = Duration::from_secs(10);
/// How long one way of opening the audio may take.
const OPEN_WITHIN: Duration = Duration::from_secs(6);
/// How long closing the audio may take.
const CLOSE_WITHIN: Duration = Duration::from_secs(3);
/// How long opening waits before trying once more.
const RETRY_AFTER: Duration = Duration::from_secs(1);

impl Live {
    /// Opens audio: the microphone too when `listen`, its samples to `to`.
    /// Tried once more after a moment when it may yet open; refused in the
    /// person's words when it won't.
    fn open(listen: bool, to: Option<SharedIn>) -> Result<Self> {
        let speaking = Arc::new(Speaking::default());
        let inner = Arc::new(Inner {
            listen,
            hearing: Arc::new(Hearing {
                to,
                speaking: speaking.clone(),
                gated: AtomicBool::new(false),
                testing: AtomicBool::new(false),
                recording: Mutex::new(None),
                last_sound: AtomicU64::new(now_ms()),
            }),
            speaking,
            current: Mutex::new(None),
            status: Mutex::new(AudioStatus::default()),
            building: Mutex::new(()),
            alive: AtomicBool::new(true),
        });
        inner
            .build("opening", true)
            .or_else(|trouble| {
                if !trouble.passing() {
                    return Err(trouble);
                }
                tracing::warn!("voice: {trouble} Trying once more.");
                std::thread::sleep(RETRY_AFTER);
                inner.build("opening again", true)
            })
            .map_err(|trouble| eyre!("{trouble}"))?;
        if listen {
            *lock(&MIC) = Some(Arc::downgrade(&inner));
        }
        let watched = inner.clone();
        std::thread::Builder::new()
            .name("voice-audio-watch".into())
            .spawn(move || watched.watch())?;
        Ok(Self { inner })
    }
}

/// Stops and drops `backend` on a thread of its own, waiting a while only:
/// speech it was playing is answered as stopped, so nothing waits on it.
fn close(backend: Box<dyn Backend>, why: &str) {
    let closed = AUDIO.within(CLOSE_WITHIN, move || {
        backend.stop();
        drop(backend);
    });
    if closed.is_err() {
        tracing::warn!(why, "voice: the audio didn’t close within {CLOSE_WITHIN:?}");
    }
}

/// Audio just opened, and what it was opened for.
struct Opened {
    attempt: Attempt,
    backend: Box<dyn Backend>,
    wanted: AudioPrefs,
    devices: Devices,
    target: Target,
    /// What kept the microphone from it: only the speaker is open.
    trouble: Option<Trouble>,
}

impl Opened {
    /// The audio to keep, and what the person sees of it, logged.
    fn settle(self, why: &str) -> (Current, AudioStatus) {
        let status = describe(
            &self.attempt,
            &self.wanted,
            &self.devices,
            self.trouble.as_ref(),
        );
        tracing::info!(
            why,
            input = status.input.as_ref().map(|d| d.name.as_str()),
            output = status.output.as_ref().map(|d| d.name.as_str()),
            echo_cancelled = status.echo_cancelled,
            quiet_while_speaking = status.quiet_while_speaking,
            "voice: audio open"
        );
        for note in status.problem.iter().chain(&status.notes) {
            tracing::info!("voice: {note}");
        }
        let current = Current {
            backend: self.backend,
            target: self.target,
            prefs: self.wanted,
            trouble: self.trouble,
        };
        (current, status)
    }
}

impl Inner {
    /// Builds the audio for the devices and choices as they are now, the
    /// one before it, if any, closed first. Its microphone is the one
    /// chosen or none: when that won't open, `strict` gives up, and
    /// otherwise only the speaker is opened, the trouble answered, until
    /// the microphone can be had ([`Self::retry_microphone`]).
    fn build(&self, why: &str, strict: bool) -> Result<Option<Trouble>, Trouble> {
        let _building = lock(&self.building);
        if !self.alive.load(Ordering::SeqCst) {
            return Ok(None);
        }
        let old = lock(&self.current).take();
        if let Some(old) = old {
            let lost = self.speaking.pending();
            close(old.backend, why);
            self.speaking.stopped();
            if lost > 0 {
                tracing::warn!(
                    lost,
                    why,
                    "voice: speech stopped: the audio changed mid-reply"
                );
            }
            // A voice-processing unit winds down in the background; the
            // next one won't start until it has.
            std::thread::sleep(platform::SETTLE);
        }
        let opened = self.open_audio(strict).inspect_err(|trouble| {
            *lock(&self.status) = AudioStatus {
                problem: Some(trouble.to_string()),
                ..AudioStatus::default()
            };
        })?;
        let (current, status) = opened.settle(why);
        let trouble = current.trouble.clone();
        self.keep(current, status, &mut lock(&self.current));
        Ok(trouble)
    }

    /// Tries the microphone again beside the speaker open on its own, which
    /// plays on meanwhile and gives way only if nothing is being said, so no
    /// reply is cut short or lost for it.
    fn retry_microphone(&self) -> Result<Option<Trouble>, Trouble> {
        let _building = lock(&self.building);
        if !self.alive.load(Ordering::SeqCst) {
            return Ok(None);
        }
        let opened = self.open_audio(true).inspect_err(|trouble| {
            if *trouble != Trouble::NotAnswering
                && let Some(c) = lock(&self.current).as_mut()
            {
                c.trouble = Some(trouble.clone());
                lock(&self.status).problem = Some(trouble.to_string());
            }
        })?;
        let mut current = lock(&self.current);
        if self.speaking.pending() > 0 {
            let trouble = current.as_ref().and_then(|c| c.trouble.clone());
            drop(current);
            close(opened.backend, "Desk began speaking");
            return Ok(trouble);
        }
        let (new, status) = opened.settle(MIC_RETRY);
        let old = current.take();
        self.keep(new, status, &mut current);
        drop(current);
        if let Some(old) = old {
            close(old.backend, MIC_RETRY);
        }
        Ok(None)
    }

    /// Makes `current` the audio in use, as `status` says.
    fn keep(&self, current: Current, status: AudioStatus, slot: &mut Option<Current>) {
        self.hearing.last_sound.store(now_ms(), Ordering::Relaxed);
        *lock(&self.status) = status;
        *slot = Some(current);
    }

    /// Opens the audio for the devices and choices as they are now: the
    /// chosen microphone, or with `strict` off, the speaker alone when it
    /// won't open.
    fn open_audio(&self, strict: bool) -> Result<Opened, Trouble> {
        let wanted = prefs::get();
        let devices = devices::list().ok_or(Trouble::NotAnswering)?;
        let input = devices.input(wanted.input.as_ref());
        let output = devices.output(wanted.output.as_ref());
        let tries = |mic: Option<&str>, listen: bool| {
            attempts(
                mic,
                output.id(),
                listen,
                wanted.echo_cancel,
                platform::HAS_ECHO_CANCELLER && platform::can_cancel_echo(input.device()),
            )
        };
        let speaker_alone = || {
            self.first_to_open(&tries(None, false), &wanted)
                .map_err(|failed| match failed {
                    Failed::NotAnswering => Trouble::NotAnswering,
                    Failed::Refused(e) => {
                        tracing::warn!("voice: no speaker would open: {e:#}");
                        Trouble::Speaker
                    }
                })
        };
        let opened = if self.listen {
            microphone(wanted.input.as_ref(), &input)
                .and_then(|mic| {
                    self.first_to_open(&tries(mic.as_deref(), true), &wanted)
                        .map_err(|failed| match failed {
                            Failed::NotAnswering => Trouble::NotAnswering,
                            Failed::Refused(_) => {
                                Trouble::WontStart(input.device().map_or_else(
                                    || "The microphone".to_string(),
                                    |d| d.name.clone(),
                                ))
                            }
                        })
                })
                .map(|opened| (opened, None))
                .or_else(|trouble| match trouble {
                    Trouble::NotAnswering => Err(trouble),
                    _ if strict => Err(trouble),
                    _ => speaker_alone().map(|opened| (opened, Some(trouble))),
                })
        } else {
            speaker_alone().map(|opened| (opened, None))
        };
        let ((attempt, backend), trouble) = opened?;
        let target = Target::of(&input, &output);
        Ok(Opened {
            attempt,
            backend,
            wanted,
            devices,
            target,
            trouble,
        })
    }

    /// The first of `tries` to open, each within [`OPEN_WITHIN`]. One that
    /// overruns ends the trying: the system isn't answering.
    fn first_to_open(
        &self,
        tries: &[Attempt],
        wanted: &AudioPrefs,
    ) -> Result<(Attempt, Box<dyn Backend>), Failed> {
        let mut refused = None;
        // A voice-processing unit that failed winds down in the background:
        // the plain microphone tried next starts only once it has, so that
        // one attempt is given a few tries, `SETTLE` apart.
        let mut winding_down = false;
        for attempt in tries {
            let rounds = if winding_down && !attempt.cancel_echo {
                winding_down = false;
                platform::RETRIES_AFTER_VP
            } else {
                1
            };
            // Without an echo canceller, quiet while Desk speaks from the
            // first buffer the new tap hears.
            self.hearing
                .gated
                .store(quiet_while_speaking(attempt, wanted), Ordering::SeqCst);
            for round in 0..rounds {
                if rounds > 1 {
                    std::thread::sleep(platform::SETTLE);
                }
                if !AUDIO.answering() {
                    return Err(Failed::NotAnswering);
                }
                let to = attempt.listen.then(|| {
                    let hearing = self.hearing.clone();
                    Arc::new(move |s: &[f32], r: u32| hearing.hear(s, r)) as SharedIn
                });
                let tried = attempt.clone();
                match AUDIO.within(OPEN_WITHIN, move || {
                    objc_pool(|| platform::build(&tried, to))
                }) {
                    Ok(Ok(backend)) => return Ok((attempt.clone(), backend)),
                    Ok(Err(e)) => {
                        tracing::warn!(?attempt, "voice: audio won’t open that way: {e:#}");
                        if round + 1 == rounds {
                            winding_down |= attempt.cancel_echo;
                            refused = Some(e);
                        }
                    }
                    Err(_) => {
                        tracing::warn!(
                            ?attempt,
                            "voice: audio didn’t open within {OPEN_WITHIN:?}: the system isn’t answering"
                        );
                        return Err(Failed::NotAnswering);
                    }
                }
            }
        }
        Err(refused.map_or(Failed::NotAnswering, Failed::Refused))
    }

    /// Why the audio needs building again, if it does.
    fn stale(&self, devices: Option<&Devices>) -> Option<&'static str> {
        let current = lock(&self.current);
        let Some(c) = current.as_ref() else {
            return Some("the audio wasn’t open");
        };
        if !c.backend.healthy() {
            return Some(STOPPED);
        }
        let wanted = prefs::get();
        if wanted.rebuilds(&c.prefs) {
            return Some("the audio settings changed");
        }
        // A microphone that wouldn't start is tried again, between replies.
        if c.trouble.as_ref().is_some_and(Trouble::passing) && self.speaking.pending() == 0 {
            return Some(MIC_RETRY);
        }
        let devices = devices?;
        let target = Target::of(
            &devices.input(wanted.input.as_ref()),
            &devices.output(wanted.output.as_ref()),
        );
        let target = Target {
            input_is: target.input_is.filter(|_| self.listen),
            input: target.input.filter(|_| self.listen),
            ..target
        };
        let built = Target {
            input_is: c.target.input_is.clone().filter(|_| self.listen),
            input: c.target.input.clone().filter(|_| self.listen),
            ..c.target.clone()
        };
        (target != built).then_some("the audio devices changed")
    }

    /// Whether the open microphone has heard nothing at all for a while.
    fn hears_nothing(&self) -> bool {
        lock(&self.status).listening
            && hears_nothing(
                self.hearing.last_sound.load(Ordering::Relaxed),
                self.speaking.now(),
                now_ms(),
            )
    }

    /// Until dropped: builds the audio again whenever it's stale.
    fn watch(self: Arc<Self>) {
        let mut last_poll = Instant::now();
        let mut generation = prefs::generation();
        let mut backoff = TICK;
        let mut retry_at: Option<Instant> = None;
        let mut silent = false;
        // When the audio stopped by itself: a device that stops whatever is
        // built on it is given time rather than rebuilt over and over.
        let mut stops: Vec<Instant> = Vec::new();
        while self.alive.load(Ordering::SeqCst) {
            std::thread::sleep(TICK);
            if !self.alive.load(Ordering::SeqCst) {
                break;
            }
            if self.hears_nothing() != silent {
                silent = !silent;
                if silent {
                    tracing::warn!("voice: the microphone hears nothing");
                } else {
                    tracing::info!("voice: the microphone hears sound again");
                }
            }
            if retry_at.is_some_and(|at| Instant::now() < at) {
                continue;
            }
            let poll = last_poll.elapsed() >= platform::POLL || prefs::generation() != generation;
            let devices = poll
                .then(|| {
                    last_poll = Instant::now();
                    generation = prefs::generation();
                    devices::list()
                })
                .flatten();
            let Some(why) = self.stale(devices.as_ref()) else {
                continue;
            };
            if why == STOPPED {
                stops.retain(|t| t.elapsed() < STOPS_WINDOW);
                stops.push(Instant::now());
                if stops.len() > STOPS_ALLOWED {
                    tracing::warn!(
                        "voice: the audio keeps stopping; waiting before opening it again"
                    );
                    stops.clear();
                    retry_at = Some(Instant::now() + MOST_BACKOFF / 5);
                    continue;
                }
            }
            let built = if why == MIC_RETRY {
                self.retry_microphone()
            } else {
                self.build(why, false)
            };
            match built {
                Ok(None) => {
                    backoff = TICK;
                    retry_at = None;
                }
                built => {
                    if backoff == TICK {
                        match built {
                            Err(trouble) => tracing::warn!(
                                "voice: the audio won’t open as wanted yet: {trouble}"
                            ),
                            _ => tracing::warn!(
                                "voice: only the speaker is open; the microphone is tried again"
                            ),
                        }
                    }
                    retry_at = Some(Instant::now() + backoff);
                    backoff = (backoff * 2).min(MOST_BACKOFF);
                }
            }
        }
    }

    fn play(&self, samples: &[f32], rate: u32, done: Done) {
        let speaking = self.speaking.clone();
        speaking.started();
        let done: Done = Box::new(move || {
            speaking.finished();
            done();
        });
        match lock(&self.current).as_ref() {
            Some(c) => c.backend.play(samples, rate, done),
            None => done(),
        }
    }
}

/// Runs `f` in an autorelease pool of its own on macOS, so a failed
/// attempt's objects are gone before the next.
fn objc_pool<T>(f: impl FnOnce() -> T) -> T {
    #[cfg(target_os = "macos")]
    {
        objc2::rc::autoreleasepool(|_| f())
    }
    #[cfg(not(target_os = "macos"))]
    {
        f()
    }
}

impl AudioOut for Live {
    fn play(&self, samples: &[f32], rate: u32, done: Box<dyn FnOnce() + Send>) {
        self.inner.play(samples, rate, done);
    }

    fn stop(&self) {
        if let Some(c) = lock(&self.inner.current).as_ref() {
            c.backend.stop();
        }
        self.inner.speaking.stopped();
    }

    fn lag(&self) -> Duration {
        lock(&self.inner.current)
            .as_ref()
            .map_or(Duration::ZERO, |c| c.backend.lag())
    }
}

impl Drop for Live {
    fn drop(&mut self) {
        let _building = lock(&self.inner.building);
        self.inner.alive.store(false, Ordering::SeqCst);
        let current = lock(&self.inner.current).take();
        if let Some(c) = current {
            close(c.backend, "closing");
        }
        self.inner.speaking.stopped();
        let mut mic = lock(&MIC);
        if mic
            .as_ref()
            .is_some_and(|w| std::ptr::eq(w.as_ptr(), Arc::as_ptr(&self.inner)))
        {
            *mic = None;
        }
    }
}

// ── What the rest of Desk opens ──────────────────────────────────────────

/// The microphone, its samples to `input`, and the speaker. The meter's
/// microphone, if it has one open, is closed first: only one may have it.
pub(crate) fn open(input: AudioIn) -> Result<SharedAudioOut> {
    VOICE_OPENING.fetch_add(1, Ordering::SeqCst);
    drop(lock(&METER).take());
    let opened = Live::open(true, Some(Arc::from(input)));
    VOICE_OPENING.fetch_sub(1, Ordering::SeqCst);
    Ok(Arc::new(opened?))
}

/// Voice is opening the microphone: the meter mustn't open a second one.
static VOICE_OPENING: AtomicUsize = AtomicUsize::new(0);

/// Just the speaker.
pub(crate) fn output() -> Result<SharedAudioOut> {
    Ok(Arc::new(Live::open(false, None)?))
}

/// The audio with the microphone open, if any.
fn mic() -> Option<Arc<Inner>> {
    lock(&MIC)
        .as_ref()
        .and_then(Weak::upgrade)
        .filter(|i| i.alive.load(Ordering::SeqCst))
}

/// What's in use now: the microphone and speaker, whether echo is
/// cancelled, and what isn't as chosen. Nothing listening, nothing in use.
pub fn status() -> AudioStatus {
    mic()
        .map(|m| AudioStatus {
            hears_nothing: m.hears_nothing(),
            ..lock(&m.status).clone()
        })
        .unwrap_or_default()
}

/// Keeps a microphone open for the level meter while `on`, if nothing else
/// has one open. Voice opening the microphone closes the meter's.
pub fn meter(on: bool) -> Result<()> {
    let mut meter = lock(&METER);
    if !on {
        drop(meter.take());
        return Ok(());
    }
    if super::mic_access() == super::MicAccess::Denied {
        return Err(eyre!(super::MIC_NOT_ALLOWED));
    }
    if meter.is_none() && mic().is_none() && VOICE_OPENING.load(Ordering::SeqCst) == 0 {
        *meter = Some(Live::open(true, None)?);
    }
    Ok(())
}

/// One recording at a time: Test, or a recording for Only my voice.
fn one_recording() -> Result<MutexGuard<'static, ()>> {
    static ONE: Mutex<()> = Mutex::new(());
    match ONE.try_lock() {
        Ok(guard) => Ok(guard),
        Err(std::sync::TryLockError::Poisoned(e)) => Ok(e.into_inner()),
        Err(std::sync::TryLockError::WouldBlock) => {
            Err(eyre!("Desk is already recording from the microphone."))
        }
    }
}

/// The audio with the microphone open, or audio opened for now (open while
/// the second is kept).
fn in_use() -> Result<(Arc<Inner>, Option<Live>)> {
    if super::mic_access() == super::MicAccess::Denied {
        return Err(eyre!(super::MIC_NOT_ALLOWED));
    }
    Ok(match mic() {
        Some(inner) => (inner, None),
        None => {
            let live = Live::open(true, None)?;
            (live.inner.clone(), Some(live))
        }
    })
}

/// A recording under way: while it's kept, a conversation listening hears
/// silence rather than the microphone.
struct Recorder<'a>(&'a Hearing);

impl<'a> Recorder<'a> {
    fn start(hearing: &'a Hearing, seconds: f32) -> Self {
        *lock(&hearing.recording) = Some(Recording {
            seconds,
            ..Recording::default()
        });
        hearing.testing.store(true, Ordering::SeqCst);
        Self(hearing)
    }

    /// What it heard, once it has all it was started for. Stopped without
    /// a recording once `cancel` is set.
    fn heard(&self, cancel: &AtomicBool) -> Result<Recording> {
        let seconds = lock(&self.0.recording).as_ref().map_or(0.0, |r| r.seconds);
        let until = Instant::now() + Duration::from_secs_f32(seconds + 2.0);
        while !lock(&self.0.recording)
            .as_ref()
            .is_some_and(Recording::full)
        {
            if cancel.load(Ordering::SeqCst) {
                return Err(eyre!("cancelled"));
            }
            if Instant::now() > until {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        lock(&self.0.recording)
            .take()
            .filter(|r| !r.samples.is_empty() && r.rate > 0)
            .ok_or_else(|| eyre!("nothing came from the microphone"))
    }
}

impl Drop for Recorder<'_> {
    fn drop(&mut self) {
        *lock(&self.0.recording) = None;
        self.0.testing.store(false, Ordering::SeqCst);
    }
}

/// What [`record`] heard.
pub struct Recorded {
    pub audio: Audio,
    /// The microphone it was heard on.
    pub device: Option<Device>,
    /// Desk spoke while it recorded, so its own voice may be in it.
    pub desk_spoke: bool,
}

/// Records `seconds` (at most two minutes) from the microphone in use,
/// opening it when nothing has. A conversation listening meanwhile hears
/// silence rather than the recording. Setting `cancel` stops it, with an
/// error, as does the microphone changing while it records.
pub fn record(seconds: f32, cancel: &AtomicBool) -> Result<Recorded> {
    let _one = one_recording()?;
    if !seconds.is_finite() {
        return Err(eyre!("{seconds} seconds can't be recorded"));
    }
    let (inner, _opened) = in_use()?;
    let device = || lock(&inner.status).input.clone();
    let before = device();
    let recording = Recorder::start(&inner.hearing, seconds.clamp(0.5, 120.0)).heard(cancel)?;
    let after = device();
    if recording.restarted || before.map(|d| d.id) != after.as_ref().map(|d| d.id.clone()) {
        return Err(eyre!("the microphone changed while it recorded"));
    }
    Ok(Recorded {
        audio: Audio {
            samples: recording.samples,
            rate: recording.rate,
        },
        device: after,
        desk_spoke: recording.desk_spoke,
    })
}

/// Records `seconds` from the microphone in use and plays them back on the
/// speaker in use. A conversation listening meanwhile hears silence rather
/// than the test. Opens the microphone and speaker for it when nothing has.
pub fn test(seconds: f32) -> Result<()> {
    let _one = one_recording()?;
    let (inner, _opened) = in_use()?;
    let seconds = if seconds.is_finite() {
        seconds.clamp(0.5, 10.0)
    } else {
        3.0
    };
    let recorder = Recorder::start(&inner.hearing, seconds);
    let recorded = recorder.heard(&AtomicBool::new(false))?;
    let (tx, rx) = std::sync::mpsc::channel();
    let length = Duration::from_secs_f32(recorded.samples.len() as f32 / recorded.rate as f32);
    inner.play(
        &recorded.samples,
        recorded.rate,
        Box::new(move || {
            let _ = tx.send(());
        }),
    );
    rx.recv_timeout(length + Duration::from_secs(3))
        .map_err(|_| eyre!("the recording didn’t finish playing"))?;
    // What's still on its way from the speaker into the microphone.
    std::thread::sleep(Duration::from_millis(300));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(tries: &[Attempt]) -> Vec<String> {
        tries
            .iter()
            .map(|a| {
                format!(
                    "{}/{}{}",
                    a.input.as_deref().unwrap_or("-"),
                    a.output.as_deref().unwrap_or("-"),
                    if a.cancel_echo { " vp" } else { "" }
                )
            })
            .collect()
    }

    #[test]
    fn the_chosen_devices_are_tried_with_echo_cancelling_first() {
        assert_eq!(
            names(&attempts(Some("yeti"), Some("speakers"), true, true, true)),
            ["yeti/speakers vp", "yeti/speakers", "yeti/- vp", "yeti/-"]
        );
    }

    #[test]
    fn the_chosen_microphone_is_never_swapped_for_another() {
        for tries in [
            attempts(Some("yeti"), Some("speakers"), true, true, true),
            attempts(Some("yeti"), Some("speakers"), true, false, true),
            attempts(Some("yeti"), None, true, true, false),
        ] {
            assert!(
                tries.iter().all(|a| a.input.as_deref() == Some("yeti")),
                "{:?}",
                names(&tries)
            );
        }
    }

    #[test]
    fn the_system_devices_need_fewer_tries() {
        assert_eq!(
            names(&attempts(None, None, true, true, true)),
            ["-/- vp", "-/-"]
        );
        // Echo cancelling off, or no canceller: never voice processing.
        assert_eq!(names(&attempts(None, None, true, false, true)), ["-/-"]);
        assert_eq!(
            names(&attempts(Some("usb"), None, true, true, false)),
            ["usb/-"]
        );
        assert_eq!(
            names(&attempts(Some("yeti"), Some("speakers"), true, false, true)),
            ["yeti/speakers", "yeti/-"]
        );
    }

    #[test]
    fn the_speaker_alone_never_asks_for_the_microphone() {
        let tries = attempts(Some("yeti"), Some("speakers"), false, true, true);
        assert_eq!(names(&tries), ["-/speakers", "-/-"]);
        assert!(tries.iter().all(|a| !a.listen && !a.cancel_echo));
    }

    fn device(id: &str, name: &str, is_default: bool) -> Device {
        Device {
            id: id.into(),
            name: name.into(),
            is_default,
        }
    }

    fn choice(id: &str, name: &str) -> DeviceChoice {
        DeviceChoice {
            id: id.into(),
            name: name.into(),
        }
    }

    fn devices() -> Devices {
        Devices {
            inputs: vec![
                device("headset-in", "Poly VFOCUS2 Series", true),
                device("yeti", "Yeti Stereo Microphone", false),
            ],
            outputs: vec![
                device("speakers", "MacBook Pro Speakers", true),
                device("headset-out", "Poly VFOCUS2 Series", false),
            ],
        }
    }

    fn attempt(input: Option<&str>, output: Option<&str>, cancel_echo: bool) -> Attempt {
        Attempt {
            input: input.map(str::to_string),
            output: output.map(str::to_string),
            listen: true,
            cancel_echo,
        }
    }

    #[test]
    fn the_microphone_is_the_chosen_one_or_the_systems_when_none_is_chosen() {
        let d = devices();
        let yeti = choice("yeti", "Yeti Stereo Microphone");
        assert_eq!(
            microphone(Some(&yeti), &d.input(Some(&yeti))),
            Ok(Some("yeti".to_string()))
        );
        assert_eq!(microphone(None, &d.input(None)), Ok(None));
        // Unplugged: said, rather than the headset nobody is wearing.
        let mut away = devices();
        away.inputs.retain(|m| m.id != "yeti");
        assert_eq!(
            microphone(Some(&yeti), &away.input(Some(&yeti))),
            Err(Trouble::Away("Yeti Stereo Microphone".into()))
        );
        assert_eq!(
            microphone(None, &Devices::default().input(None)),
            Err(Trouble::NoMicrophone)
        );
    }

    #[test]
    fn what_kept_the_microphone_away_is_said_in_plain_words() {
        assert_eq!(
            Trouble::Away("Yeti Stereo Microphone".into()).to_string(),
            "Yeti Stereo Microphone isn’t connected: plug it in, or choose another microphone."
        );
        assert_eq!(
            Trouble::WontStart("Yeti Stereo Microphone".into()).to_string(),
            "Yeti Stereo Microphone won’t start: unplug it and plug it back in, or choose another microphone."
        );
        assert!(Trouble::WontStart(String::new()).passing());
        assert!(Trouble::NotAnswering.passing());
        assert!(!Trouble::Away(String::new()).passing());
        assert!(!Trouble::NoMicrophone.passing());
        assert!(Trouble::Speaker.passing());
    }

    #[test]
    fn the_status_says_what_isnt_as_chosen() {
        let d = devices();
        let wanted = AudioPrefs {
            input: Some(choice("yeti", "Yeti Stereo Microphone")),
            output: Some(choice("speakers", "MacBook Pro Speakers")),
            ..Default::default()
        };

        let s = describe(
            &attempt(Some("yeti"), Some("speakers"), true),
            &wanted,
            &d,
            None,
        );
        assert_eq!(s.input.unwrap().name, "Yeti Stereo Microphone");
        assert_eq!(s.output.unwrap().name, "MacBook Pro Speakers");
        assert!(s.echo_cancelled && !s.quiet_while_speaking);
        assert!(s.notes.is_empty(), "{:?}", s.notes);

        // Voice processing refused the pair: the gate stands in, and says so
        // (only where there is an echo canceller to be refused).
        let s = describe(
            &attempt(Some("yeti"), Some("speakers"), false),
            &wanted,
            &d,
            None,
        );
        assert!(!s.echo_cancelled && s.quiet_while_speaking);
        assert_eq!(
            s.notes.len(),
            usize::from(platform::HAS_ECHO_CANCELLER),
            "{:?}",
            s.notes
        );
    }

    #[test]
    fn the_system_speaker_that_is_the_chosen_one_says_nothing() {
        let d = devices();
        let wanted = AudioPrefs {
            output: Some(choice("speakers", "MacBook Pro Speakers")),
            echo_cancel: false,
            ..Default::default()
        };
        let s = describe(&attempt(None, None, false), &wanted, &d, None);
        assert_eq!(s.output.unwrap().name, "MacBook Pro Speakers");
        assert!(s.notes.is_empty(), "{:?}", s.notes);
    }

    #[test]
    fn a_speaker_in_another_ones_place_is_named() {
        let mut d = devices();
        let headset = choice("headset-out", "Poly VFOCUS2 Series");
        let wanted = AudioPrefs {
            output: Some(headset.clone()),
            echo_cancel: false,
            ..Default::default()
        };
        let s = describe(&attempt(None, None, false), &wanted, &d, None);
        assert_eq!(
            s.notes,
            ["Poly VFOCUS2 Series wouldn’t open, so Desk is playing on MacBook Pro Speakers."]
        );
        d.outputs.retain(|o| o.id != "headset-out");
        let s = describe(&attempt(None, None, false), &wanted, &d, None);
        assert_eq!(
            s.notes,
            [
                "Poly VFOCUS2 Series isn’t connected, so Desk is playing on MacBook Pro Speakers until it’s back."
            ]
        );
    }

    #[test]
    fn a_microphone_that_wont_open_leaves_the_speaker_and_says_why() {
        let d = devices();
        let wanted = AudioPrefs {
            input: Some(choice("yeti", "Yeti Stereo Microphone")),
            ..Default::default()
        };
        let speaker_alone = Attempt {
            listen: false,
            ..attempt(None, None, false)
        };
        let trouble = Trouble::WontStart("Yeti Stereo Microphone".into());
        let s = describe(&speaker_alone, &wanted, &d, Some(&trouble));
        assert!(!s.listening && s.input.is_none());
        assert!(!s.quiet_while_speaking);
        assert_eq!(s.problem, Some(trouble.to_string()));
        assert!(s.notes.is_empty(), "{:?}", s.notes);
    }

    #[test]
    fn echo_cancelling_off_never_quiets_the_microphone() {
        let d = devices();
        let wanted = AudioPrefs {
            echo_cancel: false,
            ..Default::default()
        };
        let s = describe(&attempt(None, None, false), &wanted, &d, None);
        assert!(!s.echo_cancelled && !s.quiet_while_speaking);
        assert!(s.notes.is_empty());
    }

    #[test]
    fn a_microphone_hearing_nothing_for_a_while_is_said() {
        let silent = SILENT_FOR.as_millis() as u64;
        assert!(!hears_nothing(1_000, false, 1_000 + silent - 1));
        assert!(hears_nothing(1_000, false, 1_000 + silent));
        assert!(
            !hears_nothing(1_000, true, 1_000 + silent * 3),
            "not while Desk speaks"
        );
        assert!(
            !hears_nothing(5_000, false, 1_000),
            "a clock that went back"
        );
    }

    #[test]
    fn following_the_system_rebuilds_when_its_default_changes() {
        let mut d = devices();
        let before = Target::of(&d.input(None), &d.output(None));
        d.inputs[0].is_default = false;
        d.inputs[1].is_default = true;
        let after = Target::of(&d.input(None), &d.output(None));
        assert_ne!(before, after);
        assert_eq!(after.input, None, "still the system's");
        assert_eq!(after.input_is.as_deref(), Some("yeti"));
    }

    #[test]
    fn a_chosen_device_coming_back_rebuilds_onto_it() {
        let yeti = choice("yeti", "Yeti Stereo Microphone");
        let mut d = devices();
        let present = Target::of(&d.input(Some(&yeti)), &d.output(None));
        d.inputs.retain(|m| m.id != "yeti");
        let away = Target::of(&d.input(Some(&yeti)), &d.output(None));
        assert_ne!(present, away);
        assert_eq!(present.input.as_deref(), Some("yeti"));
        assert_eq!(away.input, None);
    }

    fn hearing(to: SharedIn) -> Hearing {
        Hearing {
            to: Some(to),
            speaking: Arc::new(Speaking::default()),
            gated: AtomicBool::new(false),
            testing: AtomicBool::new(false),
            recording: Mutex::new(None),
            last_sound: AtomicU64::new(0),
        }
    }

    #[test]
    fn sound_or_desk_speaking_keeps_the_microphone_heard() {
        let h = hearing(Arc::new(|_: &[f32], _| {}));
        h.hear(&[0.0; 64], 16_000);
        h.hear(&[-5e-5; 64], 16_000);
        assert_eq!(
            h.last_sound.load(Ordering::Relaxed),
            0,
            "nothing above the floor isn't sound"
        );
        h.hear(&[-1e-3; 64], 16_000);
        assert!(
            h.last_sound.load(Ordering::Relaxed) > 0,
            "a quiet room's hiss is"
        );
        h.last_sound.store(0, Ordering::Relaxed);
        h.speaking.started();
        h.hear(&[0.0; 64], 16_000);
        assert!(h.last_sound.load(Ordering::Relaxed) > 0);
    }

    #[test]
    fn what_is_heard_is_quieted_while_desk_speaks_only_without_a_canceller() {
        let heard = Arc::new(Mutex::new(Vec::new()));
        let h = {
            let heard = heard.clone();
            hearing(Arc::new(move |s: &[f32], _| {
                heard.lock().unwrap().extend_from_slice(s)
            }))
        };
        h.speaking.started();
        h.hear(&[0.5], 16_000);
        h.gated.store(true, Ordering::SeqCst);
        h.hear(&[0.5], 16_000);
        assert_eq!(*heard.lock().unwrap(), [0.5, 0.0]);
    }

    #[test]
    fn a_test_recording_is_kept_and_kept_from_the_conversation() {
        let heard = Arc::new(Mutex::new(Vec::new()));
        let h = {
            let heard = heard.clone();
            hearing(Arc::new(move |s: &[f32], _| {
                heard.lock().unwrap().extend_from_slice(s)
            }))
        };
        *h.recording.lock().unwrap() = Some(Recording {
            seconds: 0.5,
            ..Recording::default()
        });
        h.testing.store(true, Ordering::SeqCst);
        h.hear(&[0.25; 3], 4);
        h.hear(&[0.25; 3], 4);
        let r = h.recording.lock().unwrap().take().unwrap();
        assert_eq!(
            (r.rate, r.samples.len()),
            (4, 3),
            "stops once it has enough"
        );
        assert!(!r.desk_spoke);
        assert!(heard.lock().unwrap().iter().all(|s| *s == 0.0));
    }

    #[test]
    fn a_recording_knows_desk_spoke_during_it() {
        let h = hearing(Arc::new(|_: &[f32], _| {}));
        *h.recording.lock().unwrap() = Some(Recording {
            seconds: 2.0,
            ..Recording::default()
        });
        h.testing.store(true, Ordering::SeqCst);
        h.hear(&[0.25; 3], 4);
        assert!(!h.recording.lock().unwrap().as_ref().unwrap().desk_spoke);
        h.speaking.started();
        h.hear(&[0.25; 3], 4);
        assert!(h.recording.lock().unwrap().as_ref().unwrap().desk_spoke);
    }

    #[test]
    fn a_recording_knows_the_microphone_started_again_part_way() {
        let h = hearing(Arc::new(|_: &[f32], _| {}));
        *h.recording.lock().unwrap() = Some(Recording {
            seconds: 4.0,
            ..Recording::default()
        });
        h.testing.store(true, Ordering::SeqCst);
        h.hear(&[0.25; 3], 4);
        h.hear(&[0.25; 3], 4);
        assert!(!h.recording.lock().unwrap().as_ref().unwrap().restarted);
        h.hear(&[0.25; 3], 8);
        let r = h.recording.lock().unwrap().take().unwrap();
        assert!(r.restarted);
        assert_eq!((r.rate, r.samples.len()), (8, 3));
    }
}
