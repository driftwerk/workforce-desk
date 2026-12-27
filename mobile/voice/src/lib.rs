//! A spoken conversation with an agent, from the microphone to the speaker:
//! what the person says is heard and sent, and what the agent answers is said.
//!
//! What is done about each thing that happens is in [`rules`], which holds no
//! sound, no connection and no clock. The rest gives it all three.

mod asked;
mod cloud;
mod ear;
mod engine;
mod hears;
mod log;
mod mine;
mod outbox;
mod queue;
mod refusal;
mod rules;
mod sample;
#[cfg(test)]
mod scripted;
mod shell;
mod sound;
mod times;
mod turn;
mod view;
mod voices;
mod words;

pub use asked::{Asked, Ending, When};
pub use cloud::Computer;
pub use desk_mobile_sound::{Done, Ended, Hears, State};
pub use engine::{Loaded, load};
pub use log::log_filter;
pub use mine::{Mine, Models, Setup, Shown, Spot, Telling, Tells};
pub use outbox::Keeps;
pub use refusal::{Refusal, Refused};
pub use rules::{Heat, Listening, Person};
pub use sample::{VoiceInfo, kokoro_voices, sample};
pub use shell::{Knows, Since, Start, Talks};
pub use sound::{SharedSound, Sound};
pub use times::Times;
pub use view::{Everyone, View};
