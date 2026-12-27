//! The local cascade engine: VAD → keyword spotting → ASR in; speech out in
//! the agent's voice (Kokoro on this computer, or a cloud voice through the
//! hub), on two threads. The listener thread owns the models and the
//! conversation; the speaker thread synthesises sentence by sentence so long
//! answers start playing quickly, and stops the moment the user talks over it.

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use desk_words::sentences;
use eyre::Result;

use crate::conversation::{ListenMode, Timing};
use crate::decode::Audio;
use crate::hub::{CloudSpeech, SpeechError};
use crate::personal::Thresholds;
use crate::resample::{Resampler, SPEECH_RATE};
use crate::speech::{Heard, Listener, LocalSpeech};
use crate::voices::{Hearing, Member, Provider, VoiceSpec};
use crate::{
    AudioIn, Made, Models, SharedAudioOut, StopReason, VoiceEngine, VoiceEvents, VoiceState, Who,
};

enum Input {
    /// From the microphone, and when.
    Audio(Vec<f32>, u32, Instant),
    Names(Vec<String>),
    /// What each roster name hears in.
    Hearings(HashMap<String, Hearing>),
    /// What the conversation holding the microphone hears in.
    ClaimHearing(Hearing),
    /// A model may have been fetched since: load what's wanted.
    LoadHearings,
    /// Record for the app, heard as this.
    CaptureStart(Hearing),
    /// Stop recording; what was said goes back if kept.
    CaptureEnd {
        keep: bool,
        reply: Sender<Option<String>>,
    },
    Mode(ListenMode),
    /// Whether only the person is heard, and how that is judged.
    Judging(Option<Thresholds>),
    PushToTalk(bool),
    /// Push-to-talk ends, and what was held isn't wanted.
    LetGo,
    /// No more audio comes for now: what is being said is whole.
    CutOff,
    Speak {
        speech: Speech,
        meanwhile: bool,
    },
    StopSpeaking,
    /// A sentence of it has gone to the speaker.
    Playing {
        generation: u64,
        job: u64,
        text: String,
        made: Option<Made>,
    },
    /// The speaker has finished one.
    Played {
        generation: u64,
    },
    Spoken {
        generation: u64,
        job: u64,
    },
    Shutdown,
}

/// What to say: text in a voice, or audio already made.
enum Speech {
    Text(String, By),
    Audio(Audio),
}

/// Whose voice says something: this one, or Kokoro's own for none.
#[derive(Clone)]
struct By {
    voice: Option<VoiceSpec>,
    /// What makes a cloud voice, where that isn't [`Voices::cloud`].
    cloud: Option<Arc<dyn CloudSpeech>>,
}

impl From<Option<VoiceSpec>> for By {
    fn from(voice: Option<VoiceSpec>) -> Self {
        Self { voice, cloud: None }
    }
}

impl Speech {
    fn words(&self) -> &str {
        match self {
            Speech::Text(text, _) => text,
            Speech::Audio(_) => "",
        }
    }
}

struct Job {
    speech: Speech,
    generation: u64,
    id: u64,
}

/// Something given to be said, until it has been.
struct Given {
    id: u64,
    plays: bool,
    /// How the first of it was made.
    made: Option<Made>,
    /// It was told to have begun.
    is_told: bool,
    is_over: bool,
}

/// How the cascade speaks: Kokoro here, cloud voices through the hub.
pub struct Voices {
    pub kokoro: Arc<dyn LocalSpeech>,
    pub cloud: Option<Arc<dyn CloudSpeech>>,
}

pub struct Cascade {
    tx: Sender<Input>,
    state: Arc<Mutex<VoiceState>>,
    threads: Vec<JoinHandle<()>>,
}

const TICK: Duration = Duration::from_millis(100);

