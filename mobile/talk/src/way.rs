use std::pin::Pin;
use std::sync::Arc;

use bytes::Bytes;
use desk_mobile_core::{Places, Speaker, Unanswered, Wire};
use desk_mobile_link::Answer;
use uuid::Uuid;

pub type Coming<T> = Pin<Box<dyn Future<Output = Result<T, Unanswered>> + Send>>;

/// How the place of an agent is reached.
pub trait Way: Send + Sync + 'static {
    /// Whether it is a hub, rather than a computer.
    fn is_hub(&self) -> bool;

    /// Connects to its socket at `target`.
    fn connect(&self, target: String) -> Coming<Wire>;

    /// Asks it for `target`, once.
    fn ask(&self, method: &'static str, target: String, body: Option<String>) -> Coming<Answer>;
}

/// The way to one of the person's own places: by the connections the app
/// keeps, and with what the page may ask there.
pub struct Reached {
    pub places: Arc<Places>,
    pub id: Uuid,
}

impl Way for Reached {
    fn is_hub(&self) -> bool {
        self.places.is_hub(self.id)
    }

    fn connect(&self, target: String) -> Coming<Wire> {
        let (places, id) = (Arc::clone(&self.places), self.id);
        Box::pin(async move { places.connect(id, &target).await })
    }

    fn ask(&self, method: &'static str, target: String, body: Option<String>) -> Coming<Answer> {
        let (places, id) = (Arc::clone(&self.places), self.id);
        Box::pin(async move { places.request(id, method, &target, body.map(json)).await })
    }
}

impl Way for Speaker {
    fn is_hub(&self) -> bool {
        false
    }

    fn connect(&self, target: String) -> Coming<Wire> {
        let speaker = self.clone();
        Box::pin(async move { Self::connect(&speaker, &target).await })
    }

    fn ask(&self, method: &'static str, target: String, body: Option<String>) -> Coming<Answer> {
        let speaker = self.clone();
        Box::pin(async move { Self::ask(&speaker, method, &target, body.map(json)).await })
    }
}

fn json(body: String) -> (&'static str, Bytes) {
    ("application/json", body.into())
}
