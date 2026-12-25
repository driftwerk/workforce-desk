//! Target-speaker extraction: VoxLock keeps the voice of the person who taught
//! Desk theirs and removes the others, so what is transcribed is mostly what
//! they said. It runs on its own thread, fed the 16 kHz stream, and hands back
//! samples indexed by the same clock as the microphone audio: `extracted[i]`
//! is the instant `raw[i]` is.
//!
//! It runs only around speech, so as to bound the CPU it takes. Between, its
//! state is reset and it passes nothing. If running it has come to take a
//! second longer than what it ran lasts, or too much waits to be run, it stops
//! and listening goes on with the raw audio, until it tries again from the
//! start of later speech, after a pause that doubles each time until it has
//! kept up for a while.

use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use eyre::{Result, eyre};
use sherpa_onnx::{
    OfflineSpeechDenoiserModelConfig, OfflineSpeechDenoiserVoxLockModelConfig,
    OnlineSpeechDenoiser, OnlineSpeechDenoiserConfig,
};

use crate::models::{Models, VOXLOCK};
use crate::resample::SPEECH_RATE;

/// How much longer than the audio it ran lasts running it may have taken,
/// less what it has since made up, before extraction gives up.
const MOST_BEHIND: Duration = Duration::from_secs(1);
/// How much fed audio may wait to be run, so a separator that doesn't return
/// isn't queued for without end. A listener held up hands over what it missed
/// all at once, so this is well above [`MOST_BEHIND`].
const MOST_WAITING: u64 = SPEECH_RATE as u64 * 10;
/// How much audio run without giving up makes the next pause the first again.
const GOOD_RUN: u64 = SPEECH_RATE as u64 * 180;
/// How much microphone audio passes before the first try after giving up, and
/// the most that passes before any.
const FIRST_PAUSE: u64 = SPEECH_RATE as u64 * 30;
const LONGEST_PAUSE: u64 = SPEECH_RATE as u64 * 480;
/// How much of the extracted audio is kept to be asked for: the longest
/// segment, and the speech around it.
const KEPT: usize = SPEECH_RATE as usize * 40;
/// How long a verdict waits for extraction to catch up with the speech it
/// was asked about.
const WAIT: Duration = Duration::from_millis(400);

/// What takes audio in and gives audio out, in order, however much later.
pub trait Denoiser: Send {
    /// What the audio so far has made ready: not as many samples as were given
    /// while the model waits for a whole chunk.
    fn run(&mut self, samples: &[f32]) -> Vec<f32>;
    /// Forgets what came before.
    fn reset(&mut self);
}

/// VoxLock, as sherpa-onnx runs it.
pub struct Voxlock(OnlineSpeechDenoiser);

impl Voxlock {
    /// VoxLock conditioned on the voice in `sample` (a WAV file of at least
    /// 3 s), run on `threads` threads.
    pub fn new(models: &Models, sample: &Path, threads: i32) -> Result<Self> {
        let denoiser = OnlineSpeechDenoiser::create(&OnlineSpeechDenoiserConfig {
            model: OfflineSpeechDenoiserModelConfig {
                voxlock: OfflineSpeechDenoiserVoxLockModelConfig {
                    enroll_model: Some(models.file_str(&VOXLOCK, "voxlock_enroll.onnx")),
                    chunk_model: Some(models.file_str(&VOXLOCK, "voxlock_chunk_int8.onnx")),
                    voice_sample: Some(sample.to_string_lossy().into_owned()),
                },
                num_threads: threads,
                ..Default::default()
            },
        })
        .ok_or_else(|| eyre!("couldn't load the voice separation model"))?;
        Ok(Self(denoiser))
    }
}

impl Denoiser for Voxlock {
    fn run(&mut self, samples: &[f32]) -> Vec<f32> {
        self.0.run(samples, SPEECH_RATE as i32).samples
    }

    fn reset(&mut self) {
        self.0.reset();
    }
}

/// What extraction has made, by where in the microphone's audio it is.
#[derive(Debug, Default)]
pub struct Extracted {
    /// Where the first sample held lies.
    base: u64,
    samples: Vec<f32>,
    running: bool,
}

impl Extracted {
    fn begin(&mut self, at: u64) {
        self.base = at;
        self.samples.clear();
        self.running = true;
    }

    fn end(&mut self) {
        self.samples.clear();
        self.running = false;
    }

    fn push(&mut self, made: &[f32]) {
        self.samples.extend_from_slice(made);
        let excess = self.samples.len().saturating_sub(KEPT);
        self.samples.drain(..excess);
        self.base += excess as u64;
    }

