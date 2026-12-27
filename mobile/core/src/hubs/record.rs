use std::time::{Duration, SystemTime};

use desk_mobile_link::shown_name;
use desk_net::pairing::PairedAs;
use serde::{Deserialize, Serialize};
use url::Url;
use uuid::Uuid;

use super::GivenUp;
use super::door::Token;
use crate::names::Names;
use crate::saved::DataKey;

/// How old a token gets before it is renewed. A hub lets one live a month,
/// unless it says otherwise.
const RENEWED_EVERY: Duration = Duration::from_secs(7 * 24 * 60 * 60);

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Access {
    pub(super) token: Token,
    /// When it was had, or last found to be one that can't be renewed.
    pub(super) renewed_at: SystemTime,
}

impl Access {
    /// Due too when the clock has been put back.
    pub(super) fn is_due(&self, now: SystemTime) -> bool {
        now.duration_since(self.renewed_at)
            .map_or(true, |passed| passed >= RENEWED_EVERY)
    }
}

/// A code the hub gave, to be approved on `page`.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Pending {
    /// Names this code where the code itself mustn't be.
    pub(super) id: Uuid,
    pub(super) code: String,
    pub(super) page: Url,
}

/// All that is kept of a hub, in the vault alone. One item, so that a code
/// gives way to the token it brought in a single write.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Record {
    pub(super) id: Uuid,
    pub(super) address: Url,
    /// What the hub knows this phone by, however often they are paired.
    pub(super) client_id: Uuid,
    #[serde(flatten)]
    pub(super) names: Names,
    /// Who it is connected as.
    person: Option<String>,
    /// What the hub knows them by, whatever they are called.
    #[serde(default)]
    pub(super) person_id: Option<String>,
    /// None until something of it was saved.
    #[serde(default)]
    pub(super) data: Option<DataKey>,
    /// The record this one took the place of, which may still be there.
    #[serde(default)]
    pub(super) replaces: Option<Uuid>,
    /// None until it was first connected.
    pub(super) access: Option<Access>,
    pub(super) pending: Option<Pending>,
}

/// Where a connected hub stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum HubState {
    Checking,
    Connected,
    /// It doesn't know this phone as anyone's any more.
    SignedOut,
    Offline,
    Unreachable,
    /// It answers, but not as it should.
    Unwell,
}

/// A hub as the page is told of it: nothing that lets anyone in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hub {
    pub id: Uuid,
    /// None for one that never said, and the person hasn't named.
    pub name: Option<String>,
    pub address: String,
    pub person: Option<String>,
    pub state: HubState,
}

pub(super) fn shown_address(hub: &Url) -> String {
    hub.origin().ascii_serialization()
}

/// What the voices of the agents at `hub` are kept under, on any computer.
pub(super) fn voices_at(hub: &Url) -> Option<String> {
    matches!(hub.scheme(), "http" | "https").then(|| shown_address(hub))
}

impl Record {
    /// One this phone was connected to before is known there by `client_id`.
    pub(super) fn new(address: Url, client_id: Option<Uuid>) -> Self {
        Self {
            id: Uuid::new_v4(),
            address,
            client_id: client_id.unwrap_or_else(Uuid::new_v4),
            names: Names::default(),
            person: None,
            person_id: None,
            data: None,
            replaces: None,
            access: None,
            pending: None,
        }
    }

    /// The same hub, connected as someone else: nothing that was saved, or is
    /// open, of the one before is theirs.
    pub(super) fn of_another(&self) -> Self {
        Self {
            id: Uuid::new_v4(),
            data: None,
            replaces: Some(self.id),
            ..self.clone()
        }
    }

    pub(super) fn code_id(&self) -> Option<Uuid> {
        self.pending.as_ref().map(|pending| pending.id)
    }

    pub(super) fn gives_up(&mut self) -> GivenUp {
        let code = self.pending.take().map(|pending| pending.id);
        GivenUp { hub: self.id, code }
    }

    pub(super) fn is_of(&mut self, person: Option<PairedAs>) {
        self.person = person
            .and_then(|who| who.name.or(who.email))
            .and_then(|who| shown_name(&who).ok());
    }

    pub(super) fn shown(&self, state: HubState) -> Hub {
        Hub {
            id: self.id,
            name: self.names.shown().cloned(),
            address: shown_address(&self.address),
            person: self.person.clone(),
            state,
        }
    }
}
