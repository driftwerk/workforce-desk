use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use desk_mobile_sound::{Ended, State};
use desk_voice::gate::{ECHO_TAIL, Speaking};
use desk_voice::{AudioIn, AudioOut};
use tokio::sync::watch;

use crate::sound::SharedSound;

/// How much silence ends any turn, however it breaks off.
const SETTLES: Duration = Duration::from_millis(1_300);
/// As the microphone gives it.
const BLOCKS_PER_SECOND: u32 = 50;

#[derive(Default)]
struct Mic {
    gives: Option<AudioIn>,
    is_open: bool,
    /// What it last heard at.
    rate: Option<u32>,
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
        self.mic.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn hears(&self, samples: &[f32], rate: u32) {
        let mut mic = self.mic();
        mic.rate = Some(rate);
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

    /// Whether the voice is given what the microphone hears. As it no longer
    /// is, silence ends what was being said: the voice goes by what it hears,
    /// and would wait for ever.
    pub fn listens(&self, on: bool) {
        let mut mic = self.gate.mic();
        let was_open = std::mem::replace(&mut mic.is_open, on);
        if on || !was_open {
            return;
        }
        if let (Some(gives), Some(rate)) = (&mic.gives, mic.rate) {
            let block = vec![0.0; (rate / BLOCKS_PER_SECOND) as usize];
            let blocks = SETTLES.as_millis() * u128::from(BLOCKS_PER_SECOND) / 1_000;
            (0..blocks).for_each(|_| gives(&block, rate));
        }
    }
}

impl AudioOut for Ear {
    fn play(&self, samples: &[f32], rate: u32, done: Box<dyn FnOnce() + Send>) {
        let (gate, cut) = (Arc::clone(&self.gate), Arc::clone(&self.cut));
        gate.speaking.set_tail(ECHO_TAIL.max(self.sound.lag()));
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
        self.sound.stop();
    }

    fn lag(&self) -> Duration {
        self.sound.lag()
    }
}

#[cfg(test)]
mod tests;
