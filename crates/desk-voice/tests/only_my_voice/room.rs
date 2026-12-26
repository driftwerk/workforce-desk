//! Test my room, run end to end on synthetic rooms: an enrolled speaker
//! reads in a room (DEMAND noise at 10 dB SNR) after the room was heard with
//! two other voices talking over it (5 dB). The calibrated rates are set
//! against what the same thresholds do on a separate held-out stretch of
//! the same room: other recordings of the person, and other people, heard in
//! the same noise. This shows the calibration's estimate is honest.
//!
//! The same is asked of a room, and of a car, in which it is all read once more
//! over a song, as the phone's test has it. Each stretch is heard twice there,
//! so its counts are of fewer recordings than they say.

use std::fmt::Write as _;
use std::sync::Arc;

use desk_voice::mix::mixed;
use desk_voice::personal::Personal;
use desk_voice::room::{self, Heard, Part, Session};
use desk_voice::trials::Rate;
use desk_voice::voiceprint::{Cohort, Embedder, Speakers};
use rand::SeedableRng;
use rand::rngs::StdRng;

use super::rooms::{noise, sung};
use super::sounds::car;
use super::*;
use desk_voice::personal::Thresholds;

/// How many enrolled speakers have their room tested.
const TESTED: usize = 12;
/// What the person says, in seconds, in turn.
const SAID: [f32; 6] = [1.2, 2.0, 0.8, 1.5, 2.5, 1.1];
/// The pause between stretches, in samples.
const PAUSE: usize = SPEECH_RATE as usize;
/// How many of the person's recordings the test reads; the rest are held out.
const READ_FROM: usize = 45;
/// How many stretches are read in each way where there is a song.
const READ: usize = 160;
/// How far the person is above the song, and above the car, in dB.
const SONG_DB: f32 = 10.0;
const CAR_DB: f32 = 5.0;
/// How many held-out stretches of the person and of others are tried.
const HELD_OUT: (usize, usize) = (120, 240);

/// `utterances` cut into stretches of `SAID` lengths, in turn.
fn stretches(utterances: &[Vec<f32>]) -> Vec<Vec<f32>> {
    let mut all = Vec::new();
    let mut n = 0;
    for u in utterances {
        let mut at = 0;
        loop {
            let len = (SAID[n % SAID.len()] * SPEECH_RATE as f32) as usize;
            if at + len > u.len() {
                break;
            }
            all.push(u[at..at + len].to_vec());
            at += len;
            n += 1;
        }
    }
    all
}

/// Where it is tested, and what is read there.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Place {
    Room,
    RoomWithSong,
    CarWithSong,
}

impl Place {
    fn name(self) -> &'static str {
        match self {
            Self::Room => "DEMAND noise at 10 dB SNR",
            Self::RoomWithSong => "DEMAND noise at 10 dB SNR, and again over a song at 10 dB",
            Self::CarWithSong => "a car at 5 dB SNR, and again over a song at 10 dB",
        }
    }

    fn report(self) -> &'static str {
        match self {
            Self::Room => "report-phase-4.md",
            Self::RoomWithSong => "report-room-with-a-song.md",
            Self::CarWithSong => "report-car-with-a-song.md",
        }
    }

    /// What the person reads of `utterances`, and what is held out.
    fn read(self, utterances: &[Vec<f32>]) -> (Vec<Vec<f32>>, Vec<Vec<f32>>) {
        if self == Self::Room {
            let (read, rest) = utterances.split_at(READ_FROM.min(utterances.len()));
            return (stretches(read), stretches(rest));
        }
        let mut read = stretches(utterances);
        let rest = read.split_off(READ.min(read.len()));
        (read, rest)
    }

    /// `stretches` said there, `db` above the room.
    fn records(self, stretches: &[Vec<f32>], room: &Surroundings, db: f32, seed: u64) -> Vec<f32> {
        match self {
            Self::CarWithSong => {
                let signal = in_turn(stretches);
                mixed(&signal, &car(signal.len(), seed), CAR_DB)
            }
            _ => recorded(stretches, room, db, seed),
        }
    }

    /// The same over a song, where there is one.
    fn over_song(self, audio: &[f32], room: &Surroundings, seed: u64) -> Option<Vec<f32>> {
        let mut rng = StdRng::seed_from_u64(seed + 1);
        (self != Self::Room)
            .then(|| mixed(audio, &sung(room, &mut rng, audio.len(), seed), SONG_DB))
    }
}

