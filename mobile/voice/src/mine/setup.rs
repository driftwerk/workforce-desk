use desk_mobile_sound::{Mode, Route};
use serde::{Deserialize, Serialize};

/// Where the phone is as it hears by its own microphone, as the person says.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Spot {
    #[default]
    Hand,
    Table,
    Car,
}

/// Where the phone is and what its sound goes by, as a voice sounds another way
/// in each.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Setup {
    /// None where a headset's or a car's own microphone hears.
    pub spot: Option<Spot>,
    pub route: Route,
    /// What iOS makes of the sound before Desk hears it.
    pub mode: Mode,
}

impl Setup {
    pub fn of(spot: Spot, route: Route, mode: Mode) -> Self {
        let has_its_own = matches!(route, Route::Wired | Route::HandsFree | Route::Car);
        Self {
            spot: (!has_its_own).then_some(spot),
            route,
            mode,
        }
    }

    /// What it is called where a microphone's name is kept.
    pub fn key(self) -> String {
        serde_json::to_string(&self).unwrap_or_default()
    }

    pub fn read(key: &str) -> Option<Self> {
        serde_json::from_str(key).ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_setup_is_where_the_phone_is_unless_something_else_hears() {
        let setups = [
            Setup::of(Spot::Table, Route::Phone, Mode::Standard),
            Setup::of(Spot::Hand, Route::Phone, Mode::Standard),
            Setup::of(Spot::Hand, Route::Phone, Mode::VoiceIsolation),
            Setup::of(Spot::Car, Route::Bluetooth, Mode::Without),
            Setup::of(Spot::Car, Route::Car, Mode::Without),
        ];
        for (at, setup) in setups.iter().enumerate() {
            assert_eq!(Setup::read(&setup.key()), Some(*setup));
            assert!(setups[..at].iter().all(|other| other.key() != setup.key()));
        }
        assert_eq!(
            Setup::of(Spot::Hand, Route::Wired, Mode::Without),
            Setup::of(Spot::Table, Route::Wired, Mode::Without)
        );
    }
}
