//! The turns a workspace tells of over a conversation's own connection: the
//! same rules as the page's `line.ts`. Both are held to `line.cases.json`.

use std::collections::{BTreeMap, BTreeSet};

use serde::Deserialize;
use serde_json::{Value, json};
use url::form_urlencoded;
use uuid::Uuid;

use crate::event::Asked;
use crate::messages::Carried;

const DM: &str = "desk";
/// What a turn that names none goes by: one the agent began by itself.
const OWN: &str = "";
const RICH: &str = "tables,charts,forms,maps,diagrams,images,learning";
const BUSY: &str = "busy";
const NOT_TAKEN: &str = "It couldn’t be taken.";
const NEEDED: [&str; 4] = ["desk.place", "desk.stream", "desk.queue", "desk.client_ids"];

/// What a workspace says, as far as it matters here.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Frame {
    #[serde(rename = "type")]
    pub kind: String,
    pub content: Option<String>,
    pub error: Option<String>,
    pub text: Option<String>,
    pub id: Option<String>,
    pub session_id: Option<String>,
    pub turn_ref: Option<String>,
    pub request_id: Option<String>,
    pub command: Option<bool>,
    pub features: Option<BTreeSet<String>>,
}

impl Frame {
    fn turn(&self) -> &str {
        self.turn_ref.as_deref().unwrap_or(OWN)
    }

    /// What names neither a turn nor a conversation is said to everyone.
    fn is_for_everyone(&self) -> bool {
        is_none_or_empty(&self.session_id) && is_none_or_empty(&self.turn_ref)
    }

    pub fn is_end(&self) -> bool {
        matches!(self.kind.as_str(), "turn_end" | "error")
    }

    /// Whether it ends what an agent said by itself: one that goes on after
    /// begins again.
    fn ends_own(&self) -> bool {
        self.is_end() || matches!(self.kind.as_str(), "stream_end" | "message")
    }

    /// Whether it may come before what was asked is kept.
    fn says_little(&self) -> bool {
        matches!(self.kind.as_str(), "typing" | "turn_alive")
    }

    fn shows_a_turn(&self) -> bool {
        self.says_little()
            || matches!(
                self.kind.as_str(),
                "tool_start"
                    | "tool_end"
                    | "stream_start"
                    | "stream_delta"
                    | "stream_discard"
                    | "stream_end"
                    | "message"
                    | "turn_snapshot"
                    | "compact_start"
                    | "compact_end"
                    | "rate_limited"
                    | "slow_model_failover"
                    | "slow_model_retry"
            )
    }

    fn asks(&self) -> Option<Asked> {
        match self.kind.as_str() {
            "permission_prompt" => Some(Asked::Approval),
            "connect_prompt" => Some(Asked::SignIn),
            _ => None,
        }
    }
}

fn is_none_or_empty(said: &Option<String>) -> bool {
    said.as_deref().is_none_or(str::is_empty)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Live,
    /// Nothing can be heard of it, and it may run still.
    Stalled,
    Ended,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Turn {
    pub state: State,
    /// Whether its agent was at work on it: then what it was asked is kept.
    pub is_begun: bool,
}

/// What a workspace has said of a conversation since it was connected.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Line {
    pub session: Option<String>,
    /// What it offers there; none while it isn't connected.
    pub features: Option<BTreeSet<String>>,
    /// Whether a turn that still ran would have said so by now.
    pub is_settled: bool,
    pub turns: BTreeMap<String, Turn>,
    pub asked: Option<Asked>,
}

impl Line {
    /// Whether the workspace can say of each message whether it has it.
    /// Without that none is sent: it could be lost, or go twice.
    pub fn confirms(&self) -> bool {
        self.features
            .as_ref()
            .is_some_and(|has| NEEDED.iter().all(|needed| has.contains(*needed)))
    }

    pub fn live(&self) -> impl Iterator<Item = &str> {
        self.turns
            .iter()
            .filter(|(_, turn)| turn.state == State::Live)
            .map(|(reference, _)| reference.as_str())
    }

    /// Whether it's known that no turn runs.
    pub fn is_idle(&self) -> bool {
        self.confirms() && self.is_settled && self.turns.is_empty()
    }