    /// Where what is held ends.
    pub fn end_at(&self) -> u64 {
        self.base + self.samples.len() as u64
    }

    /// Samples `[from, to)`, if held.
    pub fn slice(&self, from: u64, to: u64) -> Option<Vec<f32>> {
        (self.running && from >= self.base && from < to && to <= self.end_at())
            .then(|| self.samples[(from - self.base) as usize..(to - self.base) as usize].to_vec())
    }
}

enum Command {
    /// Starts at `at`, with the audio from there to now.
    Begin(u64, Vec<f32>),
    Feed(Vec<f32>),
    End,
}

#[derive(Default)]
struct Shared {
    made: Mutex<Extracted>,
    ready: Condvar,
    /// Commands sent and not yet done.
    queued: AtomicU64,
    /// Samples fed and not yet run.
    backlog: AtomicU64,
    /// Where the audio given ends.
    given: AtomicU64,
    behind: AtomicBool,
    retry: Mutex<Retry>,
}

impl Shared {
    fn give_up(&self) {
        if !self.behind.swap(true, Ordering::SeqCst) {
            let mut retry = lock(&self.retry);
            *retry = retry.after_giving_up(self.given.load(Ordering::SeqCst));
        }
    }
}

/// When extraction that gave up tries again.
#[derive(Debug, Default, Clone, Copy, PartialEq)]
struct Retry {
    /// The last pause, zero if it never gave up.
    pause: u64,
    /// Where in the microphone's audio it may start again.
    at: u64,
}

impl Retry {
    fn after_giving_up(self, at: u64) -> Self {
        let pause = (self.pause * 2).clamp(FIRST_PAUSE, LONGEST_PAUSE);
        Self {
            pause,
            at: at + pause,
        }
    }
}

/// The work of the thread: runs what it is given and keeps what it makes.
struct Worker {
    denoiser: Box<dyn Denoiser>,
    shared: Arc<Shared>,
    /// What [`MOST_BEHIND`] bounds.
    lag: Duration,
    /// Samples run since it last gave up.
    kept_up: u64,
}

impl Worker {
    fn new(denoiser: Box<dyn Denoiser>, shared: Arc<Shared>) -> Self {
        Self {
            denoiser,
            shared,
            lag: Duration::ZERO,
            kept_up: 0,
        }
    }
}

impl Worker {
    fn process(&mut self, command: Command) {
        match command {
            Command::Begin(at, audio) => {
                self.denoiser.reset();
                lock(&self.shared.made).begin(at);
                self.run(&audio);
            }
            Command::Feed(audio) => {
                self.run(&audio);
                self.shared
                    .backlog
                    .fetch_sub(audio.len() as u64, Ordering::SeqCst);
            }
            Command::End => {
                self.denoiser.reset();
                lock(&self.shared.made).end();
            }
        }
        let held = lock(&self.shared.made);
        self.shared.queued.fetch_sub(1, Ordering::SeqCst);
        drop(held);
        self.shared.ready.notify_all();
    }

