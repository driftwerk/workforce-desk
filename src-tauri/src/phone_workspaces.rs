//! A person's phone connected to the workspaces this Desk is connected to.
//!
//! The phone asks over its own link to this computer's hub, which carries
//! the ask here (`GET /api/desk/phone/workspaces/relay`, the hub's own
//! token) and the answer back (`POST …/relay/{id}`). Desk lists its
//! workspaces, and for those the phone wants:
//!
//! 1. each is checked against Desk's own list, by id and address;
//! 2. the person is asked once, natively, naming the phone and every
//!    workspace ([`crate::pair_gate::PairGate::let_phone_in`]);
//! 3. each workspace, at the address Desk has for it, is told whom to let
//!    in: whoever holds the secret with the hash the phone sent.
//!
//! The phone joins each by itself, with its secret, and is given a sign-in
//! of its own there. Desk never has the secret, nor the phone's sign-in,
//! and the phone never Desk's.
//!
//! What Desk let in is kept ([`LetIn`]) until the workspace has ended it: a
//! phone removed from this computer is signed out of them too.

use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use desk_core::Paths;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::sync::watch;
use tokio::time::Instant;

use crate::broker::{Answer, Unanswered};
use crate::crew_relay::{Timing, post_with, uuid_ok};
use crate::hubs::{HubAccount, same_place};
use crate::paired::{Failure, Paired};

/// What a hub takes only from Desk's native side: the page's requests carry
/// no header of its choosing.
const NATIVE: &str = "x-desk-native";
const VOUCH: &str = "/api/pair/device/vouch";
const END: &str = "/api/pair/device/vouch/end";

/// The most workspaces one request names, as the hub takes them.
const MOST_WORKSPACES: usize = 20;
/// How long a request stands, the person's answer to it included.
const STANDS_FOR: Duration = Duration::from_secs(5 * 60);
/// The most requests kept at once.
const MOST_REQUESTS: usize = 32;
/// How long an ask for how a request stands waits for its next step.
const HELD_FOR: Duration = Duration::from_secs(20);
/// How long before a workspace that couldn't end a phone is asked again.
const END_AGAIN: Duration = Duration::from_secs(5 * 60);
const MOST_POLL: usize = 1024 * 1024;
const MOST_ANSWER: usize = 64 * 1024;

/// A workspace Desk is signed in to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Workspace {
    pub id: String,
    pub name: String,
    pub address: String,
}

impl From<HubAccount> for Workspace {
    fn from(hub: HubAccount) -> Self {
        Self {
            id: hub.id,
            name: hub.label,
            address: hub.url,
        }
    }
}

/// What this courier reaches: this computer's hub, Desk's workspaces, and
/// the person.
pub trait Ends: Send + Sync + 'static {
    fn take(&self) -> impl Future<Output = Result<Answer, Unanswered>> + Send;
    fn answer(
        &self,
        id: &str,
        body: Vec<u8>,
    ) -> impl Future<Output = Result<Answer, Unanswered>> + Send;
    fn workspaces(&self) -> impl Future<Output = Result<Vec<Workspace>, String>> + Send;
    /// `body` posted to `path` of the workspace `id`, only if Desk is signed
    /// in to it at `address`: its status, and its JSON.
    fn post(
        &self,
        id: &str,
        address: &str,
        path: &'static str,
        body: Value,
    ) -> impl Future<Output = Result<(u16, Value), Failure>> + Send;
    /// Asks the person: `Err` when they can't be asked now.
    fn allow(&self, question: String) -> impl Future<Output = Result<bool, String>> + Send;
}

#[derive(Debug, Clone, Deserialize)]
struct Phone {
    id: String,
    name: String,
    key: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "do", rename_all = "snake_case")]
enum Ask {
    List,
    Connect { id: String, workspaces: Vec<Wanted> },
    Standing { id: String, seen: u64 },
}

#[derive(Debug, Clone, Deserialize)]
struct Wanted {
    id: String,
    address: String,
    secret_hash: String,
}

#[derive(Debug, Deserialize)]
struct Call {
    id: String,
    phone: Phone,
    ask: Ask,
}

/// What a poll is answered: the asks, and the keys of the phones paired
/// now, none said when they couldn't be read.
#[derive(Debug, Default, Deserialize)]
struct Taken {
    calls: Vec<Value>,
    #[serde(default)]
    phones: Option<Vec<String>>,
}

