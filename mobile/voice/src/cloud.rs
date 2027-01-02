//! The agent's own voice for one conversation: made by Fish Audio, asked by the
//! phone itself where it has the key, else by the person's computer. What the
//! computer said of it, what is asked of either, and when each is let be
//! because the voice can't be had there. The phone's built-in voice reads what
//! neither makes.

use std::collections::VecDeque;
use std::fmt;
use std::future::pending;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::Duration;

use desk_mobile_core::{Speaker, Unanswered, Unspoken, Wire, Words};
use desk_mobile_talk::{Answer, Way};
use desk_voice::decode::decode;
use desk_voice::directions::without_directions;
use desk_voice::hub::{CloudSpeech, SpeechError};
use desk_voice::voices::Provider;
use desk_voice::{Audio, VoiceSpec};
use futures_util::FutureExt as _;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::runtime::Handle;
use tokio::sync::{Notify, watch};
use tokio::task::{JoinHandle, spawn_blocking};
use tokio::time::{Instant, sleep, timeout};
use uuid::Uuid;

use crate::voices::{Choices, Voices};

mod learner;

use learner::Learner;
pub use learner::{HeardIn, OnlyEnglish};

/// How long the person may wait in silence for a sentence to be made, and how
/// long one may take while they still hear those before it.
const SILENT_FOR: Duration = Duration::from_secs(5);
const MADE_WITHIN: Duration = Duration::from_secs(8);
/// How long they waited in silence before they broke in, for the voice to count
/// as slow.
const SLOW_AFTER: Duration = Duration::from_millis(2_500);
/// How long one that was slow, or not to be had for a while, is let be: twice
/// as long each time it is so again, up to eight times.
const RESTS_FOR: Duration = Duration::from_secs(60);
const MOST_DOUBLED: u32 = 3;
/// How soon the computer is asked once more that couldn't check the phone just
/// then, and how long the voice is let be, never doubled, where that is no use.
const CHECKED_AFTER: Duration = Duration::from_millis(300);
const UNCHECKED_RESTS: Duration = Duration::from_secs(5);
/// How much of the time there is for a sentence is left for the computer, where
/// the phone asks itself first.
const LEFT_FOR_COMPUTER: Duration = Duration::from_secs(2);
/// How long the phone doesn't ask itself once that was no use: twice as long
/// each time in a row, up to a minute.
const ITSELF_RESTS: Duration = Duration::from_secs(5);
const ITSELF_RESTS_AT_MOST: Duration = Duration::from_secs(60);
/// How long after an answer failed to come the connection may be known to be
/// gone.
const GONE_WITHIN: Duration = Duration::from_millis(200);
/// How long nothing at all may come from a computer that was asked something,
/// before the connection to it is taken to be dead.
const ANSWERS_WITHIN: Duration = Duration::from_secs(5);
/// How long after a lost connection was put up with, so that the next reply had
/// the voice again, another may be.
const LOST_AGAIN_AFTER: Duration = Duration::from_secs(5 * 60);
/// The most letters the computer says at once.
const MOST_AT_ONCE: usize = 1_000;
/// Nobody says this many words a second: a sound that would was cut short. A few
/// words tell nothing.
const WORDS_A_SECOND: f64 = 20.0;
const FEW_WORDS: usize = 5;
/// How many sounds are kept to be heard again, and of how many samples at most:
/// half a minute at the rates there are.
const KEPT: usize = 2;
const MOST_KEPT: usize = 1_500_000;
/// How soon it is known that a sentence isn't wanted any more.
const LOOKS_EVERY: Duration = Duration::from_millis(20);
/// How soon the computer is asked again that couldn't be, and how often that is
/// doubled where what it says can't be read.
const AGAIN_AFTER: Duration = Duration::from_secs(5);
const MOST_AGAIN: u32 = 6;

const SOCKET: &str = "/ws/desk";
const VOICES: &str = "/api/desk/voices";
const SAY: &str = "/api/desk/voices/say";
const FEATURE: &str = "desk.phone_voices";
const KEY_FEATURE: &str = "desk.phone_voice_key";

type Coming<T> = Pin<Box<dyn Future<Output = T> + Send>>;

