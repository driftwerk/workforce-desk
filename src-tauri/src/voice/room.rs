//! Test my room: the person stays quiet while the room is heard, then reads
//! commands aloud in rounds. Desk keeps what it heard until it is asked to
//! measure, then keeps the result with the voiceprint, for the microphone
//! it was heard on.

use std::sync::atomic::Ordering;
use std::time::{SystemTime, UNIX_EPOCH};

use desk_voice::room::{Heard, Part, PartHeard, Session, Unmeasured};
use desk_voice::voiceprint::{Refusal, RoomSummary};
use tauri::{AppHandle, Manager, State};

use super::voiceprint::{CANCELLED, loaded};
use super::{CommandResult, Enrolling, lock};

/// Records one part (the quiet room, or a round of reading) and keeps it
/// with the others. A round of reading is added to the ones before it.
#[tauri::command]
pub async fn voice_room_part(app: AppHandle, part: Part) -> CommandResult<PartHeard> {
    if desk_voice::audio::mic_access() == desk_voice::audio::MicAccess::Denied {
        return Err(desk_voice::audio::MIC_NOT_ALLOWED.into());
    }
    let (cancel, generation) = app.state::<Enrolling>().begin();
    tauri::async_runtime::spawn_blocking(move || {
        loaded(&app, &cancel)?;
        let (voice, enrolling) = (app.state::<super::Voice>(), app.state::<Enrolling>());
        let recorded = desk_voice::audio::record(part.seconds(), &cancel).map_err(|e| {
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
        let device = recorded
            .device
            .map(|d| d.name)
            .ok_or("Desk couldn’t tell which microphone it recorded from.")?;
        let audio = recorded.audio;
        let heard = Heard::of(&voice.models, &audio.samples, audio.rate)
            .map_err(|e| format!("Desk couldn’t listen to the recording: {e:#}"))?;
        let mut session = lock(&enrolling.room);
        if !enrolling.current(generation) {
            return Err(CANCELLED.to_string());
        }
        session.takes(&device, part, heard).ok_or_else(|| {
            "The microphone changed, so the test starts again. Record the room first.".to_string()
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Stops the part being recorded, keeping the parts heard.
#[tauri::command]
pub fn voice_room_stop(enrolling: State<'_, Enrolling>) {
    enrolling.stop();
}

/// Stops the part being recorded and drops what was heard.
#[tauri::command]
pub fn voice_room_cancel(enrolling: State<'_, Enrolling>) {
    enrolling.stop();
    *lock(&enrolling.room) = Session::default();
}

/// Measures the room from what was heard and keeps the result with the
/// voiceprint, for the microphone it was heard on.
#[tauri::command]
pub async fn voice_room_finish(app: AppHandle) -> CommandResult<RoomSummary> {
    tauri::async_runtime::spawn_blocking(move || {
        let enrolling = app.state::<Enrolling>();
        let embedder = lock(&enrolling.embedder)
            .clone()
            .ok_or("Desk’s voiceprint model isn’t loaded yet.")?;
        let print = enrolling
            .read_print()
            .map_err(|e| format!("Desk couldn’t read what it knows of your voice: {e:#}"))?;
        let made = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        // Measuring takes a while, and a cancel has to get by meanwhile.
        let session = lock(&enrolling.room).clone();
        let kept = session
            .measured(&embedder, print.as_ref(), made)
            .map_err(|why| match why {
                Unmeasured::NothingHeard => "Record the room and read the commands first.",
                Unmeasured::NotRead => {
                    "Desk didn’t hear you read. Record a round of reading first."
                }
                Unmeasured::NoVoiceprint => "Teach Desk your voice before testing the room.",
            })?;
        let summary = RoomSummary {
            device: kept.device.clone(),
            made,
            verdict: kept.verdict.clone(),
        };
        let saved = {
            let _session = lock(&enrolling.session);
            enrolling.store.calibrated(kept)
        }
        .map_err(|e| format!("Desk couldn’t keep the result: {e:#}"))?;
        if !saved {
            return Err("Your voiceprint changed meanwhile. Test the room again.".to_string());
        }
        *lock(&enrolling.room) = Session::default();
        super::only::changed(&app);
        Ok(summary)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Whether Only my voice applies now, and if not why. Off the main thread:
/// it reads the voiceprint, as [`super::voiceprint::voice_voiceprint`], and
/// the system's microphones.
#[tauri::command]
pub async fn voice_only_my_voice(app: AppHandle) -> CommandResult<super::only::Status> {
    crate::blocking(move || Ok(super::only::current(&app.state::<Enrolling>()).0)).await
}