impl Cascade {
    /// Loads the listening models, then opens audio with `open`, which is
    /// handed the callback microphone samples go to.
    pub fn start(
        models: &Models,
        voices: Voices,
        events: Arc<dyn VoiceEvents>,
        open: impl FnOnce(AudioIn) -> Result<SharedAudioOut>,
    ) -> Result<Self> {
        let listener = Listener::new(models, Timing::default(), Instant::now())?;
        Self::with_listener(listener, voices, events, open)
    }

    /// [`start`](Self::start), on a listener already made.
    pub fn with_listener(
        listener: Listener,
        voices: Voices,
        events: Arc<dyn VoiceEvents>,
        open: impl FnOnce(AudioIn) -> Result<SharedAudioOut>,
    ) -> Result<Self> {
        let (tx, rx) = channel();
        let audio_tx = tx.clone();
        let out = open(Box::new(move |samples, rate| {
            let _ = audio_tx.send(Input::Audio(samples.to_vec(), rate, Instant::now()));
        }))?;
        let generation = Arc::new(AtomicU64::new(0));
        let (jobs_tx, jobs_rx) = channel();
        let state = Arc::new(Mutex::new(VoiceState::Listening { conversation: None }));
        events.state(&VoiceState::Listening { conversation: None });

        let speaking = {
            let mouth = Mouth {
                voices,
                out: out.clone(),
                generation: generation.clone(),
                tx: tx.clone(),
                events: events.clone(),
            };
            std::thread::Builder::new()
                .name("voice-speaker".into())
                .spawn(move || mouth.run(&jobs_rx))?
        };
        let listening = {
            let worker = Worker {
                listener,
                resampler: None,
                out,
                events,
                state: state.clone(),
                generation,
                jobs: jobs_tx,
                given: VecDeque::new(),
                jobs_given: 0,
                replying: false,
            };
            std::thread::Builder::new()
                .name("voice-listener".into())
                .spawn(move || worker.run(&rx))?
        };
        Ok(Self {
            tx,
            state,
            threads: vec![listening, speaking],
        })
    }

    fn send(&self, input: Input) {
        let _ = self.tx.send(input);
    }

    fn say(&self, speech: Speech, meanwhile: bool) {
        self.send(Input::Speak { speech, meanwhile });
    }

    /// Says `text` in `voice` (Kokoro's default when `None`).
    pub fn speak(&self, text: String, voice: Option<VoiceSpec>) {
        self.say(Speech::Text(text, voice.into()), false);
    }

    /// Says `text` in `voice`, which `cloud` makes if it is a cloud voice.
    pub fn speak_by(&self, text: String, voice: VoiceSpec, cloud: Arc<dyn CloudSpeech>) {
        let by = By {
            voice: Some(voice),
            cloud: Some(cloud),
        };
        self.say(Speech::Text(text, by), false);
    }

    /// Says `text` while the reply to what was asked is still to come: once
    /// it's said, the conversation goes on waiting for that reply.
    pub fn say_meanwhile(&self, text: String, voice: Option<VoiceSpec>) {
        self.say(Speech::Text(text, voice.into()), true);
    }

    /// Listens this way from now on: by name, or for the one conversation
    /// that holds the microphone (see [`ListenMode`]).
    pub fn set_mode(&self, mode: ListenMode) {
        self.send(Input::Mode(mode));
    }

    /// Hears only the person from now on, or with none everyone: see
    /// [`Listener::set_judging`].
    pub fn set_judging(&self, judging: Option<Thresholds>) {
        self.send(Input::Judging(judging));
    }

    /// Ends what is being said now, for one who gives it no more audio: its
    /// turn is over, whatever it breaks off on.
    pub fn cut_off(&self) {
        self.send(Input::CutOff);
    }

    /// Ends push-to-talk, and drops what was held.
    pub fn let_go(&self) {
        self.send(Input::LetGo);
    }

    /// Whether it still listens and speaks: a fault in either ends that for good.
    pub fn is_running(&self) -> bool {
        !self.threads.iter().any(JoinHandle::is_finished)
    }

    /// Ends it once it did all it was given; whether it could, with no fault.
    pub fn finish(mut self) -> bool {
        self.shuts_down()
    }

