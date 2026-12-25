use std::fmt::{Display, Formatter};

use eyre::Result;
use serde::Deserialize;

/// Sound from the microphone.
#[derive(Debug, Clone, PartialEq)]
pub struct Piece {
    /// When its first sample was heard, in seconds since the Unix epoch.
    pub at: f64,
    pub rate: u32,
    pub samples: Vec<f32>,
}

impl Piece {
    pub fn seconds(&self) -> f64 {
        self.samples.len() as f64 / f64::from(self.rate.max(1))
    }

    /// Nothing at all, which no real microphone hears.
    pub(crate) fn is_empty(&self) -> bool {
        self.samples.iter().all(|s| *s == 0.0)
    }
}

pub type Hears = Box<dyn Fn(Piece) + Send + Sync>;
pub type Tells = Box<dyn Fn(Event) + Send + Sync>;
/// Told once speech has been played, or that it never began to be.
pub type Played = Box<dyn FnOnce(bool) + Send>;

/// What the trial needs of the phone.
pub trait Phone: Send + Sync {
    /// Its system, the app's version, and the time there.
    fn about(&self) -> Result<String>;
    fn condition(&self) -> Result<Condition>;
    /// Asks the person for the microphone if need be, then starts it and the
    /// speaker, which go on until `close`.
    fn open(&self, hears: Hears, tells: Tells) -> Result<()>;
    fn play(&self, samples: &[f32], rate: u32, played: Played);
    fn close(&self);
}

/// How hot iOS says the phone is.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Heat {
    #[default]
    Nominal,
    Fair,
    Serious,
    Critical,
}

impl Display for Heat {
    fn fmt(&self, f: &mut Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Heat::Nominal => "nominal",
            Heat::Fair => "fair",
            Heat::Serious => "serious",
            Heat::Critical => "critical",
        })
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Condition {
    /// The app's memory as iOS counts it against its limit, in bytes, now and
    /// at its most since the app opened.
    pub memory: u64,
    pub most_memory: u64,
    /// How long the app's threads have worked in all, in milliseconds.
    pub cpu_millis: u64,
    pub heat: Heat,
    pub low_power: bool,
    /// Another app is playing.
    pub other_sound: bool,
    pub locked: bool,
    pub in_front: bool,
    /// How full the battery is, in percent, if the phone says.
    pub battery: Option<u8>,
    pub charging: bool,
    /// What is fetched now comes over mobile data, or another phone's.
    pub mobile_data: bool,
}

impl Condition {
    pub(crate) fn battery(&self) -> String {
        let charging = if self.charging { ", charging" } else { "" };
        match self.battery {
            Some(percent) => format!("Battery: {percent}%{charging}"),
            None => format!("Battery: not known{charging}"),
        }
    }

    /// What is going on around the test.
    pub(crate) fn around(&self) -> String {
        let either = |yes, one: &'static str, other| if yes { one } else { other };
        format!(
            "{}, {}, {}",
            either(self.locked, "locked", "unlocked"),
            either(self.in_front, "Desk in front", "Desk behind"),
            either(
                self.other_sound,
                "another app is playing",
                "nothing else is playing"
            )
        )
    }
}

impl Display for Condition {
    fn fmt(&self, f: &mut Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "memory {} MB, heat {}, low power mode {}",
            megabytes(self.memory),
            self.heat,
            if self.low_power { "on" } else { "off" }
        )
    }
}

pub(crate) fn megabytes(bytes: u64) -> u64 {
    (bytes + 500_000) / 1_000_000
}

/// What happened to the phone's sound, or to the phone.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Event {
    Interrupted,
    InterruptionOver {
        may_resume: bool,
    },
    Route {
        why: String,
        route: String,
    },
    Started {
        why: String,
        route: String,
        cancels_echo: bool,
    },
    Failed {
        what: String,
        why: String,
    },
    Heat {
        now: Heat,
    },
    Phone {
        now: String,
    },
}

