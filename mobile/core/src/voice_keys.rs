//! The keys the phone asks Fish Audio with itself: one of each computer that
//! gave it its own. They are in the vault alone, and go no further than Fish
//! Audio.

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, PoisonError};

use desk_mobile_link::Answer;
use ring::digest::{SHA256, digest};
use serde::Deserialize;
use tokio::sync::watch;
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::fish::{Fish, Unspoken, Words};
use crate::vault::{Unreadable, Vault};

/// All of them are one item, so that none can be left behind unlisted.
const ITEM: &str = "voice-keys";
const PROVIDER: &str = "fish_audio";

type Kept = HashMap<Uuid, Zeroizing<String>>;

pub struct VoiceKeys {
    vault: Box<dyn Vault>,
    fish: Fish,
    /// Held while they are read or written.
    one: Mutex<()>,
    changed: watch::Sender<()>,
}

/// What a computer said of its key. Deliberately not `Debug`.
#[derive(PartialEq, Eq)]
pub(crate) enum Told {
    Key(Zeroizing<String>),
    /// The phone has it already, or can't know: what it has stays.
    Stays,
    /// It has none for this phone.
    None,
    /// It doesn't let this phone ask for that: nor for anything, or it is older
    /// than the keys are.
    Refused,
    /// It couldn't tell just then.
    Again,
}

impl Told {
    /// A phone forgets its key only for an answer that says so: any other may
    /// come from a computer that is busy, or older than the keys are.
    pub(crate) fn of(answer: &Answer) -> Self {
        #[derive(Deserialize)]
        #[serde(tag = "state", rename_all = "snake_case")]
        enum Says {
            Key {
                provider: String,
                key: Zeroizing<String>,
            },
            Same,
            None,
        }
        if answer.status == 200 {
            return match serde_json::from_slice(&answer.body) {
                Ok(Says::Key { provider, key }) if provider == PROVIDER && !key.is_empty() => {
                    Self::Key(key)
                }
                Ok(Says::None) => Self::None,
                Ok(Says::Key { .. } | Says::Same) | Err(_) => Self::Stays,
            };
        }
        match code_of(answer).as_str() {
            "key_not_yours" | "phone_removed" => Self::None,
            NOT_ALLOWED => Self::Refused,
            _ if matches!(answer.status, 429 | 500..) => Self::Again,
            _ => Self::Stays,
        }
    }
}

const NOT_ALLOWED: &str = "phone_not_allowed";

/// The code `answer` refuses with, if it has one.
fn code_of(answer: &Answer) -> String {
    #[derive(Deserialize)]
    struct Refusal {
        code: String,
    }
    serde_json::from_slice(&answer.body)
        .map(|refusal: Refusal| refusal.code)
        .unwrap_or_default()
}

/// Whether `answer`, to what every computer lets its phones ask, says that it
/// lets this one ask nothing.
pub(crate) fn lets_nothing(answer: &Answer) -> bool {
    answer.status == 403 && code_of(answer) == NOT_ALLOWED
}

impl VoiceKeys {
    /// Those in `vault`, which can be read while the phone is locked: a
    /// conversation goes on then.
    pub fn new(vault: Box<dyn Vault>) -> Self {
        Self::with(vault, Fish::over_https())
    }

    pub(crate) fn with(vault: Box<dyn Vault>, fish: Fish) -> Self {
        Self {
            vault,
            fish,
            one: Mutex::default(),
            changed: watch::Sender::default(),
        }
    }

    fn one(&self) -> MutexGuard<'_, ()> {
        self.one.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn read(&self) -> Result<Kept, Unreadable> {
        let kept = self.vault.read(ITEM)?;
        Ok(kept
            .and_then(|kept| {
                // Never what is wrong with it, which may quote it.
                serde_json::from_slice(&kept)
                    .inspect_err(|_| tracing::error!("the voice keys can't be understood"))
                    .ok()
            })
            .unwrap_or_default())
    }