/// The computer that makes the voices, and keeps them.
pub trait Computer: Way {
    fn id(&self) -> Uuid;
    /// Until the phone isn't connected to it: at once where it isn't now.
    fn left(&self) -> Coming<()>;
    /// How many messages came from it so far.
    fn heard(&self) -> u64;
    /// Tries at once to connect to it where that has failed, or `anew` whatever
    /// there is.
    fn reconnects(&self, anew: bool);
    /// Its voices as they were last known.
    fn voices(&self) -> Result<Option<String>, String>;
    fn keep_voices(&self, voices: &str) -> Result<(), String>;
    /// What the person chose that it hasn't taken yet.
    fn choices(&self) -> Result<Option<String>, String>;
    /// Hears each time that may have changed.
    fn chosen(&self) -> watch::Receiver<()>;
    /// Whether the phone has the key it speaks with, and hears each time that
    /// may have changed.
    fn has_key(&self) -> bool;
    fn key_changed(&self) -> watch::Receiver<()>;
    /// Has it asked for its key, which may be another by now.
    fn asks_for_key(&self);
    /// Asks the provider for `words` with that key, without the computer.
    fn says_itself(&self, words: Words) -> Coming<Result<Answer, Unspoken>>;
    /// Has it hear `sound`, a WAV file, of someone learning a language with
    /// `agent`.
    fn hear(&self, agent: &str, sound: Vec<u8>) -> Coming<Result<Answer, Unanswered>>;
}

impl Computer for Speaker {
    fn id(&self) -> Uuid {
        Self::id(self)
    }

    fn left(&self) -> Coming<()> {
        Self::left(self)
    }

    fn heard(&self) -> u64 {
        Self::heard(self)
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

    fn choices(&self) -> Result<Option<String>, String> {
        Self::choices(self)
    }

    fn chosen(&self) -> watch::Receiver<()> {
        Self::chosen(self)
    }

    fn has_key(&self) -> bool {
        Self::has_key(self)
    }

    fn key_changed(&self) -> watch::Receiver<()> {
        Self::key_changed(self)
    }

    fn asks_for_key(&self) {
        Self::asks_for_key(self);
    }

    fn says_itself(&self, words: Words) -> Coming<Result<Answer, Unspoken>> {
        let speaker = self.clone();
        Box::pin(async move { Self::says_itself(&speaker, &words).await })
    }

    fn hear(&self, agent: &str, sound: Vec<u8>) -> Coming<Result<Answer, Unanswered>> {
        let (speaker, agent) = (self.clone(), agent.to_owned());
        Box::pin(async move { Self::hear(&speaker, &agent, sound.into()).await })
    }
}

/// Why the built-in voice reads what the agent's own should.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Why {
    NotConnected,
    /// The computer is connected, and doesn't answer as it should.
    ComputerSilent,
    /// It couldn't look up just then what the phone may do. To the person that
    /// is the same.
    #[serde(rename = "computerSilent")]
    PhoneUnchecked,
    PhoneRemoved,
    PhoneNotAllowed,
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

impl From<Unspoken> for Why {
    fn from(why: Unspoken) -> Self {
        match why {
            Unspoken::NoKey => Self::NoKey,
            Unspoken::NoAccess => Self::NoAccess,
            Unspoken::NoCredit => Self::NoCredit,
            Unspoken::VoiceGone => Self::VoiceGone,
            Unspoken::Busy => Self::Busy,
            Unspoken::DailyLimit => Self::DailyLimit,
            Unspoken::Unreachable | Unspoken::Unavailable => Self::Unavailable,
        }
    }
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
    fn is_over(self) -> bool {
        matches!(self, Self::Until(until) if Instant::now() >= until)
    }
}

/// How long what couldn't be had is let be, `fails` being how often in a row it
/// was so for a while.
fn rests_for(why: Why, fails: &mut u32) -> Option<Rests> {
    match why {
        Why::NotConnected => None,
        Why::PhoneUnchecked => Some(Rests::Until(Instant::now() + UNCHECKED_RESTS)),
        Why::ComputerSilent | Why::Slow | Why::Unavailable | Why::Busy => {
            let doubled = 1 << (*fails).min(MOST_DOUBLED);
            *fails += 1;
            Some(Rests::Until(Instant::now() + RESTS_FOR * doubled))
        }
        Why::NoKey | Why::VoiceGone | Why::NoAccess | Why::NoCredit | Why::NotMoved => {
            Some(Rests::Unchanged)
        }
        Why::PhoneRemoved | Why::PhoneNotAllowed | Why::DailyLimit => Some(Rests::Over),
    }
}

/// How long the phone doesn't ask itself after that was no use.
fn itself_rests_for(why: Why, fails: &mut u32) -> Rests {
    match why {
        Why::NoKey | Why::VoiceGone | Why::NoAccess | Why::NoCredit => Rests::Unchanged,
        Why::DailyLimit => Rests::Over,
        _ => {
            let doubled = ITSELF_RESTS * (1 << (*fails).min(MOST_AGAIN));
            *fails += 1;
            Rests::Until(Instant::now() + doubled.min(ITSELF_RESTS_AT_MOST))
        }
    }
}

/// Who may be asked for a sentence: one of them, at least.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Ways {
    itself: bool,
    computer: bool,
}

