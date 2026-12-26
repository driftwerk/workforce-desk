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
//! phone removed from this computer is signed out of them too, and Desk
//! leaving a workspace ends the phones it let in there ([`leave`]).

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use desk_core::Paths;
use desk_core::machine::is_format;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::sync::watch;
use tokio::time::Instant;

use crate::broker::{Answer, Unanswered};
use crate::crew_relay::{Timing, post_with, uuid_ok};
use crate::hubs::{HubAccount, same_place};
use crate::pair_gate::NotAsked;
use crate::paired::{Failure, Paired};

/// What a hub takes only from Desk's native side: the page's requests carry
/// no header of its choosing.
const NATIVE: &str = "x-desk-native";
const VOUCH: &str = "/api/pair/device/vouch";
const END: &str = "/api/pair/device/vouch/end";
const REVOKE_SELF: &str = "/api/pair/device/revoke-self";

/// The most workspaces one request names, as the hub takes them.
const MOST_WORKSPACES: usize = 20;
/// How long a request stands, the person's answer to it included.
const STANDS_FOR: Duration = Duration::from_secs(5 * 60);
/// The most requests kept at once for each phone.
const MOST_REQUESTS: usize = 8;
/// How long an ask for how a request stands waits for its next step.
const HELD_FOR: Duration = Duration::from_secs(20);
/// How long before a workspace that couldn't end a phone is asked again.
const END_AGAIN: Duration = Duration::from_secs(5 * 60);
/// How often that is tried before the person is told: a day of it.
const MOST_TRIES: u32 = 24 * 12;
/// How long an invitation may be open once Desk asked for it. A phone's end is
/// only over once this has passed.
const INVITED_FOR: Duration = Duration::from_secs(3 * 60);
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

/// How the workspaces are asked.
pub trait Posts: Send + Sync + 'static {
    /// `body` posted to `path` of the workspace `id`, only if Desk is signed
    /// in to it at `address`: its status, and its JSON.
    fn post(
        &self,
        id: &str,
        address: &str,
        path: &'static str,
        body: Value,
    ) -> impl Future<Output = Result<(u16, Value), Failure>> + Send;
}

/// What this courier reaches: this computer's hub, Desk's workspaces, and
/// the person.
pub trait Ends: Posts {
    fn take(&self) -> impl Future<Output = Result<Answer, Unanswered>> + Send;
    fn answer(
        &self,
        id: &str,
        body: Vec<u8>,
    ) -> impl Future<Output = Result<Answer, Unanswered>> + Send;
    fn workspaces(&self) -> impl Future<Output = Result<Vec<Workspace>, String>> + Send;
    /// What the workspace at `address` knows this Desk by when it pairs
    /// again.
    fn known_by(&self, address: &str) -> impl Future<Output = Option<String>> + Send;
    /// Asks the person: `Err` when they can't be asked now.
    fn allow(&self, question: String) -> impl Future<Output = Result<bool, NotAsked>> + Send;
    fn tell(&self, said: String) -> impl Future<Output = ()> + Send;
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
    Cancel { id: String },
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
    /// Another question is open there.
    Open,
    /// One was cancelled: none is asked for `wait_secs`.
    Wait,
    /// The phone asked too often, and may again after `wait_secs`.
    Often,
    Failed,
    /// The answer came after the request ran out.
    Late,
    /// No such request, or the phone gave it up.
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
    #[serde(skip_serializing_if = "Option::is_none")]
    wait_secs: Option<u64>,
    workspaces: Vec<Of>,
}