/// How a request stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum State {
    /// The person is being asked.
    Asking,
    /// They said yes: each workspace has its own outcome.
    Allowed,
    Declined,
    /// Desk couldn't ask: another question is open, or was just cancelled.
    Busy,
    /// The answer came after the request ran out.
    Late,
    /// No such request.
    Gone,
}

/// What came of one workspace, for the phone to say in its own words.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Outcome {
    Waiting,
    /// The phone may join it now.
    Invited,
    /// Desk isn't connected to it, or not at that address.
    Changed,
    /// Its hub has no such route.
    Old,
    /// Desk has to sign in to it again.
    SignedOut,
    Off,
    AdminsOnly,
    Suspended,
    TooMany,
    /// Asked too often.
    Limited,
    Unreachable,
    Refused,
}

impl Outcome {
    /// What a workspace's answer to an invitation comes to.
    fn of(status: u16, body: &Value) -> Self {
        match (status, body["error"].as_str().unwrap_or_default()) {
            (200..300, _) => Self::Invited,
            (401, _) => Self::SignedOut,
            (404 | 405, _) => Self::Old,
            (429, _) => Self::Limited,
            (500.., _) => Self::Unreachable,
            (_, "off") => Self::Off,
            (_, "admins_only") => Self::AdminsOnly,
            (_, "suspended") => Self::Suspended,
            (_, "too_many") => Self::TooMany,
            _ => Self::Refused,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
struct Of {
    id: String,
    outcome: Outcome,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
struct Standing {
    /// Grows with each step, so the phone waits for the next.
    step: u64,
    state: State,
    workspaces: Vec<Of>,
}

impl Standing {
    fn gone() -> Self {
        Self {
            step: 0,
            state: State::Gone,
            workspaces: Vec::new(),
        }
    }
}

struct Request {
    begun: Instant,
    standing: watch::Sender<Standing>,
}

/// A phone Desk let in to a workspace.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct LetIn {
    /// The phone, by its link key's hash, as this computer's hub says it.
    phone: String,
    workspace: String,
    address: String,
}

impl LetIn {
    /// What the workspace knows the phone by: told apart from any other
    /// phone there, and matching nothing any other workspace is told.
    fn known_as(&self) -> String {
        let digest = Sha256::new()
            .chain_update("desk phone at workspace\0")
            .chain_update(&self.phone)
            .chain_update("\0")
            .chain_update(&self.address)
            .finalize();
        digest.iter().map(|b| format!("{b:02x}")).collect()
    }
}

/// The phones Desk let in, in one file.
struct Kept {
    file: std::path::PathBuf,
    turn: Mutex<()>,
}

impl Kept {
    fn at(paths: &Paths) -> Self {
        Self {
            file: paths.root.join("phones-let-in.json"),
            turn: Mutex::default(),
        }
    }

    fn read(&self) -> eyre::Result<Vec<LetIn>> {
        match std::fs::read_to_string(&self.file) {
            Ok(kept) => Ok(serde_json::from_str(&kept)?),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
            Err(e) => Err(e.into()),
        }
    }

    fn change(&self, change: impl FnOnce(&mut Vec<LetIn>)) -> eyre::Result<()> {
        let _turn = self.turn.lock().unwrap_or_else(|e| e.into_inner());
        let mut kept = self.read()?;
        change(&mut kept);
        desk_core::write_private(&self.file, &serde_json::to_string_pretty(&kept)?)
    }

    fn add(&self, one: &LetIn) -> eyre::Result<()> {
        self.change(|kept| {
            if !kept.contains(one) {
                kept.push(one.clone());
            }
        })
    }

    fn remove(&self, one: &LetIn) -> eyre::Result<()> {
        self.change(|kept| kept.retain(|k| k != one))
    }
}

/// The question: the phone, and every workspace by name and address.
fn question(phone: &str, workspaces: &[Workspace]) -> String {
    let named: Vec<_> = workspaces
        .iter()
        .map(|w| {
            let host = w.address.trim_start_matches("https://");
            format!("{} ({host})", w.name)
        })
        .collect();
    let named = match named.as_slice() {
        [all @ .., last] if !all.is_empty() => format!("{} and {last}", all.join(", ")),
        only => only.join(""),
    };
    format!(
        "Let {phone} connect to {named}?\n\nOnly if you are doing this now. \
         It will be signed in there as you."
    )
}

/// What is carried, and what came of it.
struct Courier<E> {
    ends: E,
    kept: Kept,
    /// Each by the phone that made it and the id it gave it.
    requests: Mutex<HashMap<(String, String), Request>>,
    /// When each phone that is gone was last tried to be ended.
    tried: Mutex<HashMap<String, Instant>>,
}

impl<E: Ends> Courier<E> {
    fn new(ends: E, paths: &Paths) -> Self {
        Self {
            ends,
            kept: Kept::at(paths),
            requests: Mutex::default(),
            tried: Mutex::default(),
        }
    }

    async fn answered(self: &Arc<Self>, phone: Phone, ask: Ask) -> Value {
        match ask {
            Ask::List => match self.ends.workspaces().await {
                Ok(workspaces) => json!({ "workspaces": workspaces }),
                Err(why) => {
                    tracing::warn!(why, "Desk's workspaces couldn't be read for a phone");
                    json!({ "error": "unreadable" })
                }
            },
            Ask::Connect { id, workspaces } => json!(self.connect(phone, id, workspaces)),
            Ask::Standing { id, seen } => json!(self.standing((phone.id, id), seen).await),
        }
    }

    /// Begins the request `id`, once however often it is sent: how it
    /// stands.
    fn connect(self: &Arc<Self>, phone: Phone, id: String, wanted: Vec<Wanted>) -> Standing {
        let key = (phone.id.clone(), id);
        let mut requests = self.requests.lock().unwrap_or_else(|e| e.into_inner());
        requests.retain(|_, r| r.begun.elapsed() < STANDS_FOR);
        if let Some(begun) = requests.get(&key) {
            return begun.standing.borrow().clone();
        }
        let workspaces = |outcome| {
            let of = |w: &Wanted| Of {
                id: w.id.clone(),
                outcome,
            };
            wanted.iter().map(of).collect()
        };
        if requests.len() >= MOST_REQUESTS || wanted.len() > MOST_WORKSPACES {
            return Standing {
                step: 1,
                state: State::Busy,
                workspaces: workspaces(Outcome::Refused),
            };
        }
        let standing = watch::Sender::new(Standing {
            step: 1,
            state: State::Asking,
            workspaces: workspaces(Outcome::Waiting),
        });
        let now = standing.borrow().clone();
        let begun = Instant::now();
        requests.insert(
            key,
            Request {
                begun,
                standing: standing.clone(),
            },
        );
        tokio::spawn(Arc::clone(self).run(phone, wanted, standing, begun));
        now
    }

    async fn standing(&self, key: (String, String), seen: u64) -> Standing {
        let standing = {
            let requests = self.requests.lock().unwrap_or_else(|e| e.into_inner());
            requests.get(&key).map(|r| r.standing.subscribe())
        };
        let Some(mut standing) = standing else {
            return Standing::gone();
        };
        let _ = tokio::time::timeout(HELD_FOR, standing.wait_for(|s| s.step > seen)).await;
        standing.borrow().clone()
    }

    /// The request, from the check of what is wanted to the last outcome.
    async fn run(
        self: Arc<Self>,
        phone: Phone,
        wanted: Vec<Wanted>,
        standing: watch::Sender<Standing>,
        begun: Instant,
    ) {
        let step = |state: Option<State>, of: Option<(&str, Outcome)>| {
            standing.send_modify(|s| {
                s.step += 1;
                s.state = state.unwrap_or(s.state);
                for w in &mut s.workspaces {
                    match of {
                        Some((id, outcome)) if w.id == id => w.outcome = outcome,
                        _ => {}
                    }
                }
            });
        };
        let ours = self.ends.workspaces().await.unwrap_or_default();
        let mut checked = Vec::new();
        for wanted in wanted {
            match ours
                .iter()
                .find(|w| w.id == wanted.id && same_place(&w.address, &wanted.address))
            {
                Some(workspace) => checked.push((workspace.clone(), wanted.secret_hash)),
                None => step(None, Some((&wanted.id, Outcome::Changed))),
            }
        }
        if checked.is_empty() {
            return step(Some(State::Allowed), None);
        }
        let named: Vec<_> = checked.iter().map(|(w, _)| w.clone()).collect();
        let allowed = self.ends.allow(question(&phone.name, &named)).await;
        let state = match allowed {
            Ok(true) if begun.elapsed() < STANDS_FOR => State::Allowed,
            Ok(true) => State::Late,
            Ok(false) => State::Declined,
            Err(why) => {
                tracing::info!(why, "Desk couldn't ask about a phone's workspaces now");
                State::Busy
            }
        };
        step(Some(state), None);
        if state != State::Allowed {
            return;
        }
        let inviting = checked.iter().map(|(workspace, secret_hash)| {
            let (this, step, key) = (&self, &step, &phone.key);
            async move {
                let outcome = this.invite(key, workspace, secret_hash).await;
                step(None, Some((&workspace.id, outcome)));
            }
        });
        futures_util::future::join_all(inviting).await;
    }

    /// The holder of `secret_hash`'s secret invited to `workspace`. Kept
    /// first, so that it is ended with the phone whatever comes of this.
    async fn invite(&self, key: &str, workspace: &Workspace, secret_hash: &str) -> Outcome {
        let let_in = LetIn {
            phone: key.to_string(),
            workspace: workspace.id.clone(),
            address: workspace.address.clone(),
        };
        if let Err(e) = self.kept.add(&let_in) {
            tracing::warn!(error = %e, "a phone wasn't let in: Desk couldn't keep that it was");
            return Outcome::Refused;
        }
        let body = json!({ "secret_hash": secret_hash, "for": let_in.known_as() });
        let answer = self
            .ends
            .post(&workspace.id, &workspace.address, VOUCH, body)
            .await;
        let outcome = match answer {
            Ok((status, body)) => Outcome::of(status, &body),
            Err(Failure::Unreachable(_)) => Outcome::Unreachable,
            Err(Failure::Unknown | Failure::Refused(_)) => Outcome::Changed,
        };
        tracing::info!(workspace = %workspace.id, ?outcome, "a phone was invited to a workspace");
        outcome
    }

    /// Ends, at each workspace, what was let in for phones not among
    /// `paired`.
    async fn end_gone(&self, paired: &[String]) {
        let kept = match self.kept.read() {
            Ok(kept) => kept,
            Err(e) => {
                tracing::warn!(error = %e, "the phones Desk let in couldn't be read");
                return;
            }
        };
        for gone in kept.iter().filter(|k| !paired.contains(&k.phone)) {
            let known_as = gone.known_as();
            let waits = {
                let mut tried = self.tried.lock().unwrap_or_else(|e| e.into_inner());
                tried.retain(|_, at| at.elapsed() < END_AGAIN);
                let waits = tried.contains_key(&known_as);
                if !waits {
                    tried.insert(known_as.clone(), Instant::now());
                }
                waits
            };
            if waits {
                continue;
            }
            let body = json!({ "for": known_as });
            let answer = self
                .ends
                .post(&gone.workspace, &gone.address, END, body)
                .await;
            let over = match answer {
                Ok((status, _)) => (200..300).contains(&status),
                // Desk was disconnected from it, which ended its phones too:
                // only a list that could be read says so.
                Err(Failure::Unknown) => self
                    .ends
                    .workspaces()
                    .await
                    .is_ok_and(|ours| ours.iter().all(|w| w.id != gone.workspace)),
                Err(Failure::Refused(_) | Failure::Unreachable(_)) => false,
            };
            match over.then(|| self.kept.remove(gone)) {
                Some(Ok(())) => {
                    tracing::info!(workspace = %gone.workspace, "a removed phone was signed out of a workspace");
                }
                Some(Err(e)) => tracing::warn!(error = %e, "a phone's end wasn't kept"),
                None => {
                    tracing::info!(workspace = %gone.workspace, "a removed phone isn't signed out of a workspace yet");
                }
            }
        }
    }
}

fn taken(answer: Answer) -> Result<Taken, String> {
    match answer.status {
        200 => serde_json::from_str(&answer.body)
            .map_err(|_| "Desk's helper's asks couldn't be read".to_string()),
        status => Err(format!("Desk's helper answered {status}")),
    }
}

/// Answers the phones' asks until `stop`.
async fn run<E: Ends>(courier: Arc<Courier<E>>, mut stop: watch::Receiver<bool>, timing: Timing) {
    let mut backoff = timing.backoff;
    let ending = Arc::new(tokio::sync::Mutex::new(()));
    loop {
        let polled = Instant::now();
        let got = tokio::select! {
            _ = stop.wait_for(|stop| *stop) => return,
            t = courier.ends.take() => t.map_err(Unanswered::said).and_then(taken),
        };
        let pause = match &got {
            Err(why) => {
                tracing::debug!(why, "phones' asks for workspaces can't be taken now");
                let pause = backoff;
                backoff = (backoff * 2).min(timing.most_backoff);
                pause
            }
            Ok(got) => {
                backoff = timing.backoff;
                match got.calls.is_empty() && polled.elapsed() < timing.quick_poll {
                    true => timing.quick_gap,
                    false => Duration::ZERO,
                }
            }
        };
        let Taken { calls, phones } = got.unwrap_or_default();
        for call in calls {
            let courier = Arc::clone(&courier);
            tokio::spawn(async move {
                let Ok(Call { id, phone, ask }) = serde_json::from_value(call) else {
                    tracing::warn!("a phone's ask for workspaces couldn't be read");
                    return;
                };
                if !uuid_ok(&id) {
                    return;
                }
                let answer = courier.answered(phone, ask).await;
                let post = |body| courier.ends.answer(&id, body);
                post_with(post, &id, &answer, timing, MOST_ANSWER).await;
            });
        }
        if let Some(phones) = phones
            && let Ok(turn) = Arc::clone(&ending).try_lock_owned()
        {
            let courier = Arc::clone(&courier);
            tokio::spawn(async move {
                courier.end_gone(&phones).await;
                drop(turn);
            });
        }
        tokio::select! {
            _ = stop.wait_for(|stop| *stop) => return,
            () = tokio::time::sleep(pause) => {}
        }
    }
}

/// Ends the courier when Desk quits.
pub struct Stop(watch::Sender<bool>);

impl Stop {
    pub fn stop(&self) {
        let _ = self.0.send(true);
    }
}

pub fn start(app: tauri::AppHandle, paired: Arc<Paired>, paths: &Paths) -> Stop {
    let (tx, rx) = watch::channel(false);
    let courier = Arc::new(Courier::new(Desk { app, paired }, paths));
    tauri::async_runtime::spawn(run(courier, rx, Timing::default()));
    Stop(tx)
}

struct Desk {
    app: tauri::AppHandle,
    paired: Arc<Paired>,
}

impl Desk {
    async fn relay(
        &self,
        method: &str,
        target: &str,
        body: Option<Vec<u8>>,
        most: usize,
    ) -> Result<Answer, Unanswered> {
        use tauri::Manager;
        self.app
            .state::<crate::broker::Broker>()
            .relay_local(method, target, body, most)
            .await
    }
}

impl Ends for Desk {
    async fn take(&self) -> Result<Answer, Unanswered> {
        self.relay("GET", "/api/desk/phone/workspaces/relay", None, MOST_POLL)
            .await
    }

    async fn answer(&self, id: &str, body: Vec<u8>) -> Result<Answer, Unanswered> {
        let target = format!("/api/desk/phone/workspaces/relay/{id}");
        self.relay("POST", &target, Some(body), MOST_ANSWER).await
    }

    async fn workspaces(&self) -> Result<Vec<Workspace>, String> {
        workspaces_of(&self.paired).await
    }

    async fn post(
        &self,
        id: &str,
        address: &str,
        path: &'static str,
        body: Value,
    ) -> Result<(u16, Value), Failure> {
        post_to(&self.paired, id, address, path, &body).await
    }

    async fn allow(&self, question: String) -> Result<bool, String> {
        use tauri::Manager;
        self.app
            .state::<crate::pair_gate::PairGate>()
            .let_phone_in(question)
            .await
    }
}

/// The workspaces a phone can reach too: elsewhere, over https.
async fn workspaces_of(paired: &Arc<Paired>) -> Result<Vec<Workspace>, String> {
    let hubs = paired.workspaces().await?;
    Ok(hubs
        .into_iter()
        .filter(|h| h.url.starts_with("https://"))
        .map(Workspace::from)
        .collect())
}

async fn post_to(
    paired: &Arc<Paired>,
    id: &str,
    address: &str,
    path: &'static str,
    body: &Value,
) -> Result<(u16, Value), Failure> {
    let elsewhere = || Failure::Refused(format!("Desk isn't connected to {address}."));
    let here = |base: &reqwest::Url| same_place(base.as_str(), address);
    if !here(&paired.reach_async(id).await?.base) {
        return Err(elsewhere());
    }
    let mut response = paired
        .send(id, |reach| {
            let url = desk_core::net::at(&reach.base, path, None).ok()?;
            let request = reach.client.post(url).header(NATIVE, "1").json(body);
            here(&reach.base).then_some(request)
        })
        .await?;
    let status = response.status().as_u16();
    let said = desk_core::net::read_capped(&mut response, MOST_ANSWER)
        .await
        .map_err(|why| Failure::Unreachable(why.to_string()))?;
    Ok((status, serde_json::from_slice(&said).unwrap_or_default()))
}

#[cfg(test)]
mod tests;
