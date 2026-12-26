//! The agent's own voice, made by the person's computer, for one conversation:
//! what the computer said of it, what is asked of it, and when it is let be
//! because the voice can't be had. The phone's built-in voice reads what this
//! doesn't.

use std::fmt;
use std::future::pending;
use std::pin::Pin;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use desk_mobile_core::{Speaker, Wire};
use desk_mobile_talk::Way;
use desk_voice::decode::decode;
use desk_voice::hub::{CloudSpeech, SpeechError};
use desk_voice::{Audio, VoiceSpec};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::runtime::Handle;
use tokio::sync::{Notify, watch};
use tokio::task::{JoinHandle, spawn_blocking};
use tokio::time::{Instant, sleep, timeout};
use uuid::Uuid;

use crate::voices::Voices;

/// How long a sentence may take to be made: the first of a reply, for which the
/// person waits in silence, and the later ones, which the one before covers.
const FIRST_WITHIN: Duration = Duration::from_secs(5);
const NEXT_WITHIN: Duration = Duration::from_secs(8);
/// How long one that was slow, or not to be had for a while, is let be.
const RESTS_FOR: Duration = Duration::from_secs(60);
/// The most letters the computer says at once.
const MOST_AT_ONCE: usize = 1_000;
/// How soon it is known that a sentence isn't wanted any more.
const LOOKS_EVERY: Duration = Duration::from_millis(20);
/// How soon the computer is asked again that couldn't be.
const AGAIN_AFTER: Duration = Duration::from_secs(5);

const SOCKET: &str = "/ws/desk";
const VOICES: &str = "/api/desk/voices";
const SAY: &str = "/api/desk/voices/say";
const FEATURE: &str = "desk.phone_voices";

type Coming<T> = Pin<Box<dyn Future<Output = T> + Send>>;

/// The computer that makes the voices, and keeps them.
pub trait Computer: Way {
    /// Until the phone isn't connected to it: at once where it isn't now.
    fn left(&self) -> Coming<()>;
    /// Tries at once to connect to it where that has failed, or `anew` whatever
    /// there is.
    fn reconnects(&self, anew: bool);
    /// Its voices as they were last known.
    fn voices(&self) -> Result<Option<String>, String>;
    fn keep_voices(&self, voices: &str) -> Result<(), String>;
}

impl Computer for Speaker {
    fn left(&self) -> Coming<()> {
        Self::left(self)
    }

    fn reconnects(&self, anew: bool) {
        Self::reconnects(self, anew);
    }

    fn voices(&self) -> Result<Option<String>, String> {
        Self::voices(self)
    }

    fn keep_voices(&self, voices: &str) -> Result<(), String> {
        Self::keep_voices(self, voices)
    }
}

/// Why the built-in voice reads what the agent's own should.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Why {
    NotConnected,
    Slow,
    Unavailable,
    Busy,
    NoKey,
    VoiceGone,
    NoAccess,
    NoCredit,
    DailyLimit,
    /// Desk on the computer hasn't handed its voices over yet.
    NotMoved,
}

/// What the person is told of it, and whose voice it is; nobody's where none is
/// known.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Lacks {
    pub why: Why,
    pub provider: Option<&'static str>,
}

/// Why a sentence wasn't made.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Unmade {
    /// Nobody waits for it any more.
    Unwanted,
    /// The built-in voice reads this one, or all of its reply.
    BuiltIn,
    /// The computer won't say this one.
    Refused,
    /// The voice is one of the phone's own, as it turns out.
    OnPhone,
    /// Desk there makes no voices for phones.
    TooOld,
    Lacks(Why),
}

impl fmt::Display for Unmade {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{self:?}")
    }
}

/// Until when the voice isn't asked for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Rests {
    Until(Instant),
    /// Until the person changes something about their voices.
    Unchanged,
    /// For the rest of the conversation.
    Over,
}

impl Rests {
    fn after(why: Why) -> Option<Self> {
        match why {
            Why::NotConnected => None,
            Why::Slow | Why::Unavailable | Why::Busy => {
                Some(Self::Until(Instant::now() + RESTS_FOR))
            }
            Why::NoKey | Why::VoiceGone | Why::NoAccess | Why::NoCredit | Why::NotMoved => {
                Some(Self::Unchanged)
            }
            Why::DailyLimit => Some(Self::Over),
        }
    }

    fn is_over(self) -> bool {
        matches!(self, Self::Until(until) if Instant::now() >= until)
    }
}

