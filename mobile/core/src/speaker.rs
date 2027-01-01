use std::future::{pending, ready};
use std::pin::Pin;
use std::sync::Arc;

use bytes::Bytes;
use desk_mobile_link::{Answer, State};
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use tokio::sync::watch;
use uuid::Uuid;

use crate::computers::{Computers, Unknown};
use crate::fish::{Unspoken, Words};
use crate::page::MAX_MESSAGE;
use crate::saved::Name;
use crate::wire::{Unanswered, Why, Wire};

impl From<Unknown> for Unanswered {
    fn from(unknown: Unknown) -> Self {
        Self::new(Why::Refused, unknown)
    }
}

/// The computer that makes the voices of the agents at one place. It is asked
/// for more than the page may ask it for.
#[derive(Clone)]
pub struct Speaker {
    pub(crate) computers: Arc<Computers>,
    pub(crate) id: Uuid,
    /// What the voices of the place's agents are kept under there.
    pub place: String,
}

impl Speaker {
    pub fn id(&self) -> Uuid {
        self.id
    }

    /// Until the phone isn't connected to it: at once where it isn't now.
    pub fn left(&self) -> Pin<Box<dyn Future<Output = ()> + Send>> {
        match self.computers.link_to(self.id) {
            Ok(link) => Box::pin(link.left()),
            Err(Unknown) => Box::pin(ready(())),
        }
    }

    /// How many messages came from it so far, over the link there is.
    pub fn heard(&self) -> u64 {
        let link = self.computers.link_to(self.id);
        link.map_or(0, |link| link.heard())
    }

    /// Tries at once to connect to it where that has failed, or `anew` whatever
    /// there is.
    pub fn reconnects(&self, anew: bool) {
        if let Ok(link) = self.computers.link_to(self.id)
            && (anew || matches!(link.state(), State::Down(_)))
        {
            link.wake();
        }
    }

    pub async fn connect(&self, target: &str) -> Result<Wire, Unanswered> {
        let link = self.computers.link_to(self.id)?;
        let socket = link.socket(target, MAX_MESSAGE).await?;
        Ok(Wire::over(socket, pending()))
    }

    pub async fn ask(
        &self,
        method: &str,
        target: &str,
        body: Option<(&str, Bytes)>,
    ) -> Result<Answer, Unanswered> {
        let link = self.computers.link_to(self.id)?;
        Ok(link.request(method, target, body).await?)
    }

    /// Has it hear `sound`, a WAV file, of someone learning a language with
    /// `agent` of the place.
    pub async fn hear(&self, agent: &str, sound: Bytes) -> Result<Answer, Unanswered> {
        let target = hears(&self.place, agent);
        self.ask("POST", &target, Some(("audio/wav", sound))).await
    }

    /// Whether the phone has the key it speaks with. One that removed this
    /// phone has none for it, whatever couldn't be deleted yet.
    pub fn has_key(&self) -> bool {
        self.computers.link_to(self.id).is_ok() && self.computers.voice_keys().has(self.id)
    }

    /// Hears each time [`has_key`](Self::has_key) may say otherwise, or the
    /// key is another.
    pub fn key_changed(&self) -> watch::Receiver<()> {
        self.computers.voice_keys().changed()
    }

    /// Has it asked for its key, which may be another by now.
    pub fn asks_for_key(&self) {
        self.computers.asks_for_key(self.id);
    }

    /// Asks Fish Audio itself for the sound of `words`, with its key.
    pub async fn says_itself(&self, words: &Words) -> Result<Answer, Unspoken> {
        if self.computers.link_to(self.id).is_err() {
            return Err(Unspoken::NoKey);
        }
        self.computers.voice_keys().says(self.id, words).await
    }

    /// Its voices as they were last known.
    pub fn voices(&self) -> Result<Option<String>, String> {
        self.computers.read(self.id, Name::Voices)
    }

    /// What the person chose that it hasn't taken yet.
    pub fn choices(&self) -> Result<Option<String>, String> {
        self.computers.read(self.id, Name::VoiceChoices)
    }

    /// Hears each time [`choices`](Self::choices) may have changed.
    pub fn chosen(&self) -> watch::Receiver<()> {
        self.computers.chosen()
    }

    pub fn keep_voices(&self, voices: &str) -> Result<(), String> {
        self.computers.save(self.id, Name::Voices, voices)
    }
}

fn hears(place: &str, agent: &str) -> String {
    let [place, agent] = [place, agent].map(|of| utf8_percent_encode(of, NON_ALPHANUMERIC));
    format!("/api/desk/voices/hear?place={place}&agent={agent}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_learner_is_heard_for_one_agent_of_one_place() {
        assert_eq!(
            hears("https://hub.example.com", "nova"),
            "/api/desk/voices/hear?place=https%3A%2F%2Fhub%2Eexample%2Ecom&agent=nova"
        );
        assert_eq!(
            hears("computer", "a&agent=b c"),
            "/api/desk/voices/hear?place=computer&agent=a%26agent%3Db%20c"
        );
    }
}
