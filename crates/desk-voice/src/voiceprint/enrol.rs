//! Teaching Desk a voice: steps recorded in turn, each cut to its speech and
//! checked (enough of it, not distorted, above the room, the same voice as
//! the steps before), then made into a voiceprint.

use std::ops::Range;

use super::{Embedding, Speakers, Step, Voiceprint};
use crate::mix::{clipped, levels, percentile};
use crate::resample::SPEECH_RATE;

/// The least speech a step needs, in seconds.
pub const MIN_SPEECH_SECONDS: f32 = 10.0;
/// The most of a step that may be at full scale.
const MOST_CLIPPED: f32 = 0.01;
/// How far above the room between words the voice must be, in dB.
const LEAST_ABOVE_ROOM_DB: f32 = 6.0;
/// The frames levels are measured in: 25 ms.
const FRAME: usize = SPEECH_RATE as usize / 40;
/// The share of the quietest frames that are the room between words.
const ROOM_PERCENTILE: f32 = 0.1;
/// The least a step's embedding may be like the other steps': below it, the
/// step is someone else (or something else) reading.
pub const SAME_VOICE: f32 = 0.45;

/// The speech of an accepted step.
#[derive(Debug, Clone, PartialEq)]
pub struct Take {
    pub step: Step,
    pub device: Option<String>,
    /// 16 kHz mono, speech only.
    pub speech: Vec<f32>,
}

impl Take {
    pub fn new(step: Step, device: Option<String>, speech: Vec<f32>) -> Self {
        Self {
            step,
            device,
            speech,
        }
    }

    pub fn seconds(&self) -> f32 {
        self.speech.len() as f32 / SPEECH_RATE as f32
    }
}

/// Why a step wasn't kept, for the person to put right.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Refusal {
    Silent,
    TooLittleSpeech { seconds: f32 },
    Distorted,
    BelowTheRoom,
    AnotherVoice,
    SameMicrophone,
    DeskSpoke,
}

impl Refusal {
    pub fn message(self) -> String {
        match self {
            Refusal::Silent => "Desk heard no speech. Check the microphone above, then read the passage again.".into(),
            Refusal::TooLittleSpeech { seconds } => format!(
                "Desk heard only {} seconds of speech. Read the whole passage again, without long pauses.",
                seconds.round()
            ),
            Refusal::Distorted => "That was loud enough to distort. Move back a little from the microphone and read it again.".into(),
            Refusal::BelowTheRoom => "Your voice was hardly louder than the room. Move closer to the microphone and read it again.".into(),
            Refusal::AnotherVoice => "That didn’t sound like the voice in the steps before. Read it again yourself.".into(),
            Refusal::SameMicrophone => "That was the microphone the other steps used. Choose your headset as the microphone above, then read it again.".into(),
            Refusal::DeskSpoke => "Desk was speaking while you read. Read it again once Desk is quiet.".into(),
        }
    }
}

/// `recorded` cut to `spans`.
fn speech_of(recorded: &[f32], spans: &[Range<usize>]) -> Vec<f32> {
    spans
        .iter()
        .flat_map(|s| {
            recorded
                .get(s.start..s.end.min(recorded.len()))
                .unwrap_or_default()
        })
        .copied()
        .collect()
}

/// How far the voice is above the room, in dB: the typical level of the
/// frames within speech against the quietest stretches of the whole
/// recording, so speech the voice model trimmed from a span's edges isn't
/// taken for the room. `None` when the room is silent.
fn above_room(recorded: &[f32], spans: &[Range<usize>]) -> Option<f32> {
    let voice: Vec<f32> = spans
        .iter()
        .flat_map(|s| levels(recorded.get(s.clone()).unwrap_or_default(), FRAME))
        .collect();
    let floor = percentile(&levels(recorded, FRAME), ROOM_PERCENTILE)?;
    let voice = percentile(&voice, 0.5)?;
    (floor > 0.0 && voice > 0.0).then(|| 20.0 * (voice / floor).log10())
}