#[derive(Default)]
struct Inside {
    /// None while they aren't known, or Desk there makes none for phones.
    voices: Option<Voices>,
    rests: Option<Rests>,
    /// The reply that is being made, and the one the built-in voice reads to
    /// its end.
    made: Option<Uuid>,
    built_in: Option<Uuid>,
}

pub struct Cloud {
    computer: Arc<dyn Computer>,
    /// What the agent's voice is kept under there.
    place: String,
    agent: String,
    runtime: Handle,
    inside: Mutex<Inside>,
    lacks: watch::Sender<Option<Lacks>>,
    /// What is known of the voices isn't so any more.
    is_stale: Notify,
}

/// The agent's own voice while a conversation goes on.
pub struct Speaking {
    cloud: Arc<Cloud>,
    follows: JoinHandle<()>,
}

impl Drop for Speaking {
    fn drop(&mut self) {
        self.follows.abort();
    }
}

impl Speaking {
    /// Follows on `runtime` what `computer` says of the voice of `agent`, kept
    /// there under `place`.
    pub fn begins(
        computer: Arc<dyn Computer>,
        place: String,
        agent: String,
        runtime: Handle,
    ) -> Self {
        computer.reconnects(false);
        let cloud = Arc::new(Cloud {
            computer,
            place,
            agent,
            runtime,
            inside: Mutex::default(),
            lacks: watch::Sender::default(),
            is_stale: Notify::new(),
        });
        let follows = Arc::clone(&cloud).follows();
        Self {
            follows: cloud.runtime.spawn(follows),
            cloud,
        }
    }

    /// Why the built-in voice reads, now and each time that changes.
    pub fn lacks(&self) -> watch::Receiver<Option<Lacks>> {
        self.cloud.lacks.subscribe()
    }

    /// The phone was held: what it was connected to may be long gone.
    pub fn wakes(&self) {
        self.cloud.computer.reconnects(true);
    }

    /// The voice the agent speaks in now, if any but the standard one.
    pub fn voice(&self) -> Option<VoiceSpec> {
        self.cloud.voice()
    }

    /// What makes the agent's words, of the answer to the message `reply`.
    pub fn of(&self, reply: Option<Uuid>) -> Arc<dyn CloudSpeech> {
        Arc::new(Reply {
            cloud: Arc::clone(&self.cloud),
            id: reply,
        })
    }
}

struct Reply {
    cloud: Arc<Cloud>,
    id: Option<Uuid>,
}

impl CloudSpeech for Reply {
    fn speak(&self, voice: &VoiceSpec, text: &str) -> Result<Audio, SpeechError> {
        self.speak_while(voice, text, &|| true)
    }

    fn speak_while(
        &self,
        voice: &VoiceSpec,
        text: &str,
        is_wanted: &(dyn Fn() -> bool + Sync),
    ) -> Result<Audio, SpeechError> {
        let made = self.cloud.makes(self.id, voice, text, is_wanted);
        let made = self.cloud.runtime.block_on(made);
        made.map_err(|why| SpeechError::Hub(why.to_string()))
    }
}

/// What the computer's hub tells of on its socket, as far as it matters here.
#[derive(Deserialize)]
struct Frame {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    features: Vec<String>,
}

impl Cloud {
    fn inside(&self) -> MutexGuard<'_, Inside> {
        self.inside.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn says(&self, lacks: Option<Lacks>) {
        self.lacks.send_if_modified(|said| {
            let differs = *said != lacks;
            *said = lacks;
            differs
        });
    }

    fn voice(&self) -> Option<VoiceSpec> {
        let inside = self.inside();
        let voices = inside.voices.as_ref();
        let voice = voices.and_then(|voices| voices.speaks(&self.place, &self.agent));
        match &voice {
            Some(voice) if voice.provider.is_cloud_speech() => {}
            Some(_) => self.says(None),
            None => self.says(voices.map(|_| Lacks {
                why: Why::NotMoved,
                provider: None,
            })),
        }
        voice
    }

    /// How long a sentence of `reply` may take to be made; none where the
    /// built-in voice reads it.
    fn may_take(&self, reply: Option<Uuid>) -> Option<Duration> {
        let mut inside = self.inside();
        if reply.is_some() && inside.built_in == reply {
            return None;
        }
        inside.rests = inside.rests.filter(|rests| !rests.is_over());
        if inside.rests.is_some() {
            inside.built_in = reply;
            return None;
        }
        let is_first = reply.is_none() || inside.made != reply;
        inside.made = reply;
        Some(match is_first {
            true => FIRST_WITHIN,
            false => NEXT_WITHIN,
        })
    }

