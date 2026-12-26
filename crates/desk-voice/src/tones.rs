//! Alarm tones, synthesised here from small note tables: Desk ships no
//! recorded sound for them.

use std::f32::consts::TAU;

use serde::{Deserialize, Serialize};

use crate::Audio;

/// An alarm's sound. Tones Desk no longer has read as the nearest it does.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Tone {
    /// Two soft strikes of a harbour bell.
    Bell,
    /// Three notes, rising.
    #[default]
    Chime,
    /// Gentle beeps.
    #[serde(alias = "digital")]
    Pulse,
    /// Warm and wooden.
    Marimba,
    /// A slow swell.
    Tide,
    /// Hard to ignore.
    #[serde(alias = "beacon")]
    Klaxon,
}

/// The loudest a tone's sample reaches.
const PEAK: f32 = 0.8;
/// How long a struck note takes to reach full strength, in seconds.
const ATTACK: f32 = 0.008;
/// How long a swelling note takes, in seconds.
const SWELL: f32 = 0.45;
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
const WOODEN: Partials = &[(1.0, 1.0), (4.0, 0.3), (9.9, 0.08)];
const SQUARE: Partials = &[(1.0, 1.0), (3.0, 0.33), (5.0, 0.2)];

/// One note of a tone: its pitch (Hz), when it starts and how long it lasts
/// (seconds), its partials, how long it takes to reach full strength and
/// how quickly it fades (a time constant in seconds; none for a held note).
struct Note {
    pitch: f32,
    at: f32,
    len: f32,
    partials: Partials,
    attack: f32,
    fade: Option<f32>,
}

const fn struck(pitch: f32, at: f32, len: f32, partials: Partials, fade: f32) -> Note {
    Note {
        pitch,
        at,
        len,
        partials,
        attack: ATTACK,
        fade: Some(fade),
    }
}

const fn held(pitch: f32, at: f32, len: f32, partials: Partials, attack: f32) -> Note {
    Note {
        pitch,
        at,
        len,
        partials,
        attack,
        fade: None,
    }
}

const BELL_STRIKES: &[Note] = &[
    struck(659.25, 0.0, 1.1, BELL, 0.4),
    struck(880.0, 0.5, 1.4, BELL, 0.5),
];
const CHIME: &[Note] = &[
    struck(523.25, 0.0, 0.8, STRUCK, 0.3),
    struck(659.25, 0.25, 0.8, STRUCK, 0.3),
    struck(783.99, 0.5, 1.1, STRUCK, 0.4),
];
const PULSE: &[Note] = &[
    held(880.0, 0.0, 0.12, PURE, ATTACK),
    held(880.0, 0.22, 0.12, PURE, ATTACK),
    held(880.0, 0.44, 0.12, PURE, ATTACK),
];
const MARIMBA: &[Note] = &[
    struck(392.0, 0.0, 0.6, WOODEN, 0.15),
    struck(493.88, 0.18, 0.6, WOODEN, 0.15),
    struck(587.33, 0.36, 0.9, WOODEN, 0.22),
];
const TIDE: &[Note] = &[
    held(329.63, 0.0, 0.9, STRUCK, SWELL),
    held(392.0, 0.9, 0.9, STRUCK, SWELL),
];
const KLAXON: &[Note] = &[
    held(440.0, 0.0, 0.25, SQUARE, ATTACK),
    held(329.63, 0.25, 0.25, SQUARE, ATTACK),
    held(440.0, 0.5, 0.25, SQUARE, ATTACK),
    held(329.63, 0.75, 0.25, SQUARE, ATTACK),
];

const SOFT: &[Note] = &[struck(587.33, 0.0, 0.35, PURE, 0.12)];
/// The loudest [`soft`] reaches.
const SOFT_PEAK: f32 = 0.25;

