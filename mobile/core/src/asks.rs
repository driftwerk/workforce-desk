use std::borrow::Cow;

use percent_encoding::percent_decode_str;

/// Whether the page may ask a computer to do `method` to `target`: only what Desk's own
/// screens on the phone use, so that a fault in the page reaches no further.
/// What this phone may do there is still the computer's to say. A voice
/// session, speech and hearing, which cost the person money, are the native side's,
/// and so is the key the phone speaks with.
pub fn asks_for_desk(method: &str, target: &str) -> bool {
    let path = target.split(['?', '#']).next().unwrap_or_default();
    let of_desk = |path: &str| {
        path.strip_prefix("/api/desk/")
            .is_some_and(|rest| !rest.is_empty() && !rest.split('/').any(climbs))
            && !is_spoken(path)
    };
    match method {
        "GET" => matches!(path, "/ws/desk" | "/api/agents") || of_desk(path),
        "POST" | "PUT" => of_desk(path),
        _ => false,
    }
}

/// Whether the page may ask a hub to do `method` to `target`: less than it may
/// ask a computer, and never what pairs, nor with a token of its own. Of a
/// conversation it reads the messages, its threads and its search, and marks
/// it read; every thread of the person's it only searches.
pub fn asks_for_hub(method: &str, target: &str) -> bool {
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let names_a_token = query.split('&').any(|pair| {
        let key = pair.split('=').next().unwrap_or_default();
        percent_decode_str(key).decode_utf8_lossy() == "token"
    });
    let of_conversation = |end: &str| {
        path.strip_prefix("/api/desk/conversations/")
            .and_then(|rest| rest.strip_suffix(end))
            .is_some_and(|agent| !agent.is_empty() && !climbs(agent))
    };
    let is_asked = match method {
        "GET" => {
            matches!(
                path,
                "/api/agents"
                    | "/ws/desk"
                    | "/ws"
                    | "/api/desk/floor"
                    | "/api/desk/needs-you"
                    | "/api/desk/threads/search"
            ) || ["", "/threads", "/search"].into_iter().any(of_conversation)
        }
        "PUT" => of_conversation("/read"),
        _ => false,
    };
    is_asked && !names_a_token
}

fn is_spoken(path: &str) -> bool {
    is_one_of(path, |parts| {
        matches!(
            parts,
            ["api", "desk", "voice", "session"]
                | ["api", "desk", "voices", "say" | "sample" | "hear" | "key"]
        )
    })
}

/// What a provider is asked about a voice for, which counts to what this phone
/// may have of the computer in a day.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Asks {
    LooksUp,
    /// Keeps one, which is looked up once more for it.
    Adds,
}

pub fn asks_a_provider(method: &str, target: &str) -> Option<Asks> {
    let path = target.split(['?', '#']).next().unwrap_or_default();
    let is = |last| is_one_of(path, |parts| parts == ["api", "desk", "voices", last]);
    match method {
        "GET" => None,
        _ if is("lookup") => Some(Asks::LooksUp),
        _ if is("custom") => Some(Asks::Adds),
        _ => None,
    }
}

/// Whether `is` of the parts of `path`, however it is written.
fn is_one_of(path: &str, is: impl Fn(&[&str]) -> bool) -> bool {
    let path = percent_decode_str(path).decode_utf8_lossy().to_lowercase();
    let parts: Vec<&str> = path.split('/').filter(|part| !part.is_empty()).collect();
    is(&parts)
}

