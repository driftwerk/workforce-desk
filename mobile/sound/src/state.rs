use serde::Serialize;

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
        /// iOS keeps other apps' music low, whether Desk speaks or not.
        music_stays_low: bool,
    },
    Paused {
        why: Why,
        /// It goes on only once the person asks for it.
        needs_tap: bool,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Why {
    PhoneCall,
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

/// What the sound goes out by.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Route {
    #[default]
    Nowhere,
    /// The phone's own speaker.
    Phone,
    /// Headphones or a headset on a wire.
    Wired,
    Bluetooth,
    Car,
    Other,
}

impl Route {
    /// In the order the phone numbers them.
    const ALL: [Self; 6] = [
        Self::Nowhere,
        Self::Phone,
        Self::Wired,
        Self::Bluetooth,
        Self::Car,
        Self::Other,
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
}
