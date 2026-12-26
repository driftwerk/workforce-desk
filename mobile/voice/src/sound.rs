use std::sync::Arc;
use std::time::Duration;

use desk_mobile_sound::{Done, Hears, State};
use tokio::sync::watch;

/// The phone's microphone and speaker, for one conversation.
pub trait Sound: Send + Sync + 'static {
    fn state(&self) -> watch::Receiver<State>;

    /// Gives `hears` what the microphone hears from now on.
    fn hear(&self, hears: Hears);

    /// Says `samples` after what is already to be said, and then runs `done`
    /// with whether all of them were played.
    fn say(&self, samples: &[f32], rate: u32, done: Done);

    /// Says nothing more of what it was given.
    fn stop(&self);

    /// How long after something was said the microphone may still hear it.
    fn lag(&self) -> Duration;

    fn mute(&self, on: bool);

    /// The person asked for it to go on.
    fn carry_on(&self);

    /// Turns the microphone and the speaker off at once.
    fn end(&self);
}

pub type SharedSound = Arc<dyn Sound>;
