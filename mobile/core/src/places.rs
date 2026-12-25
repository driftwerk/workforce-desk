use std::future::pending;
use std::sync::Arc;

use bytes::Bytes;
use desk_mobile_link::{Answer, Link};
use uuid::Uuid;

use crate::asks::{asks_for_desk, asks_for_hub};
use crate::computers::Computers;
use crate::hubs::{Door, Hubs};
use crate::page::MAX_MESSAGE;
use crate::saved::Name;
use crate::sockets::{Gives, Sockets};

/// Everywhere the page may ask for something, by one id: the person's
/// computers and their hubs, each held to what may be asked of its kind.
pub struct Places {
    computers: Arc<Computers>,
    hubs: Arc<Hubs>,
}

enum Place {
    Computer(Arc<Link>),
    Hub(Door),
}

impl Places {
    pub fn new(computers: Arc<Computers>, hubs: Arc<Hubs>) -> Self {
        Self { computers, hubs }
    }

    fn find(&self, id: Uuid, method: &str, target: &str) -> Result<Place, String> {
        if self.hubs.has(id) {
            return match asks_for_hub(method, target) {
                true => self
                    .hubs
                    .page_door(id)
                    .map(Place::Hub)
                    .ok_or_else(|| "The workspace hasn't answered yet.".into()),
                false => Err("The page may not ask a workspace for that.".into()),
            };
        }
        match asks_for_desk(method, target) {
            true => self
                .computers
                .link_to(id)
                .map(Place::Computer)
                .map_err(|why| why.to_string()),
            false => Err("The page may not ask a computer for that.".into()),
        }
    }

    /// What was saved of the place `id` as `name`.
    pub fn read(&self, id: Uuid, name: Name) -> Result<Option<String>, String> {
        match self.hubs.has(id) {
            true => self.hubs.read(id, name),
            false => self.computers.read(id, name),
        }
    }

    /// Saves something of the place `id`, while it is connected.
    pub fn save(&self, id: Uuid, name: Name, value: &str) -> Result<(), String> {
        match self.hubs.has(id) {
            true => self.hubs.save(id, name, value),
            false => self.computers.save(id, name, value),
        }
    }

    /// Asks the place `id` for `target`, once.
    pub async fn request(
        &self,
        id: Uuid,
        method: &str,
        target: &str,
        body: Option<(&str, Bytes)>,
    ) -> Result<Answer, String> {
        match self.find(id, method, target)? {
            Place::Computer(link) => link
                .request(method, target, body)
                .await
                .map_err(|why| why.to_string()),
            Place::Hub(door) => door
                .request(method, target, body)
                .await
                .map_err(|why| why.to_string()),
        }
    }

    /// Opens the socket at `target` of the place `id`, among `sockets`.
    pub fn open(
        &self,
        sockets: &Sockets,
        id: Uuid,
        target: String,
        gives: Gives,
    ) -> Result<u32, String> {
        Ok(match self.find(id, "GET", &target)? {
            Place::Computer(link) => sockets.open(
                async move { link.socket(&target, MAX_MESSAGE).await },
                pending(),
                gives,
            ),
            Place::Hub(door) => sockets.open(
                async move { door.socket(&target).await },
                self.hubs.gone(id),
                gives,
            ),
        })
    }
}
