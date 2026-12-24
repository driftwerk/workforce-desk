//! Voice lives in the app process, because the microphone permission belongs
//! to the app bundle. Rust does audio only: what it hears goes to the
//! frontend as `voice-utterance` events, and the frontend asks it to speak
//! in the agent's voice (the cascade says it; a live engine plays what Desk
//! makes of it) or hands the agent's answer back to a live engine's model
//! (`voice_tool_result`). Cloud voices are spoken by the
//! local hub, which holds the keys; the gateway token never reaches JS.
//!
//! One engine has the microphone at a time, chosen by what's wanted: while a
//! conversation holds it (`voice_claim`, a DM's talk or hold) the on-device
//! cascade listens for that conversation alone; otherwise voice by name runs
//! on the engine Settings name, if it's on.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

mod face;
pub mod only;
pub mod room;
pub mod voiceprint;

pub use voiceprint::Enrolling;

use desk_core::Paths;
use desk_core::backend::Backend;
use desk_voice::cascade::Voices;
use desk_voice::conversation::Timing;
use desk_voice::face::Face;
use desk_voice::hub::{CloudFailure, CloudSpeech, Grant, Hub, Sessions, SpeechError};
use desk_voice::learner::{KeySource, OpenAiEars};
use desk_voice::lookup::{self, Endpoints, Lookup};
use desk_voice::models::{ASR_MULTI, Model, Progress, TTS, default_dir};
use desk_voice::realtime::gemini_live::GeminiLive;
use desk_voice::realtime::gpt_live::GptLive;
use desk_voice::speech::{Listener, Speaker};
use desk_voice::tones::{self, Tone};
use desk_voice::voices::{Hearing, Provider, VoiceInfo, engine_voices, kokoro_voices};
use desk_voice::{
    Audio, Cascade, EngineKind, ListenMode, Member, Models, Realtime, SharedAudioOut, StopReason,
    Utterance, VoiceEngine, VoiceEvents, VoiceSpec, VoiceState, Who,
};
use eyre::eyre;
use tauri::{AppHandle, Emitter, Manager, State};

type CommandResult<T> = Result<T, String>;

/// The engine with the microphone: the cascade, which can listen for one
/// conversation, or a live engine, which listens by name.
enum Running {
    Cascade(Cascade),
    Live(EngineKind, Box<dyn VoiceEngine>),
}

impl Running {
    fn kind(&self) -> EngineKind {
        match self {
            Running::Cascade(_) => EngineKind::Cascade,
            Running::Live(kind, _) => *kind,
        }
    }

    fn engine(&self) -> &dyn VoiceEngine {
        match self {
            Running::Cascade(cascade) => cascade,
            Running::Live(_, engine) => engine.as_ref(),
        }
    }

    /// Listens `mode`'s way. Only the cascade is ever asked for anything
    /// but names (see [`Voice::desired`]).
    fn listen(&self, mode: ListenMode) {
        match self {
            Running::Cascade(cascade) => cascade.set_mode(mode),
            Running::Live(..) => debug_assert_eq!(mode, ListenMode::Names),
        }
    }

    /// The on-device engine, which alone hears in a chosen language.
    fn cascade(&self) -> Option<&Cascade> {
        match self {
            Running::Cascade(cascade) => Some(cascade),
            Running::Live(..) => None,
        }
    }
}

pub struct Voice {
    models: Models,
    engine: Mutex<Option<Running>>,
    wanted: Mutex<EngineKind>,
    roster: Mutex<Vec<Member>>,
    state: Arc<Mutex<VoiceState>>,
    hub: Arc<LocalHub>,
    kokoro: Arc<Mutex<Option<Arc<Speaker>>>>,
    /// The speakers samples and spoken updates play through while no engine
    /// runs.
    trial: Speakers,
    /// The speakers alarms ring through while no engine runs, stopped apart
    /// from a sample's.
    alarm: Speakers,
    /// The words an alarm said last, as spoken, so a ring repeated says
    /// them again without making them again.
    alarm_said: Mutex<Option<(VoiceSpec, String, Audio)>>,
    /// Which alarm rings play and which were stopped.
    alarm_rings: Mutex<AlarmRings>,
    /// Whether voice by name is wanted off.
    off: AtomicBool,
    /// How the conversation holding the microphone listens; `None` while
    /// none does.
    claim: Mutex<Option<ListenMode>>,
    /// What the conversation holding the microphone hears in.
    claim_hearing: Mutex<Hearing>,
    /// The multilingual speech model is being fetched.
    fetching: AtomicBool,
    /// When fetching it last failed: it isn't tried again for a while.
    fetch_failed: Mutex<Option<std::time::Instant>>,
    /// The app is recording something said for itself (`voice_listen_start`):
    /// the cascade has the microphone, and nothing heard reaches an agent.
    capturing: AtomicBool,
    /// Whether nothing at all is wanted; a download or start in flight
    /// checks it.
    idle: Arc<AtomicBool>,
    /// Push-to-talk is held: an engine that starts meanwhile takes it.
    held: AtomicBool,
    /// An engine is starting ([`Enabling`]).
    enabling: AtomicBool,
    /// Wakes the calls waiting on an engine's start once it's done.
    enabled: tokio::sync::Notify,
    /// What the running engine listens for (see [`only::Plan::key`]); `None`
    /// when it hears everyone.
    judging: Mutex<Option<String>>,
    /// The talking head's view of whichever engine has the audio.
    face: Arc<Face>,
    faces: face::Kept,
    /// Held while words are handed to the engine, made first for a live
    /// one, so they're said in the order they were asked for.
    words: tokio::sync::Mutex<()>,
    said: Said,
}

/// Stops of what Desk says, counted: words still being made when one
/// comes are never played.
#[derive(Debug, Default)]
struct Said(AtomicU64);

impl Said {
    /// Where things stand, for words about to be made.
    fn now(&self) -> u64 {
        self.0.load(Ordering::SeqCst)
    }

    fn stop(&self) {
        self.0.fetch_add(1, Ordering::SeqCst);
    }

    /// Whether no stop has come since `at`.
    fn still(&self, at: u64) -> bool {
        self.now() == at
    }
}

impl Voice {
    pub fn new(paths: &Paths, backend: Option<Backend>, face: Arc<Face>) -> Self {
        Self {
            models: Models::new(default_dir(paths)),
            engine: Mutex::new(None),
            wanted: Mutex::new(EngineKind::default()),
            roster: Mutex::new(Vec::new()),
            state: Arc::new(Mutex::new(VoiceState::Off)),
            hub: Arc::new(LocalHub {
                backend,
                hub: Mutex::new(None),
            }),
            kokoro: Arc::new(Mutex::new(None)),
            trial: Speakers::default(),
            alarm: Speakers::default(),
            alarm_said: Mutex::new(None),
            alarm_rings: Mutex::new(AlarmRings::default()),
            off: AtomicBool::new(true),
            claim: Mutex::new(None),
            claim_hearing: Mutex::new(Hearing::English),
            fetching: AtomicBool::new(false),
            fetch_failed: Mutex::new(None),
            capturing: AtomicBool::new(false),
            idle: Arc::new(AtomicBool::new(true)),
            held: AtomicBool::new(false),
            enabling: AtomicBool::new(false),
            enabled: tokio::sync::Notify::new(),
            judging: Mutex::new(None),
            face,
            faces: face::Kept::new(paths),
            words: tokio::sync::Mutex::new(()),
            said: Said::default(),
        }
    }

