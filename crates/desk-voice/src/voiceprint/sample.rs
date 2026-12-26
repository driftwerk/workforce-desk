//! The 3 s sample of the person's voice that target-speaker extraction is
//! given: the clearest stretch of what they read to Desk, so extraction
//! keeps their voice and removes the others.

use super::{Embedding, HOP, Take, Voiceprint, WINDOW};
use crate::mix::{levels, percentile};
use crate::resample::SPEECH_RATE;

/// Samples in the voice sample: 3 s, the longest stretch extraction uses.
pub const SAMPLE: usize = WINDOW;
/// A stretch this close to the best cosine to the person's voice is as good.
const NEAR_BEST: f32 = 0.03;
/// The frames levels are measured in: 25 ms.
const FRAME: usize = SPEECH_RATE as usize / 40;
/// The share of the quietest frames that are the room between words.
const ROOM_PERCENTILE: f32 = 0.1;

/// How far `window`'s typical level is above `room`, in dB.
fn above_room_db(window: &[f32], room: f32) -> f32 {
    let typical = percentile(&levels(window, FRAME), 0.5).unwrap_or(0.0);
    20.0 * (typical.max(1e-6) / room.max(1e-6)).log10()
}

/// The clearest 3 s of `takes` (the speech `print` was made from): of the
/// windows whose embedding is nearest the person's voice (within
/// [`NEAR_BEST`] of the nearest), the one furthest above the room. `None`
/// when no step has 3 s of speech.
pub fn clearest(print: &Voiceprint, takes: &[Take]) -> Option<Vec<f32>> {
    let centroid = Embedding::centroid(print.enrolled.iter().map(|s| &s.centroid))?;
    let mut candidates: Vec<(f32, f32, &[f32])> = Vec::new();
    for enrolled in &print.enrolled {
        let Some(take) = takes.iter().find(|t| t.step == enrolled.step) else {
            continue;
        };
        let room = percentile(&levels(&take.speech, FRAME), ROOM_PERCENTILE).unwrap_or(0.0);
        for (i, embedding) in enrolled.embeddings.iter().skip(1).enumerate() {
            let start = i * HOP;
            let Some(window) = take.speech.get(start..start + SAMPLE) else {
                continue;
            };
            candidates.push((
                centroid.cosine(embedding),
                above_room_db(window, room),
                window,
            ));
        }
    }
    let best = candidates
        .iter()
        .map(|c| c.0)
        .fold(f32::NEG_INFINITY, f32::max);
    candidates
        .iter()
        .filter(|c| c.0 >= best - NEAR_BEST)
        .max_by(|a, b| a.1.total_cmp(&b.1).then(a.0.total_cmp(&b.0)))
        .map(|c| c.2.to_vec())
}

/// `samples` as a 16 kHz mono 16-bit PCM WAV file.
pub fn wav(samples: &[f32]) -> Vec<u8> {
    let data = (samples.len() * 2) as u32;
    let header = [
        b"RIFF".as_slice(),
        &(36 + data).to_le_bytes(),
        b"WAVEfmt ",
        &16u32.to_le_bytes(),
        &1u16.to_le_bytes(),
        &1u16.to_le_bytes(),
        &SPEECH_RATE.to_le_bytes(),
        &(SPEECH_RATE * 2).to_le_bytes(),
        &2u16.to_le_bytes(),
        &16u16.to_le_bytes(),
        b"data",
        &data.to_le_bytes(),
    ]
    .concat();
    let pcm = samples
        .iter()
        .flat_map(|s| ((s.clamp(-1.0, 1.0) * i16::MAX as f32) as i16).to_le_bytes());
    header.into_iter().chain(pcm).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voiceprint::Step;
    use crate::voiceprint::tests::{ByLevel, voice};

    /// Speech made of `second`s at the given levels, heard in `noise`.
    fn take(step: Step, mean: f32, loud: f32, noise: f32, seconds: usize) -> Take {
        let wave = |n: usize, level: f32| -> Vec<f32> {
            (0..SPEECH_RATE as usize)
                .map(|i| mean + level * if (i + n).is_multiple_of(2) { 1.0 } else { -1.0 })
                .collect()
        };
        let speech: Vec<f32> = (0..seconds)
            .flat_map(|s| wave(s, if s % 2 == 0 { loud } else { noise }))
            .collect();
        Take::new(step, None, speech)
    }

    #[test]
    fn the_sample_is_the_clearest_stretch_nearest_the_persons_voice() {
        let takes = [
            take(Step::QuietClose, 0.2, 0.3, 0.01, 8),
            take(Step::RoomClose, 0.2, 0.05, 0.04, 8),
        ];
        let print = Voiceprint::of(&ByLevel, &takes, 0).unwrap();
        let sample = clearest(&print, &takes).unwrap();
        assert_eq!(sample.len(), SAMPLE);
        let from = |t: &Take| {
            (0..=t.speech.len() - SAMPLE)
                .step_by(HOP)
                .any(|s| t.speech[s..s + SAMPLE] == sample[..])
        };
        assert!(from(&takes[0]), "the quiet room's, where speech stands out");
        assert!(!from(&takes[1]));
    }

    #[test]
    fn a_stretch_far_from_the_persons_voice_is_not_chosen_for_being_loud() {
        let takes = [
            take(Step::QuietClose, 0.2, 0.05, 0.04, 6),
            take(Step::QuietFar, 0.25, 0.05, 0.04, 6),
            take(Step::RoomClose, 1.6, 0.5, 0.0, 6),
        ];
        let print = Voiceprint::of(&ByLevel, &takes, 0).unwrap();
        let sample = clearest(&print, &takes).unwrap();
        assert!(sample.iter().all(|s| s.abs() < 1.0), "{:?}", &sample[..4]);
    }

    #[test]
    fn too_little_speech_makes_no_sample() {
        let takes = [Take::new(Step::QuietClose, None, voice(0.2, 2.0))];
        let print = Voiceprint::of(&ByLevel, &takes, 0).unwrap();
        assert_eq!(clearest(&print, &takes), None);
        assert_eq!(clearest(&print, &[]), None);
    }
}
