//! Target-speaker extraction: VoxLock keeps the voice of the person who taught
//! Desk theirs and removes the others, so what is transcribed is mostly what
//! they said. It runs on its own thread, fed the 16 kHz stream, and hands back
//! samples indexed by the same clock as the microphone audio: `extracted[i]`
//! is the instant `raw[i]` is.
//!
//! It runs only around speech, so as to bound the CPU it takes. Between, its
//! state is reset and it passes nothing. If it falls more than a second
//! behind real time it stops for good and listening goes on with the raw audio.

use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use eyre::{Result, eyre};
use sherpa_onnx::{
    OfflineSpeechDenoiserModelConfig, OfflineSpeechDenoiserVoxLockModelConfig,
    OnlineSpeechDenoiser, OnlineSpeechDenoiserConfig,
};

use crate::models::{Models, VOXLOCK};
use crate::resample::SPEECH_RATE;

/// How far behind real time extraction may fall, in samples, before it gives
/// up: a second.
const MOST_BEHIND: u64 = SPEECH_RATE as u64;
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

struct Shared {
    made: Mutex<Extracted>,
    ready: Condvar,
    /// Samples given and not yet run.
    pending: AtomicU64,
    behind: AtomicBool,
}

/// The work of the thread: runs what it is given and keeps what it makes.
struct Worker {
    denoiser: Box<dyn Denoiser>,
    shared: Arc<Shared>,
}

impl Worker {
    fn process(&mut self, command: Command) {
        let behind = self.shared.behind.load(Ordering::SeqCst);
        match command {
            Command::Begin(at, audio) => {
                self.denoiser.reset();
                lock(&self.shared.made).begin(at);
                self.feed(audio, behind);
            }
            Command::Feed(audio) => self.feed(audio, behind),
            Command::End => {
                self.denoiser.reset();
                let mut held = lock(&self.shared.made);
                held.end();
                self.shared.pending.fetch_sub(1, Ordering::SeqCst);
                drop(held);
                self.shared.ready.notify_all();
            }
        }
    }

