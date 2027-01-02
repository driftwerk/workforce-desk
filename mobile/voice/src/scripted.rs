//! A phone's sound, ears and voice that do as a test has them do.

use std::collections::VecDeque;
use std::future::pending;
use std::pin::Pin;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use desk_mobile_core::{Unanswered, Unspoken, Why as Away, Wire, Words};
use desk_mobile_models::Unheld;
use desk_mobile_sound::{Done, Ended, Hears, Route, State, Why};
use desk_mobile_talk::{Answer, Coming, Way};
use desk_voice::conversation::Timing;
use desk_voice::resample::SPEECH_RATE;
use desk_voice::speech::{Ears, Listener, LocalSpeech, Sound as Heard};
use desk_voice::{Audio, Cascade, Hearing, Pace, VoiceEvents};
use eyre::Result;
use serde_json::{Value, json};
use tokio::sync::{mpsc, oneshot, watch};
use tokio::time::sleep;
use uuid::Uuid;

use crate::Sound;
use crate::engine::{Knows, Opens, assembles};

pub const RATE: u32 = SPEECH_RATE;
/// 20 ms, as the phone's microphone gives it.
pub const BLOCK: usize = RATE as usize / 50;
pub const LOUD: f32 = 0.3;
/// How much speech there is before it is reported, as with the real ears.
const LATE: usize = RATE as usize * 28 / 100;
/// What the ears break down on.
pub const BREAKS: &str = "breaks";
/// What they need three and a half seconds for.
pub const TAKES_LONG: &str = "It went on for a minute.";

pub fn running() -> State {
    State::Running {
        route: Route::Wired,
        hears_desk: false,
        muted: false,
        music_stays_low: false,
    }
}

/// Desk speaks by `route`, where the microphone hears it.
pub fn aloud(route: Route) -> State {
    State::Running {
        route,
        hears_desk: true,
        muted: false,
        music_stays_low: false,
    }
}

pub fn paused() -> State {
    State::Paused {
        why: Why::PhoneCall,
        needs_tap: false,
        muted: false,
    }
}

/// The microphone and the speaker. What is said is over once a test says so.
pub struct Phone {
    state: watch::Sender<State>,
    hears: Mutex<Option<Hears>>,
    said: Mutex<Vec<f32>>,
    plays: Mutex<VecDeque<Done>>,
    pub lag: Mutex<Duration>,
}

impl Phone {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            state: watch::Sender::new(running()),
            hears: Mutex::default(),
            said: Mutex::default(),
            plays: Mutex::default(),
            lag: Mutex::default(),
        })
    }

    /// The microphone hears `time` of sound as loud as `level`.
    pub fn hears(&self, level: f32, time: Duration) {
        let hears = self.hears.lock().unwrap();
        let hears = hears.as_ref().unwrap();
        for _ in 0..time.as_millis() / 20 {
            hears(&[level; BLOCK], RATE);
        }
    }

    pub fn is(&self, state: State) {
        self.state.send_replace(state);
    }

    pub fn is_now(&self) -> State {
        *self.state.borrow()
    }

    /// iOS takes the sound: what was being said is cut.
    pub fn pauses(&self) {
        self.is(paused());
        self.cuts();
    }

    fn cuts(&self) {
        let plays = std::mem::take(&mut *self.plays.lock().unwrap());
        plays.into_iter().for_each(|done| done(Ended::Cut));
    }

    /// How much it was given to say that hasn't ended.
    pub fn still_plays(&self) -> usize {
        self.plays.lock().unwrap().len()
    }

    /// What is being said ends; whether anything was.
    pub fn plays_out(&self) -> bool {
        let done = self.plays.lock().unwrap().pop_front();
        done.map(|done| done(Ended::Whole)).is_some()
    }

    /// The first sample of each thing it was given to say.
    pub fn said(&self) -> Vec<f32> {
        self.said.lock().unwrap().clone()
    }
}

