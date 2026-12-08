//! Only my voice, measured. LibriSpeech's test-clean speakers enrol through
//! the real enrolment, in clean, far and noisy steps (a refused step is read
//! again, as a person would). Then their own speech and other people's —
//! the other test-clean speakers and every test-other speaker — cropped to
//! the lengths people talk to Desk in and heard in DEMAND's rooms, from
//! across a room, over another talker and in babble, is scored against their
//! voiceprints. Half the speakers choose the threshold; the rates are
//! reported on the other half.
//!
//! Ignored, so CI never downloads anything. Run it with
//! `DESK_VOICE_EVAL=<a folder kept between runs> cargo test -p desk-voice
//! --release --test only_my_voice -- --ignored --nocapture`.

mod corpus;
mod rooms;

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::sync::atomic::AtomicBool;
use std::time::Instant;

use desk_voice::mix::windows;
use desk_voice::models::{Models, SPEAKER, VAD};
use desk_voice::resample::SPEECH_RATE;
use desk_voice::speech::speech_spans;
use desk_voice::trials::{Rate, Scores};
use desk_voice::voiceprint::enrol::SAME_VOICE;
use desk_voice::voiceprint::{Embedder, Embedding, Enrolment, Speakers, Step, Voiceprint};

use corpus::{Speaker, TEST_CLEAN, TEST_OTHER};
use rooms::{Condition, Surroundings, heard};

const THREADS: usize = 6;
/// Seconds of a speaker's recordings each enrolment step is read from.
const STEP_SECONDS: f32 = 16.0;
/// How many times a refused step is read again.
const READINGS: usize = 3;
/// How many of each speaker's remaining recordings are heard as them.
const OWN_TRIALS: usize = 16;
/// How many recordings of each test-other speaker are kept: they are only
/// ever heard as someone else.
const OUTSIDER_RECORDINGS: usize = 8;
/// What people say to Desk, in seconds: a name, a command, a sentence.
const LENGTHS: [f32; 4] = [0.8, 1.5, 3.0, 6.0];
/// The lengths the threshold is chosen on: a name alone is verified with
/// what comes before it, never on its own.
const CHOSEN_ON: [f32; 3] = [1.5, 3.0, 6.0];

/// How each enrolment step is read: where the person is, as a condition.
fn step_condition(step: Step) -> Condition {
    match step {
        Step::QuietClose | Step::Commands | Step::Headset => Condition::Clean,
        Step::QuietFar => Condition::Far {
            rt60: 0.4,
            db: 25.0,
        },
        Step::RoomClose => Condition::Noise { db: 10.0 },
        Step::RoomFar => Condition::Far {
            rt60: 0.6,
            db: 10.0,
        },
    }
}

/// Someone's recordings, each from where its speech begins.
struct Voice {
    id: String,
    utterances: Vec<Vec<f32>>,
}

fn from_speech(models: &Models, utterance: &[f32]) -> Option<Vec<f32>> {
    let start = speech_spans(models, utterance).ok()?.first()?.start;
    Some(utterance[start..].to_vec())
}

fn voice(models: &Models, speaker: &Speaker, from: usize) -> Voice {
    Voice {
        id: speaker.id.clone(),
        utterances: speaker.utterances[from..]
            .iter()
            .filter_map(|u| from_speech(models, u))
            .collect(),
    }
}

/// A speaker enrolled from their first recordings; the rest are theirs to
/// be heard in.
struct Enrolled {
    print: Voiceprint,
    tests: Voice,
}

impl Enrolled {
    /// Each step's embedding of its whole speech.
    fn wholes(&self) -> Vec<&Embedding> {
        self.print
            .enrolled
            .iter()
            .map(|e| &e.embeddings[0])
            .collect()
    }
}

/// Short commands: pieces of speech with pauses between, as said to Desk.
fn commands(speech: &[f32]) -> Vec<f32> {
    let piece = SPEECH_RATE as usize * 3 / 2;
    let pause = vec![0.0; SPEECH_RATE as usize * 2 / 5];
    windows(speech, piece, piece)
        .into_iter()
        .flat_map(|w| [w, pause.as_slice()].concat())
        .collect()
}

