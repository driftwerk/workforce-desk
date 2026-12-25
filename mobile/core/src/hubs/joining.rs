use desk_net::pairing::text;
use desk_net::{Unanswered, hub_url};
use reqwest::Url;
use serde::Serialize;
use serde_json::Value;
use uuid::Uuid;

use super::record::Pending;

/// The hub being connected, as the page is told of it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Joining {
    /// None for an address that can't be a hub's.
    pub hub: Option<Uuid>,
    pub address: String,
    pub name: Option<String>,
    pub step: Step,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Step {
    Asking,
    /// The code is to be approved in the browser. Whether the hub could be
    /// asked, the last time, if it was.
    Waiting {
        code: String,
        reached: bool,
    },
    Connected,
    Ended {
        why: End,
    },
}

/// Why a hub wasn't connected.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum End {
    NotAnAddress,
    NotSecure,
    /// It lets no device ask, or is no hub at all.
    Closed,
    TooMany,
    Down,
    /// What is there doesn't answer as a hub does.
    NotAWorkspace,
    /// It has no page to approve a phone on.
    TooOld,
    Offline,
    Unreachable,
    Refused,
    Expired,
    /// Its token was given out before.
    Used,
    /// The phone couldn't keep it.
    Failed,
}

/// The hub that `typed` names, if it is one that `allows` lets be asked.
pub(super) fn address(typed: &str, allows: fn(&Url) -> bool) -> Result<Url, End> {
    let is_plain = Url::parse(typed).is_ok_and(|url| url.scheme() == "http");
    hub_url(typed).ok().filter(allows).ok_or(match is_plain {
        true => End::NotSecure,
        false => End::NotAnAddress,
    })
}

/// What a hub gave a phone that asked for a code.
pub(super) struct Given {
    pub(super) pending: Pending,
    pub(super) name: Option<String>,
}

pub(super) fn given(
    hub: &Url,
    answer: Result<desk_net::pairing::Answer, Unanswered>,
) -> Result<Given, End> {
    let answer = answer.map_err(|why| match why {
        Unanswered::Unreachable(_) => End::Unreachable,
        _ => End::NotAWorkspace,
    })?;
    match answer.status {
        200..=299 => {}
        404 => return Err(End::Closed),
        429 => return Err(End::TooMany),
        500.. => return Err(End::Down),
        _ => return Err(End::NotAWorkspace),
    }
    let code = text(&answer.body["code"])
        .filter(|code| desk_net::pairing::is_code(code))
        .ok_or(End::NotAWorkspace)?;
    let page = approval_page(hub, &answer.body["approve_url"]).ok_or(End::TooOld)?;
    Ok(Given {
        pending: Pending {
            id: Uuid::new_v4(),
            code,
            page,
        },
        name: text(&answer.body["name"]),
    })
}

/// The page to approve the phone on, over https alone. A hub behind a proxy
/// may not know that it is reached that way, and name its own as plain http.
fn approval_page(hub: &Url, said: &Value) -> Option<Url> {
    let mut page = hub.join(&text(said)?).ok()?;
    if page.scheme() == "http" && page.host() == hub.host() {
        page.set_scheme("https").ok()?;
    }
    let is_plain = page.username().is_empty() && page.password().is_none();
    (page.scheme() == "https" && is_plain).then_some(page)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn hub() -> Url {
        Url::parse("https://hub.example.com").unwrap()
    }

    fn page(said: &str) -> Option<String> {
        approval_page(&hub(), &json!(said)).map(String::from)
    }

    #[test]
    fn a_phone_is_approved_only_over_https() {
        for (said, opened) in [
            (
                "https://sign-in.example.com/pair?code=A",
                "https://sign-in.example.com/pair?code=A",
            ),
            (
                "http://hub.example.com/pair?code=A",
                "https://hub.example.com/pair?code=A",
            ),
            ("/pair?code=A", "https://hub.example.com/pair?code=A"),
        ] {
            assert_eq!(page(said).as_deref(), Some(opened), "{said}");
        }
        for said in [
            "",
            "http://elsewhere.example.com/pair",
            "javascript:alert(1)",
            "tel:123",
            "https://a:b@hub.example.com/pair",
        ] {
            assert_eq!(page(said), None, "{said}");
        }
    }

    #[test]
    fn only_a_hubs_own_address_is_taken() {
        let https = |url: &Url| url.scheme() == "https";
        assert_eq!(address("https://hub.example.com/", https), Ok(hub()));
        for (typed, why) in [
            ("http://hub.example.com", End::NotSecure),
            ("http://127.0.0.1:4000", End::NotSecure),
            ("https://hub.example.com/admin", End::NotAnAddress),
            ("https://a:b@hub.example.com", End::NotAnAddress),
            ("ftp://hub.example.com", End::NotAnAddress),
            ("hub.example.com", End::NotAnAddress),
            ("", End::NotAnAddress),
        ] {
            assert_eq!(address(typed, https), Err(why), "{typed}");
        }
    }

    #[test]
    fn what_a_hub_answers_says_what_came_of_asking() {
        let ended = |status, body| {
            given(&hub(), Ok(desk_net::pairing::Answer { status, body }))
                .err()
                .unwrap()
        };
        let page = "https://hub.example.com/pair";
        for (status, body, why) in [
            (404, json!(null), End::Closed),
            (429, json!({ "error": "busy" }), End::TooMany),
            (503, json!(null), End::Down),
            (302, json!(null), End::NotAWorkspace),
            (400, json!(null), End::NotAWorkspace),
            (200, json!(null), End::NotAWorkspace),
            (
                200,
                json!({ "code": "../x", "approve_url": page }),
                End::NotAWorkspace,
            ),
            (200, json!({ "code": "K7Q2XM" }), End::TooOld),
        ] {
            assert_eq!(ended(status, body), why, "{status}");
        }
        assert_eq!(
            given(&hub(), Err(Unanswered::TooBig)).err(),
            Some(End::NotAWorkspace)
        );
    }
}
