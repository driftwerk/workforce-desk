//! Teaching Desk the person's voice, for Only my voice: each step of the
//! enrolment records from the microphone, is checked, and is kept until the
//! voiceprint is made and stored on this computer. Nothing is sent anywhere.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use desk_core::Paths;
use desk_voice::VoiceEvents;
use desk_voice::models::{SPEAKER, VAD};
use desk_voice::resample::{Resampler, SPEECH_RATE};
use desk_voice::speech::speech_spans;
use desk_voice::voiceprint::{Embedder, Enrolment, Refusal, Step, Store, Summary};
use tauri::{AppHandle, Manager, State};

use super::{CommandResult, Events, Voice, downloading, lock};

/// How long each step records, in seconds: the page counts down the same.
const STEP_SECONDS: f32 = 25.0;

/// What a cancelled step or download rejects with: the page shows nothing
/// for it.
pub(super) const CANCELLED: &str = "cancelled";

pub struct Enrolling {
    pub(super) store: Store,
    pub(super) session: Mutex<Option<Enrolment>>,
    /// Bumped by every stop: a step that began before one is dropped.
    generation: AtomicU64,
    /// The flag of the download or recording under way.
    cancel: Mutex<Arc<AtomicBool>>,
    pub(super) embedder: Mutex<Option<Arc<Embedder>>>,
    /// What Test my room has heard so far.
    pub(super) room: Mutex<super::room::Session>,
}

impl Enrolling {
    pub fn new(paths: &Paths) -> Self {
        Self {
            store: Store::in_desk(paths),
            session: Mutex::new(None),
            generation: AtomicU64::new(0),
            cancel: Mutex::new(Arc::new(AtomicBool::new(false))),
            embedder: Mutex::new(None),
            room: Mutex::default(),
        }
    }

    /// A fresh cancel flag for an operation starting now, and the
    /// generation it belongs to.
    pub(super) fn begin(&self) -> (Arc<AtomicBool>, u64) {
        let flag = Arc::new(AtomicBool::new(false));
        *lock(&self.cancel) = flag.clone();
        (flag, self.generation.load(Ordering::SeqCst))
    }

    /// Whether nothing has been stopped since `generation` began.
    pub(super) fn current(&self, generation: u64) -> bool {
        self.generation.load(Ordering::SeqCst) == generation
    }

    /// Stops the download or recording under way, keeping the steps taken.
    pub(super) fn stop(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
        lock(&self.cancel).store(true, Ordering::SeqCst);
    }

    /// Stops what's under way and drops the steps taken.
    fn cancel(&self) {
        self.stop();
        *lock(&self.session) = None;
    }

    /// The voiceprint, read under the session's lock, so it never meets a
    /// save half done.
    pub(super) fn read_print(&self) -> eyre::Result<Option<desk_voice::voiceprint::Voiceprint>> {
        let _session = lock(&self.session);
        self.store.read()
    }

    /// The voice sample extraction is given, read the same way.
    pub(super) fn sample(&self) -> eyre::Result<Option<std::path::PathBuf>> {
        let _session = lock(&self.session);
        self.store.sample()
    }

    /// The embedding model, fetched (with progress) and loaded when first
    /// wanted.
    pub(super) fn embedder(
        &self,
        voice: &Voice,
        events: &Events,
        cancel: &AtomicBool,
    ) -> eyre::Result<Arc<Embedder>> {
        if let Some(e) = lock(&self.embedder).as_ref() {
            return Ok(e.clone());
        }
        if !voice.models.missing(&[&VAD, &SPEAKER]).is_empty() {
            let before = lock(&voice.state).clone();
            let fetched = voice
                .models
                .ensure(&[&VAD, &SPEAKER], cancel, &mut downloading(events));
            events.state(&before);
            fetched?;
        }
        let embedder = Arc::new(Embedder::new(&voice.models)?);
        *lock(&self.embedder) = Some(embedder.clone());
        Ok(embedder)
    }
}

/// The embedding model, fetched and loaded if it isn't yet.
pub(super) fn loaded(app: &AppHandle, cancel: &AtomicBool) -> CommandResult<Arc<Embedder>> {
    let voice = app.state::<Voice>();
    let events = Events {
        app: app.clone(),
        state: voice.state.clone(),
    };
    app.state::<Enrolling>()
        .embedder(&voice, &events, cancel)
        .map_err(|e| {
            if cancel.load(Ordering::SeqCst) {
                CANCELLED.to_string()
            } else {
                format!("Desk couldn’t fetch the voiceprint model: {e:#}")
            }
        })
}

/// What Desk knows of the person's voice, or `null` before they've taught it.
/// Read under the session's lock, so it never meets a save half done; off
/// the main thread, since a save holds that lock while it works.
#[tauri::command]
pub async fn voice_voiceprint(app: AppHandle) -> CommandResult<Option<Summary>> {
    crate::blocking(move || {
        app.state::<Enrolling>()
            .read_print()
            .map(|print| print.map(|p| p.summary()))
            .map_err(|e| format!("Desk couldn’t read what it knows of your voice: {e:#}"))
    })
    .await
}

