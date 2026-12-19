//! This computer's own links with agents on other hubs, kept alive
//! (DW-937). An agent is linked when the person sets what it sees, by a
//! token its hub mints for this Desk's device there. That token ends when it
//! expires, or when Desk is paired with that hub again as a new device, and
//! nothing would make it again: the agent would be sent nothing, said
//! nowhere. So each run, every [`RELINK`] besides, and as soon as this
//! computer's hub says the agent's hub refused the link since it was made,
//! it is made again. The agent's hub ends the token a fresh one replaces.

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde::Deserialize;

use crate::hub_io::{ENGINE_NAME, HubIo, KNOWS_ENGINE_ID, KnowsLinked};
use crate::knows_machines::{get_json, keys_of, split_key};

const LOCAL: &str = desk_core::LOCAL_HUB_ID;

/// How long a link is trusted before it is made again: well inside a
/// token's life on the agent's hub.
pub const RELINK: Duration = Duration::from_secs(12 * 60 * 60);

/// One agent's rule as this computer's hub says it, as far as linking goes.
#[derive(Debug, Deserialize)]
struct View {
    rule: Shared,
    #[serde(default)]
    stuck: Option<Stuck>,
}

#[derive(Debug, Deserialize)]
struct Shared {
    #[serde(default)]
    places: Vec<String>,
    #[serde(default)]
    transcripts: bool,
    #[serde(default)]
    digest: Option<String>,
}

impl Shared {
    /// Whether it shares nothing, which needs no link (as the page keeps it).
    fn nothing(&self) -> bool {
        self.places.is_empty()
            && !self.transcripts
            && self.digest.as_deref().is_none_or(|d| d == "off")
    }
}

/// Why this computer's hub can't share with the agent now.
#[derive(Debug, Deserialize)]
struct Stuck {
    relink: bool,
    since: DateTime<Utc>,
}

/// The first wait after a link couldn't be made, doubling to [`RELINK`].
pub const RETRY_FIRST: Duration = Duration::from_secs(10 * 60);

/// What this computer's links remember in this run of Desk.
#[derive(Default)]
pub struct KnowsHome {
    /// When each agent (`<hub>/<agent>`) was last linked in this run.
    linked: Mutex<HashMap<String, DateTime<Utc>>>,
    /// Each agent whose link couldn't be made: not tried again before
    /// then, and the wait that was.
    failed: Mutex<HashMap<String, (DateTime<Utc>, chrono::Duration)>>,
    /// What couldn't be linked, warned of once a run: (agent, why).
    warned: Mutex<HashSet<(String, String)>>,
    /// One pass at a time.
    pass: tokio::sync::Mutex<()>,
    /// One link made at a time, the person's own and the pass's: a token
    /// minted after another replaces it, so they are kept in that order.
    minting: tokio::sync::Mutex<()>,
}

impl KnowsHome {
    /// Links agent `agent` on hub `remote` with this computer's hub
    /// ([`HubIo::link_knows`]), remembered as linked now when it is kept.
    pub async fn link<K, F>(
        &self,
        io: &HubIo,
        remote: &str,
        agent: &str,
        engine_key: K,
    ) -> Result<KnowsLinked, String>
    where
        K: FnOnce() -> F,
        F: std::future::Future<Output = Result<String, String>>,
    {
        let _one = self.minting.lock().await;
        let linked = io
            .link_knows(
                remote,
                LOCAL,
                agent,
                engine_key,
                (KNOWS_ENGINE_ID, ENGINE_NAME),
            )
            .await?;
        if let KnowsLinked::Kept { agent: named } = &linked {
            let key = format!("{remote}/{named}");
            self.failed.lock().expect("failed").remove(&key);
            self.linked.lock().expect("linked").insert(key, Utc::now());
        }
        Ok(linked)
    }

