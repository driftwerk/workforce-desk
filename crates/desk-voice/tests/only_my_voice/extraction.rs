//! Phase 3, measured: how much of the other voice extraction removes, what it
//! does to the words that are transcribed, how late its output is, and how
//! fast it runs. Speakers are enrolled as in the other measurements, and
//! VoxLock is given the sample Only my voice keeps of each.

use std::sync::atomic::AtomicBool;
use std::time::Instant;

use desk_voice::extract::{Denoiser, Extractor, Voxlock};
use desk_voice::mix::{mixed, rms};
use desk_voice::models::{ASR, VOXLOCK};
use desk_voice::speech::Transcriber;
use desk_voice::trials::word_errors;
use desk_voice::voiceprint::sample::clearest;

use super::*;

/// One utterance's measures: its SIR, before and after, and word errors
/// alone, mixed and extracted.
type Row = (f32, f32, f32, [(usize, usize); 3]);

const SIRS: [f32; 3] = [10.0, 5.0, 0.0];
const SPEAKERS: usize = 8;
const PER_SPEAKER: usize = 2;
/// The audio extraction is fed at a time: 100 ms, as the microphone is.
const CHUNK: usize = SPEECH_RATE as usize / 10;
/// The lags tried, either way, in samples.
const REACH: i64 = SPEECH_RATE as i64 / 2;
/// Lags are searched on every this many samples.
const DECIMATE: usize = 4;

fn wav(samples: &[f32]) -> Vec<u8> {
    let data: Vec<u8> = samples
        .iter()
        .flat_map(|s| ((s.clamp(-1.0, 1.0) * f32::from(i16::MAX)) as i16).to_le_bytes())
        .collect();
    let mut out = Vec::new();
    out.extend(b"RIFF");
    out.extend((36 + data.len() as u32).to_le_bytes());
    out.extend(b"WAVEfmt ");
    out.extend(16u32.to_le_bytes());
    out.extend(1u16.to_le_bytes());
    out.extend(1u16.to_le_bytes());
    out.extend(SPEECH_RATE.to_le_bytes());
    out.extend((SPEECH_RATE * 2).to_le_bytes());
    out.extend(2u16.to_le_bytes());
    out.extend(16u16.to_le_bytes());
    out.extend(b"data");
    out.extend((data.len() as u32).to_le_bytes());
    out.extend(data);
    out
}

fn dot(a: &[f32], b: &[f32]) -> f64 {
    a.iter()
        .zip(b)
        .map(|(x, y)| f64::from(*x) * f64::from(*y))
        .sum()
}

/// How far `x` is made of `target` above how far it is made of `other`, in
/// dB: least-squares projection onto the two.
fn sir(x: &[f32], target: &[f32], other: &[f32]) -> f32 {
    let (tt, oo, to) = (dot(target, target), dot(other, other), dot(target, other));
    let (xt, xo) = (dot(x, target), dot(x, other));
    let det = tt * oo - to * to;
    if det.abs() < 1e-9 {
        return f32::NAN;
    }
    let a = (xt * oo - xo * to) / det;
    let b = (xo * tt - xt * to) / det;
    (10.0 * ((a * a * tt) / (b * b * oo).max(1e-12)).log10()) as f32
}

/// How many samples later than `reference` `x` runs, searched over `REACH`
/// either way on every `DECIMATE`th sample.
fn lag(x: &[f32], reference: &[f32]) -> i64 {
    let n = x.len().min(reference.len());
    let r: Vec<f32> = reference[..n].iter().step_by(DECIMATE).copied().collect();
    let d: Vec<f32> = x[..n].iter().step_by(DECIMATE).copied().collect();
    let reach = REACH / DECIMATE as i64;
    (-reach..=reach)
        .max_by(|a, b| {
            let score = |l: i64| -> f64 {
                let (from, to) = (l.max(0) as usize, (r.len() as i64 + l.min(0)) as usize);
                (from..to)
                    .map(|i| f64::from(d[i]) * f64::from(r[(i as i64 - l) as usize]))
                    .sum()
            };
            score(*a).total_cmp(&score(*b))
        })
        .unwrap()
        * DECIMATE as i64
}