/// How the connection stands over which a voice didn't come in time.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stands {
    There,
    /// It ended, and is made again by itself.
    Gone,
    /// Nothing comes over it, though it hasn't ended.
    Dead,
}

/// The voices as the computer had them when the choices had changed so often.
struct Read {
    said: String,
    voices: Voices,
    changes: u64,
}

#[derive(Default)]
struct Inside {
    /// None while they aren't known, or Desk there makes none for phones.
    voices: Option<Voices>,
    /// What the person chose that isn't among the voices yet.
    choices: Choices,
    /// What of it the computer hasn't taken yet, and how often that changed.
    untaken: Choices,
    changes: u64,
    /// The voices as the computer said them last.
    said: Option<String>,
    /// It told that they changed, and they weren't read since.
    are_changed: bool,
    rests: Option<Rests>,
    /// How often in a row the voice wasn't to be had for a while.
    fails: u32,
    /// The same of the phone asking itself.
    itself_rests: Option<Rests>,
    itself_fails: u32,
    /// The last reply there was a sentence made of, and whether the phone asked
    /// for the first of it itself.
    made_itself: Option<(Option<Uuid>, bool)>,
    /// When a lost connection was last put up with.
    lost_at: Option<Instant>,
    /// The reply the built-in voice reads to its end.
    built_in: Option<Uuid>,
    /// Until when what was made is heard.
    heard_until: Option<Instant>,
    /// The last that were made, with what they say.
    sounds: VecDeque<(VoiceSpec, String, Audio)>,
    learner: Learner,
}

impl Inside {
    fn rests_after(&mut self, why: Why) {
        self.rests = rests_for(why, &mut self.fails);
        // The phone may speak no more, whoever it would ask.
        if matches!(why, Why::PhoneRemoved | Why::PhoneNotAllowed) {
            self.itself_rests = Some(Rests::Over);
        }
    }

    fn itself_rests_after(&mut self, why: Why) {
        self.itself_rests = Some(itself_rests_for(why, &mut self.itself_fails));
    }

    /// Something changed that the phone may be let speak for.
    fn may_ask_itself(&mut self) {
        if self.itself_rests != Some(Rests::Over) {
            (self.itself_rests, self.itself_fails) = (None, 0);
        }
    }

    /// The voice wasn't to blame but the connection, which was lost. It isn't
    /// let be for that, unless it was lost not long ago too.
    fn puts_up_with_loss(&mut self) -> bool {
        let is_rare = self
            .lost_at
            .is_none_or(|at| at.elapsed() >= LOST_AGAIN_AFTER);
        if is_rare {
            self.lost_at = Some(Instant::now());
            self.fails = self.fails.saturating_sub(1);
            self.rests = None;
        }
        is_rare
    }

    fn sound_of(&self, voice: &VoiceSpec, text: &str) -> Option<Audio> {
        let is_it = |of: &&(VoiceSpec, String, Audio)| of.0 == *voice && of.1 == text;
        self.sounds.iter().find(is_it).map(|of| of.2.clone())
    }

