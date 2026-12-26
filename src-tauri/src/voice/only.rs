//! Only my voice, as the engines are started: whether it applies on the
//! microphone in use ([`desk_voice::only`]), and the [`Personal`] that makes
//! listening hear only the person when it does. Without a calibration of this
//! microphone Desk listens as it used to, and says so.

use std::sync::Mutex;
use std::sync::atomic::AtomicBool;

use desk_voice::audio::{self, prefs};
use desk_voice::extract::Extractor;
use desk_voice::models::VOXLOCK;
use desk_voice::only::decide;
pub use desk_voice::only::{Plan, Status};
use desk_voice::personal::{Judge, Personal};
use desk_voice::voiceprint::Cohort;
use tauri::{AppHandle, Emitter, Manager};

use super::{Enrolling, Events, Voice, downloading};

/// The microphone in use now, by name: the one chosen, or the system's.
/// While the system's audio isn't answering, the last one known, so the
/// plan doesn't change under a running engine.
pub fn input_name() -> Option<String> {
    static LAST: Mutex<Option<String>> = Mutex::new(None);
    let mut last = super::lock(&LAST);
    if let Some(devices) = audio::devices::list() {
        *last = devices
            .input(prefs::get().input.as_ref())
            .device()
            .map(|d| d.name.clone());
    }
    last.clone()
}

/// Whether Only my voice applies now, and with what.
pub fn current(enrolling: &Enrolling) -> (Status, Option<Plan>) {
    let wanted = prefs::get().only_my_voice;
    let print = wanted
        .then(|| enrolling.read_print())
        .and_then(|p| p.ok().flatten());
    decide(wanted, input_name().as_deref(), print.as_ref())
}

/// Tells the page whether Only my voice applies, and has the engine listen
/// the way that calls for.
pub fn changed(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let (voice, enrolling) = (app.state::<Voice>(), app.state::<Enrolling>());
        let (status, _) = current(&enrolling);
        let _ = app.emit("voice-only-my-voice", status);
        if let Err(e) = super::reconcile(app.clone(), &voice).await {
            tracing::warn!("voice: {e}");
        }
    });
}

/// The person's listener for `plan`: verification on the raw microphone,
/// and extraction when its models and the voice sample are there.
pub(super) fn judge(
    app: &AppHandle,
    models: &desk_voice::Models,
    events: &Events,
    plan: &Plan,
    off: &AtomicBool,
) -> eyre::Result<Box<dyn Judge>> {
    let voice = app.state::<Voice>();
    let enrolling = app.state::<Enrolling>();
    let embedder = enrolling.embedder(&voice, events, off)?;
    let print = enrolling
        .read_print()?
        .ok_or_else(|| eyre::eyre!("there is no voiceprint to listen for"))?;
    let personal = Personal::new(
        Box::new(embedder),
        print.centroid(),
        Cohort::pinned().norm,
        plan.thresholds,
    );
    let extractor = models
        .ensure(&[&VOXLOCK], off, &mut downloading(events))
        .and_then(|()| {
            enrolling
                .sample()?
                .ok_or_else(|| eyre::eyre!("there is no voice sample"))
        })
        .and_then(|sample| Extractor::voxlock(models, &sample, 1));
    Ok(Box::new(match extractor {
        Ok(extractor) => personal.with_extractor(extractor),
        Err(e) => {
            tracing::warn!("voice: Only my voice is listening without separation: {e:#}");
            personal
        }
    }))
}