    fn write(&self, kept: &Kept) -> Result<(), Unreadable> {
        match kept.is_empty() {
            true => self.vault.delete(ITEM)?,
            false => {
                let kept = serde_json::to_vec(kept)
                    .map(Zeroizing::new)
                    .map_err(|_| Unreadable("they can't be written".into()))?;
                self.vault.write(ITEM, &kept)?;
            }
        }
        self.changed.send_replace(());
        Ok(())
    }

    fn of(&self, id: Uuid) -> Option<Zeroizing<String>> {
        let _one = self.one();
        self.read()
            .inspect_err(|why| tracing::warn!(error = %why, "a voice key can't be read"))
            .ok()?
            .remove(&id)
    }

    pub(crate) fn has(&self, id: Uuid) -> bool {
        self.of(id).is_some()
    }

    /// What the computer `id` is told of the key there is, which doesn't give
    /// it away.
    pub(crate) fn hash(&self, id: Uuid) -> Option<String> {
        let key = self.of(id)?;
        let hash = digest(&SHA256, key.as_bytes());
        Some(hash.as_ref().iter().map(|b| format!("{b:02x}")).collect())
    }

    pub(crate) fn keep(&self, id: Uuid, key: Zeroizing<String>) -> Result<(), Unreadable> {
        let _one = self.one();
        let mut kept = self.read()?;
        if kept.get(&id) == Some(&key) {
            return Ok(());
        }
        kept.insert(id, key);
        self.write(&kept)
    }

    pub(crate) fn forget(&self, id: Uuid) -> Result<(), Unreadable> {
        let _one = self.one();
        let mut kept = self.read()?;
        match kept.remove(&id) {
            Some(_) => self.write(&kept),
            None => Ok(()),
        }
    }

    pub(crate) fn forget_all(&self) -> Result<(), Unreadable> {
        let _one = self.one();
        self.vault.delete(ITEM)
    }

    /// Hears each time one is new, or gone.
    pub(crate) fn changed(&self) -> watch::Receiver<()> {
        self.changed.subscribe()
    }

    /// The sound of `words`, with the key of the computer `id`.
    pub(crate) async fn says(&self, id: Uuid, words: &Words) -> Result<Answer, Unspoken> {
        let key = self.of(id).ok_or(Unspoken::NoKey)?;
        self.fish.says(&key, words).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn told(status: u16, body: &str) -> Told {
        Told::of(&Answer {
            status,
            content_type: None,
            body: body.to_owned().into(),
        })
    }

    #[test]
    fn a_key_is_let_go_only_where_the_computer_says_so() {
        let key = r#"{"state":"key","provider":"fish_audio","key":"a-key"}"#;
        assert!(told(200, key) == Told::Key("a-key".to_owned().into()));
        for (status, body) in [
            (200, r#"{"state":"none"}"#),
            (403, r#"{"error":"","code":"key_not_yours"}"#),
            (403, r#"{"error":"","code":"phone_removed"}"#),
        ] {
            assert!(told(status, body) == Told::None, "{body}");
        }
        for (status, body) in [
            (200, r#"{"state":"same"}"#),
            (200, r#"{"state":"yet_to_come"}"#),
            (200, r#"{"state":"key","provider":"openai","key":"a-key"}"#),
            (200, r#"{"state":"key","provider":"fish_audio","key":""}"#),
            (403, "no"),
            (404, ""),
        ] {
            assert!(told(status, body) == Told::Stays, "{body}");
        }
        // As an older computer answers too.
        assert!(told(403, r#"{"error":"","code":"phone_not_allowed"}"#) == Told::Refused);
        for (status, body) in [
            (429, r#"{"error":"","code":"busy"}"#),
            (503, r#"{"error":"","code":"key_unread"}"#),
            (503, r#"{"error":"","code":"phone_unavailable"}"#),
        ] {
            assert!(told(status, body) == Told::Again, "{body}");
        }
    }
}
