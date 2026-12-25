use std::fmt::Display;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use desk_voice::Models;
use desk_voice::resample::{Resampler, SPEECH_RATE};
use desk_voice::speech::{Speaker, sentences};
use desk_voice::voiceprint::store::wav;
use eyre::{Result, bail, ensure, eyre};

use crate::phone::Phone;
use crate::times::{Times, timed};

/// How agents open a reply, from the shortest: what Kokoro's time to a first
/// sentence is taken on.
pub(crate) const OPENINGS: [&str; 3] = [
    "Sure, I'll take a look now.",
    "The build finished, and every test passed the first time.",
    "I found the problem: the page asked for the list twice, each time somebody opened it.",
];

/// What Kokoro reads for the other models to hear.
pub(crate) const PASSAGE: &str = "The build finished a few minutes ago, and every test passed. \
    I looked at the two changes you asked about, and both of them are ready. \
    The first makes the search page open faster, because it no longer asks for the same list twice. \
    The second fixes the spelling in the welcome message. \
    Would you like me to put them in tonight, or wait until the morning?";

pub(crate) const WORDS_LIMIT: Duration = Duration::from_millis(500);
pub(crate) const SENTENCE_LIMIT: Duration = Duration::from_millis(500);

/// How often what is waited for is looked at.
pub(crate) const LOOK: Duration = Duration::from_millis(200);

pub(crate) type Says = Arc<dyn Fn(String) + Send + Sync>;
pub(crate) type Left = Arc<dyn Fn(Duration) + Send + Sync>;

/// What a run of the trial works with.
#[derive(Clone)]
pub(crate) struct Bench {
    pub models: Models,
    pub phone: Arc<dyn Phone>,
    /// Where what a run writes for the models can go.
    pub folder: PathBuf,
    pub stop: Arc<AtomicBool>,
    pub says: Says,
    /// Told how much of a run that takes a set time is left, once it has begun.
    pub lefts: Left,
    /// When a run that takes a set time began.
    pub since: Arc<OnceLock<SystemTime>>,
}

impl Bench {
    pub fn say(&self, line: impl Into<String>) {
        (self.says)(line.into());
    }

    /// Says `line` with how long the run has gone on, once it has begun.
    pub fn note(&self, line: impl Display) {
        self.say(if self.began() {
            format!("{} {line}", clock(self.elapsed()))
        } else {
            line.to_string()
        });
    }

    pub fn begin(&self, length: Duration) {
        let _ = self.since.set(SystemTime::now());
        self.left(length);
    }

    pub fn began(&self) -> bool {
        self.since.get().is_some()
    }

    pub fn elapsed(&self) -> Duration {
        self.since
            .get()
            .and_then(|since| since.elapsed().ok())
            .unwrap_or_default()
    }

    pub fn left(&self, time: Duration) {
        (self.lefts)(time);
    }

    pub fn stopped(&self) -> bool {
        self.stop.load(Ordering::Relaxed)
    }

    /// As [`timed`], ended by Stop between two runs.
    pub fn timed<T>(&self, runs: usize, mut work: impl FnMut() -> Result<T>) -> Result<(Times, T)> {
        timed(runs, || {
            if self.stopped() {
                bail!("stopped");
            }
            work()
        })
    }
}

/// `text` as Kokoro says it.
pub(crate) fn spoken(speaker: &Speaker, text: &str) -> Result<desk_voice::Audio> {
    speaker
        .synthesize(text, None, None)
        .filter(|audio| !audio.samples.is_empty())
        .ok_or_else(|| eyre!("the voice said nothing"))
}

/// [`PASSAGE`] as Kokoro reads it, for the models that listen; at least
/// `least` of it.
pub(crate) fn passage(speaker: &Speaker, least: Duration) -> Result<Vec<f32>> {
    let mut resampler = Resampler::new(speaker.sample_rate(), SPEECH_RATE);
    let mut speech = Vec::new();
    for sentence in sentences(PASSAGE) {
        speech.extend(resampler.process(&spoken(speaker, &sentence)?.samples));
    }
    let made = lasting(&speech);
    ensure!(
        made >= least,
        "the voice read for {:.1} s, and {:.1} s are needed",
        made.as_secs_f64(),
        least.as_secs_f64()
    );
    Ok(speech)
}

