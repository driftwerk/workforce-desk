use std::sync::Arc;
use std::time::Duration;

use desk_net::pairing::{Invited, Joined, PairedAs, join};
use desk_net::{Unanswered, hub_url};
use tokio::time::{Instant, sleep, timeout};
use url::Url;
use uuid::Uuid;
use zeroize::Zeroizing;

use super::door::{ANSWER_WITHIN, Token};
use super::record::{Access, Record, shown_address};
use super::{Entry, HubState, Hubs, KEPT_AGAIN, every};
use crate::through::Fate;
use crate::vault::Unreadable;

/// How long an invitation lasts. A hub that can't be reached, or one whose
/// copies aren't all as new as the one that invited, is tried until then.
const INVITED_FOR: Duration = Duration::from_secs(if cfg!(test) { 1 } else { 2 * 60 });
const JOINED_AGAIN: Duration = every(Duration::from_secs(2));

/// What this phone joins one hub with. Its hash is all that anyone else is
/// told. Deliberately not `Debug`.
pub(crate) struct Secret(Zeroizing<String>);

impl Secret {
    pub(crate) fn generate() -> Self {
        let bytes: Zeroizing<[u8; 32]> = Zeroizing::new(rand::random());
        Self(Zeroizing::new(
            bytes.iter().map(|b| format!("{b:02x}")).collect(),
        ))
    }

    /// As a hub hashes what it is given.
    pub(crate) fn hash(&self) -> String {
        blake3::hash(self.0.as_bytes()).to_hex().to_string()
    }
}

/// A hub to join, and what it knows this phone by.
#[derive(Clone)]
pub(crate) struct Guest {
    hub: Url,
    client_id: Uuid,
}

impl Guest {
    pub(crate) fn address(&self) -> String {
        shown_address(&self.hub)
    }
}

/// Why a hub wasn't joined, and whether asking it again may help.
enum Out {
    For(Fate),
    ForNow(Fate),
}

impl Out {
    fn of(status: u16, why: Option<&str>) -> Self {
        match (status, why.unwrap_or_default()) {
            (404 | 405, _) => Self::ForNow(Fate::SignInThere),
            (429, _) => Self::ForNow(Fate::Limited),
            (500.., _) => Self::ForNow(Fate::Unreachable),
            (_, "not_invited") => Self::For(Fate::Late),
            (_, "admins_only") => Self::For(Fate::AdminsOnly),
            (_, "suspended") => Self::For(Fate::Suspended),
            (_, "too_many") => Self::For(Fate::TooMany),
            _ => Self::For(Fate::SignInThere),
        }
    }
}

impl Hubs {
    /// The hub at `address` as this phone would join it: none where it may not
    /// be asked. One it was connected to before knows it by the same id.
    pub(crate) fn guest(&self, address: &str) -> Option<Guest> {
        let hub = hub_url(address).ok().filter(self.reach.allows)?;
        let kept = self.kept();
        let here = kept.entries.iter().flatten();
        let client_id = here
            .map(|entry| &entry.record)
            .find(|record| record.address == hub)
            .map(|record| record.client_id)
            .or_else(|| {
                let listed = shown_address(&hub);
                let mut untold = kept.untold.iter();
                let left = untold.find(|left| left.untold.address == listed)?;
                Some(left.client_id)
            })
            .unwrap_or_else(Uuid::new_v4);
        Some(Guest { hub, client_id })
    }

    /// Whether this phone is let in to `guest`'s hub, as far as is known.
    pub(crate) fn is_in(&self, guest: &Guest) -> bool {
        self.kept().entries.iter().flatten().any(|entry| {
            entry.record.address == guest.hub
                && entry.access().is_some()
                && entry.state != HubState::SignedOut
        })
    }

    /// Joins `guest`'s hub with the `secret` it was just told to expect.
    pub(crate) async fn join(
        self: &Arc<Self>,
        guest: &Guest,
        secret: &Secret,
        phone: &str,
    ) -> Fate {
        let until = Instant::now() + INVITED_FOR;
        loop {
            let out = match self.could_keep() {
                true => self.join_once(guest, secret, phone).await,
                false => Err(Out::ForNow(Fate::Failed)),
            };
            match out {
                Ok(()) => return Fate::Connected,
                Err(Out::For(fate)) => return fate,
                Err(Out::ForNow(fate)) if Instant::now() + JOINED_AGAIN >= until => return fate,
                Err(Out::ForNow(_)) => sleep(JOINED_AGAIN).await,
            }
        }
    }

    async fn join_once(
        self: &Arc<Self>,
        guest: &Guest,
        secret: &Secret,
        phone: &str,
    ) -> Result<(), Out> {
        let client_id = guest.client_id.to_string();
        let device = Invited {
            secret: &secret.0,
            client_id: &client_id,
            device_name: phone,
        };
        let asked = join(&self.reach.client, &guest.hub, &device);
        let joined = match timeout(ANSWER_WITHIN, asked).await {
            Ok(Ok(joined)) => joined,
            Ok(Err(Unanswered::Unreachable(_) | Unanswered::BrokeOff(_))) | Err(_) => {
                return Err(Out::ForNow(Fate::Unreachable));
            }
            Ok(Err(_)) => return Err(Out::For(Fate::SignInThere)),
        };
        let (token, person, name) = match joined {
            Joined::In {
                token,
                identity,
                name,
            } => (token, identity, name),
            Joined::Refused { status, why } => return Err(Out::of(status, why.as_deref())),
        };
        let token = Token::new(token).ok_or(Out::For(Fate::SignInThere))?;
        let renewed_at = (self.clock)();
        let access = Access { token, renewed_at };
        while let Err(why) = self.takes_in(guest, &access, person.as_ref(), name.as_deref()) {
            tracing::warn!(error = %why, "a hub's token couldn't be kept yet");
            sleep(KEPT_AGAIN).await;
        }
        Ok(())
    }

    /// Keeps the token of a hub just joined, in the place this phone has of it
    /// if it has one.
    fn takes_in(
        self: &Arc<Self>,
        guest: &Guest,
        access: &Access,
        person: Option<&PairedAs>,
        name: Option<&str>,
    ) -> Result<(), Unreadable> {
        let mut kept = self.kept();
        let entries = kept.entries.as_ref();
        let entries = entries.ok_or_else(|| Unreadable("the hubs aren't read yet".into()))?;
        let known = entries
            .iter()
            .map(|entry| &entry.record)
            .find(|record| record.address == guest.hub)
            .map(|record| record.id);
        if let Some(id) = known {
            drop(kept);
            return match self.admits(id, access, person)? {
                true => Ok(()),
                false => self.takes_in(guest, access, person, name),
            };
        }
        let mut record = Record::new(guest.hub.clone(), Some(guest.client_id));
        record.access = Some(access.clone());
        record.names.hear(name);
        record.is_of(person.cloned());
        let id = record.id;
        let mut ids = kept.ids();
        ids.push(id);
        self.records.write_list(&ids)?;
        self.records.write(id, &record)?;
        kept.entries
            .get_or_insert_default()
            .push(Entry::new(record));
        self.clear_untold(&mut kept);
        kept.tell();
        drop(kept);
        self.check(id);
        Ok(())
    }
}
