//! The conditions speech is heard in: as recorded, under a room's noise,
//! from across a reverberant room, over another speaker, or in babble.
//! Every mix is made from a seed, so a run is repeatable.

use desk_voice::mix::{mixed, scaled_under};
use desk_voice::resample::SPEECH_RATE;
use rand::rngs::StdRng;
use rand::{RngExt, SeedableRng};
use rustfft::FftPlanner;
use rustfft::num_complex::Complex;

use super::sounds::{car, song};

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Condition {
    Clean,
    Noise {
        db: f32,
    },
    Far {
        rt60: f32,
        db: f32,
    },
    Over {
        db: f32,
    },
    Babble {
        db: f32,
    },
    Song {
        db: f32,
    },
    Car {
        db: f32,
    },
    /// A car with its radio on, each so far under the speech.
    CarRadio {
        db: f32,
    },
}

impl Condition {
    /// Heard besides those of [`REPORTED`](Self::REPORTED), which the committed
    /// cohort was made in.
    pub const ON_THE_WAY: [Condition; 6] = [
        Condition::Song { db: 10.0 },
        Condition::Song { db: 5.0 },
        Condition::Song { db: 0.0 },
        Condition::Car { db: 10.0 },
        Condition::Car { db: 0.0 },
        Condition::CarRadio { db: 5.0 },
    ];

    pub const REPORTED: [Condition; 9] = [
        Condition::Clean,
        Condition::Noise { db: 10.0 },
        Condition::Noise { db: 5.0 },
        Condition::Noise { db: 0.0 },
        Condition::Far {
            rt60: 0.5,
            db: 15.0,
        },
        Condition::Far { rt60: 0.7, db: 5.0 },
        Condition::Over { db: 10.0 },
        Condition::Over { db: 5.0 },
        Condition::Babble { db: 5.0 },
    ];

    pub fn name(self) -> String {
        match self {
            Condition::Clean => "clean".into(),
            Condition::Noise { db } => format!("room noise, {db} dB SNR"),
            Condition::Far { rt60, db } => format!("far (RT60 {rt60} s), noise {db} dB"),
            Condition::Over { db } => format!("another talker, {db} dB SIR"),
            Condition::Babble { db } => format!("babble of 4, {db} dB"),
            Condition::Song { db } => format!("a song, {db} dB"),
            Condition::Car { db } => format!("a car, {db} dB"),
            Condition::CarRadio { db } => format!("a car and a song, {db} dB each"),
        }
    }
}

/// What a condition is made from besides the speech itself.
pub struct Surroundings<'a> {
    pub rooms: &'a [(&'static str, Vec<f32>)],
    /// Speech of people other than the one heard.
    pub others: &'a [&'a [f32]],
}

/// `speech` heard in `condition`.
pub fn heard(speech: &[f32], condition: Condition, around: &Surroundings, seed: u64) -> Vec<f32> {
    let mut rng = StdRng::seed_from_u64(seed);
    let len = speech.len();
    match condition {
        Condition::Song { db } => mixed(speech, &sung(around, &mut rng, len, seed), db),
        Condition::Car { db } => mixed(speech, &car(len, seed), db),
        Condition::CarRadio { db } => {
            let driving = mixed(speech, &car(len, seed), db);
            let radio = scaled_under(speech, &sung(around, &mut rng, len, seed), db);
            driving.iter().zip(&radio).map(|(a, b)| a + b).collect()
        }
        Condition::Clean => speech.to_vec(),
        Condition::Noise { db } => mixed(speech, &noise(around, &mut rng, speech.len()), db),
        Condition::Far { rt60, db } => {
            let far = reverberant(speech, rt60, &mut rng);
            mixed(&far, &noise(around, &mut rng, far.len()), db)
        }
        Condition::Over { db } => mixed(speech, &talker(around, &mut rng, speech.len()), db),
        Condition::Babble { db } => {
            let babble = (0..4)
                .map(|_| talker(around, &mut rng, speech.len()))
                .fold(vec![0.0; speech.len()], |acc, t| {
                    acc.iter().zip(&t).map(|(a, b)| a + b).collect()
                });
            mixed(speech, &babble, db)
        }
    }
}

/// `len` samples of a room, from a random place in a random one.
pub fn noise(around: &Surroundings, rng: &mut StdRng, len: usize) -> Vec<f32> {
    let (_, room) = &around.rooms[rng.random_range(0..around.rooms.len())];
    let start = rng.random_range(0..room.len().saturating_sub(len).max(1));
    room[start..].iter().copied().cycle().take(len).collect()
}

/// `len` samples of a song, sung by someone else.
pub fn sung(around: &Surroundings, rng: &mut StdRng, len: usize, seed: u64) -> Vec<f32> {
    let voice = around.others[rng.random_range(0..around.others.len())];
    song(len, voice, seed)
}

/// `len` samples of someone else talking, looped if shorter.
pub fn talker(around: &Surroundings, rng: &mut StdRng, len: usize) -> Vec<f32> {
    let other = around.others[rng.random_range(0..around.others.len())];
    let start = rng.random_range(0..other.len().saturating_sub(len).max(1));
    other[start..].iter().copied().cycle().take(len).collect()
}

/// `speech` as heard across a room that takes `rt60` seconds to fall 60 dB:
/// a direct path and an exponentially decaying diffuse tail, the level of
/// the original kept.
pub fn reverberant(speech: &[f32], rt60: f32, rng: &mut StdRng) -> Vec<f32> {
    let len = (rt60 * SPEECH_RATE as f32) as usize;
    let decay = 6.908 / (rt60 * SPEECH_RATE as f32);
    let impulse: Vec<f32> = (0..len)
        .map(|n| {
            let direct = if n == 0 { 1.0 } else { 0.0 };
            let (u, v): (f32, f32) = (rng.random::<f32>().max(1e-9), rng.random());
            let gaussian = (-2.0 * u.ln()).sqrt() * (std::f32::consts::TAU * v).cos();
            direct + 0.08 * gaussian * (-decay * n as f32).exp()
        })
        .collect();
    let wet = convolved(speech, &impulse);
    let gain = desk_voice::mix::rms(speech) / desk_voice::mix::rms(&wet).max(1e-9);
    wet[..speech.len()].iter().map(|s| s * gain).collect()
}

fn convolved(a: &[f32], b: &[f32]) -> Vec<f32> {
    let n = (a.len() + b.len()).next_power_of_two();
    let mut planner = FftPlanner::<f32>::new();
    let (forward, inverse) = (planner.plan_fft_forward(n), planner.plan_fft_inverse(n));
    let spectrum = |x: &[f32]| {
        let mut buf: Vec<Complex<f32>> = x.iter().map(|&r| Complex::new(r, 0.0)).collect();
        buf.resize(n, Complex::new(0.0, 0.0));
        forward.process(&mut buf);
        buf
    };
    let mut product: Vec<Complex<f32>> = spectrum(a)
        .iter()
        .zip(spectrum(b))
        .map(|(x, y)| x * y)
        .collect();
    inverse.process(&mut product);
    product
        .iter()
        .take(a.len() + b.len() - 1)
        .map(|c| c.re / n as f32)
        .collect()
}