/// How much of `speech` lasts `time`.
pub(crate) fn first(speech: &[f32], time: Duration) -> &[f32] {
    let samples = (time.as_secs_f64() * f64::from(SPEECH_RATE)) as usize;
    &speech[..samples.min(speech.len())]
}

pub(crate) fn lasting(speech: &[f32]) -> Duration {
    Duration::from_secs_f64(speech.len() as f64 / f64::from(SPEECH_RATE))
}

/// What `work` makes of `voice`, kept as a file only while it does.
pub(crate) fn with_sample<T>(
    folder: &Path,
    voice: &[f32],
    work: impl FnOnce(&Path) -> Result<T>,
) -> Result<T> {
    let sample = folder.join("sample.wav");
    std::fs::write(&sample, wav(voice))?;
    let made = work(&sample);
    std::fs::remove_file(&sample)?;
    made
}

pub(crate) fn squares(samples: &[f32]) -> f64 {
    samples.iter().map(|s| f64::from(*s).powi(2)).sum()
}

/// How loud `samples` with those `squares` in all are.
pub(crate) fn decibels(squares: f64, samples: usize) -> f64 {
    10.0 * (squares / samples.max(1) as f64).max(1e-12).log10()
}

pub(crate) fn clock(at: Duration) -> String {
    let tenths = at.as_millis() / 100;
    format!(
        "{:02}:{:02}.{}",
        tenths / 600,
        tenths / 10 % 60,
        tenths % 10
    )
}

pub(crate) fn minutes(seconds: f64) -> String {
    let seconds = seconds.max(0.0).round() as u64;
    format!("{}:{:02}", seconds / 60, seconds % 60)
}

pub(crate) fn now() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs_f64()
}

#[cfg(test)]
pub(crate) mod tests {
    use std::sync::Mutex;

    use super::*;
    use crate::phone::Condition;
    use crate::phone::tests::Bare;

    /// All that was said on a [`Bench`].
    #[derive(Clone, Default)]
    pub struct Lines(Arc<Mutex<Vec<String>>>);

    impl Lines {
        pub fn text(&self) -> String {
            self.0.lock().unwrap().join("\n")
        }

        /// How many lines have `words` in them.
        pub fn lines(&self, words: &str) -> usize {
            self.text().lines().filter(|l| l.contains(words)).count()
        }
    }

    pub fn bench() -> (Bench, Lines) {
        let lines = Lines::default();
        let said = lines.clone();
        let bench = Bench {
            models: Models::new("nowhere"),
            phone: Arc::new(Bare(Some(Condition::default()))),
            folder: PathBuf::from("nowhere"),
            stop: Arc::default(),
            says: Arc::new(move |line| said.0.lock().unwrap().push(line)),
            lefts: Arc::new(|_| {}),
            since: Arc::default(),
        };
        (bench, lines)
    }

    #[test]
    fn a_line_has_its_time_once_the_run_has_begun() {
        let (bench, said) = bench();
        bench.note("before");
        bench.begin(Duration::ZERO);
        bench.note("after");
        assert_eq!(said.text(), "before\n00:00.0 after");
        assert_eq!(clock(Duration::from_millis(754_360)), "12:34.3");
        assert_eq!(minutes(899.7), "15:00");
    }

    #[test]
    fn a_sample_is_gone_once_it_was_used() {
        let dir = tempfile::tempdir().unwrap();
        let there = with_sample(dir.path(), &[0.1; 10], |p| Ok(p.exists())).unwrap();
        assert!(there);
        assert!(with_sample(dir.path(), &[0.1], |_| Err::<(), _>(eyre!("no"))).is_err());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    fn a_cut_of_speech_is_as_long_as_was_asked() {
        let speech = vec![0.0; SPEECH_RATE as usize * 3];
        let cut = first(&speech, Duration::from_millis(1_500));
        assert_eq!(cut.len(), 24_000);
        assert_eq!(lasting(cut), Duration::from_millis(1_500));
        assert_eq!(first(&speech, Duration::from_secs(9)).len(), speech.len());
    }

    #[test]
    fn the_passage_is_read_in_sentences_and_each_opening_is_one() {
        assert_eq!(sentences(PASSAGE).len(), 5);
        for opening in OPENINGS {
            assert_eq!(sentences(opening), [opening]);
        }
    }
}