/// Whether a step's speech will do, before its voice is looked at.
fn check(recorded: &[f32], spans: &[Range<usize>], speech: &[f32]) -> Result<(), Refusal> {
    let seconds = speech.len() as f32 / SPEECH_RATE as f32;
    if speech.is_empty() {
        return Err(Refusal::Silent);
    }
    if seconds < MIN_SPEECH_SECONDS {
        return Err(Refusal::TooLittleSpeech { seconds });
    }
    if clipped(recorded) > MOST_CLIPPED {
        return Err(Refusal::Distorted);
    }
    match above_room(recorded, spans) {
        Some(db) if db < LEAST_ABOVE_ROOM_DB => Err(Refusal::BelowTheRoom),
        _ => Ok(()),
    }
}

/// An enrolment under way: the steps taken so far.
#[derive(Default)]
pub struct Enrolment {
    takes: Vec<Take>,
    wholes: Vec<(Step, Embedding)>,
}

impl Enrolment {
    /// Keeps `step`, recorded on `device` with speech at `spans`, in place
    /// of any earlier take of it. The seconds of speech kept, or why not.
    pub fn take(
        &mut self,
        speakers: &dyn Speakers,
        step: Step,
        device: Option<String>,
        recorded: &[f32],
        spans: &[Range<usize>],
    ) -> Result<f32, Refusal> {
        if step == Step::Headset
            && device.is_some()
            && self
                .takes
                .iter()
                .any(|t| t.step != Step::Headset && t.device == device)
        {
            return Err(Refusal::SameMicrophone);
        }
        let speech = speech_of(recorded, spans);
        check(recorded, spans, &speech)?;
        let whole = speakers.embed(&speech).ok_or(Refusal::Silent)?;
        let others = Embedding::centroid(
            self.wholes
                .iter()
                .filter(|(s, _)| *s != step)
                .map(|(_, e)| e),
        );
        if others.is_some_and(|o| o.cosine(&whole) < SAME_VOICE) {
            return Err(Refusal::AnotherVoice);
        }
        self.takes.retain(|t| t.step != step);
        self.wholes.retain(|(s, _)| *s != step);
        let take = Take::new(step, device, speech);
        let seconds = take.seconds();
        self.takes.push(take);
        self.wholes.push((step, whole));
        Ok(seconds)
    }

    /// The steps taken, in the order they were.
    pub fn steps(&self) -> Vec<Step> {
        self.takes.iter().map(|t| t.step).collect()
    }

    /// Every step that isn't optional has been taken.
    pub fn complete(&self) -> bool {
        Step::ALL
            .iter()
            .filter(|s| !s.optional())
            .all(|s| self.takes.iter().any(|t| t.step == *s))
    }

