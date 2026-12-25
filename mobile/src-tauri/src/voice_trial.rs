//! The voice trial's page: what it is shown, and what it may ask for. The
//! trial runs by itself, whether the page is there or not.

use std::sync::Arc;
use std::time::Duration;

use desk_mobile_core::model_name;
use desk_mobile_trial::{Plan, Run, Shown, Trial};
use tauri::async_runtime::spawn;
use tauri::ipc::Channel;
use tauri::{App, AppHandle, Manager, State, Wry};
use tauri_plugin_desk_device::Device;
use tauri_plugin_desk_sound::Sound;

use crate::latest::Latest;
use crate::{Command, Phone, follow, said};

type Shared<'a> = State<'a, Arc<Trial>>;

/// The page being told of the trial.
#[derive(Default)]
pub struct Following(Latest);

pub fn set_up(app: &App) -> Result<(), Box<dyn std::error::Error>> {
    let folder = app.path().app_data_dir()?.join("voice-trial");
    app.state::<Device<Wry>>().keep_out_of_backups(&folder)?;
    let sound = Arc::clone(app.state::<Arc<Sound<Wry>>>().inner());
    let alone = alone();
    let plan = alone.map_or_else(Plan::default, |length| Plan {
        length,
        every: length / 3,
        microphone: false,
    });
    let trial = Arc::new(Trial::new(folder, sound, plan));
    app.manage(Arc::clone(&trial));
    app.manage(Following::default());
    spawn(stay_awake(app.handle().clone(), Arc::clone(&trial)));
    if alone.is_some() {
        spawn(run_alone(trial));
    }
    Ok(())
}

/// How long the sound is kept going when the trial is to run with nobody to
/// press its buttons, as it does on GitHub's simulator.
fn alone() -> Option<Duration> {
    if !cfg!(target_abi = "sim") {
        return None;
    }
    let seconds = std::env::var("DESK_VOICE_TRIAL").ok()?.parse().ok()?;
    Some(Duration::from_secs(seconds))
}

async fn run_alone(trial: Arc<Trial>) {
    for run in [Run::Fetch, Run::Speed, Run::Sound] {
        if let Err(why) = trial.start(run, "a simulator", true) {
            tracing::error!(?run, why, "the voice trial couldn't start");
        }
        let _ = trial.shown().wait_for(|now| now.running.is_none()).await;
    }
    let shown = trial.shown().borrow().clone();
    let problem = shown.problem.unwrap_or_default();
    tracing::info!(
        "the voice trial is over\n{problem}\n{}\n{}",
        shown.speed,
        shown.sound
    );
}

/// Keeps the screen on while iOS would pause the app behind a locked one: for
/// all but the sound test, once that has begun.
async fn stay_awake(app: AppHandle, trial: Arc<Trial>) {
    let mut shown = trial.shown();
    let mut was = false;
    loop {
        let awake = {
            let now = shown.borrow_and_update();
            now.running.is_some() && now.minutes_left.is_none()
        };
        if awake != was {
            was = awake;
            if let Err(why) = app.state::<Device<Wry>>().keep_awake(awake) {
                tracing::warn!(error = %why, awake, "whether the screen stays on couldn't be set");
            }
        }
        if shown.changed().await.is_err() {
            return;
        }
    }
}

#[tauri::command]
pub fn voice_trial_follow(
    trial: Shared<'_>,
    following: State<'_, Following>,
    events: Channel<Shown>,
) {
    follow(&following.0, trial.shown(), events);
}

#[tauri::command]
pub async fn voice_trial_start(
    trial: Shared<'_>,
    device: Phone<'_>,
    run: Run,
    mobile_data: bool,
) -> Command {
    let model = device.model().await.map_err(said)?;
    trial.start(run, model_name(&model), mobile_data)
}

#[tauri::command]
pub fn voice_trial_stop(trial: Shared<'_>) {
    trial.stop();
}

#[tauri::command]
pub async fn voice_trial_remove(trial: Shared<'_>) -> Command {
    trial.remove()
}

#[tauri::command]
pub async fn voice_trial_copy(trial: Shared<'_>, device: Phone<'_>) -> Command {
    let text = {
        let shown = trial.shown();
        let shown = shown.borrow();
        format!("{}\n{}", shown.speed, shown.sound)
    };
    device.copy(text.trim()).await.map_err(said)
}