    fn shuts_down(&mut self) -> bool {
        self.send(Input::Shutdown);
        let ends: Vec<_> = self.threads.drain(..).map(JoinHandle::join).collect();
        ends.iter().all(Result::is_ok)
    }

    /// What the conversation holding the microphone hears in.
    pub fn set_claim_hearing(&self, hearing: Hearing) {
        self.send(Input::ClaimHearing(hearing));
    }

    /// Loads whatever the hearings wanted that has been fetched since.
    pub fn load_hearings(&self) {
        self.send(Input::LoadHearings);
    }

    /// Records what's said for the app, heard as `hearing`, until
    /// [`finish_capture`](Self::finish_capture): none of it reaches an agent.
    /// Whatever is being said stops.
    pub fn start_capture(&self, hearing: Hearing) {
        self.send(Input::CaptureStart(hearing));
    }

    /// Ends the recording. What was said comes back on the receiver if
    /// `keep` and anything was; `None` otherwise.
    pub fn finish_capture(&self, keep: bool) -> Receiver<Option<String>> {
        let (reply, rx) = channel();
        self.send(Input::CaptureEnd { keep, reply });
        rx
    }
}

impl VoiceEngine for Cascade {
    fn set_roster(&self, roster: Vec<Member>) {
        let hearings = roster.iter().map(|m| (m.name.clone(), m.hears)).collect();
        self.send(Input::Names(roster.into_iter().map(|m| m.name).collect()));
        self.send(Input::Hearings(hearings));
    }

    fn push_to_talk(&self, pressed: bool) {
        self.send(Input::PushToTalk(pressed));
    }

    fn play(&self, audio: Audio) {
        self.say(Speech::Audio(audio), false);
    }

    fn stop_speaking(&self) {
        self.send(Input::StopSpeaking);
    }

    /// The cascade answers by speaking, so no request of its own carries a
    /// call id; a stray result has nothing to go to.
    fn tool_result(&self, call_id: String, _text: String) {
        tracing::debug!(call_id, "the on-device engine has no pending calls");
    }

    fn state(&self) -> VoiceState {
        self.state
            .lock()
            .map(|s| s.clone())
            .unwrap_or(VoiceState::Off)
    }
}

impl Drop for Cascade {
    fn drop(&mut self) {
        self.shuts_down();
    }
}

struct Worker {
    listener: Listener,
    resampler: Option<Resampler>,
    out: SharedAudioOut,
    events: Arc<dyn VoiceEvents>,
    state: Arc<Mutex<VoiceState>>,
    generation: Arc<AtomicU64>,
    jobs: Sender<Job>,
    given: VecDeque<Given>,
    jobs_given: u64,
    /// What's being said includes a reply, not only things said meanwhile.
    replying: bool,
}

impl Worker {
    fn run(mut self, rx: &Receiver<Input>) {
        loop {
            match rx.recv_timeout(TICK) {
                Ok(Input::Shutdown) | Err(RecvTimeoutError::Disconnected) => break,
                Ok(input) => self.handle(input),
                Err(RecvTimeoutError::Timeout) => {}
            }
            self.listener.tick(Instant::now());
            self.publish(self.listener.state());
        }
        if !self.given.is_empty() {
            tracing::info!(reason = "engine stopped", "voice: speech stopped");
        }
        self.generation.fetch_add(1, Ordering::SeqCst);
        self.out.stop();
    }