/// `audio` through `denoiser`, as the microphone would give it, followed by
/// a second of nothing for what the model still holds.
fn extracted(denoiser: &mut dyn Denoiser, audio: &[f32]) -> Vec<f32> {
    denoiser.reset();
    let tail = vec![0.0; SPEECH_RATE as usize];
    audio
        .iter()
        .chain(&tail)
        .copied()
        .collect::<Vec<f32>>()
        .chunks(CHUNK)
        .flat_map(|c| denoiser.run(c))
        .collect()
}

fn mean(values: &[f32]) -> f32 {
    values.iter().sum::<f32>() / values.len().max(1) as f32
}

#[test]
#[ignore = "downloads the corpus and models; run by hand with DESK_VOICE_EVAL"]
fn extraction_is_measured() {
    let corpus = load_corpus();
    corpus
        .models
        .ensure(&[&VOXLOCK, &ASR], &AtomicBool::new(false), &mut |_| {})
        .unwrap();
    let (enrolled, _) = corpus.enrolled(&SPEAKER);
    let halves = halves(&enrolled, &corpus.outsiders);
    let group = &halves[1].group;
    let dir = std::env::temp_dir().join(format!("desk-voice-extract-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let asr = Transcriber::new(&corpus.models).unwrap();

    let who = |e: &Enrolled| corpus.speakers.iter().find(|s| s.id == e.tests.id).unwrap();
    let mut out = String::new();
    let mut note = |line: String| {
        println!("{line}");
        out.push_str(&line);
        out.push('\n');
    };
    let mut lags: Vec<i64> = Vec::new();
    let mut timings: Vec<(i32, f64)> = Vec::new();
    for threads in [1, 2] {
        let mut rows: Vec<Row> = Vec::new();
        let mut audio_seconds = 0.0f64;
        let mut spent = 0.0f64;
        for (n, person) in group.iter().take(SPEAKERS).enumerate() {
            let speaker = who(person);
            let sample = dir.join(format!("{}.wav", speaker.id));
            std::fs::write(
                &sample,
                wav(&clearest(&person.print, &person.takes).unwrap()),
            )
            .unwrap();
            let mut voxlock = Voxlock::new(&corpus.models, &sample, threads).unwrap();
            let other = who(group[(n + 1) % group.len()]);
            for k in 0..PER_SPEAKER {
                let at = person.used + k;
                let (me, said) = (&speaker.utterances[at], &speaker.texts[at]);
                let theirs = &other.utterances[group[(n + 1) % group.len()].used + k];
                let theirs: Vec<f32> = theirs.iter().copied().cycle().take(me.len()).collect();
                for sir_db in SIRS {
                    let mix = mixed(me, &theirs, sir_db);
                    let started = Instant::now();
                    let made = extracted(&mut voxlock, &mix);
                    spent += started.elapsed().as_secs_f64();
                    audio_seconds +=
                        (mix.len() + SPEECH_RATE as usize) as f64 / f64::from(SPEECH_RATE);
                    let shift = lag(&made, &mix);
                    if threads == 1 {
                        lags.push(shift);
                    }
                    let aligned: Vec<f32> = made
                        .iter()
                        .skip(shift.max(0) as usize)
                        .take(mix.len())
                        .copied()
                        .collect();
                    let n = aligned.len().min(mix.len());
                    let theirs_scaled: Vec<f32> = {
                        let g = rms(me) / rms(&theirs).max(1e-9) / 10f32.powf(sir_db / 20.0);
                        theirs.iter().map(|s| s * g).collect()
                    };
                    let before = sir(&mix[..n], &me[..n], &theirs_scaled[..n]);
                    let after = sir(&aligned[..n], &me[..n], &theirs_scaled[..n]);
                    let errors = [
                        word_errors(said, &asr.transcribe(me)),
                        word_errors(said, &asr.transcribe(&mix)),
                        word_errors(
                            said,
                            &asr.transcribe(
                                &made
                                    .iter()
                                    .skip(shift.max(0) as usize)
                                    .copied()
                                    .collect::<Vec<_>>(),
                            ),
                        ),
                    ];
                    rows.push((sir_db, before, after, errors));
                }
            }
        }
        timings.push((threads, spent / audio_seconds));
        if threads == 1 {
            for sir_db in SIRS {
                let here: Vec<_> = rows.iter().filter(|r| r.0 == sir_db).collect();
                let wer = |i: usize| {
                    let e: usize = here.iter().map(|r| r.3[i].0).sum();
                    let w: usize = here.iter().map(|r| r.3[i].1).sum();
                    100.0 * e as f64 / w.max(1) as f64
                };
                note(format!(
                    "{sir_db:>4} dB mix: target-to-other {:.1} dB in, {:.1} dB out; word errors alone {:.1}%, mixed {:.1}%, extracted {:.1}% ({} utterances)",
                    mean(&here.iter().map(|r| r.1).collect::<Vec<_>>()),
                    mean(&here.iter().map(|r| r.2).collect::<Vec<_>>()),
                    wer(0),
                    wer(1),
                    wer(2),
                    here.len(),
                ));
            }
        }
    }
    lags.sort();
    note(format!(
        "extracted audio runs {} to {} samples late (median {}) against the microphone's",
        lags[0],
        lags[lags.len() - 1],
        lags[lags.len() / 2]
    ));
    for (threads, rtf) in timings {
        note(format!(
            "{threads} thread(s): {rtf:.2}x real time on this machine"
        ));
    }
    std::fs::write(corpus.home.join("extraction-report.txt"), out).unwrap();
    std::fs::remove_dir_all(&dir).ok();
}

/// The share of real time VoxLock takes over audio that comes 20 ms at a
/// time, run as it comes and as [`Extractor`] runs it.
#[test]
#[ignore = "downloads the corpus and models; run by hand with DESK_VOICE_EVAL"]
fn small_pieces_are_measured() {
    const PIECE: usize = SPEECH_RATE as usize / 50;
    let home = corpus::home();
    let models = Models::new(home.join("models"));
    models
        .ensure(&[&VOXLOCK], &AtomicBool::new(false), &mut |_| {})
        .unwrap();
    let speech = corpus::speakers(&home, &TEST_CLEAN, 8)[0]
        .utterances
        .concat();
    let speech = &speech[..SPEECH_RATE as usize * 8];
    let sample = std::env::temp_dir().join(format!("desk-voice-pieces-{}.wav", std::process::id()));
    std::fs::write(&sample, wav(&speech[..SPEECH_RATE as usize * 3])).unwrap();
    let seconds = speech.len() as f64 / f64::from(SPEECH_RATE);

    let mut voxlock = Voxlock::new(&models, &sample, 1).unwrap();
    let started = Instant::now();
    speech.chunks(PIECE).for_each(|c| {
        voxlock.run(c);
    });
    let alone = started.elapsed().as_secs_f64() / seconds;

    let mut extractor = Extractor::voxlock(&models, &sample, 1).unwrap();
    let started = Instant::now();
    extractor.begin(0, Vec::new());
    speech.chunks(PIECE).for_each(|c| extractor.feed(c));
    let made = (speech.len() - SPEECH_RATE as usize) as u64;
    while extractor.extracted(0, made).is_none() {
        assert!(!extractor.behind(), "it gave up");
    }
    let gathered = started.elapsed().as_secs_f64() / seconds;
    println!("20 ms pieces: {alone:.2}x real time run as they come, {gathered:.2}x gathered");
    std::fs::remove_file(&sample).ok();
    assert!(gathered < 1.0);
}
