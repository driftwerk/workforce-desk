//! The phone's microphone and speaker during a spoken conversation: when they
//! run, what is done when iOS takes them away, and how sound passes between
//! them and Desk's voice. `mobile/audio` does what this decides.

mod ear;
mod keeper;
mod pieces;
mod ring;
mod sound;
mod state;
#[cfg(test)]
mod swift;

pub use keeper::{Act, Event, Facts};
pub use sound::{Answer, Conversation, NotOpened, Phone, SPEAKER_RATE, Sound};
pub use state::{Mode, Route, State, Why};

/// Given what the microphone hears, 20 ms at a time, and its rate.
pub type Hears = Box<dyn Fn(&[f32], u32) + Send + Sync>;
/// Turns speech at one rate into the same at [`SPEAKER_RATE`], a stretch at a
/// time.
pub type Converts = Box<dyn FnMut(&[f32]) -> Vec<f32> + Send>;
/// Told once speech has been played, or won't be.
pub type Done = Box<dyn FnOnce(Ended) + Send>;

/// How a sentence ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ended {
    /// All of it was played.
    Whole,
    /// Some of it wasn't, or none was.
    Cut,
}
