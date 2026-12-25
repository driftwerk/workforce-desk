//! Runs the sound as a conversation would, on a simulator that is asked to
//! (mobile-ios.yml): nothing else runs the Swift. A simulator's microphone
//! gives only silence, and it has no calls, headsets or other apps.

use std::io::Write;
use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, channel};
use std::time::Instant;

use desk_voice::Models;
use desk_voice::speech::speech_spans;

use super::*;

unsafe extern "C" {
    safe fn desk_audio_pretend(what: u32);
}

const INTERRUPTED: u32 = 0;
const MAY_RESUME: u32 = 1;
const RESET: u32 = 2;

const LIMIT: Duration = Duration::from_secs(20);
const RATE: u32 = 24_000;

/// Writes what came of it to the app's own folder for passing files.
pub fn run_if_asked() {
    if std::env::var_os("DESK_SOUND_CHECK").is_none() {
        return;
    }
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_secs(3));
        match check() {
            Ok(said) => note(&format!("passed: {said}")),
            Err(why) => note(&format!("FAILED: {why}")),
        }
    });
}

/// Adds `line` to what the check has said, so that where it stops can be seen.
fn note(line: &str) {
    let kept = std::env::temp_dir().join("sound-check.txt");
    let written = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(kept)
        .and_then(|mut file| writeln!(file, "{line}"));
    if let Err(why) = written {
        tracing::error!(error = %why, line, "what came of the sound check couldn't be kept");
    }
}

fn check() -> Result<String, String> {
    // The speech library is in the app and answers.
    if speech_spans(&Models::new("/nowhere"), &[0.0; 512]).is_ok() {
        return Err("a speech model was loaded that isn't there".into());
    }
    let audio = Audio(());
    let voice = open(&audio)?;
    if audio.open().is_ok() {
        return Err("two conversations have the sound".into());
    }

    static PIECES: AtomicUsize = AtomicUsize::new(0);
    static ODD: AtomicU32 = AtomicU32::new(0);
    voice.hear(Box::new(|samples, rate| {
        PIECES.fetch_add(1, Ordering::Relaxed);
        if samples.len() != (rate / 50) as usize {
            ODD.fetch_add(1, Ordering::Relaxed);
        }
    }));
    note("it runs");
    let before = Instant::now();
    let sentences = [tone(&voice, 1), tone(&voice, 1)];
    for played in sentences {
        ended(&played)?;
    }
    let took = before.elapsed();
    if took < Duration::from_millis(1_900) {
        return Err(format!("two seconds of speech ended after {took:?}"));
    }
    let pieces = PIECES.load(Ordering::Relaxed);
    if pieces < 75 || ODD.load(Ordering::Relaxed) > 0 {
        return Err(format!(
            "{pieces} pieces came in {took:?}, some of them odd"
        ));
    }

    note("speech was played");
    let long = tone(&voice, 60);
    std::thread::sleep(Duration::from_millis(500));
    voice.stop();
    ended(&long)?;
    ended(&tone(&voice, 1))?;
    let (state, block, lag) = (*voice.state().borrow(), voice.block(), voice.lag());

    note("speech was stopped");
    let cut_off = tone(&voice, 60);
    desk_audio_pretend(INTERRUPTED);
    ended(&cut_off)?;
    let interrupted = State::Paused {
        why: Why::Interrupted,
        needs_tap: false,
    };
    becomes(&voice, |state| state == interrupted)?;
    note("it was interrupted");
    desk_audio_pretend(MAY_RESUME);
    becomes(&voice, runs)?;
    note("it went on");
    let over_a_reset = tone(&voice, 1);
    desk_audio_pretend(RESET);
    note("it was reset");
    ended(&over_a_reset)?;
    becomes(&voice, runs)?;

    note("it runs after the reset");
    let shown = voice.state();
    drop(voice);
    if *shown.borrow() != State::Off {
        return Err(format!("{:?} once closed", *shown.borrow()));
    }
    note("it was closed");
    let again = open(&audio)?;
    ended(&tone(&again, 1))?;
    drop(again);
    Ok(format!(
        "{state:?}, {pieces} pieces in {took:?}, {block:?} at once, {lag:?} behind"
    ))
}

fn open(audio: &Audio) -> Result<Arc<Voice>, String> {
    let voice = audio.open().map_err(|why| why.to_string())?;
    becomes(&voice, runs)?;
    Ok(voice)
}

fn runs(state: State) -> bool {
    matches!(state, State::Running { .. })
}

fn becomes(voice: &Voice, wanted: impl Fn(State) -> bool) -> Result<(), String> {
    let state = voice.state();
    let since = Instant::now();
    while !wanted(*state.borrow()) {
        if since.elapsed() > LIMIT {
            return Err(format!("still {:?} after {LIMIT:?}", *state.borrow()));
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    Ok(())
}

fn tone(voice: &Voice, seconds: u32) -> Receiver<()> {
    let samples: Vec<f32> = (0..seconds * RATE)
        .map(|i| (i as f32 * 0.1).sin() * 0.1)
        .collect();
    let (tx, rx) = channel();
    let done = Box::new(move || {
        let _ = tx.send(());
    });
    voice.play(&samples, RATE, done);
    rx
}

fn ended(played: &Receiver<()>) -> Result<(), String> {
    let within = played.recv_timeout(LIMIT);
    within.map_err(|_| "speech never ended".into())
}