fn notes(tone: Tone) -> &'static [Note] {
    match tone {
        Tone::Bell => BELL_STRIKES,
        Tone::Chime => CHIME,
        Tone::Pulse => PULSE,
        Tone::Marimba => MARIMBA,
        Tone::Tide => TIDE,
        Tone::Klaxon => KLAXON,
    }
}

/// How loud `note` is `t` seconds into it: its rise, its fade, and a short
/// fall at its end, so it never clicks.
fn envelope(note: &Note, t: f32) -> f32 {
    let rise = (t / note.attack).min(1.0);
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
    played(notes(tone), PEAK, rate)
}

/// One short, soft note: Desk listens, or still waits for an answer.
pub fn soft() -> Audio {
    Audio {
        samples: played(SOFT, SOFT_PEAK, RATE),
        rate: RATE,
    }
}

fn played(notes: &[Note], peak: f32, rate: u32) -> Vec<f32> {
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
    raw.iter().map(|s| s * peak / loudest).collect()
}

/// One ring of an alarm: `tone`, then a pause and `speech`, at `gain` of
/// their full loudness (0 to 1). With no speech the tone is always there
/// (the usual one when none is asked), so an alarm is never silent; it is
/// made at the speech's rate.
pub fn ring(tone: Option<Tone>, speech: Option<&Audio>, gain: f32) -> Audio {
    let gain = gain.clamp(0.0, 1.0);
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
        .map(|s| s * gain)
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

    const ALL: [Tone; 6] = [
        Tone::Bell,
        Tone::Chime,
        Tone::Pulse,
        Tone::Marimba,
        Tone::Tide,
        Tone::Klaxon,
    ];

    #[test]
    fn every_tone_sounds_within_range() {
        for tone in ALL {
            let s = samples(tone, RATE);
            let secs = s.len() as f32 / RATE as f32;
            assert!((0.5..=2.0).contains(&secs), "{tone:?} lasts {secs}s");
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
    fn the_soft_note_is_short_and_far_below_an_alarm() {
        let note = soft();
        assert!((200..500).contains(&millis(&note)));
        let loudest = note.samples.iter().fold(0.0f32, |m, x| m.max(x.abs()));
        assert!((loudest - SOFT_PEAK).abs() < 1e-4);
        assert!(note.samples[0].abs() < 0.01 && note.samples[note.samples.len() - 1].abs() < 0.01);
    }

    #[test]
    fn a_ring_without_speech_is_never_silent() {
        let alone = ring(None, None, 1.0);
        assert_eq!(alone.rate, RATE);
        assert_eq!(alone.samples, samples(Tone::default(), RATE));
        assert_eq!(
            ring(Some(Tone::Pulse), None, 1.0).samples,
            samples(Tone::Pulse, RATE)
        );
    }

    #[test]
    fn a_ring_says_its_words_after_the_tone_and_a_pause() {
        let speech = Audio {
            samples: vec![0.5; 100],
            rate: 16_000,
        };
        let rung = ring(Some(Tone::Bell), Some(&speech), 1.0);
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
        assert_eq!(ring(None, Some(&speech), 1.0).samples, speech.samples);
    }

    #[test]
    fn a_ring_sounds_as_loud_as_asked_and_never_louder() {
        let full = ring(Some(Tone::Chime), None, 1.0).samples;
        let soft = ring(Some(Tone::Chime), None, 0.25).samples;
        assert!(
            full.iter()
                .zip(&soft)
                .all(|(f, s)| (f * 0.25 - s).abs() < 1e-6)
        );
        assert_eq!(ring(Some(Tone::Chime), None, 3.0).samples, full);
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
        let named = |name: &str| serde_json::from_value::<Tone>(name.into()).unwrap();
        assert_eq!(serde_json::to_value(Tone::Marimba).unwrap(), "marimba");
        assert_eq!(named("bell"), Tone::Bell);
        assert_eq!(named("beacon"), Tone::Klaxon, "one Desk no longer has");
        assert_eq!(named("digital"), Tone::Pulse);
    }
}
