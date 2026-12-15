//! Test my room: the person stays quiet while the room is heard, then reads
//! commands aloud in rounds. Desk keeps what it heard until it is asked to
//! measure, then keeps the result with the voiceprint, for the microphone
//! it was heard on.

use std::ops::Range;
use std::sync::atomic::Ordering;
use std::time::{SystemTime, UNIX_EPOCH};

use desk_voice::personal::{Personal, Thresholds};
use desk_voice::resample::{Resampler, SPEECH_RATE};
use desk_voice::room::{self, QUIET_SECONDS, ROUND_SECONDS, Recordings};
use desk_voice::speech::speech_spans;
use desk_voice::voiceprint::cohort::Cohort;
use desk_voice::voiceprint::{Calibration, Refusal, RoomSummary, Scorer, Speakers};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use super::voiceprint::{CANCELLED, loaded};
use super::{CommandResult, Enrolling, lock};

/// What a part of the test is: the room alone, or the person reading.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Part {
    Quiet,
    Read,
}

/// Speech heard in one part, 16 kHz, and where in it.
#[derive(Debug, Default, Clone)]
struct Heard {
    speech: Vec<f32>,
    spans: Vec<Range<usize>>,
}

/// What the test has heard so far, all on one microphone.
#[derive(Debug, Default)]
pub struct Session {
    device: Option<String>,
    quiet: Option<Heard>,
    rounds: Vec<Heard>,
}

impl Session {
    /// The rounds of reading as one recording.
    fn read(&self) -> Heard {
        let mut all = Heard::default();
        for round in &self.rounds {
            let at = all.speech.len();
            all.speech.extend_from_slice(&round.speech);
            all.spans
                .extend(round.spans.iter().map(|s| s.start + at..s.end + at));
        }
        all
    }

    /// How many trials of the person the reading holds.
    fn trials(&self) -> usize {
        self.rounds
            .iter()
            .map(|r| room::clips(&r.speech, &r.spans).len())
            .sum()
    }
}

/// What a part came to, for the page to say how much is still needed.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PartHeard {
    /// Stretches of the person's reading heard so far, over all rounds.
    pub trials: usize,
    /// Stretches of speech the room itself had.
    pub room_voices: usize,
    pub needed: usize,
}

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
        let seconds = match part {
            Part::Quiet => QUIET_SECONDS,
            Part::Read => ROUND_SECONDS,
        };
        let recorded = desk_voice::audio::record(seconds, &cancel).map_err(|e| {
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
        let speech = Resampler::new(audio.rate, SPEECH_RATE).process(&audio.samples);
        let spans = speech_spans(&voice.models, &speech)
            .map_err(|e| format!("Desk couldn’t listen to the recording: {e:#}"))?;
        let mut session = lock(&enrolling.room);
        if !enrolling.current(generation) {
            return Err(CANCELLED.to_string());
        }
        if session.device.as_ref().is_some_and(|d| *d != device) {
            *session = Session::default();
            return Err(
                "The microphone changed, so the test starts again. Record the room first."
                    .to_string(),
            );
        }
        session.device = Some(device);
        let heard = Heard { speech, spans };
        match part {
            Part::Quiet => session.quiet = Some(heard),
            Part::Read => session.rounds.push(heard),
        }
        Ok(PartHeard {
            trials: session.trials(),
            room_voices: session
                .quiet
                .as_ref()
                .map_or(0, |q| room::clips(&q.speech, &q.spans).len()),
            needed: room::MIN_TARGET,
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
        let (device, quiet, read) = {
            let session = lock(&enrolling.room);
            let device = session
                .device
                .clone()
                .ok_or("Record the room and read the commands first.")?;
            (
                device,
                session.quiet.clone().unwrap_or_default(),
                session.read(),
            )
        };
        if read.spans.is_empty() {
            return Err("Desk didn’t hear you read. Record a round of reading first.".to_string());
        }
        let embedder = lock(&enrolling.embedder)
            .clone()
            .ok_or("Desk’s voiceprint model isn’t loaded yet.")?;
        let print = enrolling
            .read_print()
            .map_err(|e| format!("Desk couldn’t read what it knows of your voice: {e:#}"))?
            .filter(|p| p.model == embedder.model())
            .ok_or("Teach Desk your voice before testing the room.")?;
        let centroid = print.centroid();
        let cohort = Cohort::pinned();
        let scorer = Scorer::new(centroid.clone(), cohort.norm.clone());
        let make = || {
            Personal::new(
                Box::new(embedder.clone()),
                centroid.clone(),
                cohort.norm.clone(),
                Thresholds::MEASURED,
            )
        };
        let heard = room::run(
            &Recordings {
                quiet: &quiet.speech,
                quiet_spans: &quiet.spans,
                read: &read.speech,
                read_spans: &read.spans,
            },
            make,
            &scorer,
            &cohort.reference,
        );
        let made = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        let kept = Calibration {
            device: device.clone(),
            made,
            centroid,
            thresholds: heard.thresholds,
            verdict: heard.verdict.clone(),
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
        Ok(RoomSummary {
            device,
            made,
            verdict: heard.verdict,
        })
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

#[cfg(test)]
#[allow(clippy::single_range_in_vec_init)]
mod tests {
    use super::*;

    fn heard(spans: &[Range<usize>], len: usize) -> Heard {
        Heard {
            speech: vec![0.1; len],
            spans: spans.to_vec(),
        }
    }

    #[test]
    fn rounds_are_one_reading_and_each_stretch_counts_once() {
        let rate = SPEECH_RATE as usize;
        let session = Session {
            device: Some("USB".into()),
            quiet: None,
            rounds: vec![
                heard(&[0..2 * rate, 3 * rate..5 * rate], 6 * rate),
                heard(&[rate..3 * rate], 4 * rate),
            ],
        };
        let all = session.read();
        assert_eq!(all.speech.len(), 10 * rate);
        assert_eq!(
            all.spans,
            [0..2 * rate, 3 * rate..5 * rate, 7 * rate..9 * rate]
        );
        assert_eq!(session.trials(), 3);
    }
}