    async fn makes(
        &self,
        reply: Option<Uuid>,
        voice: &VoiceSpec,
        text: &str,
        is_wanted: &(dyn Fn() -> bool + Sync),
    ) -> Result<Audio, Unmade> {
        let within = self.may_take(reply).ok_or(Unmade::BuiltIn)?;
        let unwanted = async {
            while is_wanted() {
                sleep(LOOKS_EVERY).await;
            }
        };
        let made = tokio::select! {
            biased;
            () = unwanted => return Err(Unmade::Unwanted),
            () = self.computer.left() => Err(Unmade::Lacks(Why::NotConnected)),
            made = timeout(within, self.whole(text)) => {
                made.unwrap_or(Err(Unmade::Lacks(Why::Slow)))
            }
        };
        match made {
            Ok(_) => {
                self.inside().rests = None;
                self.says(None);
            }
            Err(_) if !is_wanted() => return Err(Unmade::Unwanted),
            Err(Unmade::Unwanted | Unmade::BuiltIn | Unmade::Refused) => {}
            Err(Unmade::OnPhone) => {
                self.inside().built_in = reply;
                self.is_stale.notify_one();
            }
            Err(Unmade::TooOld) => self.knows(None),
            Err(Unmade::Lacks(why)) => {
                {
                    let mut inside = self.inside();
                    inside.built_in = reply;
                    inside.rests = Rests::after(why);
                }
                self.says(Some(Lacks {
                    why,
                    provider: Some(voice.provider.name()),
                }));
            }
        }
        made
    }

    /// All of `text` in one voice, or none of it.
    async fn whole(&self, text: &str) -> Result<Audio, Unmade> {
        let mut whole: Option<Audio> = None;
        for part in parts(text) {
            let Some(made) = self.asks(part).await? else {
                continue;
            };
            match &mut whole {
                Some(whole) if whole.rate == made.rate => whole.samples.extend(made.samples),
                Some(_) => return Err(Unmade::Lacks(Why::Unavailable)),
                None => whole = Some(made),
            }
        }
        Ok(whole.unwrap_or_else(silence))
    }

    /// The sound of `text`; none where nothing of it is to be said.
    async fn asks(&self, text: &str) -> Result<Option<Audio>, Unmade> {
        #[derive(Deserialize)]
        struct Refusal {
            code: String,
        }
        let body = json!({ "place": self.place, "agent": self.agent, "text": text });
        let asked = self
            .computer
            .ask("POST", SAY.to_owned(), Some(body.to_string()));
        let answer = asked.await.map_err(|_| Unmade::Lacks(Why::NotConnected))?;
        if answer.status == 200 {
            let sound = decode(answer.body.to_vec(), answer.content_type.as_deref());
            return match sound {
                Ok(sound) => Ok(Some(sound)),
                Err(error) => {
                    tracing::warn!(%error, "a voice's sound can't be played");
                    Err(Unmade::Lacks(Why::Unavailable))
                }
            };
        }
        let refusal = serde_json::from_slice::<Refusal>(&answer.body).ok();
        Err(match refusal.as_ref().map_or("", |refusal| &refusal.code) {
            "nothing_to_say" => return Ok(None),
            "invalid" => Unmade::Refused,
            "on_phone" => Unmade::OnPhone,
            "not_moved" => Unmade::Lacks(Why::NotMoved),
            "no_key" => Unmade::Lacks(Why::NoKey),
            "voice_gone" => Unmade::Lacks(Why::VoiceGone),
            "no_access" => Unmade::Lacks(Why::NoAccess),
            "no_credit" => Unmade::Lacks(Why::NoCredit),
            "daily_limit" => Unmade::Lacks(Why::DailyLimit),
            "busy" => Unmade::Lacks(Why::Busy),
            "" if answer.status == 404 => Unmade::TooOld,
            _ => Unmade::Lacks(Why::Unavailable),
        })
    }