    /// Whether a turn that names itself runs, or may.
    pub fn is_taken(&self) -> bool {
        self.turns.iter().any(|(reference, turn)| {
            reference != OWN && matches!(turn.state, State::Live | State::Stalled)
        })
    }

    /// Takes in what the workspace `said`: whether it was of this
    /// conversation.
    pub fn hear(&mut self, said: &Frame) -> bool {
        if said.kind == "connected" {
            self.session = said.session_id.clone();
            self.features = Some(said.features.clone().unwrap_or_default());
            return true;
        }
        if said.is_for_everyone() {
            return false;
        }
        let is_moved = !is_none_or_empty(&said.session_id) && said.session_id != self.session;
        if is_moved {
            self.session = said.session_id.clone();
        }
        if said.kind == "resync" {
            self.is_settled = false;
            self.stall();
            return true;
        }
        if let Some(asked) = said.asks() {
            self.asked = Some(asked);
            return true;
        }
        self.turned(said) || is_moved
    }

    fn turned(&mut self, said: &Frame) -> bool {
        let is_own = said.turn() == OWN;
        let was = self.turns.get(said.turn()).copied();
        let is_over = match is_own {
            true => said.ends_own(),
            false => said.is_end(),
        };
        let is_shown = match is_over {
            true => was.is_some(),
            false => said.shows_a_turn(),
        };
        if !is_shown {
            return false;
        }
        let was = was.filter(|was| !is_own || matches!(was.state, State::Live | State::Stalled));
        if was.is_none() {
            self.asked = None;
        }
        let state = match (is_over, said.kind.as_str()) {
            (true, "error") => State::Failed,
            (true, _) => State::Ended,
            (false, _) => State::Live,
        };
        let is_begun = !said.says_little() || was.is_some_and(|was| was.is_begun);
        let turn = Turn { state, is_begun };
        self.turns.insert(said.turn().to_owned(), turn);
        true
    }

    fn stall(&mut self) {
        self.turns
            .values_mut()
            .filter(|turn| turn.state == State::Live)
            .for_each(|turn| turn.state = State::Stalled);
    }

    /// The connection is lost.
    pub fn lose(&mut self) {
        self.features = None;
        self.is_settled = false;
        self.stall();
    }

    /// A turn that still ran would have said so by now: one that didn't is
    /// over.
    pub fn settle(&mut self) {
        self.is_settled = true;
        self.turns
            .values_mut()
            .filter(|turn| turn.state == State::Stalled)
            .for_each(|turn| turn.state = State::Ended);
    }

    /// A message was sent, whose turn is to go by `reference`.
    pub fn begin(&mut self, reference: &str) {
        self.asked = None;
        let turn = Turn {
            state: State::Live,
            is_begun: false,
        };
        self.turns.insert(reference.to_owned(), turn);
    }

    pub fn let_go(&mut self, reference: &str) {
        self.turns.remove(reference);
    }
}

/// Whether the conversation is to be read again, once what the workspace
/// `said` made `was` into `line`.
pub fn is_to_read(was: &Line, line: &Line, said: &Frame) -> bool {
    if said.is_for_everyone() && said.kind != "connected" {
        return false;
    }
    if matches!(
        said.kind.as_str(),
        "connected" | "resync" | "session_rollover" | "user_message" | "injected" | "image"
    ) {
        return true;
    }
    let is_named = !is_none_or_empty(&said.turn_ref);
    let is_known = was.turns.contains_key(said.turn());
    let is_elsewhere =
        said.kind == "turn_end" && !is_none_or_empty(&said.session_id) && is_named && !is_known;
    let ends = match is_named {
        true => said.is_end() && is_known,
        false => said.ends_own(),
    };
    let is_begun = |line: &Line| {
        line.turns
            .get(said.turn())
            .is_some_and(|turn| turn.is_begun)
    };
    is_elsewhere || ends || (is_begun(line) && !is_begun(was))
}

/// What a frame of a message's own turn means for the message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Word {
    /// The connection is as good as gone before the workspace said.
    Lost,
    /// It wasn't taken, as the agent works on something else.
    Busy,
    /// It wasn't taken, or its turn failed.
    Refused(String),
    /// Its agent is at work on it.
    Begun,
    Ended,
    /// The workspace answered it itself, and keeps neither.
    Command,
}