    fn handle(&mut self, input: Input) {
        let now = Instant::now();
        match input {
            Input::Audio(samples, rate, at) => {
                level(&samples, rate);
                let resampler = match &mut self.resampler {
                    Some(r) if r.from_rate() == rate => r,
                    slot => slot.insert(Resampler::new(rate, SPEECH_RATE)),
                };
                let samples = resampler.process(&samples);
                self.listener.set_behind(now.duration_since(at));
                self.listen(|l, out| l.feed(&samples, now, out));
            }
            Input::Names(names) => {
                if let Err(e) = self.listener.set_names(&names) {
                    tracing::warn!("voice: {e:#}");
                }
            }
            Input::Hearings(hearings) => self.listener.set_hearings(hearings),
            Input::ClaimHearing(hearing) => self.listener.set_claim_hearing(hearing),
            Input::LoadHearings => self.listener.load_hearings(),
            Input::CaptureStart(hearing) => {
                if self.listener.start_capture(hearing, now) {
                    self.silence(StopReason::PushToTalk);
                }
            }
            Input::CaptureEnd { keep, reply } => {
                if keep {
                    set_state(&self.state, &*self.events, VoiceState::Transcribing);
                }
                let mut said = None;
                self.listen(|l, out| said = l.finish_capture(keep, now, out));
                let _ = reply.send(said);
            }
            Input::Mode(mode) => self.listener.set_mode(mode, now),
            Input::Judging(judging) => self.listen(|l, out| l.set_judging(judging, now, out)),
            Input::PushToTalk(true) => {
                if self.listener.start_push_to_talk(now) {
                    self.silence(StopReason::PushToTalk);
                }
            }
            Input::PushToTalk(false) => self.listen(|l, out| l.finish_push_to_talk(now, out)),
            Input::LetGo => self.listen(|l, out| l.drop_push_to_talk(now, out)),
            Input::CutOff => self.listen(|l, out| l.cut_off(now, out)),
            Input::Speak { speech, meanwhile } => {
                self.jobs_given += 1;
                let id = self.jobs_given;
                self.given.push_back(Given {
                    id,
                    plays: false,
                    made: None,
                    is_told: false,
                    is_over: false,
                });
                self.replying |= !meanwhile;
                tracing::info!(chars = speech.words().len(), "voice: speaking");
                self.listener.set_lag(self.out.lag());
                self.listener.speaking();
                let generation = self.generation.load(Ordering::SeqCst);
                let _ = self.jobs.send(Job {
                    speech,
                    generation,
                    id,
                });
            }
            Input::StopSpeaking => {
                if !self.given.is_empty() {
                    self.silence(StopReason::Asked);
                }
                self.listener.spoken(now, true);
            }
            Input::Playing {
                generation,
                job,
                text,
                made,
            } => {
                if generation == self.generation.load(Ordering::SeqCst) {
                    self.listener.playing(&text);
                    self.follow(job, |given| {
                        if !std::mem::replace(&mut given.plays, true) {
                            given.made = made;
                        }
                    });
                }
            }
            Input::Played { generation } => {
                if generation == self.generation.load(Ordering::SeqCst) {
                    self.listener.played();
                }
            }
            Input::Spoken { generation, job } => {
                if generation == self.generation.load(Ordering::SeqCst) && !self.given.is_empty() {
                    self.follow(job, |given| given.is_over = true);
                    if self.given.is_empty() {
                        tracing::info!("voice: speech finished");
                        let replied = std::mem::take(&mut self.replying);
                        self.listener.spoken(now, replied);
                    }
                }
            }
            Input::Shutdown => {}
        }
    }

    /// Notes how `job` goes, and tells what has begun and been said since, in
    /// the order it was given: one with no sound of its own is over before
    /// those ahead of it.
    fn follow(&mut self, job: u64, goes: impl FnOnce(&mut Given)) {
        if let Some(given) = self.given.iter_mut().find(|g| g.id == job) {
            goes(given);
        }
        while let Some(first) = self.given.front_mut() {
            if first.plays && !std::mem::replace(&mut first.is_told, true) {
                self.events.playing(first.made);
            }
            if !first.is_over {
                return;
            }
            self.events.said();
            self.given.pop_front();
        }
    }

