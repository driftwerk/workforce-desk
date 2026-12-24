//! Only my voice, as the engines are started: whether it applies on the
//! microphone in use, and the [`Personal`] that makes listening hear only
//! the person when it does. Without a calibration of this microphone it is
//! paused, never half on: Desk listens as it used to, and says so.

use std::sync::Mutex;
use std::sync::atomic::AtomicBool;

use desk_voice::audio::{self, prefs};
use desk_voice::extract::Extractor;
use desk_voice::models::{SPEAKER, VOXLOCK};
use desk_voice::personal::{Judge, Personal, Thresholds};
use desk_voice::room::Verdict;
use desk_voice::voiceprint::{Cohort, Voiceprint};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use super::{Enrolling, Events, Voice, downloading};

/// Why Only my voice is paused.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Why {
    /// Desk has no voiceprint it can use.
    NoVoiceprint,
    /// This microphone hasn't been tested, or didn't pass.
    NotTested,
}

/// Whether Only my voice applies, as the page shows it (`voice-only-my-voice`).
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
        tried: Option<Verdict>,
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
            .map(|r| r.verdict.clone());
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

/// The microphone in use now, by name: the one chosen, or the system's.
/// While the system's audio isn't answering, the last one known, so the
/// plan doesn't change under a running engine.
pub fn input_name() -> Option<String> {
    static LAST: Mutex<Option<String>> = Mutex::new(None);
    let mut last = super::lock(&LAST);
    if let Some(devices) = audio::devices::list() {
        *last = devices
            .input(prefs::get().input.as_ref())
            .device()
            .map(|d| d.name.clone());
    }
    last.clone()
}

/// Whether Only my voice applies now, and with what.
pub fn current(enrolling: &Enrolling) -> (Status, Option<Plan>) {
    let wanted = prefs::get().only_my_voice;
    let print = wanted
        .then(|| enrolling.read_print())
        .and_then(|p| p.ok().flatten());
    decide(wanted, input_name().as_deref(), print.as_ref())
}

/// Tells the page whether Only my voice applies, and has the engine listen
/// the way that calls for.
pub fn changed(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let (voice, enrolling) = (app.state::<Voice>(), app.state::<Enrolling>());
        let (status, _) = current(&enrolling);
        let _ = app.emit("voice-only-my-voice", status);
        if let Err(e) = super::reconcile(app.clone(), &voice).await {
            tracing::warn!("voice: {e}");
        }
    });
}

/// The person's listener for `plan`: verification on the raw microphone,
/// and extraction when its models and the voice sample are there.
pub(super) fn judge(
    app: &AppHandle,
    models: &desk_voice::Models,
    events: &Events,
    plan: &Plan,
    off: &AtomicBool,
) -> eyre::Result<Box<dyn Judge>> {
    let voice = app.state::<Voice>();
    let enrolling = app.state::<Enrolling>();
    let embedder = enrolling.embedder(&voice, events, off)?;
    let print = enrolling
        .read_print()?
        .ok_or_else(|| eyre::eyre!("there is no voiceprint to listen for"))?;
    let personal = Personal::new(
        Box::new(embedder),
        print.centroid(),
        Cohort::pinned().norm,
        plan.thresholds,
    );
    let extractor = models
        .ensure(&[&VOXLOCK], off, &mut downloading(events))
        .and_then(|()| {
            enrolling
                .sample()?
                .ok_or_else(|| eyre::eyre!("there is no voice sample"))
        })
        .and_then(|sample| Extractor::voxlock(models, &sample, 1));
    Ok(Box::new(match extractor {
        Ok(extractor) => personal.with_extractor(extractor),
        Err(e) => {
            tracing::warn!("voice: Only my voice is listening without separation: {e:#}");
            personal
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use desk_voice::room::{Counted, Verdict};
    use desk_voice::trials::Rate;
    use desk_voice::voiceprint::{Calibration, Embedding, Enrolled, Step};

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
                    tried: (device == Some("USB")).then(|| p.rooms[0].verdict.clone()),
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