/// `stretches` one after another with a pause between.
fn in_turn(stretches: &[Vec<f32>]) -> Vec<f32> {
    stretches
        .iter()
        .flat_map(|s| s.iter().copied().chain(vec![0.0; PAUSE]))
        .collect()
}

/// `stretches` one after another with a pause between, in a room.
fn recorded(stretches: &[Vec<f32>], room: &Surroundings, db: f32, seed: u64) -> Vec<f32> {
    let signal = in_turn(stretches);
    let mut rng = StdRng::seed_from_u64(seed);
    mixed(&signal, &noise(room, &mut rng, signal.len()), db)
}

struct Tried {
    id: String,
    verdict: room::Verdict,
    /// How many stretches were heard in each way of reading.
    read: Vec<usize>,
    missed: Rate,
    accepted: Rate,
}

#[test]
#[ignore = "downloads the corpus and models; run by hand with DESK_VOICE_EVAL"]
fn test_my_room_is_honest() {
    tested(Place::Room);
}

#[test]
#[ignore = "downloads the corpus and models; run by hand with DESK_VOICE_EVAL"]
fn test_my_room_is_honest_over_a_song() {
    tested(Place::RoomWithSong);
}

#[test]
#[ignore = "downloads the corpus and models; run by hand with DESK_VOICE_EVAL"]
fn test_my_room_is_honest_in_a_car() {
    tested(Place::CarWithSong);
}

