use std::time::Duration;

use desk_voice::extract::{Denoiser, Voxlock};
use desk_voice::models::{ASR, ASR_MULTI, Model, SPEAKER, TTS, VAD, VOXLOCK};
use desk_voice::resample::SPEECH_RATE;
use desk_voice::speech::{Speaker, SpeechFinder, Transcriber};
use desk_voice::trials::word_errors;
use desk_voice::voiceprint::sample::SAMPLE;
use desk_voice::voiceprint::store::wav;
use desk_voice::voiceprint::{Embedder, Speakers};
use eyre::{Result, eyre};

use crate::bench::{
    Bench, OPENINGS, PASSAGE, SENTENCE_LIMIT, WORDS_LIMIT, first, lasting, passage, spoken,
};
use crate::phone::megabytes;

const LOADS: usize = 3;
const RUNS: usize = 5;
/// How long the speech is that words are taken from: the design asks for the
/// middle one in time.
const HEARD: [Duration; 3] = [
    Duration::from_secs(2),
    Duration::from_secs(5),
    Duration::from_secs(10),
];
const LONGEST: Duration = HEARD[2];
const JUDGED: Duration = Duration::from_millis(1_500);
/// Half of real time, over [`LONGEST`].
const EXTRACTION_LIMIT: Duration = Duration::from_secs(5);
/// What extraction is given at a time.
const CHUNK: usize = SPEECH_RATE as usize / 10;

/// Loads and times each model by itself, the largest last: iOS closes an app
/// that takes too much memory, and what came before it is kept.
pub(crate) fn run(bench: &Bench) -> Result<()> {
    bench.say(format!("At the start: {}", bench.phone.condition()?));
    let speech = speaking(bench)?;
    let long = first(&speech, LONGEST);
    finding(bench, long)?;
    words(bench, "Words, smaller model (Parakeet 110M)", &ASR, &speech)?;
    judging(bench, &speech)?;
    for threads in [1, 2] {
        extracting(bench, threads, &speech[..SAMPLE], long)?;
    }
    words(
        bench,
        "Words, larger model (Parakeet 0.6B)",
        &ASR_MULTI,
        &speech,
    )?;
    let end = bench.phone.condition()?;
    bench.say(format!(
        "\nAt the end: {end}, most memory {} MB",
        megabytes(end.most_memory)
    ));
    Ok(())
}

/// One model's part: its load, what `measure` makes of it, and how the phone
/// is after.
fn part<T, M>(
    bench: &Bench,
    name: &str,
    model: &Model,
    load: impl Fn() -> Result<M>,
    measure: impl FnOnce(&mut M) -> Result<T>,
) -> Result<T> {
    bench.say(format!("\n{name}, {} MB to fetch", megabytes(model.size())));
    let before = bench.phone.condition()?.memory;
    let (loads, mut loaded) = bench.timed(LOADS, load)?;
    let takes = bench.phone.condition()?.memory.saturating_sub(before);
    bench.say(format!("  Load: {loads}, takes {} MB", megabytes(takes)));
    let made = measure(&mut loaded)?;
    bench.say(format!("  After: {}", bench.phone.condition()?));
    Ok(made)
}

fn speaking(bench: &Bench) -> Result<Vec<f32>> {
    part(
        bench,
        "Speaking (Kokoro)",
        &TTS,
        || Speaker::new(&bench.models),
        |speaker| {
            for opening in OPENINGS {
                let (times, audio) = bench.timed(RUNS, || spoken(speaker, opening))?;
                bench.say(format!(
                    "  First sentence, {} words ({:.1} s of sound): {times}: {}",
                    opening.split_whitespace().count(),
                    audio.samples.len() as f64 / f64::from(audio.rate),
                    times.against(SENTENCE_LIMIT)
                ));
            }
            passage(speaker, LONGEST)
        },
    )
}

fn finding(bench: &Bench, speech: &[f32]) -> Result<()> {
    part(
        bench,
        "Voice detector (Silero)",
        &VAD,
        || SpeechFinder::new(&bench.models),
        |finder| {
            let sound = lasting(speech);
            let (times, _) = bench.timed(RUNS, || Ok(finder.feed(speech)))?;
            bench.say(format!(
                "  {} s of speech: {times}: {}",
                sound.as_secs(),
                times.of_real_time(sound)
            ));
            Ok(())
        },
    )
}

fn words(bench: &Bench, name: &str, model: &'static Model, speech: &[f32]) -> Result<()> {
    part(
        bench,
        name,
        model,
        || Transcriber::with(&bench.models, model),
        |transcriber| {
            for length in HEARD {
                let cut = first(speech, length);
                let (times, _) = bench.timed(RUNS, || Ok(transcriber.transcribe(cut)))?;
                let verdict = if length == HEARD[1] {
                    format!(": {}", times.against(WORDS_LIMIT))
                } else {
                    String::new()
                };
                bench.say(format!(
                    "  {} s of speech: {times}{verdict}",
                    length.as_secs()
                ));
            }
            let (wrong, said) = word_errors(PASSAGE, &transcriber.transcribe(speech));
            bench.say(format!(
                "  Of {said} words in Kokoro's own clear voice, {wrong} were wrong"
            ));
            Ok(())
        },
    )
}

fn judging(bench: &Bench, speech: &[f32]) -> Result<()> {
    part(
        bench,
        "Whose voice (CAM++)",
        &SPEAKER,
        || Embedder::new(&bench.models),
        |embedder| {
            let (times, _) = bench.timed(RUNS, || {
                embedder
                    .embed(first(speech, JUDGED))
                    .ok_or_else(|| eyre!("the voice model made nothing of the speech"))
            })?;
            bench.say(format!("  1.5 s of speech: {times}"));
            Ok(())
        },
    )
}

fn extracting(bench: &Bench, threads: i32, voice: &[f32], speech: &[f32]) -> Result<()> {
    let sample = bench.folder.join("sample.wav");
    std::fs::write(&sample, wav(voice))?;
    let done = part(
        bench,
        &format!("Keeping one voice (VoxLock), threads: {threads}"),
        &VOXLOCK,
        || Voxlock::new(&bench.models, &sample, threads),
        |voxlock| {
            let sound = lasting(speech);
            let (times, _) = bench.timed(LOADS, || {
                voxlock.reset();
                Ok(speech
                    .chunks(CHUNK)
                    .map(|c| voxlock.run(c).len())
                    .sum::<usize>())
            })?;
            bench.say(format!(
                "  {} s of speech: {times}: {}: {}",
                sound.as_secs(),
                times.of_real_time(sound),
                times.against(EXTRACTION_LIMIT)
            ));
            Ok(())
        },
    );
    std::fs::remove_file(&sample)?;
    done
}
