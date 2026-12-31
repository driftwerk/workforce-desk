use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use desk_mobile_sound::{Ended, State};
use desk_voice::gate::{ECHO_TAIL, Speaking};
use desk_voice::{AudioIn, AudioOut};
use tokio::sync::watch;

use crate::sound::SharedSound;

/// How much longer than [`AudioOut::lag`] Desk may be heard once it is told to
/// stop: the phone does so a moment later, and what it was playing goes out.
const STOPS_WITHIN: Duration = Duration::from_millis(100);
/// How long after someone began to talk Desk may be kept from speaking. Words
/// have been made out by then, and cut it short: this is noise, or music.
const HEARD_OUT_FOR: Duration = Duration::from_secs(3);

fn locked<T>(what: &Mutex<T>) -> MutexGuard<'_, T> {
    what.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Default)]
struct Mic {
    gives: Option<AudioIn>,
    is_open: bool,
    silence: Vec<f32>,
}

/// What stands between the microphone and the voice. It holds nothing of the
/// sound, which holds it.
struct Gate {
    speaking: Speaking,
    state: watch::Receiver<State>,
    mic: Mutex<Mic>,
}

impl Gate {
    fn mic(&self) -> MutexGuard<'_, Mic> {
        locked(&self.mic)
    }

    fn hears(&self, samples: &[f32], rate: u32) {
        let mut mic = self.mic();
        let Mic {
            gives: Some(gives),
            is_open: true,
            silence,
            ..
        } = &mut *mic
        else {
            return;
        };
        let hears_desk = !matches!(
            *self.state.borrow(),
            State::Running {
                hears_desk: false,
                ..
            }
        );
        gives(
            match hears_desk {
                true => self.speaking.gated(samples, silence),
                false => samples,
            },
            rate,
        );
    }

    fn is_running(&self) -> bool {
        matches!(*self.state.borrow(), State::Running { .. })
    }

    /// Whether speaking now would keep the person from being heard.
    fn would_shut(&self) -> bool {
        let state = *self.state.borrow();
        let hears_desk = matches!(
            state,
            State::Running {
                hears_desk: true,
                ..
            }
        );
        hears_desk && self.speaking.pending() == 0
    }

    fn cancels_echo(&self) -> bool {
        matches!(*self.state.borrow(), State::Running { route, .. } if route.cancels_echo())
    }
}

/// Whether someone else has the floor, for what is ready to be said.
#[derive(Default)]
struct Floor {
    /// Since when someone talks, until it is known what came of it.
    talking: Option<Instant>,
    /// How often Desk was told to stop.
    stops: u64,
}

/// The phone's sound as the voice has it: where the microphone hears Desk
/// speak, silence while it does, and nothing at all unless it is listened to.
pub struct Ear {
    sound: SharedSound,
    gate: Arc<Gate>,
    floor: Mutex<Floor>,
    /// Told of each change to `floor` that lets go of what waits for it.
    given_up: Condvar,
    /// Whether the person holds to talk. It is locked while the tail is set.
    is_held: Mutex<bool>,
    /// Told when the sound cut short what was being said, and says it again
    /// once it can.
    cut: Arc<dyn Fn() + Send + Sync>,
}

impl Ear {
    pub fn on(sound: SharedSound, cut: impl Fn() + Send + Sync + 'static) -> Arc<Self> {
        let gate = Arc::new(Gate {
            speaking: Speaking::default(),
            state: sound.state(),
            mic: Mutex::default(),
        });
        let hears = Arc::clone(&gate);
        sound.hear(Box::new(move |samples, rate| hears.hears(samples, rate)));
        Arc::new(Self {
            sound,
            gate,
            floor: Mutex::default(),
            given_up: Condvar::new(),
            is_held: Mutex::default(),
            cut: Arc::new(cut),
        })
    }

    /// Whom what is heard goes to.
    pub fn gives(&self, to: AudioIn) {
        self.gate.mic().gives = Some(to);
    }

    /// Whether the voice is given what the microphone hears. Once this is back
    /// it is given nothing more, if not.
    pub fn listens(&self, on: bool) {
        self.gate.mic().is_open = on;
    }

    /// Whether someone talks. They no longer do once it is known what came of
    /// it, not as they pause.
    pub fn is_talked_to(&self, on: bool) {
        locked(&self.floor).talking = on.then(Instant::now);
        self.given_up.notify_all();
    }

    /// Whether the person holds to talk. What they say as they press is theirs
    /// to have heard: where iOS takes most of Desk's voice out, no more is kept
    /// from it than Desk may still be heard in.
    pub fn is_held(&self, on: bool) {
        let mut is_held = locked(&self.is_held);
        *is_held = on;
        self.gate.speaking.set_tail(self.tail(on));
    }

    /// How long after Desk spoke nobody is heard.
    fn tail(&self, is_held: bool) -> Duration {
        let lag = self.sound.lag();
        let whole = ECHO_TAIL.max(lag);
        match is_held && self.gate.cancels_echo() {
            true => whole.min(lag + STOPS_WITHIN),
            false => whole,
        }
    }

    /// Waits while someone talks who would no longer be heard. Whether Desk may
    /// still speak: not if it was told to stop meanwhile.
    fn waits(&self) -> bool {
        if !self.gate.would_shut() {
            return true;
        }
        let floor = locked(&self.floor);
        let Some(since) = floor.talking else {
            return true;
        };
        let stops = floor.stops;
        let left = HEARD_OUT_FOR.saturating_sub(since.elapsed());
        let waited = self.given_up.wait_timeout_while(floor, left, |floor| {
            floor.talking.is_some() && floor.stops == stops
        });
        let (floor, _) = waited.unwrap_or_else(PoisonError::into_inner);
        floor.stops == stops
    }
}

impl AudioOut for Ear {
    /// It may wait before this is back, so that what is said stays in order.
    fn play(&self, samples: &[f32], rate: u32, done: Box<dyn FnOnce() + Send>) {
        if !self.waits() {
            return done();
        }
        let (gate, cut) = (Arc::clone(&self.gate), Arc::clone(&self.cut));
        {
            let is_held = locked(&self.is_held);
            gate.speaking.set_tail(self.tail(*is_held));
        }
        gate.speaking.started();
        let ended = move |ended| {
            gate.speaking.finished();
            match ended == Ended::Cut && !gate.is_running() {
                true => cut(),
                false => done(),
            }
        };
        self.sound.say(samples, rate, Box::new(ended));
    }

    fn stop(&self) {
        locked(&self.floor).stops += 1;
        self.given_up.notify_all();
        self.sound.stop();
    }

    fn lag(&self) -> Duration {
        self.sound.lag()
    }
}

#[cfg(test)]
mod tests;
