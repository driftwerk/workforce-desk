//! What the phone app knows and keeps, apart from anything of iOS: the
//! computers it is paired with ([`Computers`]), what is saved of each, and
//! the sockets the page has open ([`Sockets`]).

mod computers;
mod record;
mod saved;
mod sockets;
mod vault;

pub use computers::{Computers, Unknown};
pub use record::{Computer, LinkState};
pub use saved::{Name, Saved};
pub use sockets::{Frame, Gives, Sockets, framed};
pub use vault::{Unreadable, Vault};