    /// Runs `f` on the engine; false when none is running.
    fn with_engine(&self, f: impl FnOnce(&dyn VoiceEngine)) -> bool {
        match lock(&self.engine).as_ref() {
            Some(running) => {
                f(running.engine());
                true
            }
            None => false,
        }
    }

    /// Stops words still being made for a live engine and runs `f` on the
    /// engine, as one step against words about to be played; false when
    /// none is running.
    fn halt(&self, f: impl FnOnce(&dyn VoiceEngine)) -> bool {
        let engine = lock(&self.engine);
        self.said.stop();
        engine.as_ref().map(|running| f(running.engine())).is_some()
    }

    fn wanted(&self) -> EngineKind {
        *lock(&self.wanted)
    }

    /// The engine that should have the microphone, and how it listens: the
    /// cascade for the conversation holding it, else voice by name on the
    /// engine Settings name, else none.
    fn desired(&self) -> Option<(EngineKind, ListenMode)> {
        desired(
            *lock(&self.claim),
            self.capturing.load(Ordering::SeqCst),
            !self.off.load(Ordering::SeqCst),
            self.wanted(),
        )
    }

    /// Runs `f` on the cascade, if it's what's running.
    fn with_cascade(&self, f: impl FnOnce(&Cascade)) {
        if let Some(cascade) = lock(&self.engine).as_ref().and_then(Running::cascade) {
            f(cascade);
        }
    }

    /// Whether anyone is to be heard in more than English.
    fn wants_multilingual(&self) -> bool {
        !lock(&self.claim_hearing).is_english()
            || lock(&self.roster).iter().any(|m| !m.hears.is_english())
    }

    /// Puts the talking head as `settings` have it: shown or not, and, as
    /// Desk starts, without Desk's copies of models no longer chosen.
    pub fn follow_face(&self, settings: &crate::files::Settings) {
        self.face.show(settings.talking_head);
        self.faces.sweep(
            settings.talking_head_model.as_deref(),
            &settings.talking_head_models,
        );
    }

    fn events(&self, app: AppHandle) -> Events {
        Events {
            app,
            state: self.state.clone(),
            face: self.face.clone(),
        }
    }

    /// Plays `audio`, even with voice off, if it's `still` wanted: through
    /// the running engine, else through `speakers` alone. How long until the
    /// speakers have played it: none through the engine, which says when
    /// it's speaking. `still` is asked with the engine held, so a stop can't
    /// come between it and the engine playing, and again once the speakers
    /// alone have started, to quiet them if one came meanwhile.
    fn play(
        &self,
        speakers: &Speakers,
        audio: Audio,
        still: impl Fn() -> bool,
    ) -> CommandResult<Option<Duration>> {
        {
            let engine = lock(&self.engine);
            if !still() {
                return Ok(None);
            }
            if let Some(running) = engine.as_ref() {
                running.engine().play(audio);
                return Ok(Some(Duration::ZERO));
            }
        }
        let left = speakers.play(&audio).map_err(|e| format!("{e:#}"))?;
        if !still() {
            speakers.stop();
            return Ok(None);
        }
        // An engine stored while they opened has the audio now: what they
        // play would go past its echo canceller.
        if lock(&self.engine).is_some() {
            let out = speakers.take();
            tauri::async_runtime::spawn_blocking(move || drop(out));
            return Ok(Some(Duration::ZERO));
        }
        Ok(Some(left))
    }

    fn shared(&self) -> Shared {
        Shared {
            hub: self.hub.clone(),
            kokoro: self.kokoro.clone(),
            face: self.face.clone(),
        }
    }
}

/// A speaker-only output, opened when first needed and closed a while after
/// what was queued on it has played, so voice off keeps no audio device open.
#[derive(Clone, Default)]
struct Speakers(Arc<Mutex<Option<Open>>>);

struct Open {
    out: SharedAudioOut,
    /// When what's queued on it has played.
    until: Instant,
}

/// How long the speakers stay open once what was queued on them has played.
const SPEAKERS_LINGER: Duration = Duration::from_secs(5);

impl Speakers {
    /// Queues `audio` after what's playing: how long until it has played.
    fn play(&self, audio: &Audio) -> eyre::Result<Duration> {
        let now = Instant::now();
        let until = {
            let mut open = lock(&self.0);
            let (out, before) = match open.take() {
                Some(Open { out, until }) => (out, Some(until)),
                None => (desk_voice::audio::output()?, None),
            };
            out.play(&audio.samples, audio.rate, Box::new(|| {}));
            let until = played_by(before, now, Duration::from_millis(tones::millis(audio)));
            *open = Some(Open { out, until });
            until
        };
        self.close_after(until);
        Ok(until - now)
    }

    /// Stops what's playing: they're quiet now, and close a while after.
    fn stop(&self) {
        let quiet = lock(&self.0).as_mut().map(|open| {
            open.out.stop();
            open.until = Instant::now();
            open.until
        });
        if let Some(until) = quiet {
            self.close_after(until);
        }
    }

    /// Closes the speakers a while after `until`, unless more was queued or
    /// stopped since.
    fn close_after(&self, until: Instant) {
        let speakers = self.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep_until((until + SPEAKERS_LINGER).into()).await;
            let quiet = lock(&speakers.0).take_if(|open| open.until == until);
            if let Some(quiet) = quiet {
                let _ = tauri::async_runtime::spawn_blocking(move || drop(quiet)).await;
            }
        });
    }

    /// Closes the speakers, for an engine that takes the audio over.
    fn take(&self) -> Option<SharedAudioOut> {
        lock(&self.0).take().map(|open| open.out)
    }
}

/// When audio `length` long, queued at `now` behind what plays until
/// `before`, has played.
fn played_by(before: Option<Instant>, now: Instant, length: Duration) -> Instant {
    before.map_or(now, |b| b.max(now)) + length
}