/// How enrolment went for everyone: steps read, and the refusals.
#[derive(Default)]
struct Readings {
    read: usize,
    refused: Vec<String>,
}

fn enrol(
    models: &Models,
    speakers: &dyn Speakers,
    speaker: &Speaker,
    around: &Surroundings,
    readings: &mut Readings,
) -> Option<Enrolled> {
    let mut enrolment = Enrolment::default();
    let mut next = 0;
    let mut seed = speaker.id.parse::<u64>().unwrap() * 100;
    for step in Step::ALL.into_iter().filter(|s| !s.optional()) {
        for _ in 0..READINGS {
            let mut read = Vec::new();
            while read.len() < (STEP_SECONDS * SPEECH_RATE as f32) as usize {
                read.extend_from_slice(speaker.utterances.get(next)?);
                next += 1;
            }
            let read = if step == Step::Commands {
                commands(&read)
            } else {
                read
            };
            seed += 1;
            let recorded = heard(&read, step_condition(step), around, seed);
            let spans = speech_spans(models, &recorded).unwrap();
            readings.read += 1;
            match enrolment.take(speakers, step, None, &recorded, &spans) {
                Ok(_) => break,
                Err(r) => readings.refused.push(format!(
                    "{} {}: {}",
                    speaker.id,
                    step.name(),
                    r.message()
                )),
            }
        }
    }
    let (print, _) = enrolment.finish(speakers, 0)?;
    Some(Enrolled {
        print,
        tests: voice(models, speaker, next),
    })
}

/// One trial: speech of the enrolled person or of someone else, at a length,
/// heard in a condition.
struct Trial {
    length: f32,
    condition: Condition,
    target: bool,
    embedding: Embedding,
}