    /// Hears from the computer how its voices stand, for as long as it is let.
    async fn follows(self: Arc<Self>) {
        let of = Arc::clone(&self.computer);
        let kept = spawn_blocking(move || of.voices()).await;
        match kept.map_err(|why| why.to_string()).flatten() {
            Ok(kept) => self.knows(kept.as_deref().and_then(read)),
            Err(why) => tracing::warn!(error = %why, "the voices last known can't be read"),
        }
        loop {
            match self.computer.connect(SOCKET.to_owned()).await {
                Ok(wire) => self.hears(wire).await,
                Err(why) => tracing::debug!(%why, "the voices' computer isn't connected"),
            }
            sleep(AGAIN_AFTER).await;
        }
    }

    async fn hears(&self, mut wire: Wire) {
        let mut reads: Option<Coming<Option<(String, Voices)>>> = None;
        loop {
            let read = async {
                match &mut reads {
                    Some(reads) => reads.await,
                    None => pending().await,
                }
            };
            tokio::select! {
                said = wire.hears.recv() => {
                    let Some(said) = said else { return };
                    let Ok(Frame { kind, features }) = serde_json::from_str(&said) else {
                        continue;
                    };
                    match kind.as_str() {
                        "hello" if features.iter().any(|has| has == FEATURE) => {
                            reads = Some(self.reads(Duration::ZERO));
                        }
                        "hello" => {
                            reads = None;
                            self.knows(None);
                        }
                        "voices_changed" => reads = Some(self.reads(Duration::ZERO)),
                        _ => {}
                    }
                }
                () = self.is_stale.notified() => reads = Some(self.reads(Duration::ZERO)),
                read = read => match read {
                    Some((said, voices)) => {
                        reads = None;
                        self.has_changed();
                        self.knows(Some(voices));
                        self.keeps(said);
                    }
                    None => reads = Some(self.reads(AGAIN_AFTER)),
                }
            }
        }
    }

    /// The voices as the computer has them, asked for `after` a while.
    fn reads(&self, after: Duration) -> Coming<Option<(String, Voices)>> {
        let computer = Arc::clone(&self.computer);
        Box::pin(async move {
            sleep(after).await;
            let answer = computer.ask("GET", VOICES.to_owned(), None).await.ok()?;
            let said = String::from_utf8(answer.body.to_vec()).ok()?;
            let voices = read(&said).filter(|_| answer.status == 200)?;
            Some((said, voices))
        })
    }

    fn knows(&self, voices: Option<Voices>) {
        let is_none = voices.is_none();
        self.inside().voices = voices;
        if is_none {
            self.says(None);
        }
    }

    /// The computer is there, and what kept the voice from being had may be
    /// mended.
    fn has_changed(&self) {
        let is_mended = |rests: &mut Rests| *rests == Rests::Unchanged;
        let mended = self.inside().rests.take_if(is_mended);
        let was_away = |lacks: Lacks| lacks.why == Why::NotConnected;
        if mended.is_some() || self.lacks.borrow().is_some_and(was_away) {
            self.says(None);
        }
    }

    fn keeps(&self, voices: String) {
        let computer = Arc::clone(&self.computer);
        self.runtime.spawn_blocking(move || {
            if let Err(why) = computer.keep_voices(&voices) {
                tracing::warn!(error = %why, "the voices weren't kept");
            }
        });
    }
}

fn read(voices: &str) -> Option<Voices> {
    serde_json::from_str(voices)
        .inspect_err(|why| tracing::warn!(error = %why, "the voices can't be read"))
        .ok()
}

/// What is heard of a sentence with nothing in it to be said.
fn silence() -> Audio {
    Audio {
        samples: vec![0.0; 16],
        rate: desk_voice::resample::SPEECH_RATE,
    }
}

/// `text` in parts the computer takes, each ending at a pause where it has one,
/// else between two words.
fn parts(text: &str) -> impl Iterator<Item = &str> {
    let mut rest = text;
    std::iter::from_fn(move || {
        let most = match rest.char_indices().nth(MOST_AT_ONCE) {
            Some((most, _)) => most,
            None => return Some(std::mem::take(&mut rest)).filter(|last| !last.is_empty()),
        };
        let after_last = |is: fn(char) -> bool| {
            let (at, last) = rest[..most].char_indices().rfind(|(_, c)| is(*c))?;
            Some(at + last.len_utf8())
        };
        let ends = after_last(|c| matches!(c, ',' | ';' | ':' | '—' | '–'))
            .or_else(|| after_last(char::is_whitespace));
        let (part, after) = rest.split_at(ends.unwrap_or(most));
        rest = after;
        Some(part)
    })
}

#[cfg(test)]
mod tests;