    /// Links again each agent on another hub whose rule shares something,
    /// when its link is due: never made in this run, older than [`RELINK`],
    /// or refused there since it was made, and not waiting after one that
    /// couldn't be made. `engine_key` is this computer's engine's key, asked
    /// only when one is made.
    pub async fn renew<K, F>(&self, io: &HubIo, engine_key: K)
    where
        K: Fn() -> F,
        F: std::future::Future<Output = Result<String, String>>,
    {
        let _one = self.pass.lock().await;
        let keys = match io.fetch(LOCAL, "GET", "/api/desk/knows", None).await {
            Ok((meta, body)) if (200..300).contains(&meta.status) => keys_of(&body),
            Ok((meta, _)) => {
                tracing::debug!(
                    status = meta.status,
                    "this computer's hub didn't list what agents see"
                );
                return;
            }
            Err(e) => {
                tracing::debug!(error = %e, "this computer's hub didn't list what agents see");
                return;
            }
        };
        for key in keys {
            let Some((hub, agent)) = split_key(&key) else {
                continue;
            };
            if hub == LOCAL || crate::hubs::machine_of(hub).is_some() {
                continue;
            }
            let view = match get_json::<View>(io, LOCAL, &format!("/api/desk/knows/{hub}/{agent}"))
                .await
            {
                Ok(Some(view)) => view,
                Ok(None) => continue,
                Err(e) => {
                    tracing::debug!(%hub, %agent, error = %e, "this computer's hub didn't say what an agent sees");
                    continue;
                }
            };
            if view.rule.nothing() || !self.due(&key, view.stuck.as_ref(), Utc::now()) {
                continue;
            }
            match self.link(io, hub, agent, &engine_key).await {
                Ok(KnowsLinked::Kept { .. } | KnowsLinked::Local { .. }) => {
                    self.warned
                        .lock()
                        .expect("warned")
                        .retain(|(k, _)| *k != key);
                    tracing::info!(%hub, %agent, "this computer's link with an agent was made again");
                }
                Ok(KnowsLinked::NotAllowed { status, error }) => {
                    self.couldnt(&key, &format!("{status}: {error}"), Utc::now());
                }
                Err(e) => self.couldnt(&key, &e, Utc::now()),
            }
        }
    }

    /// Whether `key`'s link is to be made again at `now`.
    fn due(&self, key: &str, stuck: Option<&Stuck>, now: DateTime<Utc>) -> bool {
        if self
            .failed
            .lock()
            .expect("failed")
            .get(key)
            .is_some_and(|(until, _)| now < *until)
        {
            return false;
        }
        let relink = chrono::Duration::from_std(RELINK).unwrap_or(chrono::Duration::MAX);
        match self.linked.lock().expect("linked").get(key) {
            None => true,
            Some(at) => now - *at >= relink || stuck.is_some_and(|s| s.relink && s.since >= *at),
        }
    }