/// Fetches and loads the voiceprint model, reporting progress as
/// `voice-state`, so the first step records at once.
#[tauri::command]
pub async fn voice_enrol_prepare(app: AppHandle) -> CommandResult<()> {
    let (cancel, _) = app.state::<Enrolling>().begin();
    tauri::async_runtime::spawn_blocking(move || loaded(&app, &cancel).map(|_| ()))
        .await
        .map_err(|e| e.to_string())?
}

/// Records `step`, checks it and keeps it: the seconds of speech heard, or
/// what to do differently, worded for the person.
#[tauri::command]
pub async fn voice_enrol_step(app: AppHandle, step: Step) -> CommandResult<f32> {
    if desk_voice::audio::mic_access() == desk_voice::audio::MicAccess::Denied {
        return Err(desk_voice::audio::MIC_NOT_ALLOWED.into());
    }
    let (cancel, generation) = app.state::<Enrolling>().begin();
    tauri::async_runtime::spawn_blocking(move || {
        let embedder = loaded(&app, &cancel)?;
        let (voice, enrolling) = (app.state::<Voice>(), app.state::<Enrolling>());
        let recorded = desk_voice::audio::record(STEP_SECONDS, &cancel).map_err(|e| {
            if cancel.load(Ordering::SeqCst) {
                CANCELLED.to_string()
            } else {
                format!(
                    "Desk couldn’t record: {e:#}. Check the microphone above, then record again."
                )
            }
        })?;
        if recorded.desk_spoke {
            return Err(Refusal::DeskSpoke.message());
        }
        let audio = recorded.audio;
        let speech = Resampler::new(audio.rate, SPEECH_RATE).process(&audio.samples);
        let spans = speech_spans(&voice.models, &speech)
            .map_err(|e| format!("Desk couldn’t listen to the recording: {e:#}"))?;
        let mut session = lock(&enrolling.session);
        if !enrolling.current(generation) {
            return Err(CANCELLED.to_string());
        }
        session
            .get_or_insert_default()
            .take(
                embedder.as_ref(),
                step,
                recorded.device.map(|d| d.name),
                &speech,
                &spans,
            )
            .map_err(|r| r.message())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Stops the step being recorded, keeping the steps taken.
#[tauri::command]
pub fn voice_enrol_stop(enrolling: State<'_, Enrolling>) {
    enrolling.stop();
}

/// Stops the step being recorded at once, and drops the steps taken off
/// the main thread, as [`voice_voiceprint`].
#[tauri::command]
pub async fn voice_enrol_cancel(app: AppHandle) -> CommandResult<()> {
    app.state::<Enrolling>().stop();
    crate::blocking(move || {
        *lock(&app.state::<Enrolling>().session) = None;
        Ok(())
    })
    .await
}

/// Makes the voiceprint from the steps taken and keeps it, in place of any
/// before it. The steps are kept until it has been, so a failed save can be
/// tried again.
#[tauri::command]
pub async fn voice_enrol_finish(app: AppHandle) -> CommandResult<Summary> {
    tauri::async_runtime::spawn_blocking(move || {
        let enrolling = app.state::<Enrolling>();
        let embedder = lock(&enrolling.embedder).clone();
        let made = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        let mut session = lock(&enrolling.session);
        let (print, takes) = session
            .as_ref()
            .zip(embedder)
            .and_then(|(session, embedder)| session.finish(embedder.as_ref(), made))
            .ok_or("Take every step first.")?;
        enrolling
            .store
            .save(&print, &takes)
            .map_err(|e| format!("Desk couldn’t keep your voiceprint: {e:#}"))?;
        *session = None;
        drop(session);
        super::only::changed(&app);
        Ok(print.summary())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Forgets the person's voice: the voiceprint and the speech kept with it.
/// Off the main thread, as [`voice_voiceprint`].
#[tauri::command]
pub async fn voice_voiceprint_forget(app: AppHandle) -> CommandResult<()> {
    crate::blocking(move || {
        let enrolling = app.state::<Enrolling>();
        enrolling.cancel();
        *lock(&enrolling.room) = Default::default();
        enrolling
            .store
            .forget()
            .map_err(|e| format!("Desk couldn’t forget your voice: {e:#}"))?;
        super::only::changed(&app);
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn enrolling() -> Enrolling {
        Enrolling {
            store: Store::new(std::path::PathBuf::new()),
            session: Mutex::new(Some(Enrolment::default())),
            generation: AtomicU64::new(0),
            cancel: Mutex::new(Arc::new(AtomicBool::new(false))),
            embedder: Mutex::new(None),
            room: Mutex::default(),
        }
    }

    #[test]
    fn a_stop_ends_what_began_before_it_and_keeps_the_steps() {
        let e = enrolling();
        let (flag, generation) = e.begin();
        assert!(e.current(generation) && !flag.load(Ordering::SeqCst));
        e.stop();
        assert!(!e.current(generation) && flag.load(Ordering::SeqCst));
        assert!(lock(&e.session).is_some());
        let (again, generation) = e.begin();
        assert!(e.current(generation) && !again.load(Ordering::SeqCst));
    }

    #[test]
    fn a_cancel_also_drops_the_steps() {
        let e = enrolling();
        let (flag, generation) = e.begin();
        e.cancel();
        assert!(!e.current(generation) && flag.load(Ordering::SeqCst));
        assert!(lock(&e.session).is_none());
    }
}