    /// Runs the listener, acting on what it hears as it hears it: barge-in
    /// must not wait for a transcription to finish.
    fn listen(&mut self, f: impl FnOnce(&mut Listener, &mut dyn FnMut(Heard))) {
        let (state, events, out, generation) =
            (&self.state, &*self.events, &self.out, &*self.generation);
        let (given, replying) = (&mut self.given, &mut self.replying);
        f(&mut self.listener, &mut |h| match h {
            Heard::BargeIn => {
                stop(out, generation, events, given, StopReason::BargeIn);
                *replying = false;
            }
            Heard::Speaking(speaking) => events.hearing(speaking),
            Heard::Transcribing => set_state(state, events, VoiceState::Transcribing),
            Heard::Early(text) => events.early(&text),
            Heard::Unclear => events.unclear(),
            Heard::Turn(times) => events.turn(&times),
            Heard::Utterance(u) => events.utterance(&u),
            Heard::NotToThem(n) => events.notice(&n.message()),
            Heard::Nothing => events.unheard(),
            Heard::You => events.heard(Who::You),
            Heard::Ignored => events.heard(Who::Someone),
            Heard::Lost => events.lost(),
            Heard::Notice(message) => events.notice(&message),
        });
    }

    fn silence(&mut self, reason: StopReason) {
        let (out, generation, events) = (&self.out, &self.generation, &*self.events);
        stop(out, generation, events, &mut self.given, reason);
        self.replying = false;
    }

    fn publish(&self, state: VoiceState) {
        set_state(&self.state, &*self.events, state);
    }
}

/// Every thirty seconds of microphone audio, how loud it was: proof the
/// microphone is live (zero means muted or gated).
fn level(samples: &[f32], rate: u32) {
    use std::sync::Mutex as M;
    static ACC: M<(f64, f32, u64)> = M::new((0.0, 0.0, 0));
    let Ok(mut acc) = ACC.lock() else { return };
    for &x in samples {
        acc.0 += f64::from(x * x);
        acc.1 = acc.1.max(x.abs());
    }
    acc.2 += samples.len() as u64;
    if acc.2 >= u64::from(rate) * 30 {
        let rms = (acc.0 / acc.2 as f64).sqrt();
        tracing::info!(
            rms = format!("{rms:.4}"),
            peak = format!("{:.3}", acc.1),
            "voice: microphone level"
        );
        *acc = (0.0, 0.0, 0);
    }
}

/// Stops playback and drops whatever was still to be said, saying why.
fn stop(
    out: &SharedAudioOut,
    generation: &AtomicU64,
    events: &dyn VoiceEvents,
    given: &mut VecDeque<Given>,
    reason: StopReason,
) {
    tracing::info!(reason = reason.name(), "voice: speech stopped");
    generation.fetch_add(1, Ordering::SeqCst);
    out.stop();
    events.stopped(reason);
    events.dropped(std::mem::take(given).len());
}

fn set_state(current: &Mutex<VoiceState>, events: &dyn VoiceEvents, state: VoiceState) {
    let Ok(mut current) = current.lock() else {
        return;
    };
    if *current != state {
        events.state(&state);
        *current = state;
    }
}

/// The speaker thread.
struct Mouth {
    voices: Voices,
    out: SharedAudioOut,
    generation: Arc<AtomicU64>,
    tx: Sender<Input>,
    events: Arc<dyn VoiceEvents>,
}

impl Mouth {
    fn run(&self, jobs: &Receiver<Job>) {
        while let Ok(Job {
            speech,
            generation,
            id,
        }) = jobs.recv()
        {
            let parts = match speech {
                Speech::Audio(audio) => vec![Part::Audio(audio)],
                Speech::Text(text, by) => sentences(&text)
                    .into_iter()
                    .map(|s| Part::Text(s, by.clone()))
                    .collect(),
            };
            self.say(parts, generation, id);
        }
    }

