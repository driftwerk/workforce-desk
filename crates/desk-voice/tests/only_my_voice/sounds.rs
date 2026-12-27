//! Sounds made here, for want of free recordings of them: a band, a song (the
//! band with a voice over it), and a car on the road. They are what goes on
//! without a pause, as a radio does. No song and no car sounds quite like it.

use std::f32::consts::TAU;

use desk_voice::mix::{mixed, rms};
use desk_voice::resample::{Resampler, SPEECH_RATE};
use rand::rngs::StdRng;
use rand::{RngExt, SeedableRng};

const RATE: f32 = SPEECH_RATE as f32;
/// The chords, as semitones from A2, and how long each is.
const CHORDS: [[i32; 3]; 4] = [[0, 4, 7], [-5, -1, 2], [-3, 0, 4], [-7, -3, 0]];
const BEAT: f32 = 60.0 / 104.0;
/// How far the voice is above the band, in dB.
const VOICE_DB: f32 = 4.0;

fn hertz(semitones: i32) -> f32 {
    110.0 * 2f32.powf(semitones as f32 / 12.0)
}

/// A tone with overtones that fall off, as a string or a reed has them.
fn tone(at: f32, hertz: f32, overtones: i32) -> f32 {
    (1..=overtones)
        .filter(|n| hertz * (*n as f32) < RATE / 2.0)
        .map(|n| (TAU * hertz * n as f32 * at).sin() / n as f32)
        .sum()
}

/// `len` samples of noise, each kept by `keep` of the one before.
fn rumble(len: usize, keep: f32, rng: &mut StdRng) -> Vec<f32> {
    let mut last = 0.0;
    (0..len)
        .map(|_| {
            last = keep * last + (1.0 - keep) * rng.random_range(-1.0..1.0f32);
            last
        })
        .collect()
}

fn level(samples: Vec<f32>, to: f32) -> Vec<f32> {
    let gain = to / rms(&samples).max(1e-9);
    samples.into_iter().map(|s| s * gain).collect()
}

fn sum(parts: &[Vec<f32>]) -> Vec<f32> {
    (0..parts[0].len())
        .map(|i| parts.iter().map(|part| part[i]).sum())
        .collect()
}

/// `len` samples of a band: chords, a bass, a drum on each beat and a cymbal
/// between them.
pub fn band(len: usize, seed: u64) -> Vec<f32> {
    let mut rng = StdRng::seed_from_u64(seed);
    let key = rng.random_range(-3..4);
    let hiss: Vec<f32> = (0..len).map(|_| rng.random_range(-1.0..1.0)).collect();
    (0..len)
        .map(|i| {
            let at = i as f32 / RATE;
            let beat = at / BEAT;
            let chord = CHORDS[(beat / 4.0) as usize % CHORDS.len()];
            let since = beat.fract() * BEAT;
            let between = (beat + 0.5).fract() * BEAT;
            let chords: f32 = chord
                .iter()
                .map(|note| tone(at, hertz(note + key + 12), 6))
                .sum();
            let bass = tone(at, hertz(chord[0] + key - 12), 3) * (-3.0 * since).exp();
            let drum = (TAU * (50.0 * since + 6.0 * (1.0 - (-30.0 * since).exp()))).sin()
                * (-12.0 * since).exp();
            let cymbal = hiss[i] * (-40.0 * between).exp();
            0.05 * chords + 0.18 * bass + 0.35 * drum + 0.06 * cymbal
        })
        .collect()
}

/// `len` samples of a song: the band, and over it someone who reads, higher or
/// lower than they do and with hardly a pause.
pub fn song(len: usize, voice: &[f32], seed: u64) -> Vec<f32> {
    let mut rng = StdRng::seed_from_u64(seed);
    let shifted = RATE * rng.random_range(0.85..1.15f32);
    let voice = Resampler::new(shifted as u32, SPEECH_RATE).process(voice);
    let floor = rms(&voice) / 10.0;
    let sung: Vec<f32> = voice
        .chunks(SPEECH_RATE as usize / 10)
        .filter(|chunk| rms(chunk) > floor)
        .flatten()
        .copied()
        .cycle()
        .take(len)
        .collect();
    mixed(&sung, &band(len, seed), VOICE_DB)
}

/// `len` samples of a car at speed: its engine's tones, the road and the wind.
pub fn car(len: usize, seed: u64) -> Vec<f32> {
    let mut rng = StdRng::seed_from_u64(seed);
    let turns = rng.random_range(30.0..45.0f32);
    let mut phase = 0.0;
    let engine: Vec<f32> = (0..len)
        .map(|i| {
            let at = i as f32 / RATE;
            phase += turns * (1.0 + 0.04 * (TAU * 0.11 * at).sin()) / RATE;
            (1..=8)
                .map(|n| (TAU * phase * n as f32).sin() / (n as f32).sqrt())
                .sum()
        })
        .collect();
    let road = rumble(len, 0.97, &mut rng);
    let gusts = rumble(len, 0.99995, &mut rng);
    let most = gusts.iter().fold(1e-9f32, |most, g| most.max(g.abs()));
    let wind = rumble(len, 0.6, &mut rng);
    let wind = wind.iter().zip(&gusts);
    let wind = wind.map(|(w, g)| w * (1.0 + g / most)).collect();
    sum(&[level(engine, 0.05), level(road, 0.08), level(wind, 0.015)])
}

#[test]
fn they_go_on_without_a_pause_and_are_the_same_each_time() {
    let len = SPEECH_RATE as usize * 6;
    let voice: Vec<f32> = (0..len)
        .map(|i| (TAU * 180.0 * i as f32 / RATE).sin() * f32::from(u8::from(i % 16_000 < 9_000)))
        .collect();
    for made in [band(len, 7), song(len, &voice, 7), car(len, 7)] {
        assert_eq!(made.len(), len);
        let whole = rms(&made);
        assert!(whole > 0.01 && made.iter().all(|s| s.is_finite()));
        let quietest = made.chunks(SPEECH_RATE as usize / 2).map(rms);
        assert!(quietest.fold(f32::MAX, f32::min) > whole / 4.0);
    }
    assert_eq!(car(100, 3), car(100, 3));
}