    fn run(&mut self, audio: &[f32]) {
        if self.shared.behind.load(Ordering::SeqCst) {
            (self.lag, self.kept_up) = (Duration::ZERO, 0);
            return;
        }
        let started = Instant::now();
        let made = self.denoiser.run(audio);
        let took = started.elapsed();
        lock(&self.shared.made).push(&made);
        let lasts = Duration::from_secs_f64(audio.len() as f64 / f64::from(SPEECH_RATE));
        self.lag = (self.lag + took).saturating_sub(lasts);
        if self.lag > MOST_BEHIND {
            self.shared.give_up();
            (self.lag, self.kept_up) = (Duration::ZERO, 0);
            return;
        }
        self.kept_up += audio.len() as u64;
        if self.kept_up >= GOOD_RUN {
            lock(&self.shared.retry).pause = 0;
        }
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

pub struct Extractor {
    tx: Option<Sender<Command>>,
    shared: Arc<Shared>,
    thread: Option<JoinHandle<()>>,
}

impl Extractor {
    /// Extraction by `denoiser`, on a thread of its own.
    pub fn start(denoiser: Box<dyn Denoiser>) -> Self {
        let shared = Arc::new(Shared::default());
        let (tx, rx): (Sender<Command>, Receiver<Command>) = channel();
        let mut worker = Worker::new(denoiser, Arc::clone(&shared));
        let thread = std::thread::Builder::new()
            .name("voice-extract".into())
            .spawn(move || rx.iter().for_each(|c| worker.process(c)))
            .ok();
        Self {
            tx: Some(tx),
            shared,
            thread,
        }
    }

    /// VoxLock, keeping the voice in `sample`.
    pub fn voxlock(models: &Models, sample: &Path, threads: i32) -> Result<Self> {
        Ok(Self::start(Box::new(Voxlock::new(
            models, sample, threads,
        )?)))
    }

    /// Whether extraction has fallen too far behind to be of any use, and
    /// hasn't started again.
    pub fn behind(&self) -> bool {
        self.shared.behind.load(Ordering::SeqCst)
    }

    /// Whether it has ever fallen that far behind.
    pub fn has_given_up(&self) -> bool {
        *lock(&self.shared.retry) != Retry::default()
    }

    fn send(&mut self, command: Command) {
        self.shared.queued.fetch_add(1, Ordering::SeqCst);
        if self.tx.as_ref().is_none_or(|tx| tx.send(command).is_err()) {
            self.shared.give_up();
        }
    }

    /// Starts extracting at `at` in the microphone's audio, with `audio`, which
    /// begins there: what came just before the speech, for the model to warm
    /// on. `false` if it gave up and isn't to try again yet.
    pub fn begin(&mut self, at: u64, audio: Vec<f32>) -> bool {
        if self.behind() {
            if at < lock(&self.shared.retry).at || self.shared.queued.load(Ordering::SeqCst) > 0 {
                return false;
            }
            self.shared.behind.store(false, Ordering::SeqCst);
        }
        self.shared
            .given
            .store(at + audio.len() as u64, Ordering::SeqCst);
        self.send(Command::Begin(at, audio));
        true
    }

    /// The audio that follows what has been given.
    pub fn feed(&mut self, audio: &[f32]) {
        let len = audio.len() as u64;
        self.shared.given.fetch_add(len, Ordering::SeqCst);
        if self.shared.backlog.fetch_add(len, Ordering::SeqCst) + len > MOST_WAITING {
            self.shared.give_up();
        }
        self.send(Command::Feed(audio.to_vec()));
    }

    /// Stops extracting and forgets what it made.
    pub fn end(&mut self) {
        self.send(Command::End);
    }

    /// What was extracted from `[from, to)` of the microphone's audio, waiting
    /// a moment for it if there is work queued that may make it. `None` if it
    /// was not extracting then, or is behind.
    pub fn extracted(&self, from: u64, to: u64) -> Option<Vec<f32>> {
        if self.behind() {
            return None;
        }
        let made = lock(&self.shared.made);
        let (made, _) = self
            .shared
            .ready
            .wait_timeout_while(made, WAIT, |m| {
                !self.behind()
                    && self.shared.queued.load(Ordering::SeqCst) > 0
                    && m.slice(from, to).is_none()
            })
            .unwrap_or_else(|e| e.into_inner());
        (!self.behind()).then(|| made.slice(from, to)).flatten()
    }
}

impl Drop for Extractor {
    fn drop(&mut self) {
        self.tx.take();
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;

    /// Gives audio back in order, a chunk behind, as a model that waits for a
    /// whole chunk does.
    struct Delaying {
        delay: usize,
        held: VecDeque<f32>,
    }

    impl Delaying {
        fn new(delay: usize) -> Self {
            Self {
                delay,
                held: VecDeque::new(),
            }
        }
    }

    impl Denoiser for Delaying {
        fn run(&mut self, samples: &[f32]) -> Vec<f32> {
            self.held.extend(samples);
            let ready = self.held.len().saturating_sub(self.delay);
            self.held.drain(..ready).collect()
        }

        fn reset(&mut self) {
            self.held.clear();
        }
    }

    fn worker(denoiser: impl Denoiser + 'static) -> Worker {
        Worker::new(Box::new(denoiser), Arc::default())
    }

    /// Takes `times` as long over audio as the audio lasts.
    struct Slower(f64);

    impl Denoiser for Slower {
        fn run(&mut self, samples: &[f32]) -> Vec<f32> {
            let lasts = samples.len() as f64 / f64::from(SPEECH_RATE);
            std::thread::sleep(Duration::from_secs_f64(lasts * self.0));
            samples.to_vec()
        }

        fn reset(&mut self) {}
    }

    /// Stays at its second piece of audio and after until let go.
    struct Held {
        ran: bool,
        release: Receiver<()>,
    }

    impl Denoiser for Held {
        fn run(&mut self, samples: &[f32]) -> Vec<f32> {
            if std::mem::replace(&mut self.ran, true) {
                let _ = self.release.recv_timeout(Duration::from_secs(5));
            }
            samples.to_vec()
        }

        fn reset(&mut self) {}
    }

    fn drained(extractor: &Extractor) {
        let done = (0..1_000).any(|_| {
            std::thread::sleep(Duration::from_millis(5));
            extractor.shared.queued.load(Ordering::SeqCst) == 0
        });
        assert!(done, "it gets through what it was given");
    }

    fn give(w: &mut Worker, command: Command) {
        w.shared.queued.fetch_add(1, Ordering::SeqCst);
        if let Command::Feed(audio) = &command {
            w.shared
                .backlog
                .fetch_add(audio.len() as u64, Ordering::SeqCst);
        }
        w.process(command);
    }

    #[test]
    fn an_impulse_comes_out_at_the_instant_it_went_in_though_the_model_delays_it() {
        let mut w = worker(Delaying::new(2_000));
        let at = 10_000u64;
        let mut audio = vec![0.0; 6_000];
        audio[1_500] = 1.0;
        give(&mut w, Command::Begin(at, audio[..4_000].to_vec()));
        give(&mut w, Command::Feed(audio[4_000..].to_vec()));
        let made = lock(&w.shared.made);
        assert_eq!(made.end_at(), at + 4_000, "the model is a chunk behind");
        let impulse = at + 1_500;
        let around = made.slice(impulse - 2, impulse + 3).unwrap();
        assert_eq!(around, [0.0, 0.0, 1.0, 0.0, 0.0]);
        assert_eq!(made.slice(at + 3_000, at + 5_000), None, "not made yet");
        assert_eq!(made.slice(at - 1, at + 10), None, "before it began");
    }

    #[test]
    fn what_is_asked_for_is_what_was_made_whatever_the_chunking_of_the_feed() {
        let signal: Vec<f32> = (0..9_000).map(|i| (i % 97) as f32).collect();
        let mut w = worker(Delaying::new(1_000));
        give(&mut w, Command::Begin(500, signal[..100].to_vec()));
        for chunk in signal[100..].chunks(777) {
            give(&mut w, Command::Feed(chunk.to_vec()));
        }
        let made = lock(&w.shared.made);
        assert_eq!(made.end_at(), 500 + 8_000);
        assert_eq!(made.slice(500, 8_500).unwrap(), signal[..8_000]);
    }

    #[test]
    fn nothing_is_passed_between_stretches_of_speech() {
        let mut w = worker(Delaying::new(0));
        give(&mut w, Command::Begin(0, vec![1.0; 100]));
        give(&mut w, Command::End);
        let made = lock(&w.shared.made);
        assert_eq!(made.slice(0, 50), None);
        assert!(!made.running);
        drop(made);
        give(&mut w, Command::Begin(900, vec![2.0; 100]));
        let made = lock(&w.shared.made);
        assert_eq!(made.slice(900, 1_000).unwrap(), vec![2.0; 100]);
        assert_eq!(made.slice(0, 50), None, "nothing of the stretch before");
    }

    #[test]
    fn only_what_is_recent_is_kept() {
        let mut w = worker(Delaying::new(0));
        give(&mut w, Command::Begin(0, Vec::new()));
        let chunk = vec![0.5; SPEECH_RATE as usize * 10];
        for _ in 0..6 {
            give(&mut w, Command::Feed(chunk.clone()));
        }
        let made = lock(&w.shared.made);
        assert_eq!(made.end_at(), 6 * chunk.len() as u64);
        assert_eq!(made.samples.len(), KEPT);
        assert!(made.slice(0, 100).is_none());
        assert!(made.slice(made.end_at() - 100, made.end_at()).is_some());
    }

    #[test]
    fn on_a_thread_the_extractor_gives_back_what_it_was_given_when_asked_for() {
        let mut extractor = Extractor::start(Box::new(Delaying::new(800)));
        extractor.begin(1_000, vec![0.25; 4_000]);
        extractor.feed(&[0.75; 4_000]);
        let got = extractor.extracted(1_000, 7_000).unwrap();
        assert_eq!(got.len(), 6_000);
        assert!(got[..4_000].iter().all(|s| *s == 0.25));
        assert!(got[4_000..].iter().all(|s| *s == 0.75));
        extractor.end();
        let forgotten = (0..200).any(|_| {
            std::thread::sleep(Duration::from_millis(10));
            extractor.extracted(1_000, 2_000).is_none()
        });
        assert!(forgotten, "ending it forgets what it made");
        assert!(!extractor.behind());
    }

    /// Takes half as long over audio as the audio lasts.
    struct Halfway {
        due: std::time::Instant,
    }

    impl Denoiser for Halfway {
        fn run(&mut self, samples: &[f32]) -> Vec<f32> {
            let now = std::time::Instant::now();
            let cost = Duration::from_secs_f64(samples.len() as f64 / f64::from(SPEECH_RATE) / 2.0);
            let from = if self.due + Duration::from_millis(50) > now {
                self.due
            } else {
                now
            };
            self.due = from + cost;
            std::thread::sleep(self.due.saturating_duration_since(now));
            samples.to_vec()
        }

        fn reset(&mut self) {}
    }

    #[test]
    fn a_separator_at_half_of_real_time_keeps_up_however_the_audio_comes() {
        for piece in [320, 1_600] {
            let mut extractor = Extractor::start(Box::new(Halfway {
                due: std::time::Instant::now(),
            }));
            let lead = SPEECH_RATE as usize * 39 / 50;
            let start = std::time::Instant::now();
            extractor.begin(0, vec![0.0; lead]);
            let pieces = 2 * SPEECH_RATE as usize / piece;
            for i in 1..=pieces {
                let due = Duration::from_secs_f64((i * piece) as f64 / f64::from(SPEECH_RATE));
                std::thread::sleep(due.saturating_sub(start.elapsed()));
                extractor.feed(&vec![0.0; piece]);
                assert!(!extractor.behind(), "piece {i} of {pieces}, {piece} long");
            }
            let end = (lead + pieces * piece) as u64;
            assert!(extractor.extracted(0, end).is_some());
        }
    }

    #[test]
    fn a_separator_slower_than_real_time_gives_up() {
        let mut extractor = Extractor::start(Box::new(Slower(1.5)));
        extractor.begin(0, vec![0.0; SPEECH_RATE as usize * 39 / 50]);
        for _ in 0..30 {
            extractor.feed(&vec![0.0; SPEECH_RATE as usize / 10]);
        }
        drained(&extractor);
        assert!(extractor.behind());
        assert!(extractor.has_given_up());
        assert_eq!(extractor.extracted(0, 100), None);
    }

    #[test]
    fn a_slow_separator_gives_up_over_short_stretches_none_a_second_behind_alone() {
        let mut extractor = Extractor::start(Box::new(Slower(1.5)));
        let half = vec![0.0; SPEECH_RATE as usize / 2];
        let gave_up_after = (1..=8u64).find(|i| {
            extractor.begin(i * u64::from(SPEECH_RATE), half.clone());
            extractor.feed(&half);
            extractor.end();
            drained(&extractor);
            extractor.behind()
        });
        assert!(
            gave_up_after.is_some_and(|i| i > 1),
            "{gave_up_after:?} stretches"
        );
    }

    #[test]
    fn audio_handed_over_at_once_after_a_hold_up_is_not_being_behind() {
        let mut extractor = Extractor::start(Box::new(Slower(0.4)));
        extractor.begin(0, Vec::new());
        let piece = vec![0.0; 1_600];
        for _ in 0..30 {
            extractor.feed(&piece);
        }
        drained(&extractor);
        assert!(!extractor.behind());
        assert_eq!(
            extractor.extracted(0, 48_000).map(|a| a.len()),
            Some(48_000)
        );
    }

    #[test]
    fn a_separator_that_does_not_return_is_not_queued_for_without_end() {
        let (release, held) = channel();
        let mut extractor = Extractor::start(Box::new(Held {
            ran: true,
            release: held,
        }));
        extractor.begin(0, Vec::new());
        extractor.feed(&vec![0.0; MOST_WAITING as usize]);
        assert!(!extractor.behind());
        extractor.feed(&[0.0]);
        assert!(extractor.behind());
        assert_eq!(extractor.extracted(0, 100), None);
        drop(release);
    }

    #[test]
    fn what_is_made_already_comes_back_at_once_while_more_is_queued() {
        let (release, held) = channel();
        let mut extractor = Extractor::start(Box::new(Held {
            ran: false,
            release: held,
        }));
        extractor.begin(0, vec![0.5; 1_000]);
        extractor.feed(&[0.5; 1_000]);
        assert!(extractor.extracted(0, 1_000).is_some(), "once it is made");
        let asked = Instant::now();
        assert_eq!(extractor.extracted(0, 1_000), Some(vec![0.5; 1_000]));
        assert!(asked.elapsed() < WAIT / 2, "{:?}", asked.elapsed());
        drop(release);
    }

    #[test]
    fn a_long_enough_run_without_giving_up_makes_the_next_pause_the_first_again() {
        let mut w = worker(Delaying::new(0));
        w.shared.give_up();
        w.shared.behind.store(false, Ordering::SeqCst);
        w.shared.give_up();
        let pause = |w: &Worker| lock(&w.shared.retry).pause;
        assert_eq!(pause(&w), FIRST_PAUSE * 2);
        let ten_seconds = vec![0.0; SPEECH_RATE as usize * 10];
        let run = |w: &mut Worker, times| {
            for _ in 0..times {
                give(w, Command::Feed(ten_seconds.clone()));
            }
        };
        w.shared.behind.store(false, Ordering::SeqCst);
        run(&mut w, 17);
        w.shared.give_up();
        give(&mut w, Command::Feed(ten_seconds.clone()));
        assert_eq!(pause(&w), FIRST_PAUSE * 4);
        w.shared.behind.store(false, Ordering::SeqCst);
        run(&mut w, 17);
        assert_eq!(pause(&w), FIRST_PAUSE * 4, "not yet, counted from the last");
        run(&mut w, 1);
        assert_eq!(pause(&w), 0);
        w.shared.give_up();
        assert_eq!(pause(&w), FIRST_PAUSE);
    }

    /// Falls behind at once: more than a second fed in one piece.
    fn flood(extractor: &mut Extractor) {
        extractor.feed(&vec![0.0; MOST_WAITING as usize + 1]);
        assert!(extractor.behind());
    }

    fn begins_once_drained(extractor: &mut Extractor, at: u64, audio: &[f32]) {
        let began = (0..500).any(|_| {
            std::thread::sleep(Duration::from_millis(2));
            extractor.begin(at, audio.to_vec())
        });
        assert!(began, "it tries again at {at}");
    }

    #[test]
    fn it_tries_again_after_a_pause_and_gives_back_what_was_heard_where_it_was_heard() {
        let signal: Vec<f32> = (0..4_000).map(|i| (i % 97) as f32).collect();
        let mut extractor = Extractor::start(Box::new(Delaying::new(800)));
        assert!(extractor.begin(0, Vec::new()));
        flood(&mut extractor);
        let gave_up_at = MOST_WAITING + 1;
        let due = gave_up_at + FIRST_PAUSE;
        std::thread::sleep(Duration::from_millis(50));
        assert!(!extractor.begin(due - 1, signal.clone()));
        assert!(extractor.behind());
        begins_once_drained(&mut extractor, due, &signal);
        assert!(!extractor.behind());
        assert!(extractor.has_given_up());
        assert_eq!(
            extractor.extracted(due, due + 3_200).unwrap(),
            signal[..3_200]
        );
        assert_eq!(extractor.extracted(0, 100), None, "from before it began");
    }

    #[test]
    fn it_does_not_try_again_while_it_is_still_at_work() {
        struct Entered(Sender<()>, Held);
        impl Denoiser for Entered {
            fn run(&mut self, samples: &[f32]) -> Vec<f32> {
                let _ = self.0.send(());
                self.1.run(samples)
            }
            fn reset(&mut self) {}
        }
        let (release, held) = channel();
        let (entered, running) = channel();
        let held = Held {
            ran: true,
            release: held,
        };
        let mut extractor = Extractor::start(Box::new(Entered(entered, held)));
        extractor.begin(0, Vec::new());
        running.recv_timeout(Duration::from_secs(5)).unwrap();
        flood(&mut extractor);
        assert!(!extractor.begin(LONGEST_PAUSE * 2, Vec::new()));
        drop(release);
        begins_once_drained(&mut extractor, LONGEST_PAUSE * 2, &[]);
    }

    #[test]
    fn each_time_it_gives_up_it_waits_twice_as_long_up_to_a_most() {
        let pauses: Vec<u64> =
            std::iter::successors(Some(Retry::default().after_giving_up(7)), |r| {
                Some(r.after_giving_up(r.at))
            })
            .take(7)
            .map(|r| r.pause / u64::from(SPEECH_RATE))
            .collect();
        assert_eq!(pauses, [30, 60, 120, 240, 480, 480, 480]);
        assert_eq!(
            Retry::default().after_giving_up(7),
            Retry {
                pause: FIRST_PAUSE,
                at: 7 + FIRST_PAUSE
            }
        );
    }
}
