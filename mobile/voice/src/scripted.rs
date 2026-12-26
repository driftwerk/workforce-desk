//! A phone's sound, ears and voice that do as a test has them do.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use desk_mobile_sound::{Done, Ended, Hears, Mode, Route, State, Why};
use desk_voice::cascade::Voices;
use desk_voice::conversation::Timing;
use desk_voice::resample::SPEECH_RATE;
use desk_voice::speech::{Ears, Listener, LocalSpeech, Sound as Heard};
use desk_voice::{Audio, Cascade, Hearing, Pace, VoiceEvents};
use eyre::Result;
use tokio::sync::watch;

use crate::Sound;
use crate::engine::Opens;

pub const RATE: u32 = SPEECH_RATE;
/// 20 ms, as the phone's microphone gives it.
pub const BLOCK: usize = RATE as usize / 50;
pub const LOUD: f32 = 0.3;
/// How much speech there is before it is reported, as with the real ears.
const LATE: usize = RATE as usize * 28 / 100;
/// What the ears break down on.
pub const BREAKS: &str = "breaks";

pub fn running() -> State {
    State::Running {
        route: Route::Phone,
        hears_desk: false,
        muted: false,
        music_stays_low: false,
        mode: Mode::Standard,
    }
}

/// Heard and speaking by `by`, with the microphone in `to`.
pub fn running_by(by: Route, to: Mode) -> State {
    let mut now = running();
    if let State::Running { route, mode, .. } = &mut now {
        (*route, *mode) = (by, to);
    }
    now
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
        let mut now = self.is_now();
        if let State::Running { muted, .. } = &mut now {
            *muted = on;
            self.is(now);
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

    fn transcribe(&mut self, _samples: &[f32], _hearing: Hearing) -> String {
        let says = match self.says.len() {
            0 | 1 => self.says.front().cloned().unwrap_or_default(),
            _ => self.says.pop_front().unwrap(),
        };
        assert_ne!(says, BREAKS, "as a test asked");
        says
    }
}

/// Says the first sentence it is given as samples of 1, the next as 2, and so
/// on.
#[derive(Default)]
pub struct Reader(Mutex<Vec<String>>);

impl Reader {
    /// The words of what `phone` was given to say, but for its tones.
    pub fn read(&self, phone: &Phone) -> Vec<String> {
        let texts = self.0.lock().unwrap();
        let said = phone.said().into_iter().filter(|first| *first >= 1.0);
        said.map(|first| texts[first as usize - 1].clone())
            .collect()
    }
}

impl LocalSpeech for Reader {
    fn synthesize(&self, text: &str, _voice: Option<&str>, _speed: Option<f32>) -> Option<Audio> {
        let mut texts = self.0.lock().unwrap();
        texts.push(text.to_owned());
        Some(Audio {
            samples: vec![texts.len() as f32; 100],
            rate: RATE,
        })
    }
}

/// A real voice on these, which hears `says`, its last again and again.
pub fn loads(
    says: &[&str],
    reader: &Arc<Reader>,
    events: Arc<dyn VoiceEvents>,
    opens: Opens,
) -> Result<Cascade> {
    let ears = ByLoudness {
        says: says.iter().map(|says| says.to_string()).collect(),
        speech: Vec::new(),
        quiet: 0,
        in_speech: false,
    };
    let listener = Listener::with_ears(Box::new(ears), Timing::default(), Instant::now());
    let voices = Voices {
        kokoro: Arc::clone(reader) as Arc<dyn LocalSpeech>,
        cloud: None,
    };
    Cascade::with_listener(listener.with_pace(Pace::TALK), voices, events, opens)
}