impl Sound for Phone {
    fn state(&self) -> watch::Receiver<State> {
        self.state.subscribe()
    }

    fn hear(&self, hears: Hears) {
        *self.hears.lock().unwrap() = Some(hears);
    }

    fn say(&self, samples: &[f32], _rate: u32, done: Done) {
        if !matches!(self.is_now(), State::Running { .. }) {
            return done(Ended::Cut);
        }
        let mut said = self.said.lock().unwrap();
        said.push(samples[0]);
        self.plays.lock().unwrap().push_back(done);
    }

    fn stop(&self) {
        self.cuts();
    }

    fn lag(&self) -> Duration {
        *self.lag.lock().unwrap()
    }

    fn mute(&self, on: bool) {
        if let State::Running {
            route,
            hears_desk,
            music_stays_low,
            ..
        } = self.is_now()
        {
            self.is(State::Running {
                route,
                hears_desk,
                muted: on,
                music_stays_low,
            });
        }
    }

    fn carry_on(&self) {
        self.is(running());
    }

    fn end(&self) {
        self.state.send_replace(State::Off);
        *self.hears.lock().unwrap() = None;
        self.cuts();
    }
}

/// Hears a stretch of speech in whatever is loud, and makes of each what it is
/// told to.
pub struct ByLoudness {
    says: VecDeque<String>,
    speech: Vec<f32>,
    quiet: usize,
    in_speech: bool,
    /// How many samples they were given at once at most.
    most: Arc<AtomicUsize>,
}

impl ByLoudness {
    pub fn new(says: &[&str], most: &Arc<AtomicUsize>) -> Self {
        Self {
            says: says.iter().map(|says| says.to_string()).collect(),
            speech: Vec::new(),
            quiet: 0,
            in_speech: false,
            most: Arc::clone(most),
        }
    }
}

impl Ears for ByLoudness {
    fn feed(&mut self, samples: &[f32], out: &mut dyn FnMut(Heard)) {
        let is_loud = samples.iter().any(|sample| sample.abs() > LOUD / 2.0);
        if !is_loud && !self.in_speech {
            self.speech.clear();
            return;
        }
        self.speech.extend_from_slice(samples);
        if !self.in_speech && self.speech.len() >= LATE {
            self.in_speech = true;
            out(Heard::SpeechStarted);
        }
        self.quiet = if is_loud {
            0
        } else {
            self.quiet + samples.len()
        };
        let look = Pace::TALK.look.as_millis() as usize * RATE as usize / 1_000;
        if self.in_speech && self.quiet >= look {
            self.flush(out);
        }
    }

    fn flush(&mut self, out: &mut dyn FnMut(Heard)) {
        if std::mem::take(&mut self.in_speech) {
            out(Heard::Segment(std::mem::take(&mut self.speech)));
        }
    }

    fn set_names(&mut self, _names: &[String]) -> Result<()> {
        Ok(())
    }

    fn names(&self) -> &[String] {
        &[]
    }

    fn since_onset(&self, max: usize) -> Vec<f32> {
        self.speech[self.speech.len().saturating_sub(max)..].to_vec()
    }

    fn hears_speech(&self) -> bool {
        self.in_speech
    }

    fn reset(&mut self) {
        self.in_speech = false;
        self.speech.clear();
    }

    fn reset_spotter(&self) {}

    /// Of silence it makes out nothing.
    fn transcribe(&mut self, samples: &[f32], _hearing: Hearing) -> String {
        self.most.fetch_max(samples.len(), Ordering::SeqCst);
        if samples.iter().all(|sample| *sample == 0.0) {
            return String::new();
        }
        let says = match self.says.len() {
            0 | 1 => self.says.front().cloned().unwrap_or_default(),
            _ => self.says.pop_front().unwrap(),
        };
        assert_ne!(says, BREAKS, "as a test asked");
        if says == TAKES_LONG {
            std::thread::sleep(Duration::from_millis(3_500));
        }
        says
    }
}

