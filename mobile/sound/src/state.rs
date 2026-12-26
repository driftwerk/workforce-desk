use serde::{Deserialize, Serialize};

/// What the phone's sound is doing, for whoever holds the conversation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum State {
    Off,
    /// The person may be being asked for the microphone.
    Starting,
    Running {
        route: Route,
        /// Whether the microphone can hear Desk speak: whoever holds the
        /// conversation then mustn't listen while it does, nor for
        /// [`crate::Conversation::lag`] after. It is so if it isn't known.
        hears_desk: bool,
        /// Nobody is given anything the microphone hears, at the person's
        /// wish, which outlasts any pause.
        muted: bool,
        /// iOS keeps other apps' music low, whether Desk speaks or not.
        music_stays_low: bool,
        mode: Mode,
    },
    Paused {
        why: Why,
        /// It goes on only once the person asks for it.
        needs_tap: bool,
        /// It is still to be muted once it goes on.
        muted: bool,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Why {
    PhoneCall,
    /// The headphones, headset or car it was heard by went away, and would
    /// have left Desk speaking aloud.
    Unplugged,
    /// Another app, or iOS itself, took the sound.
    Interrupted,
    /// There is no microphone or no speaker to use.
    NoRoute,
    /// iOS's own sound service stopped.
    SoundReset,
    NotAllowed,
    /// The microphone gives sound with nothing in it.
    MicrophoneSilent,
    /// The microphone gives nothing.
    MicrophoneDead,
    NotStarting,
}

/// What the sound goes out by. Whether the microphone hears it is
/// [`State::Running`]'s `hears_desk`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Route {
    #[default]
    Nowhere,
    /// The phone's own speaker.
    Phone,
    /// Headphones or a headset on a wire. A cable to a speaker, by an adapter
    /// for headphones, looks the same to iOS.
    Wired,
    Bluetooth,
    Car,
    Other,
    /// A headset or car in phone-call mode, which Desk doesn't ask for but
    /// iOS may choose. It ruins what is played, so it is only kept if iOS
    /// won't leave it.
    HandsFree,
    /// Something by USB or on a line: headphones, a car or a room's speaker,
    /// which iOS doesn't tell apart.
    Plugged,
}

impl Route {
    /// In the order the phone numbers them.
    const ALL: [Self; 8] = [
        Self::Nowhere,
        Self::Phone,
        Self::Wired,
        Self::Bluetooth,
        Self::Car,
        Self::Other,
        Self::HandsFree,
        Self::Plugged,
    ];

    pub fn read(code: u32) -> Self {
        let known = Self::ALL.get(code as usize);
        known.copied().unwrap_or(Self::Other)
    }

    /// Only the phone's own speaker is so near its microphone, and so prompt,
    /// that iOS can take what it plays out of what is heard.
    pub fn cancels_echo(self) -> bool {
        self == Self::Phone
    }

    /// Whether what is said may be for the person's ears alone.
    pub fn is_private(self) -> bool {
        matches!(
            self,
            Self::Wired | Self::Bluetooth | Self::Car | Self::HandsFree | Self::Plugged
        )
    }

    /// Whether the microphone can hear what goes out by it, given whether echo
    /// is being cancelled. By Bluetooth, headphones can't be told from a
    /// room's speaker, so they count as one; by [`Route::Wired`] a speaker is
    /// rare, and counts as headphones.
    pub fn is_heard(self, cancels_echo: bool) -> bool {
        match self {
            Self::Phone => !cancels_echo,
            Self::Wired => false,
            _ => true,
        }
    }
}

/// The microphone mode the person chose for Desk in the Control Center, as far
/// as it applies: iOS has them only where it cancels echo. No app can choose
/// it for them.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    /// There are none here.
    #[default]
    Without,
    Standard,
    /// All that goes on around is kept.
    WideSpectrum,
    /// iOS takes out what isn't a voice.
    VoiceIsolation,
}

impl Mode {
    /// In the order the phone numbers them.
    const ALL: [Self; 4] = [
        Self::Without,
        Self::Standard,
        Self::WideSpectrum,
        Self::VoiceIsolation,
    ];

    pub fn read(code: u32) -> Self {
        Self::ALL.get(code as usize).copied().unwrap_or_default()
    }

    /// Whether the person could have iOS take out more.
    pub fn may_isolate(self) -> bool {
        matches!(self, Self::Standard | Self::WideSpectrum)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn echo_is_cancelled_on_the_phones_own_speaker_alone() {
        let cancels = Route::ALL.into_iter().filter(|r| r.cancels_echo());
        assert_eq!(cancels.collect::<Vec<_>>(), [Route::Phone]);
        assert_eq!(Route::read(3), Route::Bluetooth);
        assert_eq!(Route::read(99), Route::Other);
    }

    #[test]
    fn the_microphone_hears_all_but_headphones_and_what_is_cancelled() {
        let unheard = |cancels| {
            let unheard = Route::ALL.into_iter().filter(move |r| !r.is_heard(cancels));
            unheard.collect::<Vec<_>>()
        };
        assert_eq!(unheard(true), [Route::Phone, Route::Wired]);
        assert_eq!(unheard(false), [Route::Wired]);
    }
}