    fn keeps(&mut self, voice: &VoiceSpec, text: &str, sound: &Audio) {
        if sound.samples.len() <= MOST_KEPT {
            self.sounds.truncate(KEPT - 1);
            let sound = (voice.clone(), text.to_owned(), sound.clone());
            self.sounds.push_front(sound);
        }
    }

    /// `sound` follows what is heard already.
    fn hears(&mut self, sound: &Audio) {
        let now = Instant::now();
        let from = self.heard_until.map_or(now, |until| until.max(now));
        self.heard_until = Some(from + lasts(sound));
    }
}

/// What is known of the voices, and of what the agent is heard in.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
enum Known {
    #[default]
    Nothing,
    /// What the computer said the last time, if it ever did.
    Kept,
    /// It said so since the conversation began, or can't be asked now.
    Told,
}

pub struct Cloud {
    computer: Arc<dyn Computer>,
    /// What the agent's voice is kept under there.
    place: String,
    agent: String,
    /// The person was told that OpenAI hears what they say as they learn a
    /// language.
    may_send: bool,
    runtime: Handle,
    inside: Mutex<Inside>,
    lacks: watch::Sender<Option<Lacks>>,
    /// What is known of the voices isn't so any more.
    is_stale: Notify,
    known: watch::Sender<Known>,
    only_english: watch::Sender<Option<OnlyEnglish>>,
    /// The computer hears what the person said.
    is_hearing: watch::Sender<bool>,
    /// Until when it may, once the conversation is ending.
    hears_until: watch::Sender<Option<Instant>>,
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
    /// there under `place`. What a learner says is sent only if it `may_send`:
    /// they know that OpenAI hears it.
    pub fn begins(
        computer: Arc<dyn Computer>,
        place: String,
        agent: String,
        may_send: bool,
        runtime: Handle,
    ) -> Self {
        computer.reconnects(false);
        let cloud = Arc::new(Cloud {
            computer,
            place,
            agent,
            may_send,
            runtime,
            inside: Mutex::default(),
            lacks: watch::Sender::default(),
            is_stale: Notify::new(),
            known: watch::Sender::default(),
            only_english: watch::Sender::default(),
            is_hearing: watch::Sender::default(),
            hears_until: watch::Sender::default(),
        });
        let follows = Arc::clone(&cloud);
        let follows = async move {
            tokio::join!(
                follows.follows_choices(),
                follows.follows_key(),
                follows.follows(),
            );
        };
        Self {
            follows: cloud.runtime.spawn(follows),
            cloud,
        }
    }

    /// Why the built-in voice reads, now and each time that changes.
    pub fn lacks(&self) -> watch::Receiver<Option<Lacks>> {
        self.cloud.lacks.subscribe()
    }

    /// The computer that makes the voice.
    pub fn computer(&self) -> Uuid {
        self.cloud.computer.id()
    }

    /// The phone was held: what it was connected to may be long gone.
    pub fn wakes(&self) {
        self.cloud.computer.reconnects(true);
    }

    /// What was made isn't heard any more.
    pub fn falls_silent(&self) {
        self.cloud.inside().heard_until = None;
    }

    /// Whether the phone asked itself for the last reply's first sentence.
    pub fn made_itself(&self) -> Option<bool> {
        self.cloud.inside().made_itself.map(|(_, itself)| itself)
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
        made.map_err(|why| match why {
            Unmade::BuiltIn => SpeechError::NotAsked,
            why => SpeechError::Hub(why.to_string()),
        })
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
        tells(&self.lacks, lacks);
    }