/// Says the first sentence it is given as samples of 1, the next as 2, and so
/// on.
#[derive(Default)]
pub struct Reader {
    texts: Mutex<Vec<String>>,
    /// The voice and the speed the last was to be said in.
    last: Mutex<(Option<String>, Option<f32>)>,
}

impl Reader {
    /// The words of what `phone` was given to say, but for its tones.
    pub fn read(&self, phone: &Phone) -> Vec<String> {
        let texts = self.texts.lock().unwrap();
        let said = phone.said().into_iter().filter(|first| *first >= 1.0);
        said.map(|first| texts[first as usize - 1].clone())
            .collect()
    }

    pub fn last(&self) -> (Option<String>, Option<f32>) {
        self.last.lock().unwrap().clone()
    }
}

impl LocalSpeech for Reader {
    fn synthesize(&self, text: &str, voice: Option<&str>, speed: Option<f32>) -> Option<Audio> {
        *self.last.lock().unwrap() = (voice.map(str::to_owned), speed);
        let mut texts = self.texts.lock().unwrap();
        texts.push(text.to_owned());
        Some(Audio {
            samples: vec![texts.len() as f32; 100],
            rate: RATE,
        })
    }
}

/// A real voice on these, which hears `says`, its last again and again, as a
/// phone without the model for more than English does.
pub fn loads(
    says: &[&str],
    heard_in: Knows,
    reader: &Arc<Reader>,
    events: Arc<dyn VoiceEvents>,
    opens: Opens,
) -> Result<Cascade> {
    let ears = || ByLoudness::new(says, &Arc::default());
    let more = Err::<(), _>(Unheld::Missing);
    Ok(loads_with(ears, more, heard_in, reader, events, opens)?.0)
}

/// The same, which hears by `ears`, on a phone that has `more` than the model
/// for English.
pub fn loads_with<M>(
    ears: impl Fn() -> ByLoudness,
    more: Result<M, Unheld>,
    heard_in: Knows,
    reader: &Arc<Reader>,
    events: Arc<dyn VoiceEvents>,
    opens: Opens,
) -> Result<(Cascade, Option<M>)> {
    let listens = |hearing: Hearing, _: bool| -> Result<Listener> {
        let (timing, now) = (Timing::default(), Instant::now());
        let listener = Listener::with_ears(Box::new(ears()), timing, now);
        let mut listener = listener.with_pace(Pace::TALK);
        listener.set_claim_hearing(hearing);
        Ok(listener)
    };
    let kokoro = Arc::clone(reader) as Arc<dyn LocalSpeech>;
    let more = (move || more, drop);
    assembles(kokoro, heard_in, more, listens, events, opens)
}