/// Whether `part` of a path could lead out of where it is.
fn climbs(part: &str) -> bool {
    let part: Cow<'_, str> = percent_decode_str(part).decode_utf8_lossy();
    part == "." || part == ".." || part.contains(['/', '\\'])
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
            "/api/desk/voices",
            "/api/desk/voices/agent",
            "/api/desk/voices/custom",
            "/api/desk/sessions/s1/conversation?limit=50&before=../x",
        ] {
            assert!(asks_for_desk("GET", target), "{target}");
        }
        for method in ["POST", "PUT"] {
            assert!(asks_for_desk(method, "/api/desk/dm/a/say"), "{method}");
            let stop = "/api/desk/dm/a%20b/stop/3f0c1e2a-0000-4000-8000-000000000001";
            assert!(asks_for_desk(method, stop), "{method}");
        }
    }

    #[test]
    fn what_asks_a_provider_about_a_voice_is_known() {
        for target in [
            "/api/desk/voices/lookup",
            "/api/desk/voices/custom",
            "/api/desk//Voices/%6Cookup/?x=1",
        ] {
            assert!(asks_a_provider("POST", target).is_some(), "{target}");
        }
        for (method, target) in [
            ("GET", "/api/desk/voices/custom"),
            ("POST", "/api/desk/voices/custom/remove"),
            ("PUT", "/api/desk/voices/agent"),
        ] {
            assert_eq!(asks_a_provider(method, target), None, "{method} {target}");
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
            "/api/pair/device/rotate",
            "/api/desk/voice/session",
            "/api/desk/voice/%73ession?x=1",
            "/api/desk/Voice/session/",
            "/api/desk/voice%2Fsession",
            "/api/desk/voices/say",
            "/api/desk/voices/%53ay?x=1",
            "/api/desk//Voices//say/",
            "/api/desk/voices/sample",
            "/api/desk/voices%2Fsample",
            "/api/desk/voices/hear",
            "/api/desk/voices/hear?place=computer&agent=scout",
            "/api/desk/voices/%48ear?x=1",
            "/api/desk//Voices//hear/",
            "/api/desk/voices%2Fhear",
            "/api/desk/voices/key",
            "/api/desk/voices/%6Bey?x=1",
            "/api/desk//Voices//key/",
            "/api/desk/voices%2Fkey",
        ] {
            assert!(!asks_for_desk("GET", target), "{target}");
            assert!(!asks_for_desk("POST", target), "{target}");
        }
    }

    #[test]
    fn a_hub_is_asked_only_for_its_chats_and_what_waits_on_the_person() {
        for (method, target) in [
            ("GET", "/api/agents"),
            ("GET", "/ws/desk"),
            ("GET", "/ws?agent_id=a&rich=tables"),
            ("GET", "/api/desk/conversations/a%20b?limit=50&before=token"),
            ("PUT", "/api/desk/conversations/a/read"),
            ("GET", "/api/desk/floor?day=2026-12-26T00%3A00%3A00.000Z"),
            ("GET", "/api/desk/needs-you"),
        ] {
            assert!(asks_for_hub(method, target), "{method} {target}");
        }
        for (method, target) in [
            ("GET", ""),
            ("GET", "/"),
            ("GET", "api/agents"),
            ("GET", "//example.com/api/agents"),
            ("GET", "https://example.com/api/agents"),
            ("GET", "/api/agents/"),
            ("GET", "/api/me"),
            ("GET", "/api/vault"),
            ("GET", "/api/desk/floor/"),
            ("GET", "/api/desk/floor/x"),
            ("GET", "/api/desk/%66loor"),
            ("GET", "/api/desk/floor?token=stolen"),
            ("PUT", "/api/desk/floor"),
            ("GET", "/api/desk/needs-you/sources"),
            ("GET", "/api/desk/needs-you?token=stolen"),
            ("PUT", "/api/desk/needs-you/sources/email"),
            ("POST", "/api/desk/needs-you"),
            ("POST", "/api/desk/needs-you/i/answer"),
            ("POST", "/api/desk/needs-you/i/wake"),
            ("POST", "/api/desk/needs/decide"),
            ("GET", "/api/desk/sessions"),
            ("GET", "/api/desk/conversations"),
            ("GET", "/api/desk/conversations/"),
            ("GET", "/api/desk/conversations/a/channels"),
            ("GET", "/api/desk/conversations/.."),
            ("GET", "/api/desk/conversations/%2e%2E"),
            ("GET", "/api/desk/conversations/..%2F..%2Fpair%2Fdevice"),
            ("GET", "/api/desk/conversations/a\\b"),
            ("GET", "/api/pair/device/status/K7Q2XM"),
            ("POST", "/api/pair/device/request"),
            ("POST", "/api/pair/device/rotate"),
            ("POST", "/api/pair/device/revoke-self"),
            ("POST", "/api/me"),
            ("POST", "/api/desk/dm/a/say"),
            ("PUT", "/api/desk/conversations/read"),
            ("PUT", "/api/desk/conversations//read"),
            ("PUT", "/api/desk/conversations/a"),
            ("DELETE", "/api/desk/conversations/a"),
            ("GET", "/ws?token=abc"),
            ("GET", "/api/agents?a=1&%74oken=abc"),
            ("get", "/api/agents"),
        ] {
            assert!(!asks_for_hub(method, target), "{method} {target}");
        }
    }

    #[test]
    fn a_hub_is_asked_for_threads_and_searches_and_no_more() {
        for target in [
            "/api/desk/conversations/a%20b/threads",
            "/api/desk/conversations/a/threads?limit=50&before=2026-12-26T10%3A00%3A00Z",
            "/api/desk/conversations/a?channel=desk%3Athread%3Am1&limit=50",
            "/api/desk/conversations/a?channel=desk:thread:m1&before=m9",
            "/api/desk/conversations/a/search?q=rate+limit&limit=50",
            "/api/desk/threads/search?q=rate%20limit&limit=50&finished=false",
            "/api/desk/threads/search?q=x&cursor=abc&from=you",
        ] {
            assert!(asks_for_hub("GET", target), "{target}");
            assert!(asks_for_desk("GET", target), "{target}");
        }
        for (method, target) in [
            ("POST", "/api/desk/conversations/a/threads"),
            ("PUT", "/api/desk/conversations/a/threads"),
            ("DELETE", "/api/desk/conversations/a/threads"),
            ("POST", "/api/desk/conversations/a/search"),
            ("POST", "/api/desk/threads/search"),
            ("PUT", "/api/desk/threads/search"),
            ("GET", "/api/desk/conversations//threads"),
            ("GET", "/api/desk/conversations/threads/"),
            ("GET", "/api/desk/conversations/../threads"),
            ("GET", "/api/desk/conversations/%2e%2E/search"),
            ("GET", "/api/desk/conversations/a/threads/m1"),
            ("GET", "/api/desk/conversations/a/b/threads"),
            ("GET", "/api/desk/conversations/a%2F..%2Fpair/threads"),
            ("GET", "/api/desk/conversations/a\\b/search"),
            ("GET", "/api/desk/conversations/a/threads?token=stolen"),
            ("GET", "/api/desk/conversations/a/search?q=x&%74oken=stolen"),
            ("GET", "/api/desk/threads"),
            ("GET", "/api/desk/threads/"),
            ("GET", "/api/desk/threads/search/"),
            ("GET", "/api/desk/threads/search/x"),
            ("GET", "/api/desk/%74hreads/search"),
            ("GET", "/api/desk/threads/search?token=stolen"),
            ("GET", "/api/desk/rooms/search?q=x"),
            ("GET", "/api/desk/conversations/a/channels"),
            ("get", "/api/desk/threads/search"),
        ] {
            assert!(!asks_for_hub(method, target), "{method} {target}");
        }
    }
}
