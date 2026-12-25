//! The voice trial: how fast Desk's own voice models run on a phone, and
//! whether its sound keeps going while locked and beside another app's. What
//! it finds is kept as plain text of times and counts: never sound, and never
//! the words heard.

mod bench;
mod ears;
mod notes;
mod pause;
mod phone;
mod sound;
mod speed;
mod step;
mod talk;
mod times;
mod trial;

pub use phone::{Condition, Event, Hears, Heat, Phone, Piece, Played, Tells};
pub use sound::Plan;
pub use trial::{Run, Shown, Trial};
