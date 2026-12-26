//! Only my voice, measured. LibriSpeech's test-clean speakers enrol through
//! the real enrolment, in clean, far and noisy steps (a refused step is read
//! again, as a person would). Then their own speech and other people's,
//! cropped to the lengths people talk to Desk in and heard in DEMAND's
//! rooms, from across a room, over another talker and in babble, is scored
//! against their voiceprints.
//!
//! The speakers are split in two halves that share no voice: one chooses
//! the threshold and the other is reported. Each half's impostors are the
//! half's other speakers and its own half of test-other's speakers. The
//! AS-norm cohort is dev-clean's speakers, heard nowhere else.
//!
//! Ignored, so CI never downloads anything. Run it with
//! `DESK_VOICE_EVAL=<a folder kept between runs> cargo test -p desk-voice
//! --release --test only_my_voice -- --ignored --nocapture`.

mod corpus;
mod extraction;
mod listening;
mod personal;
mod room;
mod rooms;
mod sounds;

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;
use std::sync::atomic::AtomicBool;
use std::time::Instant;

use desk_voice::mix::windows;
use desk_voice::models::{Files, Model, Models, SPEAKER, Source, VAD, download};
use desk_voice::resample::SPEECH_RATE;
use desk_voice::speech::speech_spans;
use desk_voice::trials::{Rate, Scores};
use desk_voice::voiceprint::cohort::{Reference, as_norm};
use desk_voice::voiceprint::enrol::SAME_VOICE;
use desk_voice::voiceprint::{
    Cohort, Embedder, Embedding, Enrolment, Speakers, Step, Take, Voiceprint,
};

use corpus::{DEV_CLEAN, DEV_OTHER, Speaker, TEST_CLEAN, TEST_OTHER};
use rooms::{Condition, Surroundings, heard};

const THREADS: usize = 6;
/// How many are enrolled where not everyone is needed: ten in each half, and a
/// few who can't be.
const ENROLLED: usize = 24;
/// Set, the readers after those are, among others, songs and cars that nothing
/// was chosen on either: what is found then is what counts.
const UNTOUCHED: &str = "DESK_VOICE_UNTOUCHED";

fn is_untouched() -> bool {
    std::env::var_os(UNTOUCHED).is_some()
}
/// Seconds of a speaker's recordings each enrolment step is read from.
const STEP_SECONDS: f32 = 16.0;
/// How many times a refused step is read again.
const READINGS: usize = 3;
/// How many of each speaker's remaining recordings are heard as them.
const OWN_TRIALS: usize = 16;
/// How many recordings of each test-other speaker are kept: they are only
/// ever heard as someone else.
const OUTSIDER_RECORDINGS: usize = 8;
/// How many recordings of each cohort speaker AS-norm compares against.
const COHORT_RECORDINGS: usize = 6;
/// How long the AS-norm cohort's recordings are, in turn.
const NORM_LENGTHS: [f32; 2] = [1.5, 3.0];
/// How many recordings of each reference impostor Test my room scores.
const REFERENCE_RECORDINGS: usize = 20;
/// How long the reference impostors' recordings are, in turn: one for each
/// length of speech a threshold is chosen for.
const REFERENCE_LENGTHS: [f32; 4] = [0.8, 1.5, 3.0, 5.0];
/// What the reference impostors are heard in, in turn: a noisy room and a
/// reverberant one, as a person's own room is. Another talker over them is
/// what the room's own voices and the overlap trials measure.
const REFERENCE_CONDITIONS: [Condition; 3] = [
    Condition::Noise { db: 10.0 },
    Condition::Noise { db: 5.0 },
    Condition::Far {
        rt60: 0.5,
        db: 15.0,
    },
];
/// What people say to Desk, in seconds: a name, a command, a sentence.
const LENGTHS: [f32; 4] = [0.8, 1.5, 3.0, 6.0];
/// The lengths the models are compared at.
const COMPARED_LENGTHS: [f32; 3] = [0.8, 1.5, 3.0];
/// The lengths the threshold is chosen on: a name alone is verified with
/// what comes before it, never on its own.
const CHOSEN_ON: [f32; 3] = [1.5, 3.0, 6.0];