/// None for what comes before the workspace has kept the message.
pub fn word_of(said: &Frame) -> Option<Word> {
    match said.kind.as_str() {
        "typing" => None,
        "turn_end" if said.command == Some(true) => Some(Word::Command),
        "turn_end" => Some(Word::Ended),
        "error" => {
            let why = [&said.error, &said.content]
                .into_iter()
                .find_map(|why| why.as_deref().filter(|why| !why.is_empty()))
                .unwrap_or(NOT_TAKEN);
            Some(match why {
                BUSY => Word::Busy,
                why if says_first(why, &["a turn for this conversation is still running"]) => {
                    Word::Busy
                }
                why if says_first(why, &["server is shutting down", "hub is shutting down"]) => {
                    Word::Lost
                }
                why => Word::Refused(why.to_owned()),
            })
        }
        _ => Some(Word::Begun),
    }
}

/// Whether `why` begins with one of `these`, as itself or as passed on by
/// another copy of the workspace.
fn says_first(why: &str, these: &[&str]) -> bool {
    let why = why.to_ascii_lowercase();
    let why = why
        .strip_prefix("failed to process message: ")
        .unwrap_or(&why);
    these.iter().any(|this| {
        why.strip_prefix(this)
            .is_some_and(|rest| !rest.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_'))
    })
}

pub fn path(agent: &str) -> String {
    let query = form_urlencoded::Serializer::new(String::new())
        .append_pair("agent_id", agent)
        .append_pair("channel", DM)
        .append_pair("rich", RICH)
        .append_pair("desk", "1")
        .append_pair("resync", "1")
        .append_pair("accept", "*/*")
        .finish();
    format!("/ws?{query}")
}

/// The message `id` as it goes to a workspace, to wait for a turn that runs
/// rather than join it. Its answer is heard, whether it `is_spoken` or typed.
/// Kokoro is named as it reads no directions, which would be shown.
pub fn sent_as(
    line: &Line,
    agent: &str,
    id: Uuid,
    (text, files): (&str, &[Carried]),
    reference: &str,
    is_spoken: bool,
) -> Value {
    let mut desk = json!({
        "place": { "kind": "dm" },
        "speaker": { "kind": "person" },
        "hop": 0,
        "context": [],
        "message": id,
        "spoken": true,
    });
    if is_spoken {
        desk["voice"] = json!({ "reply": "spoken", "speech": { "provider": "kokoro" } });
    }
    let mut frame = json!({
        "type": "chat",
        "content": text,
        "session_id": line.session,
        "channel": DM,
        "agent_id": agent,
        "desk": desk,
        "turn_ref": reference,
        "mode": "queue",
    });
    if !files.is_empty() {
        frame["attachments"] = files
            .iter()
            .map(|file| {
                json!({
                    "filename": file.filename,
                    "mime_type": file.media_type,
                    "artifact_id": file.artifact_id,
                })
            })
            .collect();
    }
    frame
}

pub fn cancels(line: &Line, agent: &str) -> Value {
    json!({ "type": "cancel", "session_id": line.session, "agent_id": agent })
}

#[cfg(test)]
mod tests {
    use super::*;

    const CASES: &str = include_str!("../../src/line.cases.json");

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Cases {
        path: Path,
        sent: Sent,
        carried: Taken,
        words: Vec<(Value, Option<String>, Option<String>)>,
        lines: Vec<Case>,
        #[serde(rename = "unanswered")]
        _of_rows: serde::de::IgnoredAny,
    }

    #[derive(Deserialize)]
    struct Path {
        agent: String,
        path: String,
    }

    #[derive(Deserialize)]
    struct Sent {
        agent: String,
        session: String,
        id: Uuid,
        text: String,
        #[serde(rename = "ref")]
        reference: String,
        frame: Value,
    }

    #[derive(Deserialize)]
    struct Taken {
        files: Vec<Carried>,
        attachments: Value,
    }

    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Case {
        name: String,
        steps: Vec<Step>,
    }

    /// A step's `does` is `lost`, `settled`, or `begun <ref>` or `gone <ref>`.
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Step {
        said: Option<Value>,
        does: Option<String>,
        line: Option<Value>,
        counts: Option<bool>,
        reads: Option<bool>,
    }

    fn cases() -> Cases {
        serde_json::from_str(CASES).unwrap()
    }

    fn frame(said: &Value) -> Frame {
        serde_json::from_value(said.clone()).unwrap()
    }

    fn shown(line: &Line) -> Value {
        let of = |state: State| match state {
            State::Live => "live",
            State::Stalled => "stalled",
            State::Ended => "ended",
            State::Failed => "failed",
        };
        let turns: BTreeMap<_, _> = line
            .turns
            .iter()
            .map(|(reference, turn)| (reference, json!([of(turn.state), turn.is_begun])))
            .collect();
        json!({
            "session": line.session,
            "confirms": line.confirms(),
            "isSettled": line.is_settled,
            "isIdle": line.is_idle(),
            "turns": turns,
            "asked": line.asked.map(|asked| match asked {
                Asked::Approval => "approval",
                Asked::SignIn => "signIn",
            }),
        })
    }

    #[test]
    fn a_line_goes_as_the_shared_cases_say() {
        for case in cases().lines {
            let mut line = Line::default();
            for (at, step) in case.steps.iter().enumerate() {
                let which = format!("{}, step {}", case.name, at + 1);
                let was = line.clone();
                match (&step.said, step.does.as_deref()) {
                    (Some(said), None) => {
                        let said = frame(said);
                        let counts = line.hear(&said);
                        if let Some(expected) = step.counts {
                            assert_eq!(counts, expected, "counts: {which}");
                        }
                        if let Some(expected) = step.reads {
                            let reads = is_to_read(&was, &line, &said);
                            assert_eq!(reads, expected, "reads: {which}");
                        }
                    }
                    (None, Some("lost")) => line.lose(),
                    (None, Some("settled")) => line.settle(),
                    (None, Some(does)) => match does.split_once(' ').unwrap() {
                        ("begun", reference) => line.begin(reference),
                        ("gone", reference) => line.let_go(reference),
                        _ => panic!("what does {does} do? {which}"),
                    },
                    _ => panic!("a step says or does one thing: {which}"),
                }
                if let Some(expected) = &step.line {
                    let shown = shown(&line);
                    for (key, value) in expected.as_object().unwrap() {
                        assert_eq!(&shown[key], value, "{key}: {which}");
                    }
                }
            }
        }
    }

    #[test]
    fn a_frame_means_for_a_message_what_the_shared_cases_say() {
        for (said, word, why) in cases().words {
            let (is, says) = match word_of(&frame(&said)) {
                None => (None, None),
                Some(Word::Lost) => (Some("lost"), None),
                Some(Word::Busy) => (Some("busy"), None),
                Some(Word::Refused(why)) => (Some("refused"), Some(why)),
                Some(Word::Begun) => (Some("begun"), None),
                Some(Word::Ended) => (Some("ended"), None),
                Some(Word::Command) => (Some("command"), None),
            };
            assert_eq!((is, says), (word.as_deref(), why), "{said}");
        }
    }

    #[test]
    fn a_line_is_opened_as_the_shared_cases_say() {
        let Path { agent, path: is } = cases().path;
        assert_eq!(path(&agent), is);
    }

    #[test]
    fn a_message_goes_as_the_shared_cases_say_and_is_said_to_be_heard() {
        let sent = cases().sent;
        let line = Line {
            session: Some(sent.session),
            ..Line::default()
        };
        let as_sent = |is_spoken, files: &[Carried]| {
            sent_as(
                &line,
                &sent.agent,
                sent.id,
                (&sent.text, files),
                &sent.reference,
                is_spoken,
            )
        };
        let mut expected = sent.frame;
        expected["desk"]["spoken"] = json!(true);
        assert_eq!(as_sent(false, &[]), expected);
        let Taken { files, attachments } = cases().carried;
        let mut carries = expected.clone();
        carries["attachments"] = attachments;
        assert_eq!(as_sent(false, &files), carries);
        expected["desk"]["voice"] =
            json!({ "reply": "spoken", "speech": { "provider": "kokoro" } });
        assert_eq!(as_sent(true, &[]), expected);
    }
}
