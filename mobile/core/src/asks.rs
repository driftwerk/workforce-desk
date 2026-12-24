use std::borrow::Cow;

use percent_encoding::percent_decode_str;

/// Whether the page may ask a computer to do `method` to `target`: only what Desk's own
/// screens on the phone use, so that a fault in the page reaches no further.
/// What this phone may do there is still the computer's to say.
pub fn asks_for_desk(method: &str, target: &str) -> bool {
    let path = target.split(['?', '#']).next().unwrap_or_default();
    let climbs = |part: &str| {
        let part: Cow<'_, str> = percent_decode_str(part).decode_utf8_lossy();
        part == "." || part == ".." || part.contains(['/', '\\'])
    };
    let of_desk = |path: &str| {
        path.strip_prefix("/api/desk/")
            .is_some_and(|rest| !rest.is_empty() && !rest.split('/').any(climbs))
    };
    match method {
        "GET" => matches!(path, "/ws/desk" | "/api/agents") || of_desk(path),
        "POST" | "PUT" => of_desk(path),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_the_screens_use_is_asked_for() {
        for target in [
            "/ws/desk",
            "/api/agents",
            "/api/desk/events",
            "/api/desk/dm/a%20b/say",
            "/api/desk/sessions/s1/conversation?limit=50&before=../x",
        ] {
            assert!(asks_for_desk("GET", target), "{target}");
        }
        for method in ["POST", "PUT"] {
            assert!(asks_for_desk(method, "/api/desk/dm/a/say"), "{method}");
        }
    }

    #[test]
    fn the_agents_are_read_and_no_more() {
        for (method, target) in [
            ("POST", "/api/agents"),
            ("PUT", "/api/agents"),
            ("POST", "/ws/desk"),
            ("DELETE", "/api/desk/sessions/s1"),
            ("get", "/api/desk/events"),
        ] {
            assert!(!asks_for_desk(method, target), "{method} {target}");
        }
    }

    #[test]
    fn nothing_else_is() {
        for target in [
            "",
            "/",
            "/api/desk",
            "/api/desk/",
            "/api/desktop",
            "/api/vault",
            "/api/agents/a",
            "/ws/deskx",
            "/ws/desk/x",
            "api/desk/events",
            "//example.com/api/desk/events",
            "https://example.com/api/desk/events",
            "/api/desk/../vault",
            "/api/desk/%2e%2E/vault",
            "/api/desk/x%2F..%2F..%2Fvault",
            "/api/desk/x\\..\\vault",
        ] {
            assert!(!asks_for_desk("GET", target), "{target}");
            assert!(!asks_for_desk("POST", target), "{target}");
        }
    }
}
