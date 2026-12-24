//! What the phone app knows and keeps, apart from anything of iOS: the
//! computers it is paired with ([`Computers`]), what is saved of each, and
//! the sockets the page has open ([`Sockets`]).

mod asks;
mod computers;
mod model;
mod page;
mod record;
mod saved;
mod sockets;
mod vault;

pub use asks::asks_for_desk;
pub use computers::{Computers, Unknown};
pub use model::model_name;
pub use page::{Calls, framed, listed_bytes};
pub use record::{Computer, LinkState};
pub use saved::{Name, Saved};
pub use sockets::{Frame, Gives, Sockets};
pub use vault::{Unreadable, Vault};