/// What has the microphone, from who claims it: a conversation's claim beats
/// voice by name, which runs only while it's on. A recording for the app
/// needs the cascade, which hears nothing else meanwhile; the conversation's
/// way of listening is kept for after it.
fn desired(
    claim: Option<ListenMode>,
    capturing: bool,
    by_name: bool,
    engine: EngineKind,
) -> Option<(EngineKind, ListenMode)> {
    match claim {
        Some(mode) => Some((EngineKind::Cascade, mode)),
        None if capturing => Some((EngineKind::Cascade, ListenMode::Held)),
        None if by_name => Some((engine, ListenMode::Names)),
        None => None,
    }
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

struct Events {
    app: AppHandle,
    state: Arc<Mutex<VoiceState>>,
    face: Arc<Face>,
}

impl Events {
    /// Puts back `before` once `model` is fetched, unless what voice is doing
    /// was said since by something else (an engine that started meanwhile).
    fn fetched(&self, model: &Model, before: &VoiceState) {
        let mut now = lock(&self.state);
        if matches!(&*now, VoiceState::Downloading { model: m, .. } if m == model.id) {
            *now = before.clone();
            let _ = self.app.emit("voice-state", before);
        }
    }
}

impl VoiceEvents for Events {
    fn state(&self, state: &VoiceState) {
        *lock(&self.state) = state.clone();
        let _ = self.app.emit("voice-state", state);
    }

    fn utterance(&self, utterance: &Utterance) {
        let _ = self.app.emit("voice-utterance", utterance);
    }

    fn unheard(&self) {
        let _ = self.app.emit("voice-unheard", ());
    }

    fn error(&self, message: &str) {
        let _ = self.app.emit("voice-error", message);
    }

    fn notice(&self, message: &str) {
        let _ = self.app.emit("voice-notice", message);
    }

    fn stopped(&self, reason: StopReason) {
        let _ = self.app.emit("voice-stopped", reason);
    }

    fn heard(&self, who: Who) {
        let _ = self.app.emit("voice-heard", who);
    }

    fn hearing(&self, speaking: bool) {
        self.face.hearing(speaking);
    }

    fn cloud_voice_failed(&self, failed: &desk_voice::CloudVoiceFailed) {
        let _ = self.app.emit("voice-cloud-failed", failed);
    }
}

/// Download progress, at most every half percent.
fn downloading(events: &Events) -> impl FnMut(Progress) + '_ {
    let mut shown = -1.0;
    move |p| {
        let progress = p.fraction();
        if progress - shown >= 0.005 || progress >= 1.0 {
            shown = progress;
            events.state(&VoiceState::Downloading {
                model: p.model.to_string(),
                progress,
            });
        }
    }
}

/// The local hub, which holds the provider keys: found when first needed,
/// since it may start after Desk.
struct LocalHub {
    backend: Option<Backend>,
    hub: Mutex<Option<Arc<Hub>>>,
}

impl LocalHub {
    fn get(&self) -> eyre::Result<Arc<Hub>> {
        let mut hub = lock(&self.hub);
        if let Some(h) = hub.as_ref() {
            return Ok(h.clone());
        }
        let c = self
            .backend
            .as_ref()
            .ok_or_else(|| eyre!("Desk isn't set up on this computer yet"))?
            .connection()?
            .ok_or_else(|| eyre!("Desk is still starting"))?;
        // Its admin token goes only to an address on this computer.
        let base = desk_core::net::loopback_url(&c.gateway_url).map_err(|e| eyre!(e))?;
        let base = base.as_str().trim_end_matches('/').to_string();
        Ok(hub.insert(Arc::new(Hub::new(base, c.admin_token))).clone())
    }
}

impl Sessions for LocalHub {
    fn grant(&self, engine: &str) -> eyre::Result<Grant> {
        self.get()?.grant(engine)
    }
}

impl CloudSpeech for LocalHub {
    fn speak(&self, voice: &VoiceSpec, text: &str) -> Result<Audio, SpeechError> {
        self.get()
            .map_err(|e| SpeechError::Hub(e.to_string()))?
            .speak(voice, text)
    }
}

/// Kokoro, loaded once and shared by the cascade and voice samples.
fn kokoro(slot: &Mutex<Option<Arc<Speaker>>>, models: &Models) -> eyre::Result<Arc<Speaker>> {
    let mut slot = lock(slot);
    if let Some(s) = slot.as_ref() {
        return Ok(s.clone());
    }
    Ok(slot.insert(Arc::new(Speaker::new(models)?)).clone())
}

struct Shared {
    hub: Arc<LocalHub>,
    kokoro: Arc<Mutex<Option<Arc<Speaker>>>>,
    face: Arc<Face>,
}

/// Fetches what `kind` runs on and starts it; `None` when voice was turned
/// off on the way.
fn start(
    kind: EngineKind,
    models: &Models,
    shared: &Shared,
    events: Arc<Events>,
    off: &AtomicBool,
    plan: Option<&only::Plan>,
) -> eyre::Result<Option<Running>> {
    if let Err(e) = models.ensure(kind.models(), off, &mut downloading(&events)) {
        return if off.load(Ordering::SeqCst) {
            Ok(None)
        } else {
            Err(e)
        };
    }
    if off.load(Ordering::SeqCst) {
        return Ok(None);
    }
    let face = shared.face.clone();
    let open = move |input| face.tap(input, desk_voice::audio::open);
    // Only my voice paused is listening as it used to, and the page says so.
    let judge = plan.and_then(|plan| {
        only::judge(&events.app, models, &events, plan, off)
            .inspect_err(|e| tracing::warn!("voice: Only my voice is paused: {e:#}"))
            .ok()
    });
    Ok(Some(match kind {
        EngineKind::Cascade => {
            let voices = Voices {
                kokoro: kokoro(&shared.kokoro, models)?,
                cloud: Some(shared.hub.clone()),
            };
            // What learners say is heard by OpenAI, with the key Desk keeps
            // for OpenAI voices; nobody else's speech leaves this computer.
            let hub = shared.hub.clone();
            let key: KeySource = Arc::new(move || hub.get()?.speech_key("openai"));
            let listener = Listener::new(models, Timing::default(), std::time::Instant::now())?
                .with_cloud(Arc::new(OpenAiEars::new(key)));
            let listener = match judge {
                Some(judge) => listener.with_judge(judge),
                None => listener,
            };
            Running::Cascade(Cascade::with_listener(listener, voices, events, open)?)
        }
        EngineKind::GptLive => Running::Live(
            kind,
            Box::new(Realtime::start_judged(
                models,
                Arc::new(GptLive),
                shared.hub.clone(),
                events,
                judge,
                open,
            )?),
        ),
        EngineKind::GeminiLive => Running::Live(
            kind,
            Box::new(Realtime::start_judged(
                models,
                Arc::new(GeminiLive),
                shared.hub.clone(),
                events,
                judge,
                open,
            )?),
        ),
    }))
}

