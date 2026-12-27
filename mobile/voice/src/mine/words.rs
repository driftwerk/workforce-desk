//! What the person is told of teaching Desk their voice and testing it.

use desk_mobile_sound::{State, Why};
use desk_voice::room::Unmeasured;
use desk_voice::voiceprint::Refusal;

/// What is stopped fails with: the page shows nothing for it.
pub const CANCELLED: &str = "cancelled";
/// What it may not hear fails with: the page has the words, and the way to the
/// settings.
pub const NOT_ALLOWED: &str = "notAllowed";
pub const TAKEN: &str = "Something else took the microphone. Record it again.";
pub const ANOTHER_WAY: &str =
    "The phone’s sound changed while it recorded. Leave it as it is, and record it again.";
pub const ANOTHER_SETUP: &str = "This is another setup than what was recorded so far, so the test begins again. Start with the quiet part.";
pub const NO_MODES: &str = "Your iPhone has Voice Isolation only for its own microphone and speaker. Disconnect what else you hear Desk by, then try again.";
pub const BUSY: &str = "Desk is still busy with what was recorded last. Try again in a moment.";
pub const LOCKED: &str = "Unlock the phone, then try again.";
pub const NO_VOICE: &str = "Teach Desk your voice first.";
pub const NOT_ALL_READ: &str = "Read every passage first.";
pub const NOT_ALL_HEARD: &str = "Record each part first, those with music too.";
pub const CHANGED: &str = "Your voice was taught anew since. Test this setup again.";

pub fn not_heard(state: State) -> &'static str {
    match state {
        State::Paused {
            why: Why::NotAllowed,
            ..
        } => NOT_ALLOWED,
        State::Paused {
            why: Why::MicrophoneSilent | Why::MicrophoneDead,
            ..
        } => "The microphone gave no sound. Record it again.",
        State::Paused {
            why: Why::NoRoute | Why::NotStarting,
            ..
        } => "The microphone couldn’t be turned on. Record it again.",
        _ => TAKEN,
    }
}

pub fn refused(why: Refusal) -> String {
    match why {
        Refusal::Silent => "Desk heard no speech. Read the passage again.".into(),
        Refusal::Distorted => {
            "That was loud enough to distort. Hold the phone further away and read it again.".into()
        }
        Refusal::BelowTheRoom => {
            "Your voice was hardly louder than the room. Hold the phone closer and read it again."
                .into()
        }
        Refusal::TooLittleSpeech { .. }
        | Refusal::AnotherVoice
        | Refusal::SameMicrophone
        | Refusal::DeskSpoke => why.message(),
    }
}

pub fn unmeasured(why: Unmeasured) -> &'static str {
    match why {
        Unmeasured::NothingHeard | Unmeasured::NotRead => {
            "Desk heard no speech in what you read. Record another round."
        }
        Unmeasured::NoVoiceprint => NO_VOICE,
    }
}
