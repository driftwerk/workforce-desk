use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use desk_mobile_core::{Name, Places};
use desk_mobile_talk::Outgoing;
use serde_json::Value;
use uuid::Uuid;

/// Where what is saved of each place is kept.
pub trait Keeps: Send + Sync + 'static {
    fn read(&self, place: Uuid, name: Name) -> Result<Option<String>, String>;
    fn save(&self, place: Uuid, name: Name, value: &str) -> Result<(), String>;
}

impl Keeps for Places {
    fn read(&self, place: Uuid, name: Name) -> Result<Option<String>, String> {
        Self::read(self, place, name)
    }

    fn save(&self, place: Uuid, name: Name, value: &str) -> Result<(), String> {
        Self::save(self, place, name, value)
    }
}

/// An agent whose messages are a conversation's, until the page has them back.
struct Taken {
    place: Uuid,
    agent: String,
    messages: Vec<Outgoing>,
    is_open: bool,
}

impl Taken {
    fn is(&self, place: Uuid, agent: &str) -> bool {
        self.place == place && self.agent == agent
    }
}

/// The messages still to go to each place, of which the page writes some and a
/// conversation the rest: neither undoes what the other wrote.
pub struct Held {
    keeps: Arc<dyn Keeps>,
    taken: Mutex<Vec<Taken>>,
}

impl Held {
    pub fn new(keeps: Arc<dyn Keeps>) -> Self {
        Self {
            keeps,
            taken: Mutex::default(),
        }
    }

    fn taken(&self) -> MutexGuard<'_, Vec<Taken>> {
        self.taken.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// What was saved of `place` as `name`, for the page.
    pub fn read(&self, place: Uuid, name: Name) -> Result<Option<String>, String> {
        let taken = self.taken();
        let saved = self.keeps.read(place, name)?;
        match name == Name::Outbox && taken.iter().any(|taken| taken.place == place) {
            true => with(&taken, place, saved.as_deref()).map(Some),
            false => Ok(saved),
        }
    }

    /// Saves what the page has of `place` as `name`, but for the messages that
    /// aren't its own now.
    pub fn save(&self, place: Uuid, name: Name, value: &str) -> Result<(), String> {
        let taken = self.taken();
        match name == Name::Outbox && taken.iter().any(|taken| taken.place == place) {
            true => {
                let value = with(&taken, place, Some(value))?;
                self.keeps.save(place, name, &value)
            }
            false => self.keeps.save(place, name, value),
        }
    }

    /// The messages to `agent` are a conversation's from now on. These are
    /// they: what the page `held`, or what an earlier conversation left that
    /// the page doesn't have back yet.
    pub fn takes(&self, place: Uuid, agent: &str, held: Vec<Outgoing>) -> Vec<Outgoing> {
        let mut taken = self.taken();
        if let Some(left) = taken.iter_mut().find(|taken| taken.is(place, agent)) {
            left.is_open = true;
            return left.messages.clone();
        }
        taken.push(Taken {
            place,
            agent: agent.to_owned(),
            messages: held.clone(),
            is_open: true,
        });
        held
    }

    /// The messages to `agent` as they were last kept.
    pub fn stood(&self, place: Uuid, agent: &str) -> Vec<Outgoing> {
        let taken = self.taken();
        let one = taken.iter().find(|taken| taken.is(place, agent));
        one.map(|one| one.messages.clone()).unwrap_or_default()
    }

    /// Keeps the messages to `agent` as they now stand.
    pub fn stands(&self, place: Uuid, agent: &str, now: Vec<Outgoing>) -> Result<(), String> {
        self.keep(place, agent, now, true)
    }

    /// The conversation is over, and leaves these to the page.
    pub fn leaves(&self, place: Uuid, agent: &str, now: Vec<Outgoing>) -> Result<(), String> {
        self.keep(place, agent, now, false)
    }

    fn keep(
        &self,
        place: Uuid,
        agent: &str,
        messages: Vec<Outgoing>,
        is_open: bool,
    ) -> Result<(), String> {
        let mut taken = self.taken();
        let Some(one) = taken.iter_mut().find(|taken| taken.is(place, agent)) else {
            return Ok(());
        };
        one.messages = messages;
        one.is_open = is_open;
        let saved = self.keeps.read(place, Name::Outbox)?;
        let now = with(&taken, place, saved.as_deref())?;
        self.keeps.save(place, Name::Outbox, &now)
    }

    /// The page has read what the conversations that are over left.
    pub fn taken_back(&self) {
        self.taken().retain(|taken| taken.is_open);
    }

    /// The person let `place` go, and all that was kept of it.
    pub fn forgets(&self, place: Uuid) {
        self.taken().retain(|taken| taken.place != place);
    }
}