    fn feed(&mut self, audio: Vec<f32>, behind: bool) {
        let made = if behind {
            Vec::new()
        } else {
            self.denoiser.run(&audio)
        };
        let mut held = lock(&self.shared.made);
        held.push(&made);
        self.shared
            .pending
            .fetch_sub(audio.len() as u64, Ordering::SeqCst);
        drop(held);
        self.shared.ready.notify_all();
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
        let shared = Arc::new(Shared {
            made: Mutex::new(Extracted::default()),
            ready: Condvar::new(),
            pending: AtomicU64::new(0),
            behind: AtomicBool::new(false),
        });
        let (tx, rx): (Sender<Command>, Receiver<Command>) = channel();
        let mut worker = Worker {
            denoiser,
            shared: Arc::clone(&shared),
        };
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

    /// Whether extraction has fallen too far behind to be of any use.
    pub fn behind(&self) -> bool {
        self.shared.behind.load(Ordering::SeqCst)
    }

    fn send(&self, command: Command, samples: usize) {
        let pending = self
            .shared
            .pending
            .fetch_add(samples as u64, Ordering::SeqCst)
            + samples as u64;
        if pending > MOST_BEHIND {
            self.shared.behind.store(true, Ordering::SeqCst);
        }
        if self.tx.as_ref().is_none_or(|tx| tx.send(command).is_err()) {
            self.shared.behind.store(true, Ordering::SeqCst);
        }
    }

    /// Starts extracting at `at` in the microphone's audio, with `audio`, which
    /// begins there: what came just before the speech, for the model to warm
    /// on.
    pub fn begin(&self, at: u64, audio: Vec<f32>) {
        let len = audio.len();
        self.send(Command::Begin(at, audio), len);
    }

    /// The audio that follows what has been given.
    pub fn feed(&self, audio: &[f32]) {
        self.send(Command::Feed(audio.to_vec()), audio.len());
    }

    /// Stops extracting and forgets what it made.
    pub fn end(&self) {
        self.send(Command::End, 1);
    }

    /// What was extracted from `[from, to)` of the microphone's audio, waiting
    /// a moment for extraction to reach `to`. `None` if it was not extracting
    /// then, or is behind.
    pub fn extracted(&self, from: u64, to: u64) -> Option<Vec<f32>> {
        if self.behind() {
            return None;
        }
        let made = lock(&self.shared.made);
        let (made, _) = self
            .shared
            .ready
            .wait_timeout_while(made, WAIT, |m| {
                self.shared.pending.load(Ordering::SeqCst) > 0 || (m.running && m.end_at() < to)
            })
            .unwrap_or_else(|e| e.into_inner());
        made.slice(from, to)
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
        Worker {
            denoiser: Box::new(denoiser),
            shared: Arc::new(Shared {
                made: Mutex::new(Extracted::default()),
                ready: Condvar::new(),
                pending: AtomicU64::new(0),
                behind: AtomicBool::new(false),
            }),
        }
    }

    fn give(w: &mut Worker, command: Command, samples: usize) {
        w.shared.pending.fetch_add(samples as u64, Ordering::SeqCst);
        w.process(command);
    }

    #[test]
    fn an_impulse_comes_out_at_the_instant_it_went_in_though_the_model_delays_it() {
        let mut w = worker(Delaying::new(2_000));
        let at = 10_000u64;
        let mut audio = vec![0.0; 6_000];
        audio[1_500] = 1.0;
        give(&mut w, Command::Begin(at, audio[..4_000].to_vec()), 4_000);
        give(&mut w, Command::Feed(audio[4_000..].to_vec()), 2_000);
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
        give(&mut w, Command::Begin(500, signal[..100].to_vec()), 100);
        for chunk in signal[100..].chunks(777) {
            give(&mut w, Command::Feed(chunk.to_vec()), chunk.len());
        }
        let made = lock(&w.shared.made);
        assert_eq!(made.end_at(), 500 + 8_000);
        assert_eq!(made.slice(500, 8_500).unwrap(), signal[..8_000]);
    }

    #[test]
    fn nothing_is_passed_between_stretches_of_speech() {
        let mut w = worker(Delaying::new(0));
        give(&mut w, Command::Begin(0, vec![1.0; 100]), 100);
        give(&mut w, Command::End, 1);
        let made = lock(&w.shared.made);
        assert_eq!(made.slice(0, 50), None);
        assert!(!made.running);
        drop(made);
        give(&mut w, Command::Begin(900, vec![2.0; 100]), 100);
        let made = lock(&w.shared.made);
        assert_eq!(made.slice(900, 1_000).unwrap(), vec![2.0; 100]);
        assert_eq!(made.slice(0, 50), None, "nothing of the stretch before");
    }

    #[test]
    fn only_what_is_recent_is_kept() {
        let mut w = worker(Delaying::new(0));
        give(&mut w, Command::Begin(0, Vec::new()), 0);
        let chunk = vec![0.5; SPEECH_RATE as usize * 10];
        for _ in 0..6 {
            give(&mut w, Command::Feed(chunk.clone()), chunk.len());
        }
        let made = lock(&w.shared.made);
        assert_eq!(made.end_at(), 6 * chunk.len() as u64);
        assert_eq!(made.samples.len(), KEPT);
        assert!(made.slice(0, 100).is_none());
        assert!(made.slice(made.end_at() - 100, made.end_at()).is_some());
    }

    #[test]
    fn on_a_thread_the_extractor_gives_back_what_it_was_given_when_asked_for() {
        let extractor = Extractor::start(Box::new(Delaying::new(800)));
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

    #[test]
    fn falling_a_second_behind_stops_extraction_for_good() {
        struct Stuck;
        impl Denoiser for Stuck {
            fn run(&mut self, _: &[f32]) -> Vec<f32> {
                std::thread::sleep(Duration::from_millis(300));
                Vec::new()
            }
            fn reset(&mut self) {}
        }
        let extractor = Extractor::start(Box::new(Stuck));
        extractor.begin(0, Vec::new());
        let second = vec![0.0; SPEECH_RATE as usize];
        extractor.feed(&second);
        assert!(!extractor.behind(), "a second is not more than a second");
        extractor.feed(&second);
        assert!(extractor.behind());
        assert_eq!(extractor.extracted(0, 100), None);
    }
}