/// Brings the engine in line with what's wanted ([`Voice::desired`]): the
/// running one changes how it listens, or is replaced, or stops. Fetches an
/// engine's models the first time (reporting progress as `voice-state`
/// events). A change while an engine starts is picked up when it's up.
async fn reconcile(app: AppHandle, voice: &Voice) -> CommandResult<()> {
    let events = Arc::new(voice.events(app));
    loop {
        let want = voice.desired();
        voice.idle.store(want.is_none(), Ordering::SeqCst);
        let plan = only::current(&events.app.state::<Enrolling>()).1;
        let replaced = {
            let mut running = lock(&voice.engine);
            match (running.as_ref(), want) {
                (Some(r), Some((kind, mode)))
                    if r.kind() == kind
                        && *lock(&voice.judging) == plan.as_ref().map(only::Plan::key) =>
                {
                    r.listen(mode);
                    return Ok(());
                }
                (None, None) => {
                    if !voice.enabling.load(Ordering::SeqCst) {
                        events.state(&VoiceState::Off);
                    }
                    return Ok(());
                }
                _ => running.take(),
            }
        };
        if let Some(engine) = &replaced {
            tracing::info!(
                engine = ?engine.kind(),
                wanted = ?want,
                "voice: engine stopping"
            );
        }
        let trial = voice.trial.take();
        let alarm = voice.alarm.take();
        tauri::async_runtime::spawn_blocking(move || drop((replaced, trial, alarm)))
            .await
            .map_err(|e| e.to_string())?;
        if want.is_none() {
            events.state(&VoiceState::Off);
            return Ok(());
        }
        if voice.enabling.swap(true, Ordering::SeqCst) {
            // Another call is starting an engine: this one goes on from what
            // that came to, so it too answers why one won't start.
            let mut enabled = std::pin::pin!(voice.enabled.notified());
            enabled.as_mut().enable();
            if voice.enabling.load(Ordering::SeqCst) {
                enabled.await;
            }
            continue;
        }
        let enabling = Enabling(voice);
        let started = loop {
            let Some((kind, _)) = voice.desired() else {
                break Ok(None);
            };
            let (models, shared, events, idle, plan) = (
                voice.models.clone(),
                voice.shared(),
                events.clone(),
                voice.idle.clone(),
                plan.clone(),
            );
            let attempt = tauri::async_runtime::spawn_blocking(move || {
                start(kind, &models, &shared, events, &idle, plan.as_ref())
            })
            .await
            .map_err(|e| e.to_string())
            .and_then(|r| r.map_err(|e| format!("{e:#}")));
            match attempt {
                _ if voice.desired().is_none() => break Ok(None),
                Ok(None) => continue,
                Ok(Some(_)) if voice.desired().map(|(k, _)| k) != Some(kind) => continue,
                Ok(Some(running)) => break Ok(Some(running)),
                Err(e) => break Err(e),
            }
        };
        drop(enabling);
        match started {
            Ok(Some(running)) => {
                running.engine().set_roster(lock(&voice.roster).clone());
                if let Some(cascade) = running.cascade() {
                    cascade.set_claim_hearing(*lock(&voice.claim_hearing));
                }
                if voice.held.load(Ordering::SeqCst) {
                    running.engine().push_to_talk(true);
                }
                *lock(&voice.judging) = plan.as_ref().map(only::Plan::key);
                *lock(&voice.engine) = Some(running);
                // What the speakers alone began while it started goes, so
                // nothing plays past the echo canceller into the microphone.
                let outs = (voice.trial.take(), voice.alarm.take());
                tauri::async_runtime::spawn_blocking(move || drop(outs));
            }
            Ok(None) => events.state(&VoiceState::Off),
            Err(e) => {
                events.state(&VoiceState::Off);
                return Err(e);
            }
        }
    }
}

/// An engine starting, until dropped, however the start ends: then the
/// calls waiting on it go on.
struct Enabling<'a>(&'a Voice);

impl Drop for Enabling<'_> {
    fn drop(&mut self) {
        self.0.enabling.store(false, Ordering::SeqCst);
        self.0.enabled.notify_waiters();
    }
}

/// Turns voice by name on with `engine` ("cascade", "gpt-live",
/// "gemini-live"; an unknown name is the cascade). Asking for another engine
/// replaces the running one; turning voice off meanwhile cancels. While a
/// conversation holds the microphone, this is what it goes back to.
#[tauri::command]
pub async fn voice_enable(
    app: AppHandle,
    voice: State<'_, Voice>,
    engine: Option<String>,
) -> CommandResult<()> {
    *lock(&voice.wanted) = engine.as_deref().map(EngineKind::parse).unwrap_or_default();
    voice.off.store(false, Ordering::SeqCst);
    reconcile(app, &voice).await
}

/// Turns voice by name off. A conversation holding the microphone keeps it.
#[tauri::command]
pub async fn voice_disable(app: AppHandle, voice: State<'_, Voice>) -> CommandResult<()> {
    voice.off.store(true, Ordering::SeqCst);
    reconcile(app, &voice).await
}

/// A conversation takes the microphone (`"open"`: everything said is for
/// it; `"held"`: only push-to-talk), or gives it back (`null`) to voice by
/// name. It runs on the on-device cascade, which hears every word as said;
/// a live engine running by name is set aside until it's given back.
///
/// `hears`: what the agent it's for is heard in (English when absent); kept
/// while nobody holds it, for the answer still being read out.
#[tauri::command]
pub async fn voice_claim(
    app: AppHandle,
    voice: State<'_, Voice>,
    mode: Option<ListenMode>,
    hears: Option<Hearing>,
) -> CommandResult<()> {
    *lock(&voice.claim) = mode;
    if let Some(hearing) = hears {
        *lock(&voice.claim_hearing) = hearing;
        voice.with_cascade(|c| c.set_claim_hearing(hearing));
    }
    fetch_hearing(&app, &voice);
    reconcile(app, &voice).await
}

/// Fetches the multilingual speech model in the background the first time
/// anyone is to be heard in it, then has the cascade load it. Until then,
/// what's said is heard in English.
fn fetch_hearing(app: &AppHandle, voice: &Voice) {
    let failed_lately = lock(&voice.fetch_failed).is_some_and(|at| at.elapsed() < FETCH_RETRY);
    if !voice.wants_multilingual()
        || voice.models.installed(&ASR_MULTI)
        || failed_lately
        || voice.fetching.swap(true, Ordering::SeqCst)
    {
        return;
    }
    let (app, models, events) = (app.clone(), voice.models.clone(), voice.events(app.clone()));
    tauri::async_runtime::spawn(async move {
        let before = lock(&events.state).clone();
        let fetched = tauri::async_runtime::spawn_blocking(move || {
            let fetched = fetch_multilingual(&models, &events);
            if let Err(e) = &fetched {
                events.error(&format!(
                    "Desk couldn't fetch the speech model for other languages, so it's \
                     hearing English: {e:#}"
                ));
            }
            (events, fetched.is_ok())
        })
        .await;
        let voice = app.state::<Voice>();
        voice.fetching.store(false, Ordering::SeqCst);
        let Ok((events, fetched)) = fetched else {
            return;
        };
        // What the engine is doing now, not what it was before the download.
        let now = lock(&voice.engine)
            .as_ref()
            .map_or(before, |r| r.engine().state());
        events.state(&now);
        if fetched {
            tracing::info!("voice: multilingual speech model fetched");
            *lock(&voice.fetch_failed) = None;
            voice.with_cascade(Cascade::load_hearings);
        } else {
            *lock(&voice.fetch_failed) = Some(std::time::Instant::now());
        }
    });
}

