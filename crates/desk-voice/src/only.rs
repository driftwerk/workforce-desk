//! Only my voice: whether it applies where Desk listens now, and with what.
//! It is paused, never half on, where Test my room hasn't passed.

use serde::Serialize;

use crate::models::SPEAKER;
use crate::personal::Thresholds;
use crate::room::Verdict;
use crate::voiceprint::Voiceprint;

/// Why Only my voice is paused.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Why {
    /// Desk has no voiceprint it can use.
    NoVoiceprint,
    /// This microphone hasn't been tested, or didn't pass.
    NotTested,
}

/// Whether Only my voice applies, as the page shows it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "kebab-case")]
pub enum Status {
    Off,
    On {
        device: String,
    },
    /// `tried` is what Test my room made of this microphone, if it failed.
    Paused {
        device: Option<String>,
        why: Why,
        tried: Option<Box<Verdict>>,
    },
}

/// What listening is made with when it applies.
#[derive(Debug, Clone, PartialEq)]
pub struct Plan {
    pub device: String,
    pub thresholds: Thresholds,
    /// When the room was tested: a new test is a new plan.
    pub made: u64,
}

impl Plan {
    /// What tells one plan from another, for an engine to be replaced when
    /// it changes.
    pub fn key(&self) -> String {
        format!("{}|{}", self.device, self.made)
    }
}

/// What the switch, the voiceprint and the microphone in use come to.
pub fn decide(
    wanted: bool,
    device: Option<&str>,
    print: Option<&Voiceprint>,
) -> (Status, Option<Plan>) {
    if !wanted {
        return (Status::Off, None);
    }
    let paused = |why, tried| {
        (
            Status::Paused {
                device: device.map(str::to_string),
                why,
                tried,
            },
            None,
        )
    };
    let Some(print) = print.filter(|p| p.model == SPEAKER.id) else {
        return paused(Why::NoVoiceprint, None);
    };
    let Some((device, room)) = device.and_then(|d| Some((d, print.calibration(d)?))) else {
        let tried = device
            .and_then(|d| print.rooms.iter().find(|r| r.device == d))
            .map(|r| Box::new(r.verdict.clone()));
        return paused(Why::NotTested, tried);
    };
    (
        Status::On {
            device: device.to_string(),
        },
        Some(Plan {
            device: device.to_string(),
            thresholds: room.thresholds,
            made: room.made,
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::room::Counted;
    use crate::trials::Rate;
    use crate::voiceprint::{Calibration, Embedding, Enrolled, Step};

    fn print(passed: bool) -> Voiceprint {
        let centroid = Embedding::new(vec![1.0, 0.0]).unwrap();
        let counted = Counted::from(Rate::of(0, 100));
        Voiceprint {
            version: 1,
            model: SPEAKER.id.into(),
            made: 1,
            enrolled: vec![Enrolled {
                step: Step::QuietClose,
                device: None,
                seconds: 10.0,
                embeddings: vec![centroid.clone()],
                centroid: centroid.clone(),
            }],
            rooms: vec![Calibration {
                device: "USB".into(),
                made: 9,
                centroid,
                thresholds: Thresholds::MEASURED,
                verdict: Verdict {
                    passed,
                    missed: counted,
                    accepted: counted,
                    missed_short: counted,
                    accepted_short: counted,
                    room_voices: 0,
                    reference_voices: 0,
                    overlap: None,
                    room_level: None,
                    speech_above_room: None,
                    lost: None,
                    wrong: None,
                },
            }],
        }
    }

    #[test]
    fn it_applies_only_on_a_microphone_that_passed() {
        let (status, plan) = decide(true, Some("USB"), Some(&print(true)));
        assert_eq!(
            status,
            Status::On {
                device: "USB".into()
            }
        );
        assert_eq!(plan.unwrap().key(), "USB|9");
        for (device, p) in [
            (Some("Built-in"), print(true)),
            (Some("USB"), print(false)),
            (None, print(true)),
        ] {
            let (status, plan) = decide(true, device, Some(&p));
            assert_eq!(
                status,
                Status::Paused {
                    device: device.map(str::to_string),
                    why: Why::NotTested,
                    tried: (device == Some("USB")).then(|| Box::new(p.rooms[0].verdict.clone())),
                }
            );
            assert!(plan.is_none(), "paused listens as it used to");
        }
    }

    #[test]
    fn without_a_usable_voiceprint_it_is_paused_and_when_not_wanted_off() {
        let (status, _) = decide(true, Some("USB"), None);
        assert_eq!(
            status,
            Status::Paused {
                device: Some("USB".into()),
                why: Why::NoVoiceprint,
                tried: None,
            }
        );
        let mut other = print(true);
        other.model = "another".into();
        assert!(matches!(
            decide(true, Some("USB"), Some(&other)).0,
            Status::Paused {
                why: Why::NoVoiceprint,
                ..
            }
        ));
        assert_eq!(
            decide(false, Some("USB"), Some(&print(true))),
            (Status::Off, None)
        );
    }
}