    /// The voiceprint, and the speech it was made from to keep beside it;
    /// `None` until complete.
    pub fn finish(&self, speakers: &dyn Speakers, made: u64) -> Option<(Voiceprint, Vec<Take>)> {
        if !self.complete() {
            return None;
        }
        let mut takes = self.takes.clone();
        takes.sort_by_key(|t| Step::ALL.iter().position(|s| *s == t.step));
        Voiceprint::of(speakers, &takes, made).map(|print| (print, takes))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voiceprint::tests::{ByLevel, voice};

    fn spoken(at: f32, seconds: f32) -> (Vec<f32>, Vec<Range<usize>>) {
        let quiet = vec![0.0; SPEECH_RATE as usize * 2];
        let speech = voice(at, seconds);
        let span = quiet.len()..quiet.len() + speech.len();
        ([quiet.clone(), speech, quiet].concat(), vec![span])
    }

    fn take(e: &mut Enrolment, step: Step, at: f32) -> Result<f32, Refusal> {
        let (recorded, spans) = spoken(at, 12.0);
        e.take(&ByLevel, step, None, &recorded, &spans)
    }

    #[test]
    fn a_step_needs_enough_clear_speech_above_the_room() {
        let mut e = Enrolment::default();
        let (recorded, _) = spoken(0.3, 12.0);
        assert_eq!(
            e.take(&ByLevel, Step::QuietClose, None, &recorded, &[]),
            Err(Refusal::Silent)
        );
        let (recorded, spans) = spoken(0.3, 6.0);
        assert_eq!(
            e.take(&ByLevel, Step::QuietClose, None, &recorded, &spans),
            Err(Refusal::TooLittleSpeech { seconds: 6.0 })
        );
        let (recorded, spans) = spoken(1.0, 12.0);
        assert_eq!(
            e.take(&ByLevel, Step::QuietClose, None, &recorded, &spans),
            Err(Refusal::Distorted)
        );
        let in_room = |noise: f32| {
            let (recorded, spans) = spoken(0.3, 12.0);
            let noisy: Vec<f32> = recorded
                .iter()
                .enumerate()
                .map(|(i, s)| s + if i % 2 == 0 { noise } else { -noise })
                .collect();
            (noisy, spans)
        };
        let (recorded, spans) = in_room(0.2);
        assert_eq!(
            e.take(&ByLevel, Step::RoomClose, None, &recorded, &spans),
            Err(Refusal::BelowTheRoom)
        );
        let (recorded, spans) = in_room(0.03);
        assert_eq!(
            e.take(&ByLevel, Step::RoomClose, None, &recorded, &spans),
            Ok(12.0)
        );
        e = Enrolment::default();
        assert!(e.steps().is_empty());
        assert_eq!(take(&mut e, Step::QuietClose, 0.3), Ok(12.0));
    }

    #[test]
    fn speech_the_spans_trimmed_is_not_taken_for_the_room() {
        let (recorded, spans) = spoken(0.3, 12.5);
        let trim = SPEECH_RATE as usize * 3 / 20;
        let short: Vec<_> = spans.iter().map(|s| s.start + trim..s.end - trim).collect();
        let mut e = Enrolment::default();
        assert_eq!(
            e.take(&ByLevel, Step::QuietClose, None, &recorded, &short),
            Ok(12.2)
        );
    }

    #[test]
    fn another_voice_is_refused_and_a_step_taken_again_replaces_it() {
        let mut e = Enrolment::default();
        take(&mut e, Step::QuietClose, 0.3).unwrap();
        assert_eq!(
            take(&mut e, Step::QuietFar, -0.9),
            Err(Refusal::AnotherVoice)
        );
        take(&mut e, Step::QuietFar, 0.35).unwrap();
        take(&mut e, Step::QuietClose, 0.32).unwrap();
        assert_eq!(e.steps(), [Step::QuietFar, Step::QuietClose]);
    }

    #[test]
    fn the_headset_step_needs_another_microphone() {
        let mut e = Enrolment::default();
        let (recorded, spans) = spoken(0.3, 12.0);
        let on = |name: &str| Some(name.to_string());
        e.take(&ByLevel, Step::QuietClose, on("MacBook"), &recorded, &spans)
            .unwrap();
        assert_eq!(
            e.take(&ByLevel, Step::Headset, on("MacBook"), &recorded, &spans),
            Err(Refusal::SameMicrophone)
        );
        e.take(&ByLevel, Step::Headset, on("AirPods"), &recorded, &spans)
            .unwrap();
        e.take(&ByLevel, Step::Headset, on("AirPods"), &recorded, &spans)
            .unwrap();
        let mut unnamed = Enrolment::default();
        unnamed
            .take(&ByLevel, Step::QuietClose, None, &recorded, &spans)
            .unwrap();
        unnamed
            .take(&ByLevel, Step::Headset, None, &recorded, &spans)
            .unwrap();
    }

    #[test]
    fn finishing_needs_every_step_but_the_optional_one() {
        let mut e = Enrolment::default();
        for step in [
            Step::RoomFar,
            Step::QuietClose,
            Step::QuietFar,
            Step::Commands,
        ] {
            take(&mut e, step, 0.3).unwrap();
        }
        assert!(!e.complete());
        take(&mut e, Step::RoomClose, 0.3).unwrap();
        assert!(e.complete());
        let (print, takes) = e.finish(&ByLevel, 42).unwrap();
        assert_eq!(print.made, 42);
        assert_eq!(
            takes.iter().map(|t| t.step).collect::<Vec<_>>(),
            Step::ALL[..5]
        );
        assert!(Enrolment::default().finish(&ByLevel, 0).is_none());
    }

    #[test]
    fn every_refusal_says_what_to_do() {
        for r in [
            Refusal::Silent,
            Refusal::TooLittleSpeech { seconds: 7.4 },
            Refusal::Distorted,
            Refusal::BelowTheRoom,
            Refusal::AnotherVoice,
            Refusal::SameMicrophone,
            Refusal::DeskSpoke,
        ] {
            assert!(r.message().contains(" again"), "{r:?}");
        }
        assert!(
            Refusal::TooLittleSpeech { seconds: 7.4 }
                .message()
                .contains(" 7 seconds")
        );
    }
}