/// What the next sentence asked of a computer comes to.
pub enum Comes {
    After(Duration),
    /// Once a test says so.
    When(oneshot::Receiver<()>),
    Refused(u16, &'static str),
    /// Sound that breaks off as it begins.
    Short,
    /// No answer, though it is connected.
    Lost,
    Never,
}

/// What the next sentence the phone asks for itself comes to.
pub enum Itself {
    After(Duration),
    Not(Unspoken),
    Never,
}

/// How loud the voice a computer makes is.
pub const OWN: f32 = 0.5;
/// How many samples it makes of each word.
pub const LENGTH: usize = RATE as usize / 10;

/// The id of the computer that makes them.
pub const SPEAKER: Uuid = Uuid::from_u128(7);

struct Speaks {
    has_feature: bool,
    /// It hears learners.
    has_hearing: bool,
    /// What it hears them say, and what the next sounds come to first.
    hears_as: String,
    hearing: VecDeque<Comes>,
    /// What it was given to hear.
    sounds: Vec<Vec<u8>>,
    /// After how long it says what its voices are. None while it answers
    /// nothing, though the phone takes it to be connected.
    answers_after: Option<Duration>,
    /// How many messages came from it.
    heard: u64,
    voices: Value,
    comes: VecDeque<Comes>,
    asked: Vec<String>,
    /// Whether the phone has its key, and how what it asks with that itself
    /// comes out: whole unless a test says otherwise.
    has_key: bool,
    itself: VecDeque<Itself>,
    said_itself: Vec<Words>,
    /// How often it was to be asked for its key.
    asked_for_key: usize,
    kept: Option<String>,
    choices: Option<String>,
    reconnects: Vec<bool>,
    line: Option<mpsc::Sender<String>>,
    /// How often it was asked for its voices.
    reads: usize,
}

/// A computer that makes voices, as a test has it do.
pub struct Computer {
    is_online: watch::Sender<bool>,
    chosen: watch::Sender<()>,
    key_changed: watch::Sender<()>,
    inside: Mutex<Speaks>,
}

/// `scout` of the computer itself has a voice of its own.
pub fn voices() -> Value {
    json!({
        "movedOver": true,
        "default": { "provider": "kokoro", "voice": "af_heart" },
        "agents": [{
            "place": "computer",
            "agent": "scout",
            "voice": { "provider": "fish_audio", "voice": "0123" },
            "speed": 1,
        }],
    })
}

/// 16-bit sound of one level, of so many `samples`.
fn sound(samples: usize) -> Vec<u8> {
    let sample = ((OWN * 32_768.0) as i16).to_le_bytes();
    let data = sample.repeat(samples);
    let long = |of: usize| u32::try_from(of).unwrap().to_le_bytes();
    let format = [1_u16, 1].map(u16::to_le_bytes).concat();
    let rates = [RATE, RATE * 2].map(u32::to_le_bytes).concat();
    let widths = [2_u16, 16].map(u16::to_le_bytes).concat();
    let parts: [&[u8]; 10] = [
        b"RIFF",
        &long(36 + data.len()),
        b"WAVEfmt ",
        &long(16),
        &format,
        &rates,
        &widths,
        b"data",
        &long(data.len()),
        &data,
    ];
    parts.concat()
}

impl Computer {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            is_online: watch::Sender::new(true),
            chosen: watch::Sender::default(),
            key_changed: watch::Sender::default(),
            inside: Mutex::new(Speaks {
                has_feature: true,
                has_hearing: true,
                hears_as: String::new(),
                hearing: VecDeque::new(),
                sounds: Vec::new(),
                answers_after: Some(Duration::ZERO),
                heard: 0,
                voices: voices(),
                comes: VecDeque::new(),
                asked: Vec::new(),
                has_key: false,
                itself: VecDeque::new(),
                said_itself: Vec::new(),
                asked_for_key: 0,
                kept: None,
                choices: None,
                reconnects: Vec::new(),
                line: None,
                reads: 0,
            }),
        })
    }

    fn inside(&self) -> MutexGuard<'_, Speaks> {
        self.inside.lock().unwrap()
    }

    /// Its Desk is from before it made voices for phones.
    pub fn is_old(&self) {
        self.inside().has_feature = false;
    }

    /// Its Desk is from before it heard learners.
    pub fn hears_nobody(&self) {
        self.inside().has_hearing = false;
    }

    pub fn hears_as(&self, text: &str) {
        self.inside().hears_as = text.to_owned();
    }

    /// What the next sound it is given to hear comes to.
    pub fn next_heard(&self, comes: Comes) {
        self.inside().hearing.push_back(comes);
    }

    /// The sounds it was given to hear, in turn.
    pub fn sounds(&self) -> Vec<Vec<u8>> {
        self.inside().sounds.clone()
    }

    pub fn answers_after(&self, after: Option<Duration>) {
        self.inside().answers_after = after;
    }

    /// A part of something comes from it.
    pub fn sends(&self) {
        self.inside().heard += 1;
    }

    pub fn has(&self, voices: Value) {
        self.inside().voices = voices;
    }

    pub fn next(&self, comes: Comes) {
        self.inside().comes.push_back(comes);
    }

    /// The phone gets its key, or another.
    pub fn gives_key(&self) {
        self.inside().has_key = true;
        self.key_changed.send_replace(());
    }

    pub fn next_itself(&self, itself: Itself) {
        self.inside().itself.push_back(itself);
    }

    /// What the phone asked for itself, in turn.
    pub fn said_itself(&self) -> Vec<Words> {
        self.inside().said_itself.clone()
    }

    pub fn asked_for_key(&self) -> usize {
        self.inside().asked_for_key
    }

    pub fn is_online(&self, is_online: bool) {
        self.is_online.send_replace(is_online);
        if !is_online {
            self.inside().line = None;
        }
    }

    pub async fn says(&self, kind: &str) {
        let line = self.inside().line.clone().unwrap();
        line.send(json!({ "type": kind }).to_string())
            .await
            .unwrap();
    }

    /// What it was asked to say, in turn.
    pub fn asked(&self) -> Vec<String> {
        self.inside().asked.clone()
    }

    pub fn kept(&self) -> Option<String> {
        self.inside().kept.clone()
    }

    pub fn keeps(&self, voices: &Value) {
        self.inside().kept = Some(voices.to_string());
    }

    /// The person chose what it hasn't taken yet.
    pub fn is_to_take(&self, choices: &Value) {
        self.inside().choices = Some(choices.to_string());
        self.chosen.send_replace(());
    }

    pub fn reads(&self) -> usize {
        self.inside().reads
    }

    /// Whether it was to be connected to anew, each time it was to be.
    pub fn reconnects(&self) -> Vec<bool> {
        self.inside().reconnects.clone()
    }

    fn answers(&self, target: &str, body: Option<String>) -> Comes {
        let mut inside = self.inside();
        if target != "/api/desk/voices/say" {
            assert_eq!(target, "/api/desk/voices");
            inside.reads += 1;
            return inside.answers_after.map_or(Comes::Never, Comes::After);
        }
        let body: Value = serde_json::from_str(&body.unwrap()).unwrap();
        assert_eq!(
            (&body["place"], &body["agent"]),
            (&json!("computer"), &json!("scout"))
        );
        inside.asked.push(body["text"].as_str().unwrap().to_owned());
        if inside.answers_after.is_none() {
            return Comes::Never;
        }
        inside
            .comes
            .pop_front()
            .unwrap_or(Comes::After(Duration::ZERO))
    }
}

