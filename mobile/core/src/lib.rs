//! What the phone app knows and keeps, apart from anything of iOS: the
//! computers it is paired with ([`Computers`]) and what is saved of each, the
//! hubs it is connected to ([`Hubs`]), and what the page asks of either
//! ([`Places`]) and has open to them ([`Sockets`]). What is said without a page
//! goes the same way, over a [`Wire`].

mod asks;
mod computers;
mod files;
mod fish;
mod front;
mod hubs;
mod model;
mod names;
mod pace;
mod page;
mod places;
mod record;
mod records;
mod saved;
mod screen;
mod sockets;
mod speaker;
mod vault;
mod voice_keys;
mod wire;

pub use computers::{Computers, Unknown};
pub use files::Upload;
pub use fish::{Unspoken, Words};
pub use front::Front;
pub use hubs::{End, Hub, HubState, Hubs, Joining, Shown, Step, Untold};
pub use model::model_name;
pub use page::{Calls, framed, listed_bytes};
pub use places::Places;
pub use record::{Computer, LinkState};
pub use saved::{Name, Saved};
pub use screen::Screen;
pub use sockets::{Frame, Gives, Sockets};
pub use speaker::Speaker;
pub use vault::{Unreadable, Vault};
pub use voice_keys::VoiceKeys;
pub use wire::{Unanswered, Why, Wire};