/// The roster: the names to wake on (plain text) and each agent's voice,
/// which the live engines open their sessions with.
#[tauri::command]
pub fn voice_set_roster(app: AppHandle, voice: State<'_, Voice>, roster: Vec<Member>) {
    *lock(&voice.roster) = roster.clone();
    voice.with_engine(|e| e.set_roster(roster));
    fetch_hearing(&app, &voice);
}

/// Push-to-talk pressed or let go. Pressed while an engine is starting, it
/// is taken once the engine is up; let go before then, nothing was heard.
#[tauri::command]
pub fn voice_push_to_talk(app: AppHandle, voice: State<'_, Voice>, pressed: bool) {
    voice.held.store(pressed, Ordering::SeqCst);
    // With push to talk only, the microphone is heard while this is held.
    desk_voice::audio::prefs::set_held(pressed);
    let press = |e: &dyn VoiceEngine| e.push_to_talk(pressed);
    let running = if pressed {
        voice.halt(press)
    } else {
        voice.with_engine(press)
    };
    if !running && !pressed {
        let _ = app.emit("voice-unheard", ());
    }
}

/// Speaks `text` in `voice` (the agent's; Kokoro's default when absent),
/// `meanwhile` while the reply to what was asked is still to come. A live
/// engine plays it once Desk has made it, after what was asked before it,
/// unless a stop came meanwhile. Whether it was given to the engine to say:
/// not when a stop came first. With no engine to say it, or no way to say it
/// in `voice`, says why in plain words, rather than saying nothing.
#[tauri::command]
pub async fn voice_speak(
    app: AppHandle,
    desk: State<'_, Voice>,
    text: String,
    voice: Option<VoiceSpec>,
    meanwhile: Option<bool>,
) -> CommandResult<bool> {
    let at = desk.said.now();
    let _turn = desk.words.lock().await;
    match lock(&desk.engine).as_ref() {
        _ if !desk.said.still(at) => return Ok(false),
        None => return Err(NOT_RUNNING.into()),
        Some(Running::Cascade(cascade)) => {
            if meanwhile.unwrap_or_default() {
                cascade.say_meanwhile(text, voice);
            } else {
                cascade.speak(text, voice);
            }
            return Ok(true);
        }
        Some(Running::Live(..)) => {}
    }
    let spec = voice.unwrap_or(KOKORO);
    let (models, shared, events) = (desk.models.clone(), desk.shared(), desk.events(app));
    let made = tauri::async_runtime::spawn_blocking(move || {
        speech(&spec, &text, &models, &shared, &events)
    })
    .await
    .map_err(|e| e.to_string())?;
    let engine = lock(&desk.engine);
    played(made, &desk.said, at, |audio| {
        engine
            .as_ref()
            .map(|running| running.engine().play(audio))
            .is_some()
    })
}

const NOT_RUNNING: &str = "Voice isn't running, so that wasn't read out.";

/// Kokoro's own voice, for words given none.
const KOKORO: VoiceSpec = VoiceSpec {
    provider: Provider::Kokoro,
    model: None,
    voice: None,
    speed: None,
};

/// `text` in `spec`, made here: Kokoro's on this computer, a cloud voice's
/// by the hub; why it can't be, in plain words.
fn speech(
    spec: &VoiceSpec,
    text: &str,
    models: &Models,
    shared: &Shared,
    events: &Events,
) -> Result<Audio, String> {
    spoken(spec, text, shared.hub.as_ref(), || {
        kokoro_speech(spec, text, models, shared, events)
    })
}

/// `text` in `spec`: by `cloud` for a cloud voice, by `kokoro` for
/// Kokoro's; a live engine's voice is heard only in its own sessions.
fn spoken(
    spec: &VoiceSpec,
    text: &str,
    cloud: &dyn CloudSpeech,
    kokoro: impl FnOnce() -> Result<Audio, String>,
) -> Result<Audio, String> {
    match spec.provider {
        p if p.is_live() => Err(live_refusal(p)),
        p if p.is_cloud_speech() => cloud.speak(spec, text).map_err(|e| unsaid(p, &e)),
        _ => kokoro(),
    }
}

/// Whether words `made` for a live engine, asked for at `at`, were played:
/// not when a stop came since, else through `play` (false with no engine
/// to), or why not. The engine is held throughout, so a stop can't come
/// between the two.
fn played(
    made: Result<Audio, String>,
    said: &Said,
    at: u64,
    play: impl FnOnce(Audio) -> bool,
) -> CommandResult<bool> {
    if !said.still(at) {
        return Ok(false);
    }
    if play(made?) {
        Ok(true)
    } else {
        Err(NOT_RUNNING.into())
    }
}

/// Why words can't be said in a live engine's voice.
fn live_refusal(provider: Provider) -> String {
    let name = provider.name();
    format!(
        "{name} voices are heard only in a conversation with {name} as your voice engine. Choose it in Settings → Voice to hear one."
    )
}

/// Why `provider`'s voice couldn't say something, in plain words.
fn unsaid(provider: Provider, error: &SpeechError) -> String {
    let name = provider.name();
    match error.failure() {
        CloudFailure::Gone => format!(
            "{name} doesn’t recognise this voice or its model, so it couldn’t say this. Pick another voice."
        ),
        CloudFailure::NoAccess => format!(
            "{name} won’t let Desk use this voice: it’s private to another account, or {name} no longer accepts Desk’s key."
        ),
        CloudFailure::Unavailable => format!(
            "{name} isn’t serving this voice right now, so it couldn’t say this. Try again, or pick another voice."
        ),
        CloudFailure::NoKey => error.to_string(),
        CloudFailure::Other => format!("The {name} voice couldn’t say this: {error}"),
    }
}

