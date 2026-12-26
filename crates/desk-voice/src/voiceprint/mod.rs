//! Only my voice's voiceprint: what the person sounds like, as speaker
//! embeddings from the steps of their enrolment, and how like them a stretch
//! of speech is. Made and kept on this computer.

pub mod cohort;
pub mod embed;
pub mod enrol;
pub mod sample;
pub mod store;

use serde::{Deserialize, Serialize};

pub use cohort::{Cohort, Scorer};
pub use embed::{Embedder, Speakers};
pub use enrol::{Enrolment, Refusal, Take};
pub use store::Store;

use crate::mix::windows;
use crate::resample::SPEECH_RATE;

/// A speaker embedding, scaled to unit length.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Embedding(Vec<f32>);

impl Embedding {
    /// `None` for a vector with no direction.
    pub fn new(values: Vec<f32>) -> Option<Self> {
        let norm = values.iter().map(|v| v * v).sum::<f32>().sqrt();
        (norm.is_finite() && norm > 0.0).then(|| Self(values.iter().map(|v| v / norm).collect()))
    }

    pub fn values(&self) -> &[f32] {
        &self.0
    }

    pub fn cosine(&self, other: &Embedding) -> f32 {
        self.0.iter().zip(&other.0).map(|(a, b)| a * b).sum()
    }

    /// The direction of their mean; `None` for none.
    pub fn centroid<'a>(all: impl IntoIterator<Item = &'a Embedding>) -> Option<Embedding> {
        let mut all = all.into_iter().peekable();
        let dim = all.peek()?.0.len();
        let sum = all.fold(vec![0.0; dim], |acc, e| {
            acc.iter().zip(&e.0).map(|(a, b)| a + b).collect()
        });
        Embedding::new(sum)
    }
}

/// A step of enrolment: where the person is and how they speak, so the
/// voiceprint knows them across the conditions they'll talk to Desk in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Step {
    QuietClose,
    QuietFar,
    Commands,
    RoomClose,
    RoomFar,
    Headset,
}

impl Step {
    pub const ALL: [Step; 6] = [
        Step::QuietClose,
        Step::QuietFar,
        Step::Commands,
        Step::RoomClose,
        Step::RoomFar,
        Step::Headset,
    ];

    /// Only offered with another microphone to take it on.
    pub fn optional(self) -> bool {
        self == Step::Headset
    }

    pub fn name(self) -> &'static str {
        match self {
            Step::QuietClose => "quiet-close",
            Step::QuietFar => "quiet-far",
            Step::Commands => "commands",
            Step::RoomClose => "room-close",
            Step::RoomFar => "room-far",
            Step::Headset => "headset",
        }
    }
}

/// What a step of enrolment left in the voiceprint.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Enrolled {
    pub step: Step,
    /// The microphone it was taken on.
    pub device: Option<String>,
    /// Seconds of speech in it.
    pub seconds: f32,
    /// The whole step's embedding, then its windows'.
    pub embeddings: Vec<Embedding>,
    /// Their centroid: what a trial is scored against.
    pub centroid: Embedding,
}

/// The person's voice, as the embedding model `model` hears it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Voiceprint {
    pub version: u32,
    pub model: String,
    /// When it was made, in seconds since the Unix epoch.
    pub made: u64,
    pub enrolled: Vec<Enrolled>,
    /// How each microphone it was tested on did: at most one for each.
    #[serde(default)]
    pub rooms: Vec<Calibration>,
}

/// What Test my room made of a room, on one microphone.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Calibration {
    /// The microphone it was tested on, by name.
    pub device: String,
    /// When, in seconds since the Unix epoch.
    pub made: u64,
    /// The voiceprint's centroid it was measured with.
    pub centroid: Embedding,
    pub thresholds: crate::personal::Thresholds,
    pub verdict: crate::room::Verdict,
}

pub const VERSION: u32 = 1;

/// The windows a step is embedded in besides its whole: long enough for a
/// steady embedding, overlapping so no stretch of the voice is missed.
const WINDOW: usize = SPEECH_RATE as usize * 3;
const HOP: usize = SPEECH_RATE as usize * 3 / 2;

