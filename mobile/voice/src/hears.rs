use std::sync::{Arc, Mutex, PoisonError};

use desk_voice::{
    AudioOut, CloudVoiceFailed, Made, StopReason, TurnTimes, Utterance, VoiceEvents, VoiceState,
    Who,
};
use tokio::sync::mpsc;
use uuid::Uuid;

use crate::ear::Ear;
use crate::rules::{Spoken, Voice};

/// Tells the loop of one conversation what its voice hears and says.
pub struct Hears {
    tells: mpsc::UnboundedSender<Voice>,
    ear: Arc<Ear>,
    /// How long the turn that is told of next took to be known.
    turn: Mutex<Option<TurnTimes>>,
}

impl Hears {
    pub fn new(tells: mpsc::UnboundedSender<Voice>, ear: Arc<Ear>) -> Self {
        Self {
            tells,
            ear,
            turn: Mutex::default(),
        }
    }

    fn tells(&self, voice: Voice) {
        let is_talked_to = match voice {
            Voice::Hears(true) => Some(true),
            Voice::Said(..) | Voice::Unclear | Voice::Nothing => Some(false),
            _ => None,
        };
        let _ = self.tells.send(voice);
        if let Some(on) = is_talked_to {
            self.ear.is_talked_to(on);
        }
    }
}

impl VoiceEvents for Hears {
    fn state(&self, _state: &VoiceState) {}

    fn utterance(&self, utterance: &Utterance) {
        let mut turn = self.turn.lock().unwrap_or_else(PoisonError::into_inner);
        let spoken = turn.take().map(|times| Spoken {
            words: times.words,
            decided: times.decided,
            judged: times.judged,
            ago: times.ended.elapsed(),
        });
        self.tells(Voice::Said(Uuid::new_v4(), utterance.text.clone(), spoken));
    }

    fn unheard(&self) {
        self.tells(Voice::Nothing);
    }

    fn error(&self, message: &str) {
        tracing::warn!(message, "the voice failed at something");
    }

    fn stopped(&self, reason: StopReason) {
        self.tells(Voice::Stopped(reason));
    }

    fn heard(&self, who: Who) {
        if who == Who::Someone {
            self.tells(Voice::Nothing);
        }
    }

    fn hearing(&self, speaking: bool) {
        self.tells(Voice::Hears(speaking));
    }

    fn early(&self, text: &str) {
        self.tells(Voice::Early(text.to_owned()));
    }

    fn unclear(&self) {
        self.tells(Voice::Unclear);
    }

    fn turn(&self, times: &TurnTimes) {
        *self.turn.lock().unwrap_or_else(PoisonError::into_inner) = Some(*times);
    }

    fn playing(&self, made: Option<Made>) {
        let lag = self.ear.lag();
        self.tells(Voice::Speaks { lag, made });
    }

    /// What makes it tells why itself.
    fn cloud_voice_failed(&self, _failed: &CloudVoiceFailed) {}

    fn said(&self) {
        self.tells(Voice::Spoke);
    }

    fn dropped(&self, count: usize) {
        self.tells(Voice::Dropped(count));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    use desk_mobile_sound::Route;

    use crate::scripted::{Phone, RATE, aloud};

    #[test]
    fn someone_else_heard_says_nothing_to_the_agent() {
        let (tells, mut told) = mpsc::unbounded_channel();
        let hears = Hears::new(tells, Ear::on(Phone::new(), || {}));
        hears.heard(Who::You);
        assert!(told.try_recv().is_err());
        hears.heard(Who::Someone);
        assert_eq!(told.try_recv(), Ok(Voice::Nothing));
    }

    #[test]
    fn desk_waits_until_it_is_known_what_came_of_who_talks_not_for_a_pause() {
        let phone = Phone::new();
        phone.is(aloud(Route::Phone));
        let ear = Ear::on(phone.clone(), || {});
        let hears = Hears::new(mpsc::unbounded_channel().0, Arc::clone(&ear));
        hears.hearing(true);
        hears.hearing(false);
        let given = std::thread::scope(|scope| {
            scope.spawn(|| ear.play(&[1.0; 10], RATE, Box::new(|| {})));
            std::thread::sleep(Duration::from_millis(200));
            let given = phone.said().len();
            hears.unclear();
            given
        });
        assert_eq!((given, phone.said().len()), (0, 1));
    }
}