/// Has the person pick a VRM model for `agent`'s face (the usual face for
/// none) and keeps Desk's own copy of it; the model's file name, or none
/// when they cancel.
#[tauri::command]
pub async fn voice_face_choose(
    app: AppHandle,
    voice: State<'_, Voice>,
    agent: Option<String>,
) -> CommandResult<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    let kept = voice.faces.at(agent.as_deref());
    crate::blocking(move || {
        let Some(picked) = app
            .dialog()
            .file()
            .set_title("Choose the talking head’s model")
            .add_filter("VRM model", &["vrm"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let picked = picked.into_path().map_err(|e| e.to_string())?;
        face::keep(&picked, &kept)?;
        Ok(Some(picked.file_name().map_or_else(
            || "model.vrm".into(),
            |name| name.to_string_lossy().into_owned(),
        )))
    })
    .await
}

/// `agent`'s own model for the talking head (the usual face's for none),
/// as Desk keeps it.
#[tauri::command]
pub async fn voice_face_model(
    voice: State<'_, Voice>,
    agent: Option<String>,
) -> CommandResult<tauri::ipc::Response> {
    let kept = voice.faces.at(agent.as_deref());
    crate::blocking(move || face::read(&kept))
        .await
        .map(tauri::ipc::Response::new)
}

#[tauri::command]
pub fn voice_stop_speaking(voice: State<'_, Voice>) {
    voice.halt(|e| e.stop_speaking());
    voice.trial.stop();
}

/// `text` in `spec`, Kokoro's voice, fetching Kokoro the first time.
fn kokoro_speech(
    spec: &VoiceSpec,
    text: &str,
    models: &Models,
    shared: &Shared,
    events: &Events,
) -> Result<Audio, String> {
    if !models.installed(&TTS) {
        let before = lock(&events.state).clone();
        let fetched = models.ensure(&[&TTS], &AtomicBool::new(false), &mut downloading(events));
        events.fetched(&TTS, &before);
        fetched.map_err(|e| format!("couldn't fetch Kokoro: {e:#}"))?;
    }
    kokoro(&shared.kokoro, models)
        .map_err(|e| format!("{e:#}"))?
        .synthesize(text, spec.voice.as_deref(), spec.speed)
        .ok_or_else(|| "Kokoro couldn't say that".to_string())
}

/// Plays `text` in `voice`, even with voice off; `voice_stop_speaking`
/// stops it. How many milliseconds until the speakers alone have played it,
/// none when the engine plays it; nothing played when a stop came while it
/// was made. The error is worded for the person (a missing key, say).
#[tauri::command]
pub async fn voice_try(
    app: AppHandle,
    desk: State<'_, Voice>,
    voice: VoiceSpec,
    text: String,
) -> CommandResult<Option<u64>> {
    let at = desk.said.now();
    let (models, shared) = (desk.models.clone(), desk.shared());
    let events = desk.events(app);
    let audio = tauri::async_runtime::spawn_blocking(move || {
        speech(&voice, &text, &models, &shared, &events)
    })
    .await
    .map_err(|e| e.to_string())??;
    let left = desk.play(&desk.trial, audio, || desk.said.still(at))?;
    Ok(left.map(|left| u64::try_from(left.as_millis()).unwrap_or(u64::MAX)))
}

/// The alarm rings a page numbers, rising: which plays, and up to which
/// were stopped, so a stop reaches only its own ring however the two cross.
#[derive(Debug, Default)]
struct AlarmRings {
    playing: u64,
    stopped: u64,
}

impl AlarmRings {
    /// Whether `ring` may play now, as it does if so.
    fn start(&mut self, ring: u64) -> bool {
        let may = ring > self.stopped;
        if may {
            self.playing = ring;
        }
        may
    }

    /// Stops `ring` and any before it: whether it is the one playing.
    fn stop(&mut self, ring: u64) -> bool {
        self.stopped = self.stopped.max(ring);
        self.playing == ring
    }
}

/// Rings an alarm once as `ring`, at `gain` of full loudness: `tone`, then
/// `say` in `voice`, made as a sample is and kept for the next ring. Words
/// that can't be made are left out, and an alarm with nothing else rings
/// the usual tone: it is never silent. With voice on it plays as the
/// engine's own speech, so the conversation knows it for what it says and
/// its echo is cancelled, but never behind an agent speaking: `None`, to
/// ring again once it is done. With voice off it plays through the
/// speakers. How long it rings, in milliseconds: none for a ring stopped
/// while its words were being made.
#[tauri::command]
pub async fn voice_alarm(
    app: AppHandle,
    desk: State<'_, Voice>,
    ring: u64,
    tone: Option<Tone>,
    say: Option<String>,
    voice: Option<VoiceSpec>,
    gain: f32,
) -> CommandResult<Option<u64>> {
    let speech = match (say, voice) {
        (Some(text), Some(spec)) => alarm_speech(&app, &desk, spec, text)
            .await
            .inspect_err(|e| tracing::warn!(error = %e, "an alarm's words couldn't be made"))
            .ok(),
        (Some(_), None) => return Err("An alarm's words need a voice to say them.".into()),
        (None, _) => None,
    };
    let audio = tones::ring(tone, speech.as_ref(), gain);
    let millis = tones::millis(&audio);
    let mut rings = lock(&desk.alarm_rings);
    if !rings.start(ring) {
        return Ok(Some(0));
    }
    let speaking = lock(&desk.engine)
        .as_ref()
        .is_some_and(|running| running.engine().state() == VoiceState::Speaking);
    if speaking {
        return Ok(None);
    }
    desk.play(&desk.alarm, audio, || true)?;
    Ok(Some(millis))
}

/// `text` in `spec`, as the alarm said it last or made now.
async fn alarm_speech(
    app: &AppHandle,
    desk: &Voice,
    spec: VoiceSpec,
    text: String,
) -> CommandResult<Audio> {
    if let Some((_, _, audio)) = lock(&desk.alarm_said)
        .as_ref()
        .filter(|(s, t, _)| *s == spec && *t == text)
    {
        return Ok(audio.clone());
    }
    let (models, shared) = (desk.models.clone(), desk.shared());
    let events = desk.events(app.clone());
    let (said_in, said) = (spec.clone(), text.clone());
    let audio = tauri::async_runtime::spawn_blocking(move || {
        speech(&said_in, &said, &models, &shared, &events)
    })
    .await
    .map_err(|e| e.to_string())??;
    *lock(&desk.alarm_said) = Some((spec, text, audio.clone()));
    Ok(audio)
}

/// Stops the alarm's `ring`, played or still being made. A ring the voice
/// engine plays finishes as said: stopping it would stop the agent's
/// speech with it.
#[tauri::command]
pub fn voice_alarm_stop(desk: State<'_, Voice>, ring: u64) {
    if lock(&desk.alarm_rings).stop(ring) {
        desk.alarm.stop();
    }
}

/// Looks up a voice someone entered by id (Fish Audio, ElevenLabs) with the
/// provider, using the key Desk keeps for it in the local hub's vault. The
/// key stays here; the page only hears what the provider said.
#[tauri::command]
pub async fn voice_lookup(
    desk: State<'_, Voice>,
    provider: Provider,
    voice: String,
) -> CommandResult<Lookup> {
    let hub = desk.hub.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(name) = lookup::key_name(provider).filter(|_| lookup::takes_custom_ids(provider))
        else {
            return Ok(Lookup::Failed {
                message: "this provider's voices can't be added by id".into(),
            });
        };
        let key = hub
            .get()
            .and_then(|h| h.speech_key(name))
            .map_err(|e| format!("{e:#}"))?;
        Ok(match key {
            None => Lookup::NoKey,
            Some(key) => lookup::lookup(&Endpoints::default(), provider, &voice, &key),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Kokoro's voices, as `{id, name, description}`.
#[tauri::command]
pub fn voice_kokoro_voices() -> Vec<VoiceInfo> {
    kokoro_voices()
}

/// The voices a live engine ("gpt-live", "gemini-live") or Kokoro offers.
#[tauri::command]
pub fn voice_engine_voices(engine: Provider) -> Vec<VoiceInfo> {
    engine_voices(engine)
}

/// An agent's answer to a request a cloud voice model made (an utterance
/// with a `callId`).
#[tauri::command]
pub fn voice_tool_result(voice: State<'_, Voice>, call_id: String, text: String) {
    voice.with_engine(|e| e.tool_result(call_id, text));
}

#[tauri::command]
pub fn voice_status(voice: State<'_, Voice>) -> VoiceState {
    match lock(&voice.engine).as_ref() {
        Some(running) => running.engine().state(),
        None => lock(&voice.state).clone(),
    }
}

/// The microphones and speakers there are, the system's own marked.
#[tauri::command]
pub async fn voice_audio_devices() -> CommandResult<desk_voice::audio::Devices> {
    tauri::async_runtime::spawn_blocking(desk_voice::audio::devices::list)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| {
            "This computer’s audio isn’t answering: the microphones and speakers can’t be listed."
                .to_string()
        })
}

/// The audio in use, and how loud the microphone is now.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioNow {
    #[serde(flatten)]
    status: desk_voice::audio::AudioStatus,
    /// Root mean square, 0 to 1; 0 with no microphone open.
    level: f32,
}

#[tauri::command]
pub fn voice_audio_status() -> AudioNow {
    AudioNow {
        status: desk_voice::audio::status(),
        level: desk_voice::audio::level(),
    }
}

/// How loud the microphone is now (RMS, 0 to 1): only a number read, for the
/// meter's quick polling.
#[tauri::command]
pub fn voice_audio_level() -> f32 {
    desk_voice::audio::level()
}

/// Keeps the microphone open for Settings' level meter while `on`, if voice
/// hasn't it open already.
#[tauri::command]
pub async fn voice_audio_meter(on: bool) -> CommandResult<()> {
    if on && desk_voice::audio::mic_access() == desk_voice::audio::MicAccess::Denied {
        return Err(desk_voice::audio::MIC_NOT_ALLOWED.into());
    }
    tauri::async_runtime::spawn_blocking(move || desk_voice::audio::meter(on))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("{e:#}"))
}

/// Records a few seconds from the microphone in use and plays them back on
/// the speaker in use; a conversation listening meanwhile doesn't hear it.
#[tauri::command]
pub async fn voice_audio_test() -> CommandResult<()> {
    if desk_voice::audio::mic_access() == desk_voice::audio::MicAccess::Denied {
        return Err(desk_voice::audio::MIC_NOT_ALLOWED.into());
    }
    tauri::async_runtime::spawn_blocking(|| desk_voice::audio::test(TEST_SECONDS))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("{e:#}"))
}