/// What the person sees of a voiceprint.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub made: u64,
    pub steps: Vec<StepSummary>,
    /// Each microphone Test my room has heard.
    pub rooms: Vec<RoomSummary>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomSummary {
    pub device: String,
    pub made: u64,
    pub verdict: crate::room::Verdict,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StepSummary {
    pub step: Step,
    pub device: Option<String>,
    pub seconds: f32,
}

impl Voiceprint {
    /// The voiceprint of `takes`, embedded by `speakers`; `None` when no
    /// step gives an embedding.
    pub fn of(speakers: &dyn Speakers, takes: &[Take], made: u64) -> Option<Voiceprint> {
        let enrolled: Vec<Enrolled> = takes
            .iter()
            .filter_map(|take| {
                let embeddings: Vec<Embedding> = std::iter::once(take.speech.as_slice())
                    .chain(windows(&take.speech, WINDOW, HOP))
                    .filter_map(|w| speakers.embed(w))
                    .collect();
                let centroid = Embedding::centroid(&embeddings)?;
                Some(Enrolled {
                    step: take.step,
                    device: take.device.clone(),
                    seconds: take.seconds(),
                    embeddings,
                    centroid,
                })
            })
            .collect();
        (!enrolled.is_empty()).then(|| Voiceprint {
            version: VERSION,
            model: speakers.model().to_string(),
            made,
            enrolled,
            rooms: Vec::new(),
        })
    }

    /// The calibration of the microphone called `device`, when it passed and
    /// was made with this voiceprint.
    pub fn calibration(&self, device: &str) -> Option<&Calibration> {
        let now = self.centroid();
        self.rooms
            .iter()
            .find(|r| r.device == device)
            .filter(|r| r.verdict.passed && r.centroid.cosine(&now) > SAME_CENTROID)
    }

    /// Keeps `room` in place of the one before it for the same microphone;
    /// `false` when it wasn't made with this voiceprint.
    pub fn calibrated(&mut self, room: Calibration) -> bool {
        if room.centroid.cosine(&self.centroid()) <= SAME_CENTROID {
            return false;
        }
        self.rooms.retain(|r| r.device != room.device);
        self.rooms.push(room);
        true
    }

    /// The direction of the steps' centroids: the person's voice as one.
    pub fn centroid(&self) -> Embedding {
        Embedding::centroid(self.enrolled.iter().map(|s| &s.centroid))
            .expect("a voiceprint has a step")
    }

    /// How like the person `e` is: its cosine to the step it's most like.
    pub fn score(&self, e: &Embedding) -> f32 {
        self.enrolled
            .iter()
            .map(|s| s.centroid.cosine(e))
            .fold(f32::NEG_INFINITY, f32::max)
    }

    pub fn summary(&self) -> Summary {
        Summary {
            made: self.made,
            steps: self
                .enrolled
                .iter()
                .map(|s| StepSummary {
                    step: s.step,
                    device: s.device.clone(),
                    seconds: s.seconds,
                })
                .collect(),
            rooms: self
                .rooms
                .iter()
                .map(|r| RoomSummary {
                    device: r.device.clone(),
                    made: r.made,
                    verdict: r.verdict.clone(),
                })
                .collect(),
        }
    }
}

/// How alike two copies of a centroid are when it hasn't changed.
const SAME_CENTROID: f32 = 0.9999;

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// Embeddings from the audio's mean: a voice is its offset.
    pub struct ByLevel;

    impl Speakers for ByLevel {
        fn model(&self) -> &str {
            "by-level"
        }

        fn embed(&self, samples: &[f32]) -> Option<Embedding> {
            let mean = samples.iter().sum::<f32>() / samples.len().max(1) as f32;
            Embedding::new(vec![mean.cos(), mean.sin()])
        }
    }

    pub fn voice(at: f32, seconds: f32) -> Vec<f32> {
        vec![at; (seconds * SPEECH_RATE as f32) as usize]
    }

    #[test]
    fn embeddings_are_unit_length_and_score_by_angle() {
        let a = Embedding::new(vec![3.0, 4.0]).unwrap();
        assert_eq!(a.values(), [0.6, 0.8]);
        assert!(Embedding::new(vec![0.0, 0.0]).is_none());
        assert!(Embedding::new(vec![f32::NAN, 1.0]).is_none());
        let b = Embedding::new(vec![0.0, 1.0]).unwrap();
        assert!((a.cosine(&b) - 0.8).abs() < 1e-6);
        let c = Embedding::centroid([&Embedding::new(vec![1.0, 0.0]).unwrap(), &b]).unwrap();
        assert!((c.values()[0] - c.values()[1]).abs() < 1e-6);
        assert!(Embedding::centroid(std::iter::empty()).is_none());
    }

    #[test]
    fn a_voiceprint_keeps_each_step_and_scores_against_the_nearest() {
        let takes = [
            Take::new(Step::QuietClose, Some("MacBook".into()), voice(0.0, 7.0)),
            Take::new(Step::RoomFar, None, voice(0.4, 4.0)),
        ];
        let print = Voiceprint::of(&ByLevel, &takes, 7).unwrap();
        assert_eq!(print.model, "by-level");
        assert_eq!(print.enrolled.len(), 2);
        assert_eq!(print.enrolled[0].embeddings.len(), 1 + 3);
        assert_eq!(print.enrolled[1].embeddings.len(), 1 + 1);
        let near_second = ByLevel.embed(&[0.4]).unwrap();
        assert!((print.score(&near_second) - 1.0).abs() < 1e-5);
        let between = ByLevel.embed(&[0.2]).unwrap();
        assert!((print.score(&between) - 0.2f32.cos()).abs() < 1e-5);
        assert_eq!(
            print.summary().steps[0],
            StepSummary {
                step: Step::QuietClose,
                device: Some("MacBook".into()),
                seconds: 7.0
            }
        );
        assert!(Voiceprint::of(&ByLevel, &[], 0).is_none());
    }

    #[test]
    fn steps_are_named_as_settings_names_them() {
        for step in Step::ALL {
            assert_eq!(
                serde_json::to_value(step).unwrap(),
                serde_json::Value::String(step.name().into())
            );
        }
        assert!(
            Step::ALL
                .iter()
                .filter(|s| s.optional())
                .eq([&Step::Headset])
        );
    }
}