fn tested(place: Place) {
    let started = Instant::now();
    let corpus = load_corpus();
    let (enrolled, _) = corpus.enrolled(&SPEAKER);
    let cohort = Cohort::pinned();
    let all_speech: Vec<&[f32]> = corpus
        .speakers
        .iter()
        .flat_map(|s| s.utterances.iter().map(Vec::as_slice))
        .collect();
    let around = Surroundings {
        rooms: &corpus.rooms,
        others: &all_speech,
    };
    let tested: Vec<&Enrolled> = enrolled.iter().take(TESTED).collect();
    let tries: Vec<Tried> = parallel(&corpus.embeddings, &SPEAKER, &tested, |_, i, e| {
        let make = || {
            Personal::new(
                Box::new(Embedder::with(&corpus.embeddings, &SPEAKER).unwrap()),
                e.print.centroid(),
                cohort.norm.clone(),
                Thresholds::MEASURED,
            )
        };
        let voices = &corpus.outsiders;
        let (in_room, elsewhere) = voices.split_at(2);
        let seed = 7_000 + i as u64;

        let (said, rest) = place.read(&e.tests.utterances);
        let read = place.records(&said, &around, 10.0, seed);
        let talkers: Vec<Vec<f32>> = in_room
            .iter()
            .flat_map(|v| stretches(&v.utterances[..4.min(v.utterances.len())]))
            .take(6)
            .collect();
        let quiet = place.records(&talkers, &around, 5.0, seed + 1);
        let heard = |speech: Vec<f32>| {
            let spans = speech_spans(&corpus.models, &speech).unwrap();
            Heard { speech, spans }
        };
        let over_music = [
            (
                Part::QuietOverMusic,
                place.over_song(&quiet, &around, seed + 1),
            ),
            (Part::ReadOverMusic, place.over_song(&read, &around, seed)),
        ];
        let over_music = over_music
            .into_iter()
            .filter_map(|(part, audio)| Some((part, audio?)));
        let mut session = Session::default();
        for (part, audio) in [(Part::Quiet, quiet), (Part::Read, read)]
            .into_iter()
            .chain(over_music)
        {
            session.takes("harness", part, heard(audio)).unwrap();
        }
        let speakers: Arc<dyn Speakers> =
            Arc::new(Embedder::with(&corpus.embeddings, &SPEAKER).unwrap());
        let calibrated = session.measured(&speakers, Some(&e.print), 0).unwrap();

        // The held-out stretches are heard the way the room's were: recorded
        // in one go, cut by Silero, and taken a stretch at a time.
        let held_out = |stretches: Vec<Vec<f32>>, seed: u64| -> Vec<bool> {
            let (bare, over_song) = stretches.split_at(stretches.len() / 2);
            let said = |stretches: &[Vec<f32>]| place.records(stretches, &around, 10.0, seed);
            let audio = match place.over_song(&said(over_song), &around, seed) {
                Some(over_song) => [said(bare), over_song].concat(),
                None => said(&stretches),
            };
            let spans = speech_spans(&corpus.models, &audio).unwrap();
            let clips: Vec<&[f32]> = room::clips(&audio, &spans)
                .into_iter()
                .map(|c| &audio[c])
                .collect();
            room::accepted(&mut make(), &calibrated.thresholds, &clips)
        };
        let theirs = held_out(rest.into_iter().take(HELD_OUT.0).collect(), seed + 100);
        let strangers = held_out(
            elsewhere
                .iter()
                .flat_map(|v| stretches(&v.utterances))
                .step_by(3)
                .take(HELD_OUT.1)
                .collect(),
            seed + 5_000,
        );
        Tried {
            id: e.print.model.clone(),
            read: session.read().into_iter().map(|(_, n)| n).collect(),
            verdict: calibrated.verdict,
            missed: Rate::of(theirs.iter().filter(|a| !**a).count(), theirs.len()),
            accepted: Rate::of(strangers.iter().filter(|a| **a).count(), strangers.len()),
        }
    });

    let mut out = String::new();
    writeln!(
        out,
        "# Test my room on synthetic rooms (phase 4)\n\nModel `{}`. {} enrolled speakers, each reading {} in {} after the room was heard with two other voices over it at 5 dB. Reference impostors: {} committed. Held-out: up to {} stretches of the person and {} of others, from recordings the test never read, in the same noise.\n",
        tries.first().map_or("", |t| t.id.as_str()),
        tries.len(),
        match place {
            Place::Room => format!("{READ_FROM} recordings"),
            _ => format!("up to {READ} stretches in each way"),
        },
        place.name(),
        cohort.reference.len(),
        HELD_OUT.0,
        HELD_OUT.1,
    )
    .unwrap();
    writeln!(
        out,
        "| speaker | stretches read | passed | calibrated missed | calibrated answered | held-out missed | held-out answered |\n|---|---|---|---|---|---|---|"
    )
    .unwrap();
    for (n, t) in tries.iter().enumerate() {
        let v = &t.verdict;
        writeln!(
            out,
            "| {n} | {} | {} | {}/{} | {}/{} | {}/{} | {}/{} |",
            t.read
                .iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>()
                .join(" + "),
            if v.passed { "yes" } else { "no" },
            v.missed.errors,
            v.missed.trials,
            v.accepted.errors,
            v.accepted.trials,
            t.missed.errors,
            t.missed.trials,
            t.accepted.errors,
            t.accepted.trials,
        )
        .unwrap();
    }
    let passed: Vec<&Tried> = tries.iter().filter(|t| t.verdict.passed).collect();
    let pooled = |f: fn(&Tried) -> Rate| {
        let (e, n) = passed
            .iter()
            .fold((0, 0), |(e, n), t| (e + f(t).errors, n + f(t).trials));
        Rate::of(e, n)
    };
    let (missed, accepted) = (pooled(|t| t.missed), pooled(|t| t.accepted));
    writeln!(
        out,
        "\n{} of {} rooms passed. In the rooms that passed, on held-out stretches: missed {}/{} ({:.1}%, up to {:.1}%), answered someone else {}/{} ({:.1}%, up to {:.1}%). Took {:.0} s.",
        passed.len(),
        tries.len(),
        missed.errors,
        missed.trials,
        missed.fraction() * 100.0,
        missed.upper() * 100.0,
        accepted.errors,
        accepted.trials,
        accepted.fraction() * 100.0,
        accepted.upper() * 100.0,
        started.elapsed().as_secs_f64()
    )
    .unwrap();
    println!("{out}");
    std::fs::write(corpus.home.join(place.report()), &out).unwrap();
    assert!(!tries.is_empty());
}