/// Every trial of the `index`th of `group`: their own speech, and one
/// recording of each other speaker in the group and of each outsider, at
/// every length and in every condition.
fn trials(
    speakers: &dyn Speakers,
    index: usize,
    group: &[&Enrolled],
    outsiders: &[Voice],
    rooms: &[(&'static str, Vec<f32>)],
) -> Vec<Trial> {
    let target = group[index];
    let others: Vec<&[f32]> = group
        .iter()
        .filter(|g| g.tests.id != target.tests.id)
        .flat_map(|g| g.tests.utterances.iter().map(Vec::as_slice))
        .collect();
    let impostors = group
        .iter()
        .filter(|g| g.tests.id != target.tests.id)
        .map(|g| &g.tests)
        .chain(outsiders)
        .filter(|v| !v.utterances.is_empty())
        .map(|v| (v.utterances[index % v.utterances.len()].as_slice(), false));
    let own = target
        .tests
        .utterances
        .iter()
        .take(OWN_TRIALS)
        .map(|u| (u.as_slice(), true));
    let around = Surroundings {
        rooms,
        others: &others,
    };
    let base = target.tests.id.parse::<u64>().unwrap() * 1000;
    own.chain(impostors)
        .enumerate()
        .flat_map(|(n, (utterance, is_target))| {
            LENGTHS.into_iter().flat_map(move |length| {
                let len = (length * SPEECH_RATE as f32) as usize;
                utterance.get(..len).into_iter().flat_map(move |speech| {
                    Condition::REPORTED.into_iter().map(move |condition| {
                        (speech, length, condition, is_target, base + n as u64)
                    })
                })
            })
        })
        .filter_map(|(speech, length, condition, target, seed)| {
            speakers
                .embed(&heard(speech, condition, &around, seed))
                .map(|embedding| Trial {
                    length,
                    condition,
                    target,
                    embedding,
                })
        })
        .collect()
}

/// Trial scores by length (tenths of a second) and condition.
type Cells = BTreeMap<(u32, String), Scores>;

fn tenths(length: f32) -> u32 {
    (length * 10.0).round() as u32
}

fn cells(trials: &[(&Enrolled, Vec<Trial>)]) -> Cells {
    let mut cells = Cells::new();
    for (enrolled, theirs) in trials {
        for t in theirs {
            let scores = cells
                .entry((tenths(t.length), t.condition.name()))
                .or_default();
            let score = enrolled.print.score(&t.embedding);
            if t.target {
                scores.target.push(score);
            } else {
                scores.impostor.push(score);
            }
        }
    }
    cells
}

/// Every trial at `lengths`, whatever its condition.
fn pooled(cells: &Cells, lengths: &[f32]) -> Scores {
    cells
        .iter()
        .filter(|((length, _), _)| lengths.iter().any(|l| tenths(*l) == *length))
        .fold(Scores::default(), |mut acc, (_, s)| {
            acc.extend(s.clone());
            acc
        })
}

/// Runs `f` over `items` on `THREADS` threads, each with its own embedder.
fn parallel<T: Sync, R: Send>(
    models: &Models,
    items: &[T],
    f: impl Fn(&Embedder, usize, &T) -> R + Sync,
) -> Vec<R> {
    let chunk = items.len().div_ceil(THREADS).max(1);
    std::thread::scope(|s| {
        let handles: Vec<_> = items
            .chunks(chunk)
            .enumerate()
            .map(|(c, part)| {
                let f = &f;
                s.spawn(move || {
                    let embedder = Embedder::new(models).unwrap();
                    part.iter()
                        .enumerate()
                        .map(|(i, t)| f(&embedder, c * chunk + i, t))
                        .collect::<Vec<R>>()
                })
            })
            .collect();
        handles
            .into_iter()
            .flat_map(|h| h.join().unwrap())
            .collect()
    })
}

fn rate(r: Rate) -> String {
    format!(
        "{}/{} ({:.2}%, ≤{:.2}%)",
        r.errors,
        r.trials,
        100.0 * r.fraction(),
        100.0 * r.upper()
    )
}

fn spread(scores: &[f32]) -> String {
    let n = scores.len().max(1) as f32;
    let mean = scores.iter().sum::<f32>() / n;
    let sd = (scores.iter().map(|s| (s - mean).powi(2)).sum::<f32>() / n).sqrt();
    format!("{mean:.3} ± {sd:.3}")
}

#[test]
#[ignore = "downloads the corpus and models; run by hand with DESK_VOICE_EVAL"]
fn only_my_voice_is_measured() {
    let home = corpus::home();
    let models = Models::new(home.join("models"));
    models
        .ensure(&[&VAD, &SPEAKER], &AtomicBool::new(false), &mut |_| {})
        .unwrap();
    let speakers = corpus::speakers(&home, &TEST_CLEAN, usize::MAX);
    let outsiders: Vec<Voice> = corpus::speakers(&home, &TEST_OTHER, OUTSIDER_RECORDINGS)
        .iter()
        .map(|s| voice(&models, s, 0))
        .collect();
    let rooms = corpus::rooms(&home);
    let started = Instant::now();

    let everyone: Vec<&[f32]> = speakers
        .iter()
        .flat_map(|s| s.utterances.iter().map(Vec::as_slice))
        .collect();
    let around = Surroundings {
        rooms: &rooms,
        others: &everyone,
    };
    let enrolments = parallel(&models, &speakers, |embedder, _, speaker| {
        let mut readings = Readings::default();
        let enrolled = enrol(&models, embedder, speaker, &around, &mut readings);
        (enrolled, readings)
    });
    let readings = enrolments
        .iter()
        .fold(Readings::default(), |mut acc, (_, r)| {
            acc.read += r.read;
            acc.refused.extend(r.refused.iter().cloned());
            acc
        });
    let enrolled: Vec<Enrolled> = enrolments.into_iter().filter_map(|(e, _)| e).collect();
    let tune: Vec<&Enrolled> = enrolled.iter().step_by(2).collect();
    let report: Vec<&Enrolled> = enrolled.iter().skip(1).step_by(2).collect();
    let measured = |group: &[&Enrolled]| {
        let trials = parallel(&models, group, |embedder, index, enrolled| {
            (
                *enrolled,
                trials(embedder, index, group, &outsiders, &rooms),
            )
        });
        cells(&trials)
    };
    let threshold = pooled(&measured(&tune), &CHOSEN_ON).best_threshold();
    let reported = measured(&report);

    let same: Vec<f32> = enrolled
        .iter()
        .flat_map(|e| {
            let wholes = e.wholes();
            (0..wholes.len()).map(move |i| {
                let rest = wholes.iter().enumerate().filter(|(j, _)| *j != i);
                Embedding::centroid(rest.map(|(_, w)| *w))
                    .unwrap()
                    .cosine(wholes[i])
            })
        })
        .collect();
    let different: Vec<f32> = enrolled
        .iter()
        .flat_map(|a| {
            let theirs = Embedding::centroid(a.wholes()).unwrap();
            enrolled
                .iter()
                .filter(move |b| b.tests.id != a.tests.id)
                .map(move |b| theirs.cosine(b.wholes()[0]))
        })
        .collect();

    let embedder = Embedder::new(&models).unwrap();
    let window = &enrolled[0].tests.utterances[0][..SPEECH_RATE as usize * 3 / 2];
    let timed = Instant::now();
    (0..100).for_each(|_| {
        embedder.embed(window).unwrap();
    });
    let per_window_ms = timed.elapsed().as_secs_f64() * 10.0;

    let mut out = String::new();
    writeln!(out, "## Only my voice: verification, measured\n").unwrap();
    writeln!(
        out,
        "Model `{}`. {} of {} speakers enrolled: {} enrolment readings, {} refused and read again. \
         {} choose the threshold and {} are reported, each against {} other people \
         (the other reported speakers and {} test-other speakers). Threshold {threshold:.3}, chosen on lengths ≥1.5 s. \
         A 1.5 s window embeds in {per_window_ms:.1} ms on one thread: {:.0}% of a core at a 0.5 s hop. \
         Rates are errors/trials (rate, one-sided 95% upper bound).\n",
        SPEAKER.id,
        enrolled.len(),
        speakers.len(),
        readings.read,
        readings.refused.len(),
        tune.len(),
        report.len(),
        report.len() - 1 + outsiders.len(),
        outsiders.len(),
        per_window_ms / 5.0,
    )
    .unwrap();
    writeln!(
        out,
        "| Length | Condition | Missed the person | Accepted someone else | EER |"
    )
    .unwrap();
    writeln!(out, "|---|---|---|---|---|").unwrap();
    for ((length, condition), scores) in &reported {
        let o = scores.at(threshold);
        writeln!(
            out,
            "| {:.1} s | {condition} | {} | {} | {:.2}% |",
            *length as f32 / 10.0,
            rate(o.false_reject),
            rate(o.false_accept),
            100.0 * scores.equal_error_rate()
        )
        .unwrap();
    }
    writeln!(
        out,
        "\n| Length | The person's scores | Others' scores | Best threshold | All conditions at {threshold:.3}: missed / accepted |"
    )
    .unwrap();
    writeln!(out, "|---|---|---|---|---|").unwrap();
    for length in LENGTHS {
        let scores = pooled(&reported, &[length]);
        let o = scores.at(threshold);
        writeln!(
            out,
            "| {length:.1} s | {} | {} | {:.3} | {} / {} |",
            spread(&scores.target),
            spread(&scores.impostor),
            scores.best_threshold(),
            rate(o.false_reject),
            rate(o.false_accept)
        )
        .unwrap();
    }
    let all = pooled(&reported, &CHOSEN_ON).at(threshold);
    writeln!(
        out,
        "\nAll conditions, lengths ≥1.5 s: missed {}, accepted someone else {}.\n",
        rate(all.false_reject),
        rate(all.false_accept)
    )
    .unwrap();
    let below = |v: &[f32], t: f32| v.iter().filter(|c| **c < t).count();
    writeln!(
        out,
        "Enrolment steps against the person's other steps: lowest cosine {:.3}, {} of {} below the same-voice bound {SAME_VOICE}. \
         Against other people's: highest {:.3}, {} of {} at or above it.",
        same.iter().copied().fold(f32::INFINITY, f32::min),
        below(&same, SAME_VOICE),
        same.len(),
        different.iter().copied().fold(f32::NEG_INFINITY, f32::max),
        different.len() - below(&different, SAME_VOICE),
        different.len(),
    )
    .unwrap();
    readings
        .refused
        .iter()
        .for_each(|r| writeln!(out, "\n- read again: {r}").unwrap());
    writeln!(out, "\nTook {:.0} s.", started.elapsed().as_secs_f64()).unwrap();
    println!("{out}");
    std::fs::write(home.join("report-phase-1.md"), &out).unwrap();
}
