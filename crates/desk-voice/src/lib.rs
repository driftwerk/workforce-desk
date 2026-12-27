//! Desk's voice: hear an agent's name (or a held hotkey), then either
//! transcribe and answer on-device (the cascade) or open a cloud realtime
//! session that hands requests to the named agent. Audio only: routing what
//! was said to an agent is the app's job.

pub mod address;
#[cfg(not(target_os = "ios"))]
pub mod audio;
/// On an iPhone the app opens the microphone and the speaker itself.
#[cfg(target_os = "ios")]
pub mod audio {
    pub mod prefs;
}
pub mod barge;
pub mod cascade;
pub mod conversation;
pub mod decode;
pub mod directions;
pub mod extract;
pub mod face;
pub mod gate;
pub mod hub;
pub mod keywords;
pub mod learner;
pub mod lookup;
pub mod mix;
pub mod models;
pub mod only;
pub mod pace;
pub mod personal;
pub mod reading;
pub mod realtime;
pub mod resample;
pub mod room;
pub mod speech;
pub mod tones;
pub mod trials;
pub mod voiceprint;
pub mod voices;

use std::sync::Arc;

use serde::{Deserialize, Serialize};

pub use cascade::Cascade;
pub use conversation::ListenMode;
pub use decode::Audio;
pub use models::Models;
pub use pace::{Pace, TurnTimes};
pub use realtime::Realtime;
pub use voices::{Hearing, Language, Member, VoiceSpec};

/// The ways of listening and speaking Desk can run. Settings name them as
/// strings, so an engine a later Desk adds reads here as the default.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum EngineKind {
    /// OpenAI GPT-Live, through the hub's relay.
    GptLive,
    /// Gemini Live, with an ephemeral token from the hub.
    GeminiLive,
    /// On-device: wake word, Parakeet, Kokoro.
    #[default]
    #[serde(other)]
    Cascade,
}

impl EngineKind {
    pub fn parse(name: &str) -> Self {
        serde_json::from_value(serde_json::Value::String(name.to_string())).unwrap_or_default()
    }

    /// The models it runs on this computer.
    pub fn models(self) -> &'static [&'static models::Model] {
        match self {
            EngineKind::Cascade => &models::CASCADE,
            EngineKind::GptLive | EngineKind::GeminiLive => &[&models::VAD, &models::KWS],
        }
    }
}

/// What the voice pill shows.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "kebab-case")]
pub enum VoiceState {
    Off,
    Downloading {
        model: String,
        progress: f32,
    },
    Listening {
        conversation: Option<String>,
    },
    HeardName {
        agent: String,
    },
    Transcribing,
    Speaking,
    /// A cloud session is open; `agent` is the name that opened it.
    Live {
        agent: Option<String>,
    },
}

/// Something said to an agent. `agent` is the roster name it was addressed
/// to, exactly as given to `set_names`; `None` continues the conversation
/// (or, for push-to-talk, leaves the choice to the app).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Utterance {
    pub agent: Option<String>,
    pub text: String,
    /// Set when a realtime model asked for this: the answer goes back with
    /// `tool_result` under this id rather than being spoken.
    #[serde(rename = "callId", skip_serializing_if = "Option::is_none")]
    pub call_id: Option<String>,
}

impl Utterance {
    pub fn new(agent: Option<String>, text: &str) -> Self {
        Self {
            agent,
            text: text.to_string(),
            call_id: None,
        }
    }
}

/// Who made a sentence, and how long that took.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Made {
    pub by: voices::Provider,
    pub took: std::time::Duration,
    /// Who was asked first and couldn't, and how long that took on top.
    pub tried: Option<(voices::Provider, std::time::Duration)>,
}

/// Why speech stopped before its end.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum StopReason {
    /// Someone talked over it.
    BargeIn,
    /// Push-to-talk was pressed.
    PushToTalk,
    /// The app asked: Stop, or End.
    Asked,
}

impl StopReason {
    pub fn name(self) -> &'static str {
        match self {
            StopReason::BargeIn => "barge-in",
            StopReason::PushToTalk => "push-to-talk",
            StopReason::Asked => "asked",
        }
    }
}