/// The candidates CAM++ ([`SPEAKER`]) was chosen over, from the same
/// publisher. Only the harness fetches them.
const RESNET34: Model = Model {
    id: "wespeaker-en-voxceleb-resnet34-lm",
    sources: &[Source {
        url: "https://huggingface.co/csukuangfj/speaker-embedding-models/resolve/7829dca2f727a909e19d85983779c16db91a8f98/wespeaker_en_voxceleb_resnet34_LM.onnx",
        sha256: "ce2c5db3fb2c438f1d58de35577c951bc27ea0d41ef74968de4a480a1a59e39b",
        size: 26_530_589,
        files: Files::Single("speaker.onnx"),
    }],
    earlier: &[],
};

const RESNET293: Model = Model {
    id: "wespeaker-en-voxceleb-resnet293-lm",
    sources: &[Source {
        url: "https://huggingface.co/csukuangfj/speaker-embedding-models/resolve/7829dca2f727a909e19d85983779c16db91a8f98/wespeaker_en_voxceleb_resnet293_LM.onnx",
        sha256: "2aabeca5e19cc249b2cffe709953ca7302e7eb6477b9e2ce81ab919be7e9ddcd",
        size: 114_336_566,
        files: Files::Single("speaker.onnx"),
    }],
    earlier: &[],
};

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
    /// The speech the voiceprint was made from.
    takes: Vec<Take>,
    /// How many of the speaker's recordings enrolment read.
    used: usize,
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

    /// The centroid of every step's.
    fn centroid(&self) -> Embedding {
        Embedding::centroid(self.print.enrolled.iter().map(|s| &s.centroid)).unwrap()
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
    let (print, takes) = enrolment.finish(speakers, 0)?;
    Some(Enrolled {
        print,
        takes,
        used: next,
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

/// Half of the speakers, with the outsiders only they are heard against.
struct Half<'a> {
    group: Vec<&'a Enrolled>,
    outsiders: Vec<&'a Voice>,
}

/// Every other enrolled speaker into a half, and the outsiders likewise.
fn halves<'a>(enrolled: &'a [Enrolled], outsiders: &'a [Voice]) -> [Half<'a>; 2] {
    [0, 1].map(|skip| Half {
        group: enrolled.iter().skip(skip).step_by(2).collect(),
        outsiders: outsiders.iter().skip(skip).step_by(2).collect(),
    })
}

/// What is told of each trial: its audio, length, condition, and whether it
/// is the person.
type Each<'a> = dyn FnMut(&[f32], f32, Condition, bool) + 'a;

/// Hands `each` the audio of every trial of the `index`th of `half`'s group
/// at `lengths`, heard in each of `conditions`: up to `own` of their own
/// utterances, and one recording of each other speaker in the half and of
/// each of its outsiders (the first `impostors` of them). Each is given with
/// its length, condition and whether it is the person.
fn heard_trials(
    index: usize,
    half: &Half,
    rooms: &[(&'static str, Vec<f32>)],
    lengths: &[f32],
    conditions: &[Condition],
    (own, impostors): (usize, usize),
    each: &mut Each,
) {
    let target = half.group[index];
    let others_in_half = || {
        half.group
            .iter()
            .filter(|g| g.tests.id != target.tests.id)
            .map(|g| &g.tests)
    };
    let others: Vec<&[f32]> = others_in_half()
        .flat_map(|v| v.utterances.iter().map(Vec::as_slice))
        .collect();
    let impostor_voices = others_in_half()
        .chain(half.outsiders.iter().copied())
        .filter(|v| !v.utterances.is_empty())
        .take(impostors)
        .map(|v| (v.utterances[index % v.utterances.len()].as_slice(), false));
    let own_voice = target
        .tests
        .utterances
        .iter()
        .take(own)
        .map(|u| (u.as_slice(), true));
    let around = Surroundings {
        rooms,
        others: &others,
    };
    let base = target.tests.id.parse::<u64>().unwrap() * 1000;
    for (n, (utterance, is_target)) in own_voice.chain(impostor_voices).enumerate() {
        for &length in lengths {
            let len = (length * SPEECH_RATE as f32) as usize;
            let Some(speech) = utterance.get(..len) else {
                continue;
            };
            for &condition in conditions {
                let audio = heard(speech, condition, &around, base + n as u64);
                each(&audio, length, condition, is_target);
            }
        }
    }
}

/// Every trial of the `index`th of `half`'s group at `lengths`, embedded.
fn trials(
    speakers: &dyn Speakers,
    index: usize,
    half: &Half,
    rooms: &[(&'static str, Vec<f32>)],
    lengths: &[f32],
) -> Vec<Trial> {
    let mut all = Vec::new();
    heard_trials(
        index,
        half,
        rooms,
        lengths,
        &Condition::REPORTED,
        (OWN_TRIALS, usize::MAX),
        &mut |audio, length, condition, target| {
            if let Some(embedding) = speakers.embed(audio) {
                all.push(Trial {
                    length,
                    condition,
                    target,
                    embedding,
                });
            }
        },
    );
    all
}

/// Every trial of everyone in `half`, with whose voiceprint it's scored on.
fn trials_of<'a>(
    models: &Models,
    model: &'static Model,
    half: &Half<'a>,
    rooms: &[(&'static str, Vec<f32>)],
    lengths: &[f32],
) -> Vec<(&'a Enrolled, Vec<Trial>)> {
    parallel(models, model, &half.group, |embedder, index, enrolled| {
        (*enrolled, trials(embedder, index, half, rooms, lengths))
    })
}

/// How a trial's embedding is scored against the person it's heard as.
type Scoring<'a> = dyn Fn(&Enrolled, &Embedding) -> f32 + Sync + 'a;

/// Trial scores by length (tenths of a second) and condition.
type Cells = BTreeMap<(u32, String), Scores>;

fn tenths(length: f32) -> u32 {
    (length * 10.0).round() as u32
}

fn cells(trials: &[(&Enrolled, Vec<Trial>)], score: &Scoring) -> Cells {
    let mut cells = Cells::new();
    for (enrolled, theirs) in trials {
        for t in theirs {
            let scores = cells
                .entry((tenths(t.length), t.condition.name()))
                .or_default();
            let s = score(enrolled, &t.embedding);
            if t.target {
                scores.target.push(s);
            } else {
                scores.impostor.push(s);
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

/// Runs `f` over `items` on `THREADS` threads, each with its own embedder
/// of `model`.
fn parallel<T: Sync, R: Send>(
    models: &Models,
    model: &'static Model,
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
                    let embedder = Embedder::with(models, model).unwrap();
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

/// Errors of independent trials, with how bad the rate could still be.
fn rate(r: Rate) -> String {
    format!(
        "{}/{} ({:.2}%, ≤{:.2}%)",
        r.errors,
        r.trials,
        100.0 * r.fraction(),
        100.0 * r.upper()
    )
}

/// Errors of pooled trials. One utterance is heard at several lengths and
/// in every condition, so they aren't independent and carry no bound.
fn count(r: Rate) -> String {
    format!("{}/{} ({:.2}%)", r.errors, r.trials, 100.0 * r.fraction())
}

fn spread(scores: &[f32]) -> String {
    let n = scores.len().max(1) as f32;
    let mean = scores.iter().sum::<f32>() / n;
    let sd = (scores.iter().map(|s| (s - mean).powi(2)).sum::<f32>() / n).sqrt();
    format!("{mean:.3} ± {sd:.3}")
}

/// Milliseconds `model` takes to embed a 1.5 s window on one thread.
fn per_window_ms(models: &Models, model: &'static Model, speech: &[f32]) -> f64 {
    let embedder = Embedder::with(models, model).unwrap();
    let window = &speech[..SPEECH_RATE as usize * 3 / 2];
    let timed = Instant::now();
    (0..100).for_each(|_| {
        embedder.embed(window).unwrap();
    });
    timed.elapsed().as_secs_f64() * 10.0
}

/// Everything heard: the speakers who enrol, the outsiders, the rooms.
struct Corpus {
    home: std::path::PathBuf,
    /// Desk's own: Silero and the pinned embedding model.
    models: Models,
    /// Where the embedding models measured are.
    embeddings: Models,
    speakers: Vec<Speaker>,
    outsiders: Vec<Voice>,
    rooms: Vec<(&'static str, Vec<f32>)>,
}

fn load_corpus() -> Corpus {
    let home = corpus::home();
    let models = Models::new(home.join("models"));
    models
        .ensure(&[&VAD, &SPEAKER], &AtomicBool::new(false), &mut |_| {})
        .unwrap();
    let speakers = corpus::speakers(&home, &TEST_CLEAN, usize::MAX);
    let others = if is_untouched() {
        &DEV_OTHER
    } else {
        &TEST_OTHER
    };
    let outsiders: Vec<Voice> = corpus::speakers(&home, others, OUTSIDER_RECORDINGS)
        .iter()
        .map(|s| voice(&models, s, 0))
        .collect();
    let rooms = corpus::rooms(&home);
    Corpus {
        embeddings: Models::new(home.join("models")),
        home,
        models,
        speakers,
        outsiders,
        rooms,
    }
}

impl Corpus {
    /// Every speaker enrolled with `model`, and how their readings went.
    fn enrolled(&self, model: &'static Model) -> (Vec<Enrolled>, Readings) {
        self.enrolled_of(&self.speakers, model)
    }

    /// The first [`ENROLLED`], or the rest if those are [`UNTOUCHED`].
    fn some_enrolled(&self) -> Vec<Enrolled> {
        let (first, rest) = self.speakers.split_at(ENROLLED);
        let speakers = if is_untouched() { rest } else { first };
        self.enrolled_of(speakers, &SPEAKER).0
    }

    /// `speakers` alone, just as among everyone.
    fn enrolled_of(
        &self,
        speakers: &[Speaker],
        model: &'static Model,
    ) -> (Vec<Enrolled>, Readings) {
        let everyone: Vec<&[f32]> = self
            .speakers
            .iter()
            .flat_map(|s| s.utterances.iter().map(Vec::as_slice))
            .collect();
        let around = Surroundings {
            rooms: &self.rooms,
            others: &everyone,
        };
        let enrolments = parallel(&self.embeddings, model, speakers, |embedder, _, speaker| {
            let mut readings = Readings::default();
            let enrolled = enrol(&self.models, embedder, speaker, &around, &mut readings);
            (enrolled, readings)
        });
        enrolments.into_iter().fold(
            (Vec::new(), Readings::default()),
            |(mut enrolled, mut acc), (e, r)| {
                enrolled.extend(e);
                acc.read += r.read;
                acc.refused.extend(r.refused);
                (enrolled, acc)
            },
        )
    }
}

/// No voice is heard in both halves.
fn assert_apart(halves: &[Half; 2]) {
    let ids = |h: &Half| -> BTreeSet<String> {
        h.group
            .iter()
            .map(|e| e.tests.id.clone())
            .chain(h.outsiders.iter().map(|v| v.id.clone()))
            .collect()
    };
    assert!(ids(&halves[0]).is_disjoint(&ids(&halves[1])));
}

#[test]
#[ignore = "downloads the corpus and models; run by hand with DESK_VOICE_EVAL"]
fn only_my_voice_is_measured() {
    let corpus = load_corpus();
    let started = Instant::now();
    let (enrolled, readings) = corpus.enrolled(&SPEAKER);
    let halves = halves(&enrolled, &corpus.outsiders);
    assert_apart(&halves);
    let [tune, report] = &halves;
    let score: &Scoring = &|e: &Enrolled, t: &Embedding| e.print.score(t);
    let measured = |half: &Half| {
        cells(
            &trials_of(&corpus.embeddings, &SPEAKER, half, &corpus.rooms, &LENGTHS),
            score,
        )
    };
    let threshold = pooled(&measured(tune), &CHOSEN_ON).best_threshold();
    let reported = measured(report);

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
    let ms = per_window_ms(
        &corpus.embeddings,
        &SPEAKER,
        &enrolled[0].tests.utterances[0],
    );

    let mut out = String::new();
    writeln!(out, "## Only my voice: verification, measured\n").unwrap();
    writeln!(
        out,
        "Model `{}`. {} of {} speakers enrolled: {} enrolment readings, {} refused and read again. \
         {} choose the threshold and {} are reported, each against {} other people \
         (the other reported speakers and the reported half's {} test-other speakers). \
         No voice is in both halves. Threshold {threshold:.3}, chosen on lengths ≥1.5 s. \
         A 1.5 s window embeds in {ms:.1} ms on one thread: {:.0}% of a core at a 0.5 s hop. \
         Rates are errors/trials (rate, one-sided 95% upper bound); pooled rows count one \
         utterance at several lengths and in every condition, so they carry no bound.\n",
        SPEAKER.id,
        enrolled.len(),
        corpus.speakers.len(),
        readings.read,
        readings.refused.len(),
        tune.group.len(),
        report.group.len(),
        report.group.len() - 1 + report.outsiders.len(),
        report.outsiders.len(),
        ms / 5.0,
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
            count(o.false_reject),
            count(o.false_accept)
        )
        .unwrap();
    }
    let all = pooled(&reported, &CHOSEN_ON).at(threshold);
    writeln!(
        out,
        "\nAll conditions, lengths ≥1.5 s: missed {}, accepted someone else {}.\n",
        count(all.false_reject),
        count(all.false_accept)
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
    std::fs::write(corpus.home.join("report-phase-1.md"), &out).unwrap();
}

/// A recording of someone in the cohort, heard in a condition.
struct CohortRecording {
    speaker: usize,
    length: f32,
    audio: Vec<f32>,
}

/// None of `others`' speakers is enrolled, heard as an impostor, or in
/// another of `others`.
fn assert_unheard(corpus: &Corpus, others: &[&[Speaker]]) {
    let heard_ids: Vec<&str> = corpus
        .speakers
        .iter()
        .map(|s| s.id.as_str())
        .chain(corpus.outsiders.iter().map(|v| v.id.as_str()))
        .collect();
    let mut seen = BTreeSet::new();
    for s in others.iter().flat_map(|o| o.iter()) {
        assert!(
            !heard_ids.contains(&s.id.as_str()),
            "a cohort voice is also enrolled or an impostor"
        );
        assert!(seen.insert(s.id.as_str()), "a voice is in two cohorts");
    }
}

/// Each of `speakers`' recordings from their first speech, cropped to one of
/// `lengths` and heard in a condition, in turn.
fn cohort_recordings(
    corpus: &Corpus,
    speakers: &[Speaker],
    seed: u64,
    lengths: &[f32],
    conditions: &[Condition],
) -> Vec<CohortRecording> {
    let speech: Vec<(usize, Vec<f32>)> = speakers
        .iter()
        .enumerate()
        .flat_map(|(n, s)| s.utterances.iter().map(move |u| (n, u)))
        .filter_map(|(n, u)| from_speech(&corpus.models, u).map(|u| (n, u)))
        .collect();
    let others: Vec<&[f32]> = speech.iter().map(|(_, u)| u.as_slice()).collect();
    let around = Surroundings {
        rooms: &corpus.rooms,
        others: &others,
    };
    speech
        .iter()
        .enumerate()
        .filter_map(|(i, (speaker, u))| {
            let length = lengths[i % lengths.len()];
            let condition = conditions[i % conditions.len()];
            u.get(..(length * SPEECH_RATE as f32) as usize)
                .map(|speech| CohortRecording {
                    speaker: *speaker,
                    length,
                    audio: heard(speech, condition, &around, seed + i as u64),
                })
        })
        .collect()
}

#[test]
#[ignore = "downloads the corpus and models; run by hand with DESK_VOICE_EVAL"]
fn the_cohort_is_generated() {
    let corpus = load_corpus();
    let norm_speakers = corpus::speakers(&corpus.home, &DEV_CLEAN, COHORT_RECORDINGS);
    let reference_speakers = corpus::speakers(&corpus.home, &DEV_OTHER, REFERENCE_RECORDINGS);
    assert_unheard(&corpus, &[&norm_speakers, &reference_speakers]);
    let norm = cohort_recordings(
        &corpus,
        &norm_speakers,
        9_000_000,
        &NORM_LENGTHS,
        &Condition::REPORTED,
    );
    let reference = cohort_recordings(
        &corpus,
        &reference_speakers,
        9_100_000,
        &REFERENCE_LENGTHS,
        &REFERENCE_CONDITIONS,
    );
    let embedded = |recordings: &[CohortRecording]| -> Vec<Option<Embedding>> {
        parallel(&corpus.embeddings, &SPEAKER, recordings, |e, _, r| {
            e.embed(&r.audio)
        })
    };
    let cohort = Cohort {
        model: SPEAKER.id.to_string(),
        norm: embedded(&norm).into_iter().flatten().collect(),
        reference: embedded(&reference)
            .into_iter()
            .zip(&reference)
            .filter_map(|(e, r)| {
                Some(Reference {
                    speaker: r.speaker as u8,
                    tenths: tenths(r.length) as u8,
                    embedding: e?,
                })
            })
            .collect(),
    };
    println!(
        "cohort: {} AS-norm recordings of {} speakers; {} reference recordings of {} speakers",
        cohort.norm.len(),
        norm_speakers.len(),
        cohort.reference.len(),
        reference_speakers.len()
    );
    let bytes = cohort.to_bytes();
    assert_eq!(Cohort::parse(&bytes).unwrap().norm.len(), cohort.norm.len());
    std::fs::write(
        corpus.home.join(format!("cohort-{}.bin", SPEAKER.id)),
        bytes,
    )
    .unwrap();
}

/// `candidates`, each a single `speaker.onnx`, fetched into a folder of
/// their own: `Models::ensure` keeps only the models Desk itself uses.
fn fetched(home: &std::path::Path, candidates: &[&'static Model]) -> Models {
    let models = Models::new(home.join("candidates"));
    for model in candidates {
        let to = models.file(model, "speaker.onnx");
        if !to.exists() {
            std::fs::create_dir_all(to.parent().unwrap()).unwrap();
            let partial = to.with_extension("partial");
            download(&model.sources[0], &partial, &AtomicBool::new(false)).unwrap();
            std::fs::rename(&partial, &to).unwrap();
        }
    }
    models
}

#[test]
#[ignore = "downloads the corpus and three models; run by hand with DESK_VOICE_EVAL"]
fn speaker_models_are_compared() {
    let candidates: [&'static Model; 3] = [&RESNET34, &SPEAKER, &RESNET293];
    let loaded = load_corpus();
    let corpus = Corpus {
        embeddings: fetched(&loaded.home, &candidates),
        ..loaded
    };
    let cohort_speakers = corpus::speakers(&corpus.home, &DEV_CLEAN, COHORT_RECORDINGS);
    assert_unheard(&corpus, &[&cohort_speakers]);
    let cohort_audio: Vec<Vec<f32>> = cohort_recordings(
        &corpus,
        &cohort_speakers,
        9_000_000,
        &NORM_LENGTHS,
        &Condition::REPORTED,
    )
    .into_iter()
    .map(|r| r.audio)
    .collect();

    let mut out = String::new();
    writeln!(out, "## Speaker models and scoring, compared\n").unwrap();
    writeln!(
        out,
        "AS-norm cohort: {} recordings of {} dev-clean speakers, none of them enrolled or heard as an impostor. \
         Lengths {COMPARED_LENGTHS:?}. Each half is heard only against its own voices. Pooled rows carry no bound \
         (one utterance is heard at several lengths and in every condition).\n",
        cohort_audio.len(),
        cohort_speakers.len()
    )
    .unwrap();
    for model in candidates {
        let started = Instant::now();
        let (enrolled, readings) = corpus.enrolled(model);
        let cohort: Vec<Embedding> =
            parallel(&corpus.embeddings, model, &cohort_audio, |e, _, a| {
                e.embed(a)
            })
            .into_iter()
            .flatten()
            .collect();
        let dim = cohort[0].values().len();
        let mean: Vec<f32> = cohort.iter().fold(vec![0.0; dim], |acc, e| {
            acc.iter()
                .zip(e.values())
                .map(|(a, b)| a + b / cohort.len() as f32)
                .collect()
        });
        let centred = |e: &Embedding| {
            Embedding::new(e.values().iter().zip(&mean).map(|(a, m)| a - m).collect()).unwrap()
        };
        let halves = halves(&enrolled, &corpus.outsiders);
        assert_apart(&halves);
        let [tune, report] = &halves;
        let tune_trials = trials_of(
            &corpus.embeddings,
            model,
            tune,
            &corpus.rooms,
            &COMPARED_LENGTHS,
        );
        let report_trials = trials_of(
            &corpus.embeddings,
            model,
            report,
            &corpus.rooms,
            &COMPARED_LENGTHS,
        );
        let scorings: [(&str, Box<Scoring>); 4] = [
            (
                "best of the step centroids",
                Box::new(|p: &Enrolled, e: &Embedding| p.print.score(e)),
            ),
            (
                "one centroid",
                Box::new(|p: &Enrolled, e: &Embedding| p.centroid().cosine(e)),
            ),
            (
                "centred",
                Box::new(|p: &Enrolled, e: &Embedding| centred(&p.centroid()).cosine(&centred(e))),
            ),
            (
                "AS-norm",
                Box::new(|p: &Enrolled, e: &Embedding| as_norm(&p.centroid(), e, &cohort)),
            ),
        ];
        writeln!(
            out,
            "### `{}`: {} of {} enrolled ({} readings, {} read again), {:.0} s\n",
            model.id,
            enrolled.len(),
            corpus.speakers.len(),
            readings.read,
            readings.refused.len(),
            started.elapsed().as_secs_f64()
        )
        .unwrap();
        writeln!(
            out,
            "| Scoring | Pooled ≥1.5 s at the tuned threshold: missed / accepted | EER 0.8 s | EER 1.5 s | EER 3.0 s | EER noisy and far ≤1.5 s | Best threshold 0.8 / 1.5 / 3.0 s |"
        )
        .unwrap();
        writeln!(out, "|---|---|---|---|---|---|---|").unwrap();
        for (name, score) in &scorings {
            let threshold =
                pooled(&cells(&tune_trials, score.as_ref()), &CHOSEN_ON).best_threshold();
            let reported = cells(&report_trials, score.as_ref());
            let all = pooled(&reported, &CHOSEN_ON).at(threshold);
            let hard = reported
                .iter()
                .filter(|((l, c), _)| *l <= 15 && c != "clean")
                .fold(Scores::default(), |mut acc, (_, s)| {
                    acc.extend(s.clone());
                    acc
                });
            let by_length: Vec<Scores> = COMPARED_LENGTHS
                .iter()
                .map(|l| pooled(&reported, &[*l]))
                .collect();
            writeln!(
                out,
                "| {name} | {} / {} | {} | {:.2}% | {} |",
                count(all.false_reject),
                count(all.false_accept),
                by_length
                    .iter()
                    .map(|s| format!("{:.2}%", 100.0 * s.equal_error_rate()))
                    .collect::<Vec<_>>()
                    .join(" | "),
                100.0 * hard.equal_error_rate(),
                by_length
                    .iter()
                    .map(|s| format!("{:.3}", s.best_threshold()))
                    .collect::<Vec<_>>()
                    .join(" / "),
            )
            .unwrap();
        }
        let ms = per_window_ms(&corpus.embeddings, model, &enrolled[0].tests.utterances[0]);
        writeln!(
            out,
            "\nA 1.5 s window embeds in {ms:.1} ms on one thread ({:.0}% of a core at a 0.5 s hop).\n",
            ms / 5.0
        )
        .unwrap();
        println!("{out}");
        std::fs::write(corpus.home.join("report-models.md"), &out).unwrap();
    }
}
