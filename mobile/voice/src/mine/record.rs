use std::sync::{Arc, Mutex, PoisonError};

use desk_mobile_sound::{Route, State};
use tokio::sync::{Notify, watch};

use super::words;
use crate::sound::SharedSound;

/// What the microphone heard.
#[derive(Default)]
pub struct Recorded {
    pub samples: Vec<f32>,
    pub rate: u32,
    pub route: Route,
}

/// Turns the microphone off, however a recording ends.
struct Ends<'a>(&'a SharedSound);

impl Drop for Ends<'_> {
    fn drop(&mut self) {
        self.0.end();
    }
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
    let route = loop {
        let now = *state.borrow_and_update();
        match now {
            State::Running { route, .. } => break route,
            State::Starting => {}
            State::Off | State::Paused { .. } => return Err(words::not_heard(now).to_owned()),
        }
        tokio::select! {
            changed = state.changed() => changed.map_err(|_| words::TAKEN.to_owned())?,
            _ = stop.changed() => return Err(words::CANCELLED.to_owned()),
        }
    };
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
    loop {
        tokio::select! {
            () = is_whole.notified() => break,
            changed = state.changed() => {
                changed.map_err(|_| words::TAKEN.to_owned())?;
                match *state.borrow_and_update() {
                    State::Running { route: now, .. } if now == route => {}
                    State::Running { .. } | State::Starting => {
                        return Err(words::ANOTHER_WAY.to_owned());
                    }
                    now => return Err(words::not_heard(now).to_owned()),
                }
            }
            _ = stop.changed() => return Err(words::CANCELLED.to_owned()),
        }
    }
    let (samples, rate) =
        std::mem::take(&mut *heard.lock().unwrap_or_else(PoisonError::into_inner));
    Ok(Recorded {
        samples,
        rate,
        route,
    })
}