/// Where an engine reports what it hears and does.
/// Who a stretch of speech was, when Only my voice judges it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Who {
    You,
    Someone,
}

pub trait VoiceEvents: Send + Sync + 'static {
    fn state(&self, state: &VoiceState);
    fn utterance(&self, utterance: &Utterance);
    /// Push-to-talk was let go and nothing was said: no utterance is coming.
    fn unheard(&self);
    /// Something went wrong that the person should hear about.
    fn error(&self, message: &str);
    /// Something the person should know that isn't anything going wrong.
    fn notice(&self, _message: &str) {}
    /// What was being said was stopped: nothing more of that reply is wanted.
    fn stopped(&self, _reason: StopReason) {}
    /// Only my voice judged a stretch of speech to be the person's, or
    /// someone else's.
    fn heard(&self, _who: Who) {}
    /// Only my voice can't tell the person's voice from others' any more, as
    /// that has fallen behind: what they said went unheard.
    fn lost(&self) {}
    /// The person started (`true`) or stopped speaking.
    fn hearing(&self, _speaking: bool) {}
    /// What was heard so far of what the person is saying, before whose voice
    /// it is is known. They may go on. Told, as are `unclear` and `turn`,
    /// where turns end at a [`Pace`].
    fn early(&self, _text: &str) {}
    /// What was said came to nothing: it had no words, or was Desk's own.
    fn unclear(&self) {}
    /// How long the turn sent next took to be known.
    fn turn(&self, _times: &TurnTimes) {}
    /// One thing given to be said has begun to play, and how the first of it
    /// was made; none for sound that was there already.
    fn playing(&self, _made: Option<Made>) {}
    /// One thing given to be said has been, in the order they were given.
    fn said(&self) {}
    /// This many of the things given to be said won't be: the first of those
    /// that weren't told to have been. Told after `stopped`.
    fn dropped(&self, _count: usize) {}
    /// A cloud voice couldn't speak and Kokoro is reading instead. Said
    /// as an error unless the app tells the person better.
    fn cloud_voice_failed(&self, failed: &CloudVoiceFailed) {
        self.error(&failed.detail);
    }
}

/// A cloud voice that couldn't speak a reply: which voice, why in a word the
/// app can say plainly, and the provider's own words.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CloudVoiceFailed {
    pub provider: voices::Provider,
    pub voice: Option<String>,
    pub reason: hub::CloudFailure,
    pub detail: String,
}

impl CloudVoiceFailed {
    pub fn new(voice: &VoiceSpec, error: &hub::SpeechError) -> Self {
        Self {
            provider: voice.provider,
            voice: voice.voice.clone(),
            reason: error.failure(),
            detail: error.to_string(),
        }
    }
}

/// A way of listening and speaking. Dropping it stops it.
pub trait VoiceEngine: Send + Sync {
    /// Who to wake on (the roster names, as plain text) and their voices.
    fn set_roster(&self, roster: Vec<Member>);
    fn push_to_talk(&self, pressed: bool);
    /// Play speech that is already synthesised, as if spoken.
    fn play(&self, audio: Audio);
    fn stop_speaking(&self);
    /// The answer to an utterance that carried a `call_id`.
    fn tool_result(&self, call_id: String, text: String);
    fn state(&self) -> VoiceState;
}

/// Mono samples at a sample rate, from the microphone.
pub type AudioIn = Box<dyn Fn(&[f32], u32) + Send + Sync>;

/// Where speech is played. Playback must go through the same audio unit
/// that captures, so echo cancellation (or, without one, the gate) hears it.
pub trait AudioOut: Send + Sync {
    /// Queue mono `samples` after whatever is already playing; `done` runs
    /// once they have played or playback is stopped.
    fn play(&self, samples: &[f32], rate: u32, done: Box<dyn FnOnce() + Send>);
    /// Stop now, dropping everything queued.
    fn stop(&self);
    /// How long after `done` runs what was played can still be on its way into
    /// the microphone's audio: what lies between the speaker and the samples
    /// [`AudioIn`] is given, and whatever of the output `done` doesn't wait for.
    fn lag(&self) -> std::time::Duration {
        std::time::Duration::ZERO
    }
}

pub type SharedAudioOut = Arc<dyn AudioOut>;
