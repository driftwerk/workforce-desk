//! The extension's revision, and bringing an old one up to date. Chrome
//! keeps running the extension it loaded until it's reloaded, and an
//! unpacked build (development) isn't reloaded when a Desk install rebuilds
//! `extension/dist`. Desk Helper is built with the revision beside it
//! (`extension/protocol/desk-helper.json`) and says it to the extension on
//! every hello; one older and unpacked reloads itself, once per revision,
//! and says so first. Those messages are between the two of them, but one
//! saying its update didn't take: the hub hears that, and asks the person
//! to reload it ([`for_hub`]).
//!
//! A Web Store build never reloads itself: Chrome updates it from the
//! store, and only once a newer one is published there. One older than
//! Desk expects is served as it is ([`served`]): the hub is told the
//! revision Desk expects, so it holds nothing, and Desk Helper itself
//! refuses at once the few commands the older build can't be trusted with
//! ([`refused`]), saying plainly what the person can do.
//!
//! What's logged is plain: which revision Chrome runs, which Desk expects,
//! and what the extension did about it.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::SystemTime;

use serde_json::{Value, json};

/// What Desk Helper and the extension say to each other alone.
pub const FIXTURE: &str = include_str!("../../../extension/protocol/desk-helper.json");

/// The revision of the extension this Desk was built with.
pub fn expected() -> u64 {
    static R: OnceLock<u64> = OnceLock::new();
    *R.get_or_init(|| {
        serde_json::from_str::<Value>(FIXTURE)
            .ok()
            .and_then(|f| f["revision"].as_u64())
            .unwrap_or(1)
    })
}

/// The lowest revision Desk trusts the extension's command `cmd` at, as
/// the fixture's `needs` says it: 1 for one any extension runs right.
pub fn needs(cmd: &str) -> u64 {
    all_needs()
        .iter()
        .find(|(c, _)| c == cmd)
        .map_or(1, |(_, r)| *r)
}

/// Every command the fixture's `needs` names, with its lowest revision.
fn all_needs() -> &'static [(String, u64)] {
    static N: OnceLock<Vec<(String, u64)>> = OnceLock::new();
    N.get_or_init(|| {
        serde_json::from_str::<Value>(FIXTURE)
            .ok()
            .and_then(|f| f["needs"].as_object().cloned())
            .map(|n| {
                n.into_iter()
                    .filter_map(|(c, r)| Some((c, r.as_u64()?)))
                    .collect()
            })
            .unwrap_or_default()
    })
}

/// The revision of a Web Store build older than Desk expects, which Desk
/// serves as it is; `None` for a current one, or one from elsewhere (an
/// unpacked build reloads itself). `extension` is the id Chrome started
/// Desk Helper for.
pub fn served(hello: &Value, extension: &str) -> Option<u64> {
    let has = said(hello);
    (extension == crate::STORE_ID && has < expected()).then_some(has)
}

/// `hello` as the hub is told it for a served build: at the revision Desk
/// expects, since Desk Helper refuses what it can't do, with the one
/// Chrome runs beside it.
pub fn as_served(hello: &mut Value, has: u64) {
    hello["revision"] = json!(expected());
    hello["serving"] = json!(has);
}

/// What the hub is told in place of its call `call` to a served build at
/// revision `has`, when that build can't be trusted with it: the call's
/// failure, at once. `None` for a call it makes as asked.
pub fn refused(call: &str, has: u64) -> Option<String> {
    let v = serde_json::from_str::<Value>(call).ok()?;
    if v["type"] != "call" {
        return None;
    }
    let cmd = v["cmd"].as_str()?;
    if needs(cmd) <= has {
        return None;
    }
    let id = v["id"].as_u64()?;
    let what = match cmd {
        "click" => "click on a page",
        "fill" => "fill in a page's fields",
        "type" => "type on a page",
        _ => "do that",
    };
    Some(
        json!({ "type": "result", "id": id, "ok": false, "error": format!(
            "Desk's extension in the person's Chrome is the Chrome Web Store's copy, an older build (revision {has}) than this Desk needs to {what}, so nothing was done. Opening, reading and picturing pages still work. Chrome updates it from the Web Store: once the newer build is there, the person can take it at once in chrome://extensions by turning on Developer mode and pressing Update."
        ) })
        .to_string(),
    )
}

/// The revision a hello says; 1 for an extension older than revisions.
pub fn said(hello: &Value) -> u64 {
    hello["revision"].as_u64().unwrap_or(1)
}

/// What Desk Helper tells the extension on each hello.
pub fn expects() -> Vec<u8> {
    serde_json::to_vec(&json!({ "type": "expects", "revision": expected() })).unwrap_or_default()
}