/// The way to it.
pub struct At(pub Arc<Computer>);

impl Way for At {
    fn is_hub(&self) -> bool {
        false
    }

    fn connect(&self, target: String) -> Coming<Wire> {
        assert_eq!(target, "/ws/desk");
        if !*self.0.is_online.borrow() {
            return Box::pin(async { Err(Unanswered::new(Away::NeverLeft, "away")) });
        }
        let (tells, hears) = mpsc::channel(8);
        let (says, _) = mpsc::channel(8);
        let mut inside = self.0.inside();
        let features = [
            (inside.has_feature, "desk.phone_voices"),
            (inside.has_hearing, "desk.phone_hearing"),
            (true, "desk.phone_voice_key"),
        ];
        let features: Vec<_> = features
            .iter()
            .filter(|(has, _)| *has)
            .map(|(_, feature)| feature)
            .collect();
        let hello = json!({ "type": "hello", "features": features }).to_string();
        tells.try_send(hello).unwrap();
        inside.line = Some(tells);
        Box::pin(async {
            Ok(Wire {
                says,
                hears,
                closed: oneshot::channel().1,
            })
        })
    }

    fn ask(&self, method: &'static str, target: String, body: Option<String>) -> Coming<Answer> {
        let is_voices = method == "GET";
        let words = body.as_deref().map_or(0, |body| body.split(' ').count());
        let comes = self.0.answers(&target, body);
        let voices = self.0.inside().voices.to_string();
        Box::pin(async move {
            let answer = |status, kind: &str, body: Vec<u8>| Answer {
                status,
                content_type: Some(kind.to_owned()),
                body: body.into(),
            };
            let made = || answer(200, "audio/wav", sound(words * LENGTH));
            Ok(match comes {
                Comes::After(after) => {
                    sleep(after).await;
                    match is_voices {
                        true => answer(200, "application/json", voices.into()),
                        false => made(),
                    }
                }
                Comes::When(says_so) => {
                    let _ = says_so.await;
                    made()
                }
                Comes::Refused(status, code) => {
                    let refusal = json!({ "error": "No.", "code": code });
                    answer(status, "application/json", refusal.to_string().into())
                }
                Comes::Short => answer(200, "audio/wav", sound(LENGTH / 10)),
                Comes::Lost => return Err(Unanswered::new(Away::Unknown, "lost")),
                Comes::Never => pending().await,
            })
        })
    }
}

