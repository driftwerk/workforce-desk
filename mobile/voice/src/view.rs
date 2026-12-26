use desk_mobile_sound::Why;
use desk_mobile_talk::{Asked, OnScreen, Outgoing};
use serde::Serialize;
use uuid::Uuid;

/// A conversation as the page is told of it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub place: Uuid,
    pub agent: String,
    pub phase: Phase,
    pub microphone: Microphone,
    /// The person, or someone, is talking.
    pub hears: bool,
    pub interrupts: Interrupts,
    pub heard: Option<Heard>,
    pub saying: Option<String>,
    /// What the agent is doing, or its tool's name.
    pub doing: Option<String>,
    /// What waits for the person, who can't answer it by voice.
    pub asks: Vec<Waits>,
    /// Words to show, of what went wrong or can't be said aloud.
    pub notice: Option<String>,
    /// Why it is paused, or ended.
    pub why: Option<Reason>,
    /// It goes on only once the person taps.
    pub needs_tap: bool,
    /// What was sent and is to be, as the page's outbox has it.
    pub messages: Vec<Outgoing>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    Starting,
    Listening,
    Thinking,
    Speaking,
    Paused,
    Ended,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Microphone {
    On,
    /// Nobody is given what it hears, though iOS shows it as on.
    Muted,
    Off,
}

/// How the person cuts Desk short.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Interrupts {
    ByVoice,
    ByTap,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Heard {
    pub text: String,
    pub is_final: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Waits {
    #[serde(serialize_with = "asked")]
    pub what: Asked,
    pub words: OnScreen,
}

fn asked<S: serde::Serializer>(what: &Asked, s: S) -> Result<S::Ok, S::Error> {
    s.serialize_str(match what {
        Asked::Approval => "approval",
        Asked::SignIn => "signIn",
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(untagged)]
pub enum Reason {
    Paused(Why),
    Ended(End),
}

/// Why a conversation is over.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum End {
    /// The person ended it.
    Asked,
    /// Neither the person nor Desk said anything for long.
    Idle,
    TooHot,
    /// The place couldn't be reached for long.
    Lost,
    RefusesPhone,
    MayNotHear,
    UpdateDesk,
    TooOld,
    /// The person let the place go.
    Removed,
    /// The voice couldn't be started.
    NoVoice,
}