/// What to log of a hello from `extension`: nothing when it is current.
pub fn on_hello(hello: &Value, extension: &str) -> Option<String> {
    let (has, wants) = (said(hello), expected());
    if has >= wants {
        return None;
    }
    let version = hello["version"].as_str().unwrap_or("?");
    Some(if served(hello, extension).is_some() {
        let held: Vec<&str> = all_needs()
            .iter()
            .filter(|(_, r)| *r > has)
            .map(|(c, _)| c.as_str())
            .collect();
        let works = if held.is_empty() {
            "every command works".to_string()
        } else {
            format!(
                "every command but {} works, and those fail at once until Chrome updates it from the Web Store",
                held.join(", ")
            )
        };
        format!(
            "Chrome is running the Web Store's Desk extension at revision {has} ({version}); Desk expects revision {wants}. Desk serves it as it is: {works}."
        )
    } else if hello["revision"].is_null() {
        format!(
            "Chrome is running an old Desk extension ({version}, from before it could update itself); Desk expects revision {wants}. Reload it once in chrome://extensions: from then on it reloads itself."
        )
    } else {
        format!(
            "Chrome is running an old Desk extension (revision {has}, {version}); Desk expects revision {wants}. Told it to bring itself up to date."
        )
    })
}

/// The extension's answer to [`expects`], never relayed: `None` when
/// `frame` isn't one, else what to log.
pub fn updating(frame: &[u8]) -> Option<String> {
    let v = serde_json::from_slice::<Value>(frame).ok()?;
    if v["type"] != "updating" {
        return None;
    }
    let r = v["revision"].as_u64().unwrap_or_default();
    Some(match v["outcome"].as_str() {
        Some("reloading") => format!(
            "Desk's extension is an unpacked build: it reloads itself from disk now, for revision {r}, and reconnects."
        ),
        Some("store") => format!(
            "Desk's extension isn't an unpacked build, so it doesn't reload itself; Chrome updates it from the Web Store to revision {r}."
        ),
        Some("unbuilt") => format!(
            "Desk's extension is an unpacked build, but its folder (extension/dist) isn't built at revision {r} yet: it looks again every 15 s and reloads itself once it is. Run `npm run extension` if it stays like this."
        ),
        Some("tried") => format!(
            "Desk's extension reloaded itself for revision {r} already and is still older: its folder (extension/dist) wasn't rebuilt. Run `npm run extension` and reload it in chrome://extensions."
        ),
        _ => "Desk's extension said something about updating that Desk doesn't know.".to_string(),
    })
}

/// Whether the extension's answer `frame` goes on to the hub: it says its
/// update didn't take (its folder isn't built at the revision, or it
/// reloaded once and is still older), so it is reloaded by hand.
pub fn for_hub(frame: &[u8]) -> bool {
    serde_json::from_slice::<Value>(frame).is_ok_and(|v| {
        v["type"] == "updating" && matches!(v["outcome"].as_str(), Some("unbuilt" | "tried"))
    })
}

/// What a file is, to tell whether it was replaced: its size, when it
/// was written, and (on Unix) which file it is.
type Stamp = (u64, Option<SystemTime>, u64);

fn stamp(path: &Path) -> Option<Stamp> {
    let m = std::fs::metadata(path).ok()?;
    #[cfg(unix)]
    let ino = std::os::unix::fs::MetadataExt::ino(&m);
    #[cfg(not(unix))]
    let ino = 0;
    Some((m.len(), m.modified().ok(), ino))
}

/// This program as it was when Chrome started it. The relay outlives the
/// hub's restarts; once a Desk install replaced it, it steps aside so
/// Chrome starts the new one, which says the new revision.
pub struct Program {
    path: Option<PathBuf>,
    was: Option<Stamp>,
}

impl Program {
    pub fn now() -> Self {
        Self::at(std::env::current_exe().ok())
    }

    pub fn at(path: Option<PathBuf>) -> Self {
        let was = path.as_deref().and_then(stamp);
        Self { path, was }
    }

