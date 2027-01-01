use desk_mobile_sound::Why;
use desk_mobile_talk::{Asked, OnScreen, Outgoing};
use serde::Serialize;
use uuid::Uuid;

use crate::cloud::{Lacks, OnlyEnglish};
use crate::rules::Listening;

/// A conversation as the page is told of it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub place: Uuid,
    pub agent: String,
    pub phase: Phase,
    pub microphone: Microphone,
    /// Whether the person is listened to all the while, or only as they hold.
    pub listens: Listening,
    /// They hold to talk now.
    pub is_held: bool,
    pub connection: Connection,
    /// The person, or someone, is talking.
    pub hears: bool,
    /// What they said is being made out by OpenAI, which takes a while.
    pub is_heard_there: bool,
    pub interrupts: Interrupts,
    pub heard: Option<Heard>,
    pub saying: Option<String>,
    /// What the agent is doing, or its tool's name.
    pub doing: Option<String>,
    /// What waits for the person, who can't answer it by voice.
    pub asks: Vec<Waits>,
    /// Words to show, of what went wrong or can't be said aloud.
    pub notice: Option<String>,
    /// Why the phone's built-in voice reads, and not the agent's own.
    pub lacks: Option<Lacks>,
    /// Why they are understood only in English, though the agent is to be heard
    /// in more.
    pub only_english: Option<OnlyEnglish>,
    /// Why it is paused, or ended.
    pub why: Option<Reason>,
    /// It goes on only once the person taps.
    pub needs_tap: bool,
    /// What was sent and is to be, as the page's outbox has it, but for all
    /// but the last that were kept.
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Connection {
    There,
    Lost,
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
    /// Something went wrong in the app itself.
    Failed,
}

impl View {
    /// It, once something went wrong in the app that ended it.
    pub fn broken_off(self, messages: Vec<Outgoing>) -> Self {
        Self {
            phase: Phase::Ended,
            microphone: Microphone::Off,
            is_held: false,
            hears: false,
            is_heard_there: false,
            saying: None,
            doing: None,
            asks: Vec::new(),
            why: Some(Reason::Ended(End::Failed)),
            needs_tap: false,
            messages,
            ..self
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;
    use crate::cloud::Why as Lack;

    fn named(all: &[impl Serialize]) -> Value {
        serde_json::to_value(all).unwrap()
    }

    #[test]
    fn the_page_is_told_by_the_names_it_knows() {
        let message = Outgoing::said(Uuid::nil(), "scout", "Hi");
        let view = View {
            place: Uuid::nil(),
            agent: "scout".into(),
            phase: Phase::Paused,
            microphone: Microphone::Off,
            listens: Listening::Held,
            is_held: true,
            connection: Connection::Lost,
            hears: false,
            is_heard_there: true,
            interrupts: Interrupts::ByVoice,
            heard: Some(Heard {
                text: "And".into(),
                is_final: false,
            }),
            saying: None,
            doing: None,
            asks: vec![Waits {
                what: Asked::SignIn,
                words: OnScreen::new("Sign in"),
            }],
            notice: None,
            lacks: Some(Lacks {
                why: Lack::NoCredit,
                provider: Some("Fish Audio"),
            }),
            only_english: Some(OnlyEnglish::NotFetched),
            why: Some(Reason::Paused(Why::PhoneCall)),
            needs_tap: true,
            messages: vec![message.clone()],
        };
        assert_eq!(
            serde_json::to_value(view).unwrap(),
            json!({
                "place": Uuid::nil(), "agent": "scout", "phase": "paused", "microphone": "off",
                "listens": "held", "isHeld": true, "connection": "lost",
                "hears": false, "isHeardThere": true, "interrupts": "byVoice", "heard": { "text": "And", "isFinal": false },
                "saying": null, "doing": null, "asks": [{ "what": "signIn", "words": "Sign in" }],
                "notice": null, "lacks": { "why": "noCredit", "provider": "Fish Audio" },
                "onlyEnglish": "notFetched",
                "why": "phoneCall", "needsTap": true, "messages": [message],
            })
        );
    }

    #[test]
    fn each_value_has_the_name_the_page_knows() {
        use Phase::*;
        assert_eq!(
            named(&[Starting, Listening, Thinking, Speaking, Paused, Ended]),
            json!([
                "starting",
                "listening",
                "thinking",
                "speaking",
                "paused",
                "ended"
            ])
        );
        assert_eq!(
            named(&[Microphone::On, Microphone::Muted, Microphone::Off]),
            json!(["on", "muted", "off"])
        );
        assert_eq!(
            named(&[Interrupts::ByVoice, Interrupts::ByTap]),
            json!(["byVoice", "byTap"])
        );
        assert_eq!(
            named(&[Connection::There, Connection::Lost]),
            json!(["there", "lost"])
        );
        assert_eq!(
            named(&[super::Listening::Open, super::Listening::Held]),
            json!(["open", "held"])
        );
        let ends = [
            End::Asked,
            End::Idle,
            End::TooHot,
            End::Lost,
            End::RefusesPhone,
            End::MayNotHear,
            End::UpdateDesk,
            End::TooOld,
            End::Removed,
            End::NoVoice,
            End::Failed,
        ];
        assert_eq!(
            named(&ends.map(Reason::Ended)),
            json!([
                "asked",
                "idle",
                "tooHot",
                "lost",
                "refusesPhone",
                "mayNotHear",
                "updateDesk",
                "tooOld",
                "removed",
                "noVoice",
                "failed",
            ])
        );
        let lacks = [
            Lack::NotConnected,
            Lack::ComputerSilent,
            Lack::PhoneUnchecked,
            Lack::Slow,
            Lack::Unavailable,
            Lack::Busy,
            Lack::NoKey,
            Lack::VoiceGone,
            Lack::NoAccess,
            Lack::NoCredit,
            Lack::DailyLimit,
            Lack::NotMoved,
        ];
        assert_eq!(
            named(&lacks),
            json!([
                "notConnected",
                "computerSilent",
                "computerSilent",
                "slow",
                "unavailable",
                "busy",
                "noKey",
                "voiceGone",
                "noAccess",
                "noCredit",
                "dailyLimit",
                "notMoved",
            ])
        );
        assert_eq!(
            named(&[
                OnlyEnglish::NotFetched,
                OnlyEnglish::CantLoad,
                OnlyEnglish::Next
            ]),
            json!(["notFetched", "cantLoad", "next"])
        );
        let pauses = [
            Why::PhoneCall,
            Why::Unplugged,
            Why::Interrupted,
            Why::NoRoute,
            Why::SoundReset,
            Why::NotAllowed,
            Why::MicrophoneSilent,
            Why::MicrophoneDead,
            Why::NotStarting,
        ];
        assert_eq!(
            named(&pauses.map(Reason::Paused)),
            json!([
                "phoneCall",
                "unplugged",
                "interrupted",
                "noRoute",
                "soundReset",
                "notAllowed",
                "microphoneSilent",
                "microphoneDead",
                "notStarting",
            ])
        );
    }
}
