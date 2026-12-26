//! The person's voice, which Desk is taught and tested with on this phone. What
//! waits for the phone or its disk is async, but for what ends a recording.

use std::sync::Arc;

use desk_mobile_core::Screen;
use desk_mobile_models::{Fetches, Name, SetShown, Step as Stands};
use desk_mobile_voice::{Mine, Models, SharedSound, Shown, Spot, Telling, Tells};
use desk_voice::room::Part;
use desk_voice::voiceprint::Step;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_desk_audio::Audio;

use super::pairing::Awake;
use super::{Command, Following, follow, said};

type Shared<'a> = State<'a, Arc<Mine>>;

const NO_MODELS: &str = "Download what tells voices apart first.";
const IN_USE: &str = "End the conversation first: the microphone is in it.";

/// Whether what tells voices apart is on this phone.
pub fn are_here(models: &Fetches) -> bool {
    let is_ready = |set: &SetShown| set.name == Name::MyVoice && set.step == Stands::Ready;
    models.shown().borrow().sets.iter().any(is_ready)
}

/// What tells the person from others in a conversation that begins, if it can.
pub fn telling(app: &AppHandle) -> Option<Telling> {
    let models = app.state::<Arc<Fetches>>().hold(Name::MyVoice).ok()?;
    app.state::<Arc<Mine>>().telling(models)
}

fn opens(app: &AppHandle) -> impl FnOnce() -> Result<SharedSound, String> + use<> {
    let app = app.clone();
    move || {
        let sound = app.state::<Audio>().open();
        sound.map(|sound| sound as SharedSound).map_err(|why| {
            tracing::warn!(error = %why, "nothing could be recorded");
            IN_USE.to_owned()
        })
    }
}

fn loads(app: &AppHandle) -> impl FnOnce() -> Result<Arc<dyn Tells>, String> + Send + use<> {
    let models = Arc::clone(app.state::<Arc<Fetches>>().inner());
    move || {
        let hold = |set| models.hold(set).map_err(|_| NO_MODELS.to_owned());
        let models = Models::load(hold(Name::Talk)?, hold(Name::MyVoice)?).map_err(said)?;
        Ok(Arc::new(models))
    }
}

fn mine(app: &AppHandle) -> Arc<Mine> {
    Arc::clone(app.state::<Arc<Mine>>().inner())
}

#[tauri::command]
pub fn my_voice_follow(mine: Shared<'_>, following: State<'_, Following>, events: Channel<Shown>) {
    following.mine.replace(follow(mine.shown(), events));
}

#[tauri::command]
pub async fn my_voice_want(mine: Shared<'_>, on: bool) -> Command {
    mine.wants(on)
}

#[tauri::command]
pub async fn my_voice_spot(mine: Shared<'_>, spot: Spot) -> Command {
    mine.is_at(spot)
}

/// Records the passage of `step`: how many seconds of speech it had, or what to
/// do about it.
#[tauri::command]
pub async fn my_voice_teach(app: AppHandle, step: Step) -> Command<f32> {
    let screen = app.state::<Screen>();
    let _awake = Awake::keep(&screen);
    mine(&app).teaches(step, opens(&app), loads(&app)).await
}

#[tauri::command]
pub async fn my_voice_learn(app: AppHandle) -> Command {
    mine(&app).learns().await
}

#[tauri::command]
pub async fn my_voice_listen(app: AppHandle, part: Part) -> Command {
    let screen = app.state::<Screen>();
    let _awake = Awake::keep(&screen);
    mine(&app).listens(part, opens(&app), loads(&app)).await
}

#[tauri::command]
pub async fn my_voice_measure(app: AppHandle) -> Command {
    let screen = app.state::<Screen>();
    let _awake = Awake::keep(&screen);
    mine(&app).measures().await
}

/// Has iOS show its microphone modes, with the microphone on while the person
/// chooses.
#[tauri::command]
pub async fn my_voice_mode(app: AppHandle) -> Command {
    let asks = || app.state::<Audio>().shows_modes();
    mine(&app).chooses(opens(&app), asks).await
}

/// Ends a recording at once. What was recorded before it stays.
#[tauri::command]
pub fn my_voice_stop(mine: Shared<'_>) {
    mine.stop();
}

#[tauri::command]
pub async fn my_voice_cancel(mine: Shared<'_>) -> Command {
    mine.cancel();
    Ok(())
}

#[tauri::command]
pub async fn my_voice_forget(mine: Shared<'_>) -> Command {
    mine.forget()
}