    /// Whether the file it was started from is another now (or gone).
    pub fn replaced(&self) -> bool {
        match (&self.path, &self.was) {
            (Some(p), Some(was)) => stamp(p).as_ref() != Some(was),
            // Not known at the start: nothing to compare.
            _ => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Value {
        serde_json::from_str(FIXTURE).unwrap()
    }

    #[test]
    fn it_expects_the_revision_beside_it_and_says_so_as_the_fixture_has_it() {
        let f = fixture();
        assert_eq!(expected(), f["revision"].as_u64().unwrap());
        assert!(expected() >= 2);
        let said: Value = serde_json::from_slice(&expects()).unwrap();
        assert_eq!(said, f["to_chrome"]["expects"]);
    }

    #[test]
    fn a_current_hello_logs_nothing_and_an_old_one_says_plainly() {
        let f = fixture();
        assert_eq!(on_hello(&f["from_chrome"]["hello"], UNPACKED), None);
        assert_eq!(on_hello(&f["from_chrome"]["hello"], crate::STORE_ID), None);
        let mut old = f["from_chrome"]["hello"].clone();
        old["revision"] = json!(expected() - 1);
        let line = on_hello(&old, UNPACKED).unwrap();
        assert!(
            line.contains(&format!("revision {}", expected() - 1)),
            "{line}"
        );
        assert!(line.contains("bring itself up to date"), "{line}");
        // From before revisions: it can't reload itself, once by hand.
        old.as_object_mut().unwrap().remove("revision");
        assert_eq!(said(&old), 1);
        assert!(
            on_hello(&old, UNPACKED)
                .unwrap()
                .contains("chrome://extensions")
        );
    }

    /// An unpacked build's id: from its folder's path.
    const UNPACKED: &str = "abcdefghijklmnopabcdefghijklmnop";

    /// The Web Store's copy, as Chrome had it on 12/10: revision 2.
    fn store_hello() -> Value {
        let mut hello = fixture()["from_chrome"]["hello"].clone();
        hello["revision"] = json!(2);
        hello
    }

    #[test]
    fn an_older_store_build_is_served_and_an_unpacked_one_left_to_reload() {
        let hello = store_hello();
        assert_eq!(served(&hello, crate::STORE_ID), Some(2));
        assert_eq!(served(&hello, UNPACKED), None);
        assert_eq!(
            served(&fixture()["from_chrome"]["hello"], crate::STORE_ID),
            None
        );
        let line = on_hello(&hello, crate::STORE_ID).unwrap();
        assert!(
            line.contains("Web Store") && line.contains("serves it"),
            "{line}"
        );
        assert!(line.contains("click, fill, type"), "{line}");
        let mut told = hello.clone();
        as_served(&mut told, 2);
        assert_eq!(told["revision"], json!(expected()));
        assert_eq!(told["serving"], json!(2));
    }

    #[test]
    fn a_served_build_is_refused_only_what_it_cant_be_trusted_with_and_plainly() {
        // Revision 3: a page step whose page function threw is never
        // answered as done. Revision 2 answers a click, fill or type that
        // Chrome didn't run as made; its other commands fail as they should.
        for cmd in ["click", "fill", "type"] {
            assert_eq!(needs(cmd), 3, "{cmd}");
            let call = json!({ "type": "call", "id": 7, "cmd": cmd, "session": "s" }).to_string();
            let failed: Value = serde_json::from_str(&refused(&call, 2).unwrap()).unwrap();
            assert_eq!(failed["type"], "result");
            assert_eq!(failed["id"], 7);
            assert_eq!(failed["ok"], false);
            let why = failed["error"].as_str().unwrap();
            assert!(
                why.contains("Web Store") && why.contains("Developer mode"),
                "{why}"
            );
            assert!(!why.contains("try again in a moment"), "{why}");
            assert_eq!(refused(&call, 3), None, "a current build makes it");
        }
        let f = fixture();
        for cmd in f["commands"].as_array().unwrap() {
            let cmd = cmd.as_str().unwrap();
            if ["click", "fill", "type"].contains(&cmd) {
                continue;
            }
            let call = json!({ "type": "call", "id": 1, "cmd": cmd }).to_string();
            assert_eq!(refused(&call, 2), None, "{cmd} goes through");
        }
        assert_eq!(refused(r#"{"type":"challenge","nonce":"n"}"#, 2), None);
        assert_eq!(refused("not json", 2), None);
    }

    #[test]
    fn the_extensions_answer_is_logged_and_only_an_update_that_didnt_take_relayed() {
        let f = fixture();
        for (k, says, relayed) in [
            ("reloading", "reloads itself", false),
            ("store", "Web Store", false),
            ("unbuilt", "isn't built", true),
            ("tried", "wasn't rebuilt", true),
        ] {
            let frame = serde_json::to_vec(&f["from_chrome"][k]).unwrap();
            let line = updating(&frame).unwrap();
            assert!(line.contains(says), "{k}: {line}");
            assert_eq!(for_hub(&frame), relayed, "{k}");
        }
        assert_eq!(updating(br#"{"type":"result","id":1}"#), None);
        assert_eq!(updating(b"not json"), None);
        assert!(!for_hub(br#"{"type":"result","id":1,"outcome":"tried"}"#));
        assert!(!for_hub(b"not json"));
    }

    #[test]
    fn a_replaced_program_is_told_apart() {
        let dir = tempfile::tempdir().unwrap();
        let exe = dir.path().join("Desk Helper");
        std::fs::write(&exe, b"old build").unwrap();
        let p = Program::at(Some(exe.clone()));
        assert!(!p.replaced());
        // An install writes the new one beside it and moves it in place.
        let new = dir.path().join("Desk Helper.new");
        std::fs::write(&new, b"the new build").unwrap();
        std::fs::rename(&new, &exe).unwrap();
        assert!(p.replaced());
        std::fs::remove_file(&exe).unwrap();
        assert!(p.replaced(), "gone counts as replaced");
        assert!(!Program::at(None).replaced());
    }
}
