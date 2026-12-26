use std::future::pending;
use std::sync::Arc;

use bytes::Bytes;
use desk_mobile_link::{Answer, Link, State};
use serde_json::json;
use uuid::Uuid;

use crate::asks::{asks_a_provider, asks_for_desk, asks_for_hub};
use crate::computers::Computers;
use crate::hubs::{Door, Hubs};
use crate::pace::Pace;
use crate::page::MAX_MESSAGE;
use crate::saved::Name;
use crate::sockets::{Gives, Sockets};
use crate::speaker::Speaker;
use crate::wire::{Unanswered, Why, Wire};

/// What the voices of a computer's own agents are kept under.
const OWN_AGENTS: &str = "computer";

/// Everywhere the page may ask for something, by one id: the person's
/// computers and their hubs, each held to what may be asked of its kind.
pub struct Places {
    pub(crate) computers: Arc<Computers>,
    pub(crate) hubs: Arc<Hubs>,
    pub(crate) pace: Pace,
}

enum Place {
    Computer(Arc<Link>),
    Hub(Door),
}

impl Places {
    pub fn new(computers: Arc<Computers>, hubs: Arc<Hubs>) -> Self {
        Self {
            computers,
            hubs,
            pace: Pace::default(),
        }
    }

    fn find(&self, id: Uuid, method: &str, target: &str) -> Result<Place, Unanswered> {
        if self.hubs.has(id) {
            return match asks_for_hub(method, target) {
                true => self.hubs.page_door(id).map(Place::Hub).ok_or_else(|| {
                    Unanswered::new(Why::NeverLeft, "The workspace hasn't answered yet.")
                }),
                false => Err(Unanswered::new(
                    Why::Unsendable,
                    "The page may not ask a workspace for that.",
                )),
            };
        }
        match asks_for_desk(method, target) {
            true => self
                .computers
                .link_to(id)
                .map(Place::Computer)
                .map_err(Unanswered::from),
            false => Err(Unanswered::new(
                Why::Unsendable,
                "The page may not ask a computer for that.",
            )),
        }
    }

    /// The computer that speaks for the agents at the place `id`: a computer
    /// for its own, and `chosen` for those of a hub, else the first there is.
    pub fn speaker(&self, id: Uuid, chosen: Option<Uuid>) -> Option<Speaker> {
        let chosen = chosen.filter(|id| self.computers.link_to(*id).is_ok());
        let (id, place) = match self.hubs.has(id) {
            true => (
                chosen.or_else(|| self.computers.first())?,
                self.hubs.voices_at(id)?,
            ),
            false => (id, OWN_AGENTS.to_owned()),
        };
        Some(Speaker {
            computers: Arc::clone(&self.computers),
            id,
            place,
        })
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
    ) -> Result<Answer, Unanswered> {
        Ok(match self.find(id, method, target)? {
            Place::Computer(_)
                if asks_a_provider(method, target).is_some_and(|asks| !self.pace.lets(asks)) =>
            {
                too_fast()
            }
            Place::Computer(link) => link.request(method, target, body).await?,
            Place::Hub(door) => door.request(method, target, body).await?,
        })
    }

    /// Whether there is a place `id` that can be asked for anything.
    pub fn has(&self, id: Uuid) -> bool {
        self.hubs.has(id) || self.computers.link_to(id).is_ok()
    }

    /// Whether the place `id` is a hub, rather than a computer.
    pub fn is_hub(&self, id: Uuid) -> bool {
        self.hubs.has(id)
    }

    /// Connects to the socket at `target` of the place `id`, for what is said
    /// without a page. A hub that refuses is asked who this phone is there.
    pub async fn connect(&self, id: Uuid, target: &str) -> Result<Wire, Unanswered> {
        match self.find(id, "GET", target)? {
            Place::Computer(link) if link.state() == State::Removed => Err(Unanswered::new(
                Why::Refused,
                "Your computer has removed this phone.",
            )),
            Place::Computer(link) => Ok(Wire::over(
                link.socket(target, MAX_MESSAGE).await?,
                pending(),
            )),
            Place::Hub(door) => {
                let opened = door.socket(target).await.map_err(Unanswered::from);
                if opened.as_ref().is_err_and(|e| e.why == Why::Refused) {
                    self.hubs.check_quietly(id);
                }
                Ok(Wire::over(opened?, self.hubs.gone(id)))
            }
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

/// What the page is told of one look-up too many, as the computer would.
fn too_fast() -> Answer {
    let refusal = json!({
        "error": "That was a lot of voices at once. Try again in a few minutes.",
        "code": "too_fast",
    });
    Answer {
        status: 429,
        content_type: Some("application/json".into()),
        body: refusal.to_string().into(),
    }
}