    fn voice(&self) -> Option<VoiceSpec> {
        let inside = self.inside();
        let voices = inside.voices.as_ref();
        let voice =
            voices.and_then(|voices| voices.speaks(&self.place, &self.agent, &inside.choices));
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

    /// Who may be asked for a sentence of `reply` in `voice`; none where the
    /// built-in voice is to read it.
    fn ways(&self, reply: Option<Uuid>, voice: &VoiceSpec) -> Option<Ways> {
        let has_key = voice.provider == Provider::FishAudio && self.computer.has_key();
        let mut inside = self.inside();
        if reply.is_some() && inside.built_in == reply {
            return None;
        }
        inside.rests = inside.rests.filter(|rests| !rests.is_over());
        inside.itself_rests = inside.itself_rests.filter(|rests| !rests.is_over());
        let ways = Ways {
            itself: has_key && inside.itself_rests.is_none(),
            computer: inside.rests.is_none(),
        };
        if !ways.itself && !ways.computer {
            inside.built_in = reply;
            return None;
        }
        Some(ways)
    }

    async fn makes(
        self: &Arc<Self>,
        reply: Option<Uuid>,
        voice: &VoiceSpec,
        text: &str,
        is_wanted: &(dyn Fn() -> bool + Sync),
    ) -> Result<Audio, Unmade> {
        let Some(ways) = self.ways(reply, voice) else {
            return Err(Unmade::BuiltIn);
        };
        if !is_wanted() {
            return Err(Unmade::Unwanted);
        }
        let now = Instant::now();
        let silent_from = {
            let mut inside = self.inside();
            if let Some(sound) = inside.sound_of(voice, text) {
                inside.hears(&sound);
                return Ok(sound);
            }
            inside.heard_until.map_or(now, |until| until.max(now))
        };
        let within = (silent_from + SILENT_FOR - now).min(MADE_WITHIN);
        let unwanted = async {
            while is_wanted() {
                sleep(LOOKS_EVERY).await;
            }
        };
        // Why the phone itself couldn't, and whether the computer was asked.
        let itself: OnceLock<Why> = OnceLock::new();
        let asks_computer = AtomicBool::new(false);
        let is_unchecked = AtomicBool::new(false);
        // What was asked once more may have run out of time for that alone.
        let slow = || match is_unchecked.load(Ordering::Relaxed) {
            true => Why::PhoneUnchecked,
            false => Why::Slow,
        };
        let asked = async {
            if ways.itself {
                match self.asks_itself(voice, text, within, ways).await {
                    Ok(sound) => return Ok(sound),
                    Err(why) => _ = itself.set(why),
                }
            }
            if !ways.computer {
                let why = itself.get().copied();
                return Err(Unmade::Lacks(why.unwrap_or(Why::Unavailable)));
            }
            asks_computer.store(true, Ordering::Relaxed);
            tokio::select! {
                biased;
                () = self.computer.left() => Err(Unmade::Lacks(Why::NotConnected)),
                made = self.whole(text, &is_unchecked) => made,
            }
        };
        let made = tokio::select! {
            biased;
            () = unwanted => {
                if silent_from.elapsed() < SLOW_AFTER {
                    return Err(Unmade::Unwanted);
                }
                tracing::warn!("a voice was waited for until the person broke in");
                Err(Unmade::Lacks(slow()))
            }
            made = timeout(within, asked) => {
                made.unwrap_or_else(|_| Err(Unmade::Lacks(slow())))
            }
        };
        let by_computer = asks_computer.load(Ordering::Relaxed);
        let itself = itself.get().copied();
        match &made {
            Ok(sound) => {
                {
                    let mut inside = self.inside();
                    match by_computer {
                        true => (inside.rests, inside.fails) = (None, 0),
                        false => (inside.itself_rests, inside.itself_fails) = (None, 0),
                    }
                    if inside.made_itself.is_none_or(|(last, _)| last != reply) {
                        inside.made_itself = Some((reply, !by_computer));
                    }
                    inside.keeps(voice, text, sound);
                    if is_wanted() {
                        inside.hears(sound);
                    }
                }
                self.says(None);
            }
            Err(Unmade::Unwanted | Unmade::BuiltIn | Unmade::Refused) => {}
            Err(Unmade::OnPhone) => {
                self.inside().built_in = reply;
                self.is_stale.notify_one();
            }
            Err(Unmade::TooOld) => self.knows(None),
            // The computer isn't there, or wasn't asked: what the phone met
            // itself is why, where anything can be done about that.
            &Err(Unmade::Lacks(why))
                if !by_computer || (why == Why::NotConnected && itself.is_some()) =>
            {
                {
                    let mut inside = self.inside();
                    inside.built_in = reply;
                    if itself.is_none() {
                        inside.itself_rests_after(why);
                    }
                }
                let why = match itself {
                    Some(Why::Unavailable) if by_computer => why,
                    itself => itself.unwrap_or(why),
                };
                self.says(Some(Lacks {
                    why,
                    provider: Some(voice.provider.name()),
                }));
            }
            // It had only what the phone itself left of the time.
            &Err(Unmade::Lacks(Why::Slow)) if itself == Some(Why::Slow) => {
                let rests = Some(Rests::Until(Instant::now() + UNCHECKED_RESTS));
                {
                    let mut inside = self.inside();
                    inside.built_in = reply;
                    inside.rests = rests;
                }
                let lacks = Lacks {
                    why: Why::Slow,
                    provider: Some(voice.provider.name()),
                };
                let checks = Arc::clone(self).checks(lacks, rests);
                self.runtime.spawn(checks);
            }
            &Err(Unmade::Lacks(why)) => {
                let rests = {
                    let mut inside = self.inside();
                    inside.built_in = reply;
                    inside.rests_after(why);
                    inside.rests
                };
                let lacks = Lacks {
                    why,
                    provider: Some(voice.provider.name()),
                };
                match why {
                    Why::Slow => {
                        let checks = Arc::clone(self).checks(lacks, rests);
                        self.runtime.spawn(checks);
                    }
                    _ => self.says(Some(lacks)),
                }
            }
        }
        made
    }

    /// The sound of `text` from the voice's provider itself, in as much of the
    /// time `within` which it is to be made as the computer, if it may be asked
    /// too, doesn't need.
    async fn asks_itself(
        &self,
        voice: &VoiceSpec,
        text: &str,
        within: Duration,
        ways: Ways,
    ) -> Result<Audio, Why> {
        let text = without_directions(text);
        let text = text.trim();
        if text.is_empty() {
            return Ok(silence());
        }
        let is_there = ways.computer && self.computer.left().now_or_never().is_none();
        let within = match is_there {
            true => within.saturating_sub(LEFT_FOR_COMPUTER),
            false => within,
        };
        let says = self.computer.says_itself(Words {
            model: voice.model.clone(),
            voice: voice.voice.clone(),
            speed: voice.speed,
            text: text.to_owned(),
        });
        let made = match timeout(within, says).await {
            Ok(Ok(answer)) => sound_of(text, &answer),
            Ok(Err(why)) => Err(Why::from(why)),
            Err(_) => Err(Why::Slow),
        };
        if let Err(why) = &made {
            tracing::info!(?why, "the phone had no voice by itself");
            self.inside().itself_rests_after(*why);
            if *why == Why::NoAccess {
                self.computer.asks_for_key();
            }
        }
        made
    }

    /// Tells why a voice that `lacks` didn't come in time, unless it `rests`
    /// otherwise by then. The connection may have been lost, even without the
    /// phone knowing: then it is made anew.
    async fn checks(self: Arc<Self>, lacks: Lacks, rests: Option<Rests>) {
        let stands = self.stands().await;
        let why = {
            let mut inside = self.inside();
            if inside.rests != rests {
                return;
            }
            match stands {
                Stands::There => lacks.why,
                Stands::Gone | Stands::Dead if inside.puts_up_with_loss() => Why::NotConnected,
                Stands::Gone | Stands::Dead => Why::ComputerSilent,
            }
        };
        if stands == Stands::Dead {
            self.computer.reconnects(true);
        }
        self.says(Some(Lacks { why, ..lacks }));
    }

    async fn stands(&self) -> Stands {
        let mut left = self.computer.left();
        let heard = self.computer.heard();
        let answers = self.computer.ask("GET", VOICES.to_owned(), None);
        let answer = tokio::select! {
            biased;
            () = &mut left => return Stands::Gone,
            answer = timeout(ANSWERS_WITHIN, answers) => answer,
        };
        match answer {
            Ok(Ok(_)) => Stands::There,
            Ok(Err(_)) => match timeout(GONE_WITHIN, left).await {
                Ok(()) => Stands::Gone,
                Err(_) => Stands::There,
            },
            Err(_) if self.computer.heard() != heard => Stands::There,
            Err(_) => Stands::Dead,
        }
    }

    /// All of `text` in one voice, or none of it. Where the computer couldn't
    /// check the phone, which `is_unchecked` then tells, it is asked once more.
    async fn whole(&self, text: &str, is_unchecked: &AtomicBool) -> Result<Audio, Unmade> {
        let mut whole: Option<Audio> = None;
        for part in parts(text) {
            let mut made = self.asks(part).await;
            if matches!(made, Err(Unmade::Lacks(Why::PhoneUnchecked)))
                && !is_unchecked.swap(true, Ordering::Relaxed)
            {
                sleep(CHECKED_AFTER).await;
                made = self.asks(part).await;
            }
            let Some(made) = made? else {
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
        let Ok(answer) = asked.await else {
            let gone = timeout(GONE_WITHIN, self.computer.left()).await;
            return Err(Unmade::Lacks(match gone {
                Ok(()) => Why::NotConnected,
                Err(_) => Why::ComputerSilent,
            }));
        };
        if answer.status == 200 {
            return sound_of(text, &answer).map(Some).map_err(Unmade::Lacks);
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
            "unavailable" => Unmade::Lacks(Why::Unavailable),
            "phone_unavailable" => Unmade::Lacks(Why::PhoneUnchecked),
            "phone_removed" => Unmade::Lacks(Why::PhoneRemoved),
            "phone_not_allowed" => Unmade::Lacks(Why::PhoneNotAllowed),
            "" if answer.status == 404 => Unmade::TooOld,
            _ => Unmade::Lacks(Why::ComputerSilent),
        })
    }

    /// Knows what the person chose from the moment they do, whether or not the
    /// computer is there to take it.
    async fn follows_choices(&self) {
        let mut chosen = self.computer.chosen();
        loop {
            let of = Arc::clone(&self.computer);
            let choices = spawn_blocking(move || of.choices()).await;
            match choices.map_err(|why| why.to_string()).flatten() {
                Ok(choices) => {
                    let choices = choices.as_deref().and_then(read);
                    self.are_untaken(choices.unwrap_or_default());
                }
                Err(why) => tracing::warn!(error = %why, "the voices chosen can't be read"),
            }
            if chosen.changed().await.is_err() {
                return;
            }
        }
    }

    /// The phone may ask itself again once its key is another.
    async fn follows_key(&self) {
        let mut changed = self.computer.key_changed();
        while changed.changed().await.is_ok() {
            self.inside().may_ask_itself();
        }
    }

    /// One that the computer took, or refused, counts until it said how its
    /// voices are since: else the voice before would be back for a moment.
    fn are_untaken(&self, untaken: Choices) {
        let is_any_settled = {
            let mut inside = self.inside();
            inside.choices = untaken.over(&inside.choices);
            inside.untaken = untaken;
            inside.changes += 1;
            inside.choices != inside.untaken
        };
        if is_any_settled {
            self.is_stale.notify_one();
        }
    }

    /// Hears from the computer how its voices stand, for as long as it is let.
    async fn follows(&self) {
        let of = Arc::clone(&self.computer);
        let kept = spawn_blocking(move || of.voices()).await;
        match kept.map_err(|why| why.to_string()).flatten() {
            Ok(kept) => {
                self.knows(kept.as_deref().and_then(read));
                self.inside().said = kept;
            }
            Err(why) => tracing::warn!(error = %why, "the voices last known can't be read"),
        }
        self.known.send_replace(Known::Kept);
        loop {
            match self.computer.connect(SOCKET.to_owned()).await {
                Ok(wire) => self.hears(wire).await,
                Err(why) => tracing::debug!(%why, "the voices' computer isn't connected"),
            }
            self.offers_hearing(false);
            self.known.send_replace(Known::Told);
            sleep(AGAIN_AFTER).await;
        }
    }

    async fn hears(&self, mut wire: Wire) {
        let mut reads: Option<Coming<Option<Read>>> = None;
        let mut unread = 0;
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
                    if kind == "hello" {
                        self.offers_hearing(features.iter().any(|has| has == learner::FEATURE));
                        // It may have changed since the phone connected.
                        if features.iter().any(|has| has == KEY_FEATURE) {
                            self.computer.asks_for_key();
                        }
                    }
                    match kind.as_str() {
                        "hello" if features.iter().any(|has| has == FEATURE) => {
                            reads = Some(self.reads(Duration::ZERO));
                        }
                        "hello" => {
                            reads = None;
                            self.knows(None);
                            self.known.send_replace(Known::Told);
                        }
                        "voices_changed" => {
                            self.inside().are_changed = true;
                            self.computer.asks_for_key();
                            reads = Some(self.reads(Duration::ZERO));
                        }
                        _ => {}
                    }
                }
                () = self.is_stale.notified() => reads = Some(self.reads(Duration::ZERO)),
                read = read => match read {
                    Some(read) => {
                        (reads, unread) = (None, 0);
                        self.are(read);
                    }
                    None => {
                        let doubled = 1 << unread.min(MOST_AGAIN);
                        unread += 1;
                        reads = Some(self.reads(AGAIN_AFTER * doubled));
                    }
                }
            }
        }
    }

    /// The voices as the computer has them, asked for `after` a while.
    fn reads(&self, after: Duration) -> Coming<Option<Read>> {
        let changes = self.inside().changes;
        let computer = Arc::clone(&self.computer);
        Box::pin(async move {
            sleep(after).await;
            let answer = computer.ask("GET", VOICES.to_owned(), None).await.ok()?;
            let said = String::from_utf8(answer.body.to_vec()).ok()?;
            let voices = read(&said).filter(|_| answer.status == 200)?;
            Some(Read {
                said,
                voices,
                changes,
            })
        })
    }

    fn knows(&self, voices: Option<Voices>) {
        let is_none = voices.is_none();
        self.inside().voices = voices;
        if is_none {
            self.says(None);
        }
        self.tells_only_english();
    }

    /// The computer is there, and says what its voices are. Where something of
    /// them changed, the agent's is asked for again at once.
    fn are(&self, read: Read) {
        let Read {
            said,
            voices,
            changes,
        } = read;
        let (is_new, may_be_had) = {
            let mut inside = self.inside();
            if inside.changes == changes {
                inside.choices = inside.untaken.clone();
            }
            inside.voices = Some(voices);
            inside.learner.is_said = true;
            let is_new = inside.said.as_ref() != Some(&said);
            let is_changed = std::mem::take(&mut inside.are_changed) || is_new;
            if is_changed {
                inside.learner.is_changed();
                inside.may_ask_itself();
            }
            let may_be_had = is_changed && inside.rests != Some(Rests::Over);
            if may_be_had {
                (inside.rests, inside.fails) = (None, 0);
            }
            (is_new, may_be_had)
        };
        let was_away = |lacks: Lacks| lacks.why == Why::NotConnected;
        if may_be_had || self.lacks.borrow().is_some_and(was_away) {
            self.says(None);
        }
        self.tells_only_english();
        self.known.send_replace(Known::Told);
        if is_new {
            self.inside().said = Some(said.clone());
            self.keeps(said);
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

/// Says `now` of `what`, if that is new.
fn tells<T: PartialEq>(what: &watch::Sender<T>, now: T) {
    what.send_if_modified(|said| {
        let differs = *said != now;
        *said = now;
        differs
    });
}

fn read<T: DeserializeOwned>(voices: &str) -> Option<T> {
    serde_json::from_str(voices)
        .inspect_err(|why| tracing::warn!(error = %why, "the voices can't be read"))
        .ok()
}

/// What `answer` has `text` heard as.
fn sound_of(text: &str, answer: &Answer) -> Result<Audio, Why> {
    match decode(answer.body.to_vec(), answer.content_type.as_deref()) {
        Ok(sound) if is_cut_short(text, &sound) => {
            tracing::warn!("a voice's sound is much too short for its words");
            Err(Why::Unavailable)
        }
        Ok(sound) => Ok(sound),
        Err(error) => {
            tracing::warn!(%error, "a voice's sound can't be played");
            Err(Why::Unavailable)
        }
    }
}

fn lasts(sound: &Audio) -> Duration {
    Duration::from_secs_f64(sound.samples.len() as f64 / f64::from(sound.rate.max(1)))
}

fn is_cut_short(text: &str, sound: &Audio) -> bool {
    let words = without_directions(text).split_whitespace().count();
    words >= FEW_WORDS && lasts(sound).as_secs_f64() < words as f64 / WORDS_A_SECOND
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