    fn say(&self, parts: Vec<Part>, generation: u64, job: u64) {
        let current = || self.generation.load(Ordering::SeqCst) == generation;
        let spoken = || {
            let tx = self.tx.clone();
            let done: Box<dyn FnOnce() + Send> = Box::new(move || {
                let _ = tx.send(Input::Spoken { generation, job });
            });
            done
        };
        let mut cloud_failed = false;
        let mut last_rate = None;
        let mut finished_by_last = false;
        let count = parts.len();
        for (i, part) in parts.into_iter().enumerate() {
            if !current() {
                break;
            }
            let text = part.words().to_string();
            let Some((audio, made)) = self.render(part, &mut cloud_failed, &current) else {
                continue;
            };
            if !current() {
                break;
            }
            let last = i + 1 == count;
            let tx = self.tx.clone();
            let also = last.then(spoken);
            let done: Box<dyn FnOnce() + Send> = Box::new(move || {
                let _ = tx.send(Input::Played { generation });
                if let Some(also) = also {
                    also();
                }
            });
            let _ = self.tx.send(Input::Playing {
                generation,
                job,
                text,
                made,
            });
            self.out.play(&audio.samples, audio.rate, done);
            last_rate = Some(audio.rate);
            finished_by_last = last;
        }
        if finished_by_last {
            return;
        }
        // The end of what was said is when it's finished playing, even if the
        // last part had no audio of its own. A stopped reply has nothing to wait for.
        match last_rate.filter(|_| current()) {
            Some(rate) => self.out.play(&[0.0; 16], rate, spoken()),
            None => spoken()(),
        }
    }

    /// A sentence as audio, in its voice and at its speed. A cloud voice that
    /// can't speak is reported once, and Kokoro says the rest at the same
    /// speed, without the cloud voice's directions, which Kokoro would read
    /// out. Nothing is made, or told, of one that `is_wanted` no longer.
    fn render(
        &self,
        part: Part,
        cloud_failed: &mut bool,
        is_wanted: &(dyn Fn() -> bool + Sync),
    ) -> Option<(Audio, Option<Made>)> {
        let (text, By { voice, cloud }) = match part {
            Part::Audio(audio) => return Some((audio, None)),
            Part::Text(text, by) => (text, by),
        };
        let made = |by: Provider, since: Instant, tried| {
            Some(Made {
                by,
                took: since.elapsed(),
                tried,
            })
        };
        let mut tried = None;
        let cloud = cloud.as_ref().or(self.voices.cloud.as_ref());
        if let (Some(spec), Some(cloud), false) = (&voice, cloud, *cloud_failed)
            && spec.provider.is_cloud_speech()
        {
            let since = Instant::now();
            match cloud.speak_while(spec, &text, is_wanted) {
                Ok(audio) => return Some((audio, made(spec.provider, since, None))),
                Err(_) if !is_wanted() => return None,
                Err(SpeechError::NotAsked) => *cloud_failed = true,
                Err(e) => {
                    *cloud_failed = true;
                    tried = Some((spec.provider, since.elapsed()));
                    tracing::warn!(error = %e, "voice: the cloud voice failed; Kokoro says the rest");
                    self.events
                        .cloud_voice_failed(&crate::CloudVoiceFailed::new(spec, &e));
                }
            }
        }
        let kokoro = voice
            .as_ref()
            .filter(|v| v.provider == Provider::Kokoro)
            .and_then(|v| v.voice.as_deref());
        let text = crate::directions::without_directions(&text);
        if text.trim().is_empty() {
            return None;
        }
        let speed = voice.as_ref().and_then(|v| v.speed);
        let since = Instant::now();
        let audio = self.voices.kokoro.synthesize(&text, kokoro, speed);
        if audio.is_none() {
            tracing::warn!("voice: Kokoro couldn't say a sentence; going on to the next");
            self.events.error("Kokoro couldn't say part of that.");
        }
        audio.map(|audio| (audio, made(Provider::Kokoro, since, tried)))
    }
}

enum Part {
    Text(String, By),
    Audio(Audio),
}

impl Part {
    /// What's said in it, as far as anyone knows.
    fn words(&self) -> &str {
        match self {
            Part::Text(text, _) => text,
            Part::Audio(_) => "",
        }
    }
}

#[cfg(test)]
pub(crate) mod tests;