    /// `key` couldn't be linked at `now`, for `why`: tried again after a
    /// wait that doubles each time, and warned of once a run.
    fn couldnt(&self, key: &str, why: &str, now: DateTime<Utc>) {
        let first_wait = chrono::Duration::from_std(RETRY_FIRST).unwrap_or(chrono::Duration::MAX);
        let most = chrono::Duration::from_std(RELINK).unwrap_or(chrono::Duration::MAX);
        let mut failed = self.failed.lock().expect("failed");
        let wait = failed
            .get(key)
            .map_or(first_wait, |(_, last)| (*last * 2).min(most));
        failed.insert(key.to_string(), (now + wait, wait));
        drop(failed);
        let first = self
            .warned
            .lock()
            .expect("warned")
            .insert((key.to_string(), why.to_string()));
        if first {
            tracing::warn!(agent = %key, error = %why, "this computer's link with an agent couldn't be made again");
        } else {
            tracing::debug!(agent = %key, error = %why, "this computer's link with an agent couldn't be made again");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hub_io::tests::{hub, io_for, status};
    use crate::paired::tests::account;
    use serde_json::json;

    fn json_ok(v: serde_json::Value) -> String {
        status("200 OK", &v.to_string())
    }

    fn view(places: &[&str], stuck: Option<(bool, DateTime<Utc>)>) -> String {
        json_ok(json!({
            "rule": { "places": places, "transcripts": false, "digest": "off" },
            "stuck": stuck.map(|(relink, since)| json!({ "why": "x", "relink": relink, "since": since })),
        }))
    }

    fn minted() -> String {
        status(
            "201 Created",
            &json!({ "id": "0f6c1a2e-1b2c-4d5e-8f90-a1b2c3d4e5f6", "token": "wfk_T", "agentId": "allan" }).to_string(),
        )
    }

    fn lines(rx: &mut tokio::sync::mpsc::UnboundedReceiver<String>) -> Vec<String> {
        std::iter::from_fn(|| rx.try_recv().ok())
            .map(|r| {
                r.lines()
                    .next()
                    .unwrap_or_default()
                    .replace(" HTTP/1.1", "")
            })
            .collect()
    }

    fn key() -> std::future::Ready<Result<String, String>> {
        std::future::ready(Ok("ed25519:K".into()))
    }

    /// A Desk paired again as a new device (28 Nov): the link made on the
    /// old one is refused, and nothing else would make it again.
    #[tokio::test]
    async fn a_link_is_made_each_run_and_again_once_refused_since_but_not_for_a_rule_that_shares_nothing()
     {
        let rules = json_ok(
            json!({ "rules": [{ "agent": "dw/allan" }, { "agent": "dw/bea" }, { "agent": "local/cy" }] }),
        );
        let later = Utc::now() + chrono::Duration::minutes(1);
        let (mac, mut mac_seen) = hub(vec![
            // The run's first pass: allan linked, bea shares nothing.
            rules.clone(),
            view(&["all"], None),
            status("204 No Content", ""),
            view(&[], None),
            // Linked and still sharing: nothing made.
            rules.clone(),
            view(&["all"], Some((false, later))),
            view(&[], None),
            // Refused since it was made: made again.
            rules,
            view(&["all"], Some((true, later))),
            status("204 No Content", ""),
            view(&[], None),
        ])
        .await;
        let (dw, mut dw_seen) = hub(vec![minted(), minted()]).await;
        let io = io_for(vec![
            account("local", &mac, true, "MAC"),
            account("dw", &dw, false, "DW"),
        ]);
        let home = KnowsHome::default();
        for _ in 0..3 {
            home.renew(&io, key).await;
        }
        assert_eq!(
            lines(&mut mac_seen),
            [
                "GET /api/desk/knows",
                "GET /api/desk/knows/dw/allan",
                "PUT /api/desk/knows-links/dw/allan",
                "GET /api/desk/knows/dw/bea",
                "GET /api/desk/knows",
                "GET /api/desk/knows/dw/allan",
                "GET /api/desk/knows/dw/bea",
                "GET /api/desk/knows",
                "GET /api/desk/knows/dw/allan",
                "PUT /api/desk/knows-links/dw/allan",
                "GET /api/desk/knows/dw/bea",
            ]
        );
        assert_eq!(
            lines(&mut dw_seen),
            [
                "POST /api/me/desk-knows-tokens",
                "POST /api/me/desk-knows-tokens"
            ]
        );
    }

    #[test]
    fn a_link_is_due_never_made_old_or_refused_since_it_was_made() {
        let home = KnowsHome::default();
        let now = Utc::now();
        let stuck = |relink, since| Stuck { relink, since };
        assert!(home.due("dw/allan", None, now));
        home.linked.lock().unwrap().insert("dw/allan".into(), now);
        assert!(!home.due("dw/allan", None, now));
        assert!(!home.due(
            "dw/allan",
            Some(&stuck(true, now - chrono::Duration::seconds(1))),
            now
        ));
        assert!(!home.due("dw/allan", Some(&stuck(false, now)), now));
        assert!(home.due("dw/allan", Some(&stuck(true, now)), now));
        assert!(home.due("dw/allan", None, now + chrono::Duration::hours(12)));
    }

    #[test]
    fn a_link_that_couldnt_be_made_waits_doubling_to_the_relink() {
        let home = KnowsHome::default();
        let now = Utc::now();
        let mins = chrono::Duration::minutes;
        home.couldnt("dw/allan", "429: slow down", now);
        assert!(!home.due("dw/allan", None, now + mins(9)));
        assert!(home.due("dw/allan", None, now + mins(10)));
        home.couldnt("dw/allan", "429: slow down", now);
        assert!(!home.due("dw/allan", None, now + mins(19)));
        assert!(home.due("dw/allan", None, now + mins(20)));
        for _ in 0..10 {
            home.couldnt("dw/allan", "429: slow down", now);
        }
        assert_eq!(
            home.failed.lock().unwrap()["dw/allan"].1,
            chrono::Duration::hours(12)
        );
        // Refused since: still waits.
        let stuck = Stuck {
            relink: true,
            since: now,
        };
        assert!(!home.due("dw/allan", Some(&stuck), now + mins(30)));
        assert!(home.due("dw/bea", None, now));
    }
}