impl Standing {
    fn gone() -> Self {
        Self {
            step: 0,
            state: State::Gone,
            wait_secs: None,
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
    /// What the person calls each.
    phone_name: String,
    workspace_name: String,
    /// How often the workspace couldn't be told to end it.
    #[serde(default)]
    tries: u32,
}

impl LetIn {
    fn is(&self, other: &Self) -> bool {
        let who = |l: &Self| (l.phone.clone(), l.workspace.clone(), l.address.clone());
        who(self) == who(other)
    }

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
}

/// Held while that file changes.
static CHANGING: Mutex<()> = Mutex::new(());

impl Kept {
    fn at(paths: &Paths) -> Self {
        Self {
            file: paths.root.join("phones-let-in.json"),
        }
    }

    fn read(&self) -> eyre::Result<Vec<LetIn>> {
        match std::fs::read_to_string(&self.file) {
            Ok(kept) => Ok(serde_json::from_str(&kept)?),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
            Err(e) => Err(e.into()),
        }
    }

    fn change<T>(&self, change: impl FnOnce(&mut Vec<LetIn>) -> T) -> eyre::Result<T> {
        let _turn = CHANGING.lock().unwrap_or_else(|e| e.into_inner());
        let before = self.read()?;
        let mut kept = before.clone();
        let changed = change(&mut kept);
        if kept != before {
            desk_core::write_private(&self.file, &serde_json::to_string_pretty(&kept)?)?;
        }
        Ok(changed)
    }

    fn add(&self, one: &LetIn) -> eyre::Result<()> {
        self.change(|kept| {
            kept.retain(|k| !k.is(one));
            kept.push(one.clone());
        })
    }

    fn tried(&self, one: &LetIn) -> eyre::Result<()> {
        self.change(|kept| {
            for k in kept.iter_mut().filter(|k| k.is(one)) {
                k.tries += 1;
            }
        })
    }

    /// Those Desk has stopped trying to end, each given once.
    fn given_up(&self) -> eyre::Result<Vec<LetIn>> {
        self.change(|kept| kept.extract_if(.., |k| k.tries >= MOST_TRIES).collect())
    }
}

/// `name` on one line, as it shows: a workspace names itself.
fn shown(name: &str) -> String {
    let shows: String = name
        .chars()
        .map(|c| if c.is_whitespace() { ' ' } else { c })
        .filter(|c| !c.is_control() && !is_format(*c))
        .collect();
    shows.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The question: the phone, and every workspace by name and address.
fn question(phone: &str, workspaces: &[Workspace]) -> String {
    let named: Vec<_> = workspaces
        .iter()
        .map(|w| {
            let host = w.address.trim_start_matches("https://");
            format!("{} ({host})", shown(&w.name))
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

/// What a yes that came to nothing is answered.
fn nothing_connected(phone: &str) -> String {
    format!(
        "Nothing was connected.\n\n{phone} had stopped asking. \
         To connect it, ask again on the phone."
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
    /// When a workspace was last asked to invite each phone.
    invited: Mutex<HashMap<String, Instant>>,
    /// The keys of the phones paired, as last heard.
    paired: Mutex<Option<Vec<String>>>,
}

impl<E: Ends> Courier<E> {
    fn new(ends: E, paths: &Paths) -> Self {
        Self {
            ends,
            kept: Kept::at(paths),
            requests: Mutex::default(),
            tried: Mutex::default(),
            invited: Mutex::default(),
            paired: Mutex::default(),
        }
    }

    fn is_paired(&self, phone: &Phone) -> bool {
        let paired = self.paired.lock().unwrap_or_else(|e| e.into_inner());
        paired.as_ref().is_none_or(|keys| keys.contains(&phone.key))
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
            Ask::Cancel { id } => json!(self.cancel((phone.id, id))),
        }
    }

    /// The request given up, unless it was answered: one that comes only
    /// after this is never asked about, nor any while so many are kept.
    fn cancel(&self, key: (String, String)) -> Standing {
        let mut requests = self.requests.lock().unwrap_or_else(|e| e.into_inner());
        requests.retain(|_, r| r.begun.elapsed() < STANDS_FOR);
        let theirs = requests.keys().filter(|(of, _)| *of == key.0).count();
        if theirs >= MOST_REQUESTS && !requests.contains_key(&key) {
            return Standing::gone();
        }
        let request = requests.entry(key).or_insert_with(|| Request {
            begun: Instant::now(),
            standing: watch::Sender::new(Standing::gone()),
        });
        settled(&request.standing, State::Gone, None);
        request.standing.borrow().clone()
    }

    /// Begins the request `id`, once however often it is sent: how it
    /// stands.
    fn connect(self: &Arc<Self>, phone: Phone, id: String, mut wanted: Vec<Wanted>) -> Standing {
        let mut named = HashSet::new();
        wanted.retain(|w| named.insert(w.id.clone()));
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
        let theirs = requests.iter().filter(|((of, _), _)| *of == phone.id);
        let begun: Vec<_> = theirs.map(|(_, r)| r.begun).collect();
        let refused = match begun.iter().min() {
            _ if wanted.len() > MOST_WORKSPACES => Some((State::Failed, None)),
            Some(first) if begun.len() >= MOST_REQUESTS => {
                let left = STANDS_FOR.saturating_sub(first.elapsed());
                Some((State::Often, Some(whole_secs(left))))
            }
            _ => None,
        };
        if let Some((state, wait_secs)) = refused {
            return Standing {
                step: 1,
                state,
                wait_secs,
                workspaces: workspaces(Outcome::Refused),
            };
        }
        let standing = watch::Sender::new(Standing {
            step: 1,
            state: State::Asking,
            wait_secs: None,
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
        let comes_to = |id: &str, outcome: Outcome| {
            standing.send_modify(|s| {
                s.step += 1;
                for w in s.workspaces.iter_mut().filter(|w| w.id == id) {
                    w.outcome = outcome;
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
                None => comes_to(&wanted.id, Outcome::Changed),
            }
        }
        if checked.is_empty() {
            settled(&standing, State::Allowed, None);
            return;
        }
        if standing.borrow().state != State::Asking {
            return;
        }
        let named: Vec<_> = checked.iter().map(|(w, _)| w.clone()).collect();
        let allowed = self.ends.allow(question(&phone.name, &named)).await;
        let is_yes = matches!(allowed, Ok(true));
        let (state, wait) = match allowed {
            Ok(true) if !self.is_paired(&phone) => (State::Gone, None),
            Ok(true) if begun.elapsed() < STANDS_FOR => (State::Allowed, None),
            Ok(true) => (State::Late, None),
            Ok(false) => (State::Declined, None),
            Err(why) => {
                tracing::info!(%why, "Desk couldn't ask about a phone's workspaces now");
                match why {
                    NotAsked::Open => (State::Open, None),
                    NotAsked::Wait(left) => (State::Wait, Some(whole_secs(left))),
                    NotAsked::Failed(_) => (State::Failed, None),
                }
            }
        };
        let is_theirs = settled(&standing, state, wait);
        if !is_theirs || state != State::Allowed {
            if is_yes {
                self.ends.tell(nothing_connected(&phone.name)).await;
            }
            return;
        }
        let inviting = checked.iter().map(|(workspace, secret_hash)| {
            let (this, comes_to, phone) = (&self, &comes_to, &phone);
            async move {
                let outcome = this.invite(phone, workspace, secret_hash).await;
                comes_to(&workspace.id, outcome);
            }
        });
        futures_util::future::join_all(inviting).await;
    }

    /// The holder of `secret_hash`'s secret invited to `workspace`. Kept
    /// first, so that it is ended with the phone whatever comes of this.
    async fn invite(&self, phone: &Phone, workspace: &Workspace, secret_hash: &str) -> Outcome {
        let let_in = LetIn {
            phone: phone.key.clone(),
            workspace: workspace.id.clone(),
            address: workspace.address.clone(),
            phone_name: phone.name.clone(),
            workspace_name: shown(&workspace.name),
            tries: 0,
        };
        let known_as = let_in.known_as();
        let inviting = || {
            let mut open = self.invited.lock().unwrap_or_else(|e| e.into_inner());
            open.retain(|_, at| at.elapsed() < INVITED_FOR);
            open.insert(known_as.clone(), Instant::now());
        };
        inviting();
        if let Err(e) = self.kept.add(&let_in) {
            tracing::warn!(error = %e, "a phone wasn't let in: Desk couldn't keep that it was");
            return Outcome::Refused;
        }
        let mut body = json!({ "secret_hash": secret_hash, "for": known_as });
        if let Some(id) = self.ends.known_by(&workspace.address).await {
            body["client_id"] = id.into();
        }
        let answer = self
            .ends
            .post(&workspace.id, &workspace.address, VOUCH, body)
            .await;
        inviting();
        let outcome = match answer {
            Ok((status, body)) => Outcome::of(status, &body),
            Err(Failure::Unreachable(_)) => Outcome::Unreachable,
            Err(Failure::Unknown | Failure::Refused(_)) => Outcome::Changed,
        };
        tracing::info!(workspace = %workspace.id, ?outcome, "a phone was invited to a workspace");
        outcome
    }

    /// Whether an invitation of the phone `known_as` may still be open.
    fn may_be_invited(&self, known_as: &str) -> bool {
        let invited = self.invited.lock().unwrap_or_else(|e| e.into_inner());
        invited
            .get(known_as)
            .is_some_and(|at| at.elapsed() < INVITED_FOR)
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
        let is_tried = |k: &&LetIn| !paired.contains(&k.phone) && k.tries < MOST_TRIES;
        for gone in kept.iter().filter(is_tried) {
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
            let is_last = !self.may_be_invited(&known_as);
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
            tracing::info!(workspace = %gone.workspace, over, "a removed phone is signed out of a workspace");
            let noted = match over {
                true if is_last => self.kept.change(|kept| {
                    kept.retain(|k| !k.is(gone) || self.may_be_invited(&known_as));
                }),
                true => Ok(()),
                false => self.kept.tried(gone),
            };
            if let Err(e) = noted {
                tracing::warn!(error = %e, "a phone's end wasn't kept");
            }
        }
    }
}

/// `standing` brought to `state`, if the person was still being asked:
/// whether it was.
fn settled(standing: &watch::Sender<Standing>, state: State, wait_secs: Option<u64>) -> bool {
    standing.send_if_modified(|s| {
        let is_asking = s.state == State::Asking;
        if is_asking {
            s.step += 1;
            s.state = state;
            s.wait_secs = wait_secs;
        }
        is_asking
    })
}

fn whole_secs(left: Duration) -> u64 {
    left.as_secs_f64().ceil().max(1.0) as u64
}

/// What Desk couldn't tell a workspace, for the person to be told.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Untold {
    label: String,
    url: String,
    /// The phones that may still be signed in there.
    phones: Vec<String>,
}

/// Desk's sign-in to workspace `id` at `address` given up, with the phones
/// it let in there: `None` once the workspace has ended them, else the
/// phones it may still have.
async fn left_with(ends: &impl Posts, kept: &Kept, id: &str, address: &str) -> Option<Vec<String>> {
    let let_in = kept.read().unwrap_or_else(|e| {
        tracing::warn!(error = %e, "the phones Desk let in couldn't be read");
        Vec::new()
    });
    let mut phones = Vec::new();
    // Once it can't be reached, it isn't asked for each of the rest.
    let mut is_reached = true;
    for one in let_in.into_iter().filter(|k| k.workspace == id) {
        let is_over = is_reached && {
            let body = json!({ "for": one.known_as() });
            let answer = ends.post(id, &one.address, END, body).await;
            is_reached = !matches!(answer, Err(Failure::Unreachable(_)));
            matches!(answer, Ok((200..300, _)))
        };
        if !is_over && !phones.contains(&one.phone_name) {
            phones.push(one.phone_name);
        }
    }
    let is_told = is_reached
        && match ends.post(id, address, REVOKE_SELF, json!({})).await {
            Ok((200..300, _)) => true,
            // Signed out there already: only phones are left to say.
            Ok((401, _)) | Err(Failure::Unknown) => phones.is_empty(),
            why => {
                tracing::warn!(workspace = id, ?why, "a workspace wasn't told Desk left it");
                false
            }
        };
    if let Err(e) = kept.change(|kept| kept.retain(|k| k.workspace != id)) {
        tracing::warn!(error = %e, "the phones of a workspace Desk left are still kept");
    }
    (!is_told).then_some(phones)
}

/// [`left_with`], with what Desk is signed in to.
pub async fn leave(
    paired: &Arc<Paired>,
    paths: &Paths,
    id: &str,
    address: &str,
) -> Option<Vec<String>> {
    left_with(paired, &Kept::at(paths), id, address).await
}

/// The removed phones that a workspace couldn't be told of, each said once.
#[tauri::command]
pub fn phones_untold(app: tauri::State<'_, crate::App>) -> crate::CommandResult<Vec<Untold>> {
    let given_up = Kept::at(&app.paths).given_up();
    let untold = |k: LetIn| Untold {
        label: k.workspace_name,
        url: k.address,
        phones: vec![k.phone_name],
    };
    Ok(given_up
        .map_err(|e| e.to_string())?
        .into_iter()
        .map(untold)
        .collect())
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
        if let Some(phones) = &phones {
            let mut paired = courier.paired.lock().unwrap_or_else(|e| e.into_inner());
            *paired = Some(phones.clone());
        }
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
    let desk = Desk {
        app,
        paired,
        paths: paths.clone(),
    };
    let courier = Arc::new(Courier::new(desk, paths));
    tauri::async_runtime::spawn(run(courier, rx, Timing::default()));
    Stop(tx)
}

struct Desk {
    app: tauri::AppHandle,
    paired: Arc<Paired>,
    paths: Paths,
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

impl Posts for Arc<Paired> {
    async fn post(
        &self,
        id: &str,
        address: &str,
        path: &'static str,
        body: Value,
    ) -> Result<(u16, Value), Failure> {
        post_to(self, id, address, path, &body).await
    }
}

impl Posts for Desk {
    async fn post(
        &self,
        id: &str,
        address: &str,
        path: &'static str,
        body: Value,
    ) -> Result<(u16, Value), Failure> {
        self.paired.post(id, address, path, body).await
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

    async fn known_by(&self, address: &str) -> Option<String> {
        let (paths, address) = (self.paths.clone(), address.to_string());
        let read = move || crate::hubs::lasting_id(&paths, &address);
        tauri::async_runtime::spawn_blocking(read)
            .await
            .map_err(eyre::Report::from)
            .and_then(|id| id)
            .inspect_err(
                |e| tracing::warn!(error = %e, "what a workspace knows Desk by couldn't be read"),
            )
            .ok()
    }

    async fn allow(&self, question: String) -> Result<bool, NotAsked> {
        use tauri::Manager;
        self.app
            .state::<crate::pair_gate::PairGate>()
            .let_phone_in(question)
            .await
    }

    async fn tell(&self, said: String) {
        use tauri::Manager;
        self.app
            .state::<crate::pair_gate::PairGate>()
            .tell(said)
            .await;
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