/// Fetches the multilingual speech model if it's missing, one fetch at a
/// time, reporting progress.
fn fetch_multilingual(models: &Models, events: &Events) -> eyre::Result<()> {
    static FETCH: Mutex<()> = Mutex::new(());
    let _one = lock(&FETCH);
    if models.installed(&ASR_MULTI) {
        return Ok(());
    }
    models.ensure(
        &[&ASR_MULTI],
        &AtomicBool::new(false),
        &mut downloading(events),
    )
}

/// Starts recording what's said for the app itself (an exercise's "say it
/// aloud"), heard as `hears` (more than English when absent), until
/// `voice_listen_stop`. It takes the microphone from whatever has it,
/// stopping anything being said; nothing heard reaches an agent. The first
/// time, it waits for the multilingual model to be fetched.
#[tauri::command]
pub async fn voice_listen_start(
    app: AppHandle,
    voice: State<'_, Voice>,
    hears: Option<Hearing>,
) -> CommandResult<()> {
    if desk_voice::audio::mic_access() == desk_voice::audio::MicAccess::Denied {
        return Err(desk_voice::audio::MIC_NOT_ALLOWED.into());
    }
    if voice.capturing.swap(true, Ordering::SeqCst) {
        return Err("Desk is already listening for that.".into());
    }
    let hearing = hears.unwrap_or(Hearing::Multilingual);
    let started = async {
        if !hearing.is_english() && !voice.models.installed(&ASR_MULTI) {
            let events = voice.events(app.clone());
            let models = voice.models.clone();
            tauri::async_runtime::spawn_blocking(move || fetch_multilingual(&models, &events))
                .await
                .map_err(|e| e.to_string())?
                .map_err(|e| {
                    format!("Desk couldn't fetch the speech model for other languages: {e:#}")
                })?;
        }
        reconcile(app.clone(), &voice).await?;
        let mut started = false;
        voice.with_cascade(|c| {
            c.start_capture(hearing);
            started = true;
        });
        if started {
            Ok(())
        } else {
            Err("Desk's voice didn't start, so nothing can be heard.".to_string())
        }
    }
    .await;
    if started.is_err() {
        voice.capturing.store(false, Ordering::SeqCst);
        let _ = reconcile(app, &voice).await;
    }
    started
}

/// Stops recording for the app: what was said, or `null` when nothing was.
/// The microphone goes back to whatever had it.
#[tauri::command]
pub async fn voice_listen_stop(
    app: AppHandle,
    voice: State<'_, Voice>,
) -> CommandResult<Option<String>> {
    end_capture(app, &voice, true).await
}

/// Stops recording for the app, dropping what was said.
#[tauri::command]
pub async fn voice_listen_cancel(app: AppHandle, voice: State<'_, Voice>) -> CommandResult<()> {
    end_capture(app, &voice, false).await.map(|_| ())
}

async fn end_capture(app: AppHandle, voice: &Voice, keep: bool) -> CommandResult<Option<String>> {
    if !voice.capturing.load(Ordering::SeqCst) {
        return Ok(None);
    }
    let reply = lock(&voice.engine)
        .as_ref()
        .and_then(Running::cascade)
        .map(|c| c.finish_capture(keep));
    let text = match reply {
        Some(rx) => tauri::async_runtime::spawn_blocking(move || {
            rx.recv_timeout(CAPTURE_TRANSCRIBING).ok().flatten()
        })
        .await
        .map_err(|e| e.to_string())?,
        None => None,
    };
    voice.capturing.store(false, Ordering::SeqCst);
    reconcile(app, voice).await?;
    Ok(text)
}

/// The longest a recording's transcription is waited for.
const CAPTURE_TRANSCRIBING: std::time::Duration = std::time::Duration::from_secs(60);

/// How long after a failed fetch of the multilingual model it's tried again.
const FETCH_RETRY: std::time::Duration = std::time::Duration::from_secs(600);

