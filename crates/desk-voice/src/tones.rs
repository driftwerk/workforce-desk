//! Alarm tones, synthesised here from small note tables: Desk ships no
//! recorded sound for them.

use std::f32::consts::TAU;

use serde::{Deserialize, Serialize};

use crate::Audio;

/// An alarm's sound.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Tone {
    #[default]
    Chime,
    Bell,
    Beacon,
    Pulse,
    Digital,
}

/// The loudest a tone's sample reaches.
const PEAK: f32 = 0.8;
/// How long a note takes to reach full strength, in seconds.
const ATTACK: f32 = 0.008;
/// How long a note takes to fall silent at its end, in seconds.
const RELEASE: f32 = 0.02;
/// The silence between an alarm's tone and its words, in seconds.
const GAP: f32 = 0.4;
/// The rate a tone is made at when no speech sets one.
pub const RATE: u32 = 24_000;

/// Partials of a note, as (multiple of its pitch, strength).
type Partials = &'static [(f32, f32)];

const STRUCK: Partials = &[(1.0, 1.0), (2.0, 0.35), (3.0, 0.12)];
const BELL: Partials = &[(1.0, 1.0), (2.0, 0.6), (2.76, 0.45), (5.4, 0.2)];
const PURE: Partials = &[(1.0, 1.0)];
const SQUARE: Partials = &[(1.0, 1.0), (3.0, 0.33), (5.0, 0.2)];

/// One note of a tone: its pitch (Hz), when it starts and how long it lasts
/// (seconds), its partials, and how quickly it fades (a time constant in
/// seconds; none for a held note).
struct Note {
    pitch: f32,
    at: f32,
    len: f32,
    partials: Partials,
    fade: Option<f32>,
}

const fn note(pitch: f32, at: f32, len: f32, partials: Partials, fade: Option<f32>) -> Note {
    Note {
        pitch,
        at,
        len,
        partials,
        fade,
    }
}

const CHIME: &[Note] = &[
    note(659.25, 0.0, 0.9, STRUCK, Some(0.3)),
    note(783.99, 0.18, 0.9, STRUCK, Some(0.3)),
    note(1046.5, 0.36, 1.2, STRUCK, Some(0.4)),
];
const BELL_STRIKES: &[Note] = &[
    note(523.25, 0.0, 1.2, BELL, Some(0.45)),
    note(523.25, 1.0, 1.4, BELL, Some(0.5)),
];
const BEACON: &[Note] = &[
    note(880.0, 0.0, 0.24, PURE, None),
    note(660.0, 0.28, 0.24, PURE, None),
    note(880.0, 0.56, 0.24, PURE, None),
    note(660.0, 0.84, 0.24, PURE, None),
];
const PULSE: &[Note] = &[
    note(1000.0, 0.0, 0.12, PURE, None),
    note(1000.0, 0.22, 0.12, PURE, None),
    note(1000.0, 0.44, 0.12, PURE, None),
    note(1000.0, 1.0, 0.12, PURE, None),
    note(1000.0, 1.22, 0.12, PURE, None),
    note(1000.0, 1.44, 0.12, PURE, None),
];
const DIGITAL: &[Note] = &[
    note(2000.0, 0.0, 0.08, SQUARE, None),
    note(2000.0, 0.14, 0.08, SQUARE, None),
    note(2000.0, 0.5, 0.08, SQUARE, None),
    note(2000.0, 0.64, 0.08, SQUARE, None),
];

fn notes(tone: Tone) -> &'static [Note] {
    match tone {
        Tone::Chime => CHIME,
        Tone::Bell => BELL_STRIKES,
        Tone::Beacon => BEACON,
        Tone::Pulse => PULSE,
        Tone::Digital => DIGITAL,
    }
}

/// How loud `note` is `t` seconds into it: a quick rise, its fade, and a
/// short fall at its end, so it never clicks.
fn envelope(note: &Note, t: f32) -> f32 {
    let rise = (t / ATTACK).min(1.0);
    let fall = ((note.len - t) / RELEASE).clamp(0.0, 1.0);
    let fade = note.fade.map_or(1.0, |c| (-t / c).exp());
    rise * fall * fade
}

/// `note` at `t` seconds into it.
fn sounded(note: &Note, t: f32) -> f32 {
    let wave: f32 = note
        .partials
        .iter()
        .map(|(multiple, strength)| strength * (TAU * note.pitch * multiple * t).sin())
        .sum();
    envelope(note, t) * wave
}

