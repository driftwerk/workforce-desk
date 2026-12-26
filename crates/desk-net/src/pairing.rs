//! Pairing a device with a hub it holds no token of: it asks for a code, a
//! person signed in there approves it, and the token is collected, once.

use reqwest::{Client, Response, StatusCode, Url};
use serde::{Deserialize, Serialize};

use crate::{Unanswered, at, read_capped};

/// The most a pairing answer may be.
const MAX_ANSWER: usize = 64 * 1024;

/// The device, as it introduces itself.
#[derive(Debug, Serialize)]
pub struct Device<'a> {
    pub device_name: &'a str,
    /// One of the hub's own kinds: any other pairs and then never resolves
    /// to anyone.
    pub device_kind: &'a str,
    /// What a hub knows the device by however often it is paired.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client_id: Option<&'a str>,
    /// An email, which matters only to a hub without browser approval.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub identity_hint: Option<&'a str>,
}

/// What a hub answered a request for a code with: its status and its JSON,
/// null when it wasn't any.
#[derive(Debug, Serialize)]
pub struct Answer {
    pub status: u16,
    pub body: serde_json::Value,
}

/// Who approved a pairing, as the hub says.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct PairedAs {
    pub name: Option<String>,
    pub email: Option<String>,
}

/// How a pairing code stands, as its hub said. Deliberately neither
/// `Debug` nor `Serialize`: an approved one carries the token.
pub enum Standing {
    Pending,
    Approved {
        token: String,
        identity: Option<PairedAs>,
    },
    Rejected,
    Expired,
    /// Approved, but its token had already been collected.
    Used,
}

#[derive(Deserialize)]
struct Status {
    status: String,
    token: Option<String>,
    identity: Option<serde_json::Value>,
}

fn unreachable(e: reqwest::Error) -> Unanswered {
    Unanswered::Unreachable(e.without_url())
}

async fn body(mut response: Response) -> Result<Vec<u8>, Unanswered> {
    read_capped(&mut response, MAX_ANSWER).await
}

/// Asks the hub at `hub` for a code for `device`. No token is sent.
pub async fn request(
    client: &Client,
    hub: &Url,
    device: &Device<'_>,
) -> Result<Answer, Unanswered> {
    let target = at(hub, "/api/pair/device/request", None).map_err(Unanswered::Unsent)?;
    let response = client
        .post(target)
        .json(device)
        .send()
        .await
        .map_err(unreachable)?;
    Ok(Answer {
        status: response.status().as_u16(),
        body: serde_json::from_slice(&body(response).await?).unwrap_or(serde_json::Value::Null),
    })
}

/// A pairing code as hubs make them: letters, digits and dashes.
pub fn is_code(code: &str) -> bool {
    !code.is_empty()
        && code.len() <= 64
        && code
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// What `said` says, if it is text with anything in it.
pub fn text(said: &serde_json::Value) -> Option<String> {
    said.as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// Who `said` names, by its `display_name` and `email`.
pub fn person(said: &serde_json::Value) -> Option<PairedAs> {
    let who = PairedAs {
        name: text(&said["display_name"]),
        email: text(&said["email"]),
    };
    (who.name.is_some() || who.email.is_some()).then_some(who)
}

/// A device that Desk, on its person's computer, had invited.
#[derive(Serialize)]
pub struct Invited<'a> {
    /// What the invitation was made for, by its hash.
    pub secret: &'a str,
    pub client_id: &'a str,
    pub device_name: &'a str,
}

/// What came of joining a hub. Deliberately neither `Debug` nor `Serialize`:
/// it carries the token.
pub enum Joined {
    In {
        token: String,
        identity: Option<PairedAs>,
        name: Option<String>,
    },
    /// Its status, and its code for why where it gave one.
    Refused { status: u16, why: Option<String> },
}

/// Joins the hub at `hub` by an invitation. No token is sent.
pub async fn join(client: &Client, hub: &Url, device: &Invited<'_>) -> Result<Joined, Unanswered> {
    let target = at(hub, "/api/pair/device/join", None).map_err(Unanswered::Unsent)?;
    let response = client
        .post(target)
        .json(device)
        .send()
        .await
        .map_err(unreachable)?;
    let status = response.status();
    let said: serde_json::Value =
        serde_json::from_slice(&body(response).await?).unwrap_or(serde_json::Value::Null);
    match status.is_success() {
        true => Ok(Joined::In {
            token: text(&said["token"]).ok_or(Unanswered::Unreadable)?,
            identity: person(&said["identity"]),
            name: text(&said["name"]),
        }),
        false => Ok(Joined::Refused {
            status: status.as_u16(),
            why: text(&said["error"]),
        }),
    }
}

/// How pairing code `code` stands at `hub`.
pub async fn standing(client: &Client, hub: &Url, code: &str) -> Result<Standing, Unanswered> {
    if !is_code(code) {
        return Err(Unanswered::Unsent("That isn't a pairing code.".into()));
    }
    let target =
        at(hub, &format!("/api/pair/device/status/{code}"), None).map_err(Unanswered::Unsent)?;
    let response = client.get(target).send().await.map_err(unreachable)?;
    match response.status() {
        StatusCode::NOT_FOUND => return Ok(Standing::Expired),
        status if !status.is_success() => return Err(Unanswered::Status(status.as_u16())),
        _ => {}
    }
    let status: Status =
        serde_json::from_slice(&body(response).await?).map_err(|_| Unanswered::Unreadable)?;
    Ok(match status.status.as_str() {
        "approved" => match status.token.filter(|t| !t.trim().is_empty()) {
            None => Standing::Used,
            Some(token) => Standing::Approved {
                token,
                identity: status.identity.as_ref().and_then(person),
            },
        },
        "rejected" => Standing::Rejected,
        _ => Standing::Pending,
    })
}