/// How long Test records.
const TEST_SECONDS: f32 = 3.0;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stop_reaches_only_its_own_ring_however_the_two_cross() {
        let mut rings = AlarmRings::default();
        assert!(rings.start(1));
        assert!(rings.stop(1), "the one playing stops");
        assert!(
            !rings.start(1),
            "stopped while its words were made: never plays"
        );
        assert!(rings.start(3));
        assert!(
            !rings.stop(2),
            "a stop late for an older ring leaves the newer playing"
        );
        assert!(!rings.start(2));
        assert!(rings.start(4), "a stop for none after it");
    }

    #[test]
    fn the_speakers_play_what_is_queued_one_after_another() {
        let now = Instant::now();
        let second = Duration::from_secs(1);
        assert_eq!(played_by(None, now, second), now + second);
        assert_eq!(played_by(Some(now + second), now, second), now + 2 * second);
        assert_eq!(
            played_by(Some(now), now + second, second),
            now + 2 * second,
            "what played before has finished"
        );
    }

    #[test]
    fn a_conversation_holding_the_microphone_runs_the_cascade() {
        for engine in [
            EngineKind::Cascade,
            EngineKind::GptLive,
            EngineKind::GeminiLive,
        ] {
            for by_name in [true, false] {
                for capturing in [true, false] {
                    for mode in [ListenMode::Open, ListenMode::Held] {
                        assert_eq!(
                            desired(Some(mode), capturing, by_name, engine),
                            Some((EngineKind::Cascade, mode))
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn a_recording_for_the_app_runs_the_cascade_whatever_else_is_on() {
        for engine in [EngineKind::Cascade, EngineKind::GptLive] {
            for by_name in [true, false] {
                assert_eq!(
                    desired(None, true, by_name, engine),
                    Some((EngineKind::Cascade, ListenMode::Held))
                );
            }
        }
    }

    #[test]
    fn voice_by_name_has_it_otherwise_while_on() {
        assert_eq!(
            desired(None, false, true, EngineKind::GptLive),
            Some((EngineKind::GptLive, ListenMode::Names))
        );
        assert_eq!(desired(None, false, false, EngineKind::GptLive), None);
    }

    /// A cloud voice that fails with `fails`, else says it, and keeps what
    /// it was asked.
    struct Cloud {
        fails: Option<SpeechError>,
        asked: Mutex<Vec<String>>,
    }

    impl CloudSpeech for Cloud {
        fn speak(&self, _voice: &VoiceSpec, text: &str) -> Result<Audio, SpeechError> {
            lock(&self.asked).push(text.into());
            self.fails.clone().map_or_else(|| Ok(audio(24_000)), Err)
        }
    }

    fn audio(rate: u32) -> Audio {
        Audio {
            samples: vec![0.0; rate as usize],
            rate,
        }
    }

    fn spec(provider: Provider) -> VoiceSpec {
        VoiceSpec { provider, ..KOKORO }
    }

    #[test]
    fn words_for_a_live_engine_are_made_in_the_voice_chosen_for_them() {
        let cloud = Cloud {
            fails: None,
            asked: Mutex::default(),
        };
        let kokoro = || Ok(audio(16_000));
        assert_eq!(
            spoken(
                &spec(Provider::Elevenlabs),
                "Two tests failed.",
                &cloud,
                || { panic!("not Kokoro") }
            ),
            Ok(audio(24_000))
        );
        assert_eq!(*lock(&cloud.asked), ["Two tests failed."]);
        assert_eq!(
            spoken(&KOKORO, "Merged.", &cloud, kokoro),
            Ok(audio(16_000))
        );
        for live in [Provider::GptLive, Provider::GeminiLive] {
            assert_eq!(
                spoken(&spec(live), "Merged.", &cloud, kokoro),
                Err(live_refusal(live))
            );
        }
        assert_eq!(lock(&cloud.asked).len(), 1, "a live voice asks no one");
    }

    #[test]
    fn words_made_are_played_once_or_say_why_not() {
        let said = Said::default();
        let plays = std::cell::Cell::new(0);
        let play = |engine: bool| {
            let plays = &plays;
            move |_: Audio| {
                plays.set(plays.get() + 1);
                engine
            }
        };
        assert_eq!(
            played(Ok(audio(16_000)), &said, said.now(), play(true)),
            Ok(true)
        );
        assert_eq!(plays.get(), 1);
        assert_eq!(
            played(Ok(audio(16_000)), &said, said.now(), play(false)),
            Err(NOT_RUNNING.into()),
            "the engine went while they were made"
        );
        assert_eq!(
            played(
                Err("Desk has no key.".into()),
                &said,
                said.now(),
                play(true)
            ),
            Err("Desk has no key.".into())
        );
        assert_eq!(plays.get(), 2);
        let at = said.now();
        said.stop();
        assert_eq!(played(Ok(audio(16_000)), &said, at, play(true)), Ok(false));
        assert_eq!(
            played(Err("Desk has no key.".into()), &said, at, play(true)),
            Ok(false),
            "stopped: nothing to say, not even why"
        );
        assert_eq!(plays.get(), 2, "a stop while they were made: never played");
    }

    #[test]
    fn a_cloud_voice_that_cant_speak_says_why_plainly_and_never_that_another_did() {
        let said = |error: SpeechError| unsaid(Provider::Elevenlabs, &error);
        let gone = "ElevenLabs doesn’t recognise this voice or its model, so it couldn’t say this. Pick another voice.";
        let cloud = Cloud {
            fails: Some(SpeechError::Rejected("voice_not_found".into())),
            asked: Mutex::default(),
        };
        assert_eq!(
            spoken(&spec(Provider::Elevenlabs), "Merged.", &cloud, || {
                panic!("not Kokoro")
            }),
            Err(gone.into())
        );
        let refused = said(SpeechError::Provider("returned 403".into()));
        assert!(
            refused.starts_with("ElevenLabs won’t let Desk use this voice"),
            "{refused}"
        );
        let busy = said(SpeechError::Provider("no datacenter available".into()));
        assert!(
            busy.starts_with("ElevenLabs isn’t serving this voice right now"),
            "{busy}"
        );
        let no_key = "Add an ElevenLabs key under Plans to use this voice.";
        assert_eq!(said(SpeechError::NoKey(no_key.into())), no_key);
        assert_eq!(
            said(SpeechError::Provider("text too long".into())),
            "The ElevenLabs voice couldn’t say this: text too long"
        );
        let refusals = [Provider::GptLive, Provider::GeminiLive].map(live_refusal);
        assert_eq!(
            refusals[0],
            "GPT-Live voices are heard only in a conversation with GPT-Live as your voice engine. Choose it in Settings → Voice to hear one."
        );
        for why in [gone.into(), refused, busy].iter().chain(&refusals) {
            assert!(why.chars().count() <= 200, "fits a headline: {why}");
            assert!(
                !why.contains(|c: char| c == '_' || c.is_ascii_digit()),
                "no provider codes: {why}"
            );
            assert!(!why.contains("instead"), "{why}");
        }
    }
}
