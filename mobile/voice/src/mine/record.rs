use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use desk_mobile_sound::{Mode, Route, State};
use tokio::sync::{Notify, watch};
use tokio::time::{Instant, sleep};

use super::words;
use crate::sound::SharedSound;

/// How long the person has to choose a microphone mode.
const CHOOSES: Duration = Duration::from_secs(60);

/// How long after the microphone was turned on iOS may still say another mode
/// than the one it is in.
const SETTLES: Duration = Duration::from_secs(2);

/// What the microphone heard.
#[derive(Default)]
pub struct Recorded {
    pub samples: Vec<f32>,
    pub rate: u32,
    pub route: Route,
    pub mode: Mode,
}

/// Turns the microphone off, however a recording ends.
struct Ends<'a>(&'a SharedSound);

impl Drop for Ends<'_> {
    fn drop(&mut self) {
        self.0.end();
    }
}

/// What the microphone of `sound` is heard by, once it is on.
async fn runs(
    state: &mut watch::Receiver<State>,
    stop: &mut watch::Receiver<u64>,
) -> Result<(Route, Mode), String> {
    loop {
        let now = *state.borrow_and_update();
        match now {
            State::Running { route, mode, .. } => return Ok((route, mode)),
            State::Starting => {}
            State::Off | State::Paused { .. } => return Err(words::not_heard(now).to_owned()),
        }
        tokio::select! {
            changed = state.changed() => changed.map_err(|_| words::TAKEN.to_owned())?,
            _ = stop.changed() => return Err(words::CANCELLED.to_owned()),
        }
    }
}

/// Has the person choose a microphone mode by what `asks` shows, with the
/// microphone of `sound` on meanwhile: the one they chose. It waits for one
/// until `stop` changes, or for [`CHOOSES`].
pub async fn chooses(
    sound: &SharedSound,
    stop: &mut watch::Receiver<u64>,
    asks: impl FnOnce(),
) -> Result<Mode, String> {
    let _ends = Ends(sound);
    let mut state = sound.state();
    let (_, before) = runs(&mut state, stop).await?;
    if before == Mode::Without {
        return Err(words::NO_MODES.to_owned());
    }
    asks();
    let chosen = async {
        loop {
            if state.changed().await.is_err() {
                return before;
            }
            if let State::Running { mode, .. } = *state.borrow_and_update()
                && mode != before
            {
                return mode;
            }
        }
    };
    Ok(tokio::select! {
        mode = chosen => mode,
        _ = stop.changed() => before,
        () = sleep(CHOOSES) => before,
    })
}

/// `seconds` of what the microphone of `sound` hears, from when it hears
/// anything, which `begins` is told; none once `stop` changes. The sound is off
/// when this is back.
pub async fn records(
    sound: &SharedSound,
    seconds: f32,
    stop: &mut watch::Receiver<u64>,
    begins: impl FnOnce(),
) -> Result<Recorded, String> {
    let _ends = Ends(sound);
    let mut state = sound.state();
    let (route, mut mode) = runs(&mut state, stop).await?;
    let (heard, is_whole) = (
        Arc::new(Mutex::new((Vec::new(), 0))),
        Arc::new(Notify::new()),
    );
    let (hears, whole) = (Arc::clone(&heard), Arc::clone(&is_whole));
    sound.hear(Box::new(move |block, rate| {
        let mut heard = hears.lock().unwrap_or_else(PoisonError::into_inner);
        let (samples, of) = &mut *heard;
        let wanted = (seconds * rate as f32) as usize;
        if *of == 0 || *of == rate {
            *of = rate;
            let room = wanted.saturating_sub(samples.len()).min(block.len());
            samples.extend_from_slice(&block[..room]);
        }
        if samples.len() >= wanted {
            whole.notify_one();
        }
    }));
    begins();
    let began = Instant::now();
    loop {
        tokio::select! {
            biased;
            // First, as what was heard whole may have been heard another way.
            changed = state.changed() => {
                changed.map_err(|_| words::TAKEN.to_owned())?;
                match *state.borrow_and_update() {
                    State::Running { route: now, mode: to, .. }
                        if now == route && (to == mode || began.elapsed() < SETTLES) =>
                    {
                        mode = to;
                    }
                    State::Running { .. } | State::Starting => {
                        return Err(words::ANOTHER_WAY.to_owned());
                    }
                    now => return Err(words::not_heard(now).to_owned()),
                }
            }
            _ = stop.changed() => return Err(words::CANCELLED.to_owned()),
            () = is_whole.notified() => break,
        }
    }
    let (samples, rate) =
        std::mem::take(&mut *heard.lock().unwrap_or_else(PoisonError::into_inner));
    Ok(Recorded {
        samples,
        rate,
        route,
        mode,
    })
}
