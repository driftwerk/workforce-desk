use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use desk_mobile_sound::{Ended, State};
use desk_voice::gate::{ECHO_TAIL, Speaking};
use desk_voice::{AudioIn, AudioOut};
use tokio::sync::watch;

use crate::sound::SharedSound;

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
    /// Until when all that was given to be said is heard.
    heard_until: Mutex<Option<Instant>>,
}

impl Gate {
    fn mic(&self) -> MutexGuard<'_, Mic> {
        self.mic.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn heard_until(&self) -> MutexGuard<'_, Option<Instant>> {
        self.heard_until
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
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
}

/// The phone's sound as the voice has it: where the microphone hears Desk
/// speak, silence while it does, and nothing at all unless it is listened to.
pub struct Ear {
    sound: SharedSound,
    gate: Arc<Gate>,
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
            heard_until: Mutex::default(),
        });
        let hears = Arc::clone(&gate);
        sound.hear(Box::new(move |samples, rate| hears.hears(samples, rate)));
        Arc::new(Self {
            sound,
            gate,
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

    /// How long what was given to be said is still heard, whoever says it.
    pub fn still_heard(&self) -> Duration {
        let until = *self.gate.heard_until();
        until.map_or(Duration::ZERO, |until| {
            until.saturating_duration_since(Instant::now())
        })
    }
}

pub fn lasts(samples: &[f32], rate: u32) -> Duration {
    Duration::from_secs_f64(samples.len() as f64 / f64::from(rate.max(1)))
}

impl AudioOut for Ear {
    fn play(&self, samples: &[f32], rate: u32, done: Box<dyn FnOnce() + Send>) {
        let (gate, cut) = (Arc::clone(&self.gate), Arc::clone(&self.cut));
        gate.speaking.set_tail(ECHO_TAIL.max(self.sound.lag()));
        gate.speaking.started();
        {
            let mut until = gate.heard_until();
            let now = Instant::now();
            *until = Some(until.map_or(now, |until| until.max(now)) + lasts(samples, rate));
        }
        let ended = move |ended| {
            gate.speaking.finished();
            match ended == Ended::Cut && !gate.is_running() {
                true => {
                    *gate.heard_until() = None;
                    cut();
                }
                false => done(),
            }
        };
        self.sound.say(samples, rate, Box::new(ended));
    }

    fn stop(&self) {
        *self.gate.heard_until() = None;
        self.sound.stop();
    }

    fn lag(&self) -> Duration {
        self.sound.lag()
    }
}

#[cfg(test)]
mod tests;