impl crate::Computer for At {
    fn id(&self) -> Uuid {
        SPEAKER
    }

    fn left(&self) -> Pin<Box<dyn Future<Output = ()> + Send>> {
        let mut is_online = self.0.is_online.subscribe();
        Box::pin(async move {
            let _ = is_online.wait_for(|is_online| !is_online).await;
        })
    }

    fn heard(&self) -> u64 {
        self.0.inside().heard
    }

    fn reconnects(&self, anew: bool) {
        self.0.inside().reconnects.push(anew);
    }

    fn voices(&self) -> Result<Option<String>, String> {
        Ok(self.0.kept())
    }

    fn keep_voices(&self, voices: &str) -> Result<(), String> {
        self.0.inside().kept = Some(voices.to_owned());
        Ok(())
    }

    fn choices(&self) -> Result<Option<String>, String> {
        Ok(self.0.inside().choices.clone())
    }

    fn chosen(&self) -> watch::Receiver<()> {
        self.0.chosen.subscribe()
    }

    fn has_key(&self) -> bool {
        self.0.inside().has_key
    }

    fn key_changed(&self) -> watch::Receiver<()> {
        self.0.key_changed.subscribe()
    }

    fn asks_for_key(&self) {
        self.0.inside().asked_for_key += 1;
    }

    fn says_itself(
        &self,
        words: Words,
    ) -> Pin<Box<dyn Future<Output = Result<Answer, Unspoken>> + Send>> {
        let count = words.text.split(' ').count();
        let comes = {
            let mut inside = self.0.inside();
            inside.said_itself.push(words);
            inside.itself.pop_front()
        };
        Box::pin(async move {
            match comes.unwrap_or(Itself::After(Duration::ZERO)) {
                Itself::After(after) => sleep(after).await,
                Itself::Not(why) => return Err(why),
                Itself::Never => pending().await,
            }
            Ok(Answer {
                status: 200,
                content_type: Some("audio/wav".to_owned()),
                body: sound(count * LENGTH).into(),
            })
        })
    }

    fn hear(&self, agent: &str, sound: Vec<u8>) -> Coming<Answer> {
        assert_eq!(agent, "scout");
        let (comes, text) = {
            let mut inside = self.0.inside();
            inside.sounds.push(sound);
            let comes = inside.hearing.pop_front();
            let comes = comes.unwrap_or(Comes::After(Duration::ZERO));
            (comes, inside.hears_as.clone())
        };
        Box::pin(async move {
            let answer = |status, body: Value| Answer {
                status,
                content_type: Some("application/json".to_owned()),
                body: body.to_string().into(),
            };
            match comes {
                Comes::After(after) => sleep(after).await,
                Comes::When(says_so) => {
                    let _ = says_so.await;
                }
                Comes::Refused(status, code) => {
                    return Ok(answer(status, json!({ "error": text, "code": code })));
                }
                Comes::Short => return Ok(answer(200, json!({ "text": [text] }))),
                Comes::Lost => return Err(Unanswered::new(Away::Unknown, "lost")),
                Comes::Never => pending().await,
            }
            Ok(answer(200, json!({ "text": text })))
        })
    }
}
