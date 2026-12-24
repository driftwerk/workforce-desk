//! The phone's end of the link to the person's computers.
//!
//! [`pair`] makes a computer known from the code on its screen. A [`Link`]
//! then keeps one connection to it, says how that stands, and carries
//! requests and sockets over it. The encryption and the streams are
//! `workforce-phone-link`'s: this is the I/O around them.

mod http;
mod keep;
mod known;
mod line;
mod meet;
mod pair;
#[cfg(test)]
mod testing;
#[cfg(test)]
mod tests;
mod wire;

pub use http::{Answer, Failed, Socket};
pub use keep::{Erase, Link, State};
pub use known::{Code, Known};
pub use meet::Greeting;
pub use pair::{NotPaired, pair};
pub use wire::{Dial, Way, over_the_relay};
pub use workforce_phone_link::envelope::Reason;
pub use workforce_phone_link::shown_name;
