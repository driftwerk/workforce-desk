//! What the phone lets the person hear before they choose a voice.

use std::sync::Arc;

use desk_mobile_core::{Places, framed};
use desk_mobile_models::{Fetches, Name};
use desk_mobile_voice::{VoiceInfo, kokoro_voices, sample};
use tauri::State;
use tauri::ipc::Response;
use tokio::task::spawn_blocking;
use uuid::Uuid;

use crate::{Command, said};

const SAMPLE: &str = "/api/desk/voices/sample";
/// What the hub has its own voices say, too.
const LINE: &str = "Hi. This is how I sound.";

/// The voices the phone has itself.
#[tauri::command]
pub fn voices_here() -> Vec<VoiceInfo> {
    kokoro_voices()
}

/// How a voice that `computer` can make sounds, which costs the person money:
/// `voice` says which, as its hub takes it.
#[tauri::command]
pub async fn voice_sample(
    places: State<'_, Arc<Places>>,
    computer: Uuid,
    voice: String,
) -> Command<Response> {
    let speaker = places.speaker(computer, None);
    let speaker = speaker.ok_or("No computer makes that voice.")?;
    let asked = Some(("application/json", voice.into()));
    let answer = speaker.ask("POST", SAMPLE, asked).await?;
    let kind = answer.content_type.as_deref();
    Ok(Response::new(framed(answer.status, kind, &answer.body)))
}

/// How one of the phone's own voices sounds.
#[tauri::command]
pub async fn voice_sample_here(
    models: State<'_, Arc<Fetches>>,
    voice: String,
    speed: f32,
) -> Command<Response> {
    let held = models.hold(Name::Talk);
    let held = held.map_err(|_| "The voices aren’t on this phone yet.")?;
    let sound = spawn_blocking(move || sample(&held, &voice, speed, LINE).map_err(said));
    let sound = sound.await.map_err(said)??;
    Ok(Response::new(framed(200, Some("audio/wav"), &sound)))
}