impl Display for Event {
    fn fmt(&self, f: &mut Formatter<'_>) -> std::fmt::Result {
        match self {
            Event::Interrupted => f.write_str("interrupted by a call or another app"),
            Event::InterruptionOver { may_resume: true } => {
                f.write_str("interruption over, may go on")
            }
            Event::InterruptionOver { may_resume: false } => {
                f.write_str("interruption over, iOS doesn't say to go on")
            }
            Event::Route { why, route } => write!(f, "route changed ({why}): {route}"),
            Event::Started {
                why,
                route,
                cancels_echo,
            } => write!(
                f,
                "sound started {why}: {route}, echo cancelling {}",
                if *cancels_echo { "on" } else { "off" }
            ),
            Event::Failed { what, why } => write!(f, "FAILED {what}: {why}"),
            Event::Heat { now } => write!(f, "heat is now {now}"),
            Event::Phone { now } => write!(f, "phone {now}"),
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A phone with nothing in it: `Condition` is all it gives.
    pub struct Bare(pub Option<Condition>);

    impl Phone for Bare {
        fn about(&self) -> Result<String> {
            Ok("iOS 1".into())
        }

        fn condition(&self) -> Result<Condition> {
            self.0.ok_or_else(|| eyre::eyre!("no phone"))
        }

        fn open(&self, _: Hears, _: Tells) -> Result<()> {
            Err(eyre::eyre!("no phone"))
        }

        fn play(&self, _: &[f32], _: u32, played: Played) {
            played(false);
        }

        fn close(&self) {}
    }

    #[test]
    fn the_battery_is_told_when_the_phone_says_how_full_it_is() {
        let on = |battery, charging| {
            Condition {
                battery,
                charging,
                ..Condition::default()
            }
            .battery()
        };
        assert_eq!(on(Some(81), true), "Battery: 81%, charging");
        assert_eq!(on(None, false), "Battery: not known");
        let said: Condition = serde_json::from_str(
            r#"{"memory":1,"mostMemory":2,"cpuMillis":3,"heat":"fair","lowPower":false,"otherSound":true,
                "locked":true,"inFront":false,"charging":false,"mobileData":true}"#,
        )
        .unwrap();
        assert_eq!((said.battery, said.mobile_data), (None, true));
        assert_eq!(said.cpu_millis, 3);
        assert_eq!(said.around(), "locked, Desk behind, another app is playing");
    }

    const SOUND: &str = include_str!("../../sound/ios/Sources/Sound.swift");
    const PLUGIN: &str = include_str!("../../sound/ios/Sources/SoundPlugin.swift");

    #[test]
    fn an_event_reads_as_the_phone_says_it() {
        let started: Event = serde_json::from_str(
            r#"{"kind":"started","why":"at first","route":"in MicrophoneBuiltIn, out Speaker","cancelsEcho":true}"#,
        )
        .unwrap();
        assert_eq!(
            started.to_string(),
            "sound started at first: in MicrophoneBuiltIn, out Speaker, echo cancelling on"
        );
        let heat: Event = serde_json::from_str(r#"{"kind":"heat","now":"serious"}"#).unwrap();
        assert_eq!(heat, Event::Heat { now: Heat::Serious });
        assert!(Heat::Critical > Heat::Fair);
    }

    #[test]
    fn every_kind_the_phone_says_is_known() {
        let kinds: Vec<&str> = SOUND
            .split("\"kind\": \"")
            .skip(1)
            .filter_map(|rest| rest.split('"').next())
            .collect();
        assert!(!kinds.is_empty());
        for kind in kinds {
            assert!(
                [
                    "interrupted",
                    "interruptionOver",
                    "route",
                    "started",
                    "failed",
                    "heat",
                    "phone"
                ]
                .contains(&kind),
                "{kind}"
            );
        }
    }

    /// Asking for a headset's microphone puts a car or a headset in phone-call
    /// mode, which ruins its music.
    #[test]
    fn a_headsets_own_microphone_is_never_asked_for() {
        assert!(SOUND.contains(".allowBluetoothA2DP"));
        assert!(SOUND.contains(".mixWithOthers"));
        for source in [SOUND, PLUGIN] {
            assert!(!source.contains("allowBluetoothHFP"));
            assert!(!source.contains(".allowBluetooth,"));
            assert!(!source.contains(".allowBluetooth]"));
            assert!(!source.contains("voiceChat"));
        }
    }
}
