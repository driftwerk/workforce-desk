use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use desk_voice::Models;
use desk_voice::resample::{Resampler, SPEECH_RATE};
use desk_voice::speech::{Speaker, sentences};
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

pub(crate) type Says = Arc<dyn Fn(String) + Send + Sync>;

/// What a run of the trial works with.
#[derive(Clone)]
pub(crate) struct Bench {
    pub models: Models,
    pub phone: Arc<dyn Phone>,
    /// Where what a run writes for the models can go.
    pub folder: PathBuf,
    pub stop: Arc<AtomicBool>,
    says: Says,
}

impl Bench {
    pub fn new(
        models: Models,
        phone: Arc<dyn Phone>,
        folder: PathBuf,
        stop: Arc<AtomicBool>,
        says: Says,
    ) -> Self {
        Self {
            models,
            phone,
            folder,
            stop,
            says,
        }
    }

    pub fn say(&self, line: impl Into<String>) {
        (self.says)(line.into());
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

#[cfg(test)]
mod tests {
    use super::*;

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