/// `tone` as mono samples at `rate`, its loudest at [`PEAK`].
pub fn samples(tone: Tone, rate: u32) -> Vec<f32> {
    let notes = notes(tone);
    let secs = notes.iter().map(|n| n.at + n.len).fold(0.0, f32::max);
    let raw: Vec<f32> = (0..(secs * rate as f32).ceil() as usize)
        .map(|i| i as f32 / rate as f32)
        .map(|t| {
            notes
                .iter()
                .filter(|n| t >= n.at && t < n.at + n.len)
                .map(|n| sounded(n, t - n.at))
                .sum()
        })
        .collect();
    let loudest = raw.iter().fold(0.0f32, |m, s| m.max(s.abs()));
    raw.iter().map(|s| s * PEAK / loudest).collect()
}

/// One ring of an alarm: `tone`, then a pause and `speech`. With no speech
/// the tone is always there (the usual one when none is asked), so an alarm
/// is never silent; it is made at the speech's rate.
pub fn ring(tone: Option<Tone>, speech: Option<&Audio>) -> Audio {
    let rate = speech.map_or(RATE, |s| s.rate);
    let tone = match speech {
        Some(_) => tone,
        None => Some(tone.unwrap_or_default()),
    };
    let gap = match (tone, speech) {
        (Some(_), Some(_)) => (GAP * rate as f32) as usize,
        _ => 0,
    };
    let samples = tone
        .map(|t| samples(t, rate))
        .unwrap_or_default()
        .into_iter()
        .chain(std::iter::repeat_n(0.0, gap))
        .chain(speech.map(|s| s.samples.clone()).unwrap_or_default())
        .collect();
    Audio { samples, rate }
}

/// How long `audio` plays, in milliseconds.
pub fn millis(audio: &Audio) -> u64 {
    audio.samples.len() as u64 * 1000 / u64::from(audio.rate.max(1))
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL: [Tone; 5] = [
        Tone::Chime,
        Tone::Bell,
        Tone::Beacon,
        Tone::Pulse,
        Tone::Digital,
    ];

    #[test]
    fn every_tone_sounds_within_range() {
        for tone in ALL {
            let s = samples(tone, RATE);
            let secs = s.len() as f32 / RATE as f32;
            assert!((0.5..=2.5).contains(&secs), "{tone:?} lasts {secs}s");
            let loudest = s.iter().fold(0.0f32, |m, x| m.max(x.abs()));
            assert!((loudest - PEAK).abs() < 1e-4, "{tone:?} peaks at {loudest}");
            assert!(s.iter().all(|x| x.is_finite() && x.abs() <= 1.0));
        }
    }

    #[test]
    fn a_tone_is_the_same_every_time() {
        for tone in ALL {
            assert_eq!(samples(tone, RATE), samples(tone, RATE));
        }
    }

    #[test]
    fn a_tone_lasts_as_long_at_any_rate() {
        for tone in ALL {
            let (low, high) = (samples(tone, 16_000).len(), samples(tone, 48_000).len());
            assert!(high.abs_diff(low * 3) <= 3, "{tone:?}: {low} vs {high}");
        }
    }

    #[test]
    fn a_tone_starts_and_ends_quietly() {
        for tone in ALL {
            let s = samples(tone, RATE);
            assert!(s[0].abs() < 0.01 && s[s.len() - 1].abs() < 0.01, "{tone:?}");
        }
    }

    #[test]
    fn a_ring_without_speech_is_never_silent() {
        let alone = ring(None, None);
        assert_eq!(alone.rate, RATE);
        assert_eq!(alone.samples, samples(Tone::default(), RATE));
        assert_eq!(
            ring(Some(Tone::Pulse), None).samples,
            samples(Tone::Pulse, RATE)
        );
    }

    #[test]
    fn a_ring_says_its_words_after_the_tone_and_a_pause() {
        let speech = Audio {
            samples: vec![0.5; 100],
            rate: 16_000,
        };
        let rung = ring(Some(Tone::Bell), Some(&speech));
        let tone = samples(Tone::Bell, 16_000);
        let gap = (GAP * 16_000.0) as usize;
        assert_eq!(rung.rate, 16_000);
        assert_eq!(rung.samples.len(), tone.len() + gap + 100);
        assert_eq!(&rung.samples[..tone.len()], tone.as_slice());
        assert!(
            rung.samples[tone.len()..tone.len() + gap]
                .iter()
                .all(|s| *s == 0.0)
        );
        assert_eq!(ring(None, Some(&speech)).samples, speech.samples);
    }

    #[test]
    fn its_length_is_in_milliseconds() {
        let a = Audio {
            samples: vec![0.0; 24_000],
            rate: 24_000,
        };
        assert_eq!(millis(&a), 1000);
    }

    #[test]
    fn tones_are_named_as_desk_names_them() {
        assert_eq!(serde_json::to_value(Tone::Digital).unwrap(), "digital");
        assert_eq!(
            serde_json::from_value::<Tone>("bell".into()).unwrap(),
            Tone::Bell
        );
    }
}