/// The messages `saved` for `place`, with those of each agent that is `taken`
/// as they stand there.
fn with(taken: &[Taken], place: Uuid, saved: Option<&str>) -> Result<String, String> {
    let read = saved.map(serde_json::from_str::<Vec<Value>>).transpose();
    let saved = read.unwrap_or_else(|why| {
        tracing::warn!(error = %why, "the messages saved for a place can't be read");
        None
    });
    let theirs = |message: &Value| {
        let agent = message["agent"].as_str();
        agent.is_some_and(|agent| taken.iter().any(|taken| taken.is(place, agent)))
    };
    let taken = taken.iter().filter(|taken| taken.place == place);
    let messages = taken.flat_map(|taken| &taken.messages);
    let mut all: Vec<Value> = saved.unwrap_or_default();
    all.retain(|message| !theirs(message));
    for message in messages {
        all.push(serde_json::to_value(message).map_err(|e| e.to_string())?);
    }
    serde_json::to_string(&all).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use serde_json::json;

    use super::*;

    #[derive(Default)]
    struct Files(Mutex<HashMap<Uuid, String>>);

    impl Keeps for Files {
        fn read(&self, place: Uuid, _name: Name) -> Result<Option<String>, String> {
            Ok(self.0.lock().unwrap().get(&place).cloned())
        }

        fn save(&self, place: Uuid, _name: Name, value: &str) -> Result<(), String> {
            self.0.lock().unwrap().insert(place, value.to_owned());
            Ok(())
        }
    }

    fn out(agent: &str, text: &str) -> Outgoing {
        Outgoing::said(Uuid::new_v4(), agent, text)
    }

    fn page(held: &Held, place: Uuid, messages: &[&Outgoing]) {
        let value = serde_json::to_string(messages).unwrap();
        held.save(place, Name::Outbox, &value).unwrap();
    }

    fn texts(held: &Held, place: Uuid) -> Vec<String> {
        let read = held.read(place, Name::Outbox).unwrap().unwrap();
        let all: Vec<Outgoing> = serde_json::from_str(&read).unwrap();
        all.into_iter().map(|message| message.text).collect()
    }

    #[test]
    fn the_page_and_a_conversation_each_write_their_own() {
        let held = Held::new(Arc::new(Files::default()));
        let place = Uuid::new_v4();
        let (ada, old, new) = (
            out("ada", "to Ada"),
            out("scout", "old"),
            out("scout", "new"),
        );
        page(&held, place, &[&ada, &old]);
        let has = held.takes(place, "scout", vec![old.clone()]);
        assert_eq!(has, std::slice::from_ref(&old));
        held.stands(place, "scout", vec![old.clone(), new.clone()])
            .unwrap();
        assert_eq!(texts(&held, place), ["to Ada", "old", "new"]);

        page(&held, place, &[&old]);
        assert_eq!(texts(&held, place), ["old", "new"]);

        // It ends while the page is suspended, which then writes its old box.
        held.leaves(place, "scout", vec![new.clone()]).unwrap();
        page(&held, place, &[&ada, &old]);
        assert_eq!(texts(&held, place), ["to Ada", "new"]);

        held.taken_back();
        page(&held, place, &[&ada]);
        assert_eq!(texts(&held, place), ["to Ada"]);
    }

    #[test]
    fn what_one_conversation_left_is_the_nexts_until_the_page_has_it() {
        let held = Held::new(Arc::new(Files::default()));
        let place = Uuid::new_v4();
        let (old, left) = (out("scout", "old"), out("scout", "left"));
        held.takes(place, "scout", vec![old.clone()]);
        held.leaves(place, "scout", vec![left.clone()]).unwrap();
        assert_eq!(held.takes(place, "scout", vec![old]), [left]);
        held.taken_back();
        page(&held, place, &[]);
        assert_eq!(texts(&held, place), ["left"], "it is open again");
    }

    #[test]
    fn nothing_is_written_for_a_place_let_go() {
        let files = Arc::new(Files::default());
        let held = Held::new(files.clone());
        let place = Uuid::new_v4();
        held.takes(place, "scout", Vec::new());
        held.forgets(place);
        held.leaves(place, "scout", vec![out("scout", "late")])
            .unwrap();
        assert!(files.0.lock().unwrap().is_empty());
    }

    #[test]
    fn what_cant_be_kept_is_still_given_back() {
        struct Full;
        impl Keeps for Full {
            fn read(&self, _place: Uuid, _name: Name) -> Result<Option<String>, String> {
                Ok(Some(json!([]).to_string()))
            }

            fn save(&self, _place: Uuid, _name: Name, _value: &str) -> Result<(), String> {
                Err("full".to_owned())
            }
        }
        let held = Held::new(Arc::new(Full));
        let place = Uuid::new_v4();
        held.takes(place, "scout", Vec::new());
        assert!(
            held.leaves(place, "scout", vec![out("scout", "said")])
                .is_err()
        );
        assert_eq!(texts(&held, place), ["said"]);
    }
}
