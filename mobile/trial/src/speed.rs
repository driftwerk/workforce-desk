use std::time::Duration;

use desk_voice::extract::{Denoiser, Voxlock};
use desk_voice::models::{ASR, ASR_MULTI, Model, SPEAKER, TTS, VAD, VOXLOCK};
use desk_voice::resample::SPEECH_RATE;
use desk_voice::speech::{Speaker, SpeechFinder, Transcriber};
use desk_voice::trials::word_errors;
use desk_voice::voiceprint::sample::SAMPLE;
use desk_voice::voiceprint::{Embedder, Speakers};
use eyre::{Result, eyre};

use crate::bench::{
    Bench, OPENINGS, PASSAGE, SENTENCE_LIMIT, WORDS_LIMIT, decibels, first, lasting, passage,
    spoken, squares, with_sample,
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
/// How many threads each model that takes the longest is tried on.
const THREADS: [i32; 3] = [1, 2, 4];
/// The least of the speech extraction gives back, and the most quieter, for it
/// to have done its work: the speech is all of the voice it keeps.
const GIVEN_BACK: f64 = 0.9;
const QUIETER: f64 = 20.0;
/// What extraction is given at a time.
const CHUNK: usize = SPEECH_RATE as usize / 10;

/// Loads and times each model by itself, the largest last: iOS closes an app
/// that takes too much memory, and what came before it is kept.
pub(crate) fn run(bench: &Bench) -> Result<()> {
    let start = bench.phone.condition()?;
    bench.say(format!("At the start: {start}"));
    bench.say(start.battery());
    let speech = speaking(bench)?;
    let long = first(&speech, LONGEST);
    finding(bench, long)?;
    for threads in THREADS {
        words(
            bench,
            "smaller model (Parakeet 110M)",
            &ASR,
            threads,
            &speech,
        )?;
    }
    judging(bench, &speech)?;
    for threads in [1, 2] {
        extracting(bench, threads, &speech[..SAMPLE], long)?;
    }
    for threads in THREADS {
        words(
            bench,
            "larger model (Parakeet 0.6B)",
            &ASR_MULTI,
            threads,
            &speech,
        )?;
    }
    let end = bench.phone.condition()?;
    bench.say(format!(
        "\nAt the end: {end}, most memory {} MB",
        megabytes(end.most_memory)
    ));
    bench.say(end.battery());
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

/// Times Kokoro, and gives what it read for the models that listen.
fn speaking(bench: &Bench) -> Result<Vec<f32>> {
    let mut speech = None;
    for threads in THREADS {
        part(
            bench,
            &format!("Speaking (Kokoro), threads: {threads}"),
            &TTS,
            || Speaker::with(&bench.models, threads),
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
                if speech.is_none() {
                    speech = Some(passage(speaker, LONGEST)?);
                }
                Ok(())
            },
        )?;
    }
    speech.ok_or_else(|| eyre!("the voice read nothing"))
}

fn finding(bench: &Bench, speech: &[f32]) -> Result<()> {
    part(
        bench,
        "Voice detector (Silero)",
        &VAD,
        || SpeechFinder::new(&bench.models),
        |finder| {
            let sound = lasting(speech);
            let (times, found) = bench.timed(RUNS, || {
                let mut found = finder.feed(speech);
                found.extend(finder.flush());
                Ok(found.iter().map(|s| s.len()).sum::<usize>())
            })?;
            bench.say(format!(
                "  {} s of speech: {times}: {}, speech found in {:.1} s of it",
                sound.as_secs(),
                times.of_real_time(sound),
                found as f64 / f64::from(SPEECH_RATE)
            ));
            Ok(())
        },
    )
}

fn words(
    bench: &Bench,
    name: &str,
    model: &'static Model,
    threads: i32,
    speech: &[f32],
) -> Result<()> {
    part(
        bench,
        &format!("Words, {name}, threads: {threads}"),
        model,
        || Transcriber::with(&bench.models, model, threads),
        |transcriber| {
            for length in HEARD {
                let cut = first(speech, length);
                let (times, said) = bench.timed(RUNS, || Ok(transcriber.transcribe(cut)))?;
                let verdict = if said.is_empty() {
                    ": NO WORDS were found".into()
                } else if length == HEARD[1] {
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
    with_sample(&bench.folder, voice, |sample| {
        part(
            bench,
            &format!("Keeping one voice (VoxLock), threads: {threads}"),
            &VOXLOCK,
            || Voxlock::new(&bench.models, sample, threads),
            |voxlock| {
                let sound = lasting(speech);
                let (times, kept) = bench.timed(LOADS, || {
                    voxlock.reset();
                    Ok(speech
                        .chunks(CHUNK)
                        .flat_map(|c| voxlock.run(c))
                        .collect::<Vec<f32>>())
                })?;
                let verdict = match came_back(speech, &kept) {
                    Ok(how) => format!("{}, {how}", times.against(EXTRACTION_LIMIT)),
                    Err(why) => format!("DIDN'T WORK: {why}"),
                };
                bench.say(format!(
                    "  {} s of speech: {times}: {}: {verdict}",
                    sound.as_secs(),
                    times.of_real_time(sound)
                ));
                Ok(())
            },
        )
    })
}

/// How much of `given`, all in the voice to keep, extraction gave back; an
/// error when that is too little to have been any work.
fn came_back(given: &[f32], kept: &[f32]) -> std::result::Result<String, String> {
    let share = kept.len() as f64 / given.len().max(1) as f64;
    let quieter = decibels(squares(given), given.len()) - decibels(squares(kept), kept.len());
    let how = format!(
        "gave back {:.0}% of it, {quieter:.0} dB quieter",
        100.0 * share
    );
    if share >= GIVEN_BACK && quieter <= QUIETER {
        Ok(how)
    } else {
        Err(how)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extraction_that_gives_back_nothing_or_silence_did_not_work() {
        let given = vec![0.1; 1_000];
        assert_eq!(
            came_back(&given, &vec![0.05; 950]).unwrap(),
            "gave back 95% of it, 6 dB quieter"
        );
        assert!(came_back(&given, &[]).is_err());
        assert!(came_back(&given, &[0.1; 500]).is_err());
        assert!(came_back(&given, &vec![0.0; 1_000]).is_err());
    }
}
