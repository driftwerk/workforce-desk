//! This phone connected to the workspaces its person's computer is connected
//! to, with nothing to type.
//!
//! Desk on the computer says which there are. For each that is wanted the
//! phone makes a secret and has Desk ask its person. After their yes, Desk
//! tells each workspace to let in whoever holds the secret, by its hash, and
//! the phone joins there itself: no secret and no token goes through the
//! computer, the relay or the page.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use bytes::Bytes;
use desk_mobile_link::{Answer, Failed, Link, shown_name};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::runtime::Handle;
use tokio::sync::watch;
use tokio::task::JoinSet;
use tokio::time::{Instant, sleep};
use uuid::Uuid;

use crate::computers::Computers;
use crate::hubs::{Guest, Hubs, Secret};
use crate::screen::Screen;

const TARGET: &str = "/api/desk/phone/workspaces";

const fn every(time: Duration) -> Duration {
    if cfg!(test) {
        Duration::from_millis(20)
    } else {
        time
    }
}

const ASKED_AGAIN: Duration = every(Duration::from_secs(1));
/// How long the computer is tried for its list.
const LISTED_WITHIN: Duration = Duration::from_secs(if cfg!(test) { 1 } else { 40 });
/// How long a request is asked after: a little longer than Desk keeps it.
const ANSWERED_WITHIN: Duration = Duration::from_secs(if cfg!(test) { 2 } else { 5 * 60 + 30 });

/// A workspace the computer is connected to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Offer {
    /// What the computer knows it by.
    pub id: String,
    pub name: String,
    pub address: String,
    /// Whether this phone is connected to it already.
    pub connected: bool,
}

/// How being let in to a computer's workspaces goes, as the page is told.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Passage {
    pub computer: Uuid,
    pub way: Way,
    /// How long to wait before asking again, where that is why it ended.
    pub wait_secs: Option<u64>,
    pub workspaces: Vec<Passing>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Way {
    /// The computer is asked which there are.
    Reading,
    /// Its person is asked, there.
    Asking,
    /// They said yes.
    Joining,
    Over,
    Ended {
        why: Stopped,
    },
}

/// Why none of a computer's workspaces was connected.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Stopped {
    /// Desk there, or what it runs, can't do this.
    DeskOld,
    DeskClosed,
    /// The computer doesn't answer.
    Unreachable,
    Declined,
    /// A question is still open there.
    Open,
    /// A question there was cancelled, so it doesn't ask for a while.
    Wait,
    /// This phone asked it too often.
    Often,
    Late,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Passing {
    pub id: String,
    pub name: String,
    pub address: String,
    pub fate: Fate,
}

/// What came of one workspace.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Fate {
    Waiting,
    Connected,
    /// It takes this phone only as before: signed in there.
    SignInThere,
    AdminsOnly,
    Suspended,
    /// Desk on the computer has to sign in there again.
    DeskSignedOut,
    /// The computer has it at another address by now.
    Changed,
    Limited,
    /// The computer has let in as many phones there as it may.
    TooMany,
    /// The computer can't reach it.
    DeskCantReach,
    /// This phone can't.
    Unreachable,
    Late,
    Failed,
}

/// Desk on the person's computer, as it is asked here.
pub(crate) trait Desk: Send + Sync + 'static {
    fn ask(&self, body: Bytes) -> impl Future<Output = Result<Answer, Failed>> + Send;
}

impl Desk for Link {
    async fn ask(&self, body: Bytes) -> Result<Answer, Failed> {
        self.request("POST", TARGET, Some(("application/json", body)))
            .await
    }
}

/// How a request stands with Desk, in Desk's words.
#[derive(Deserialize)]
struct Standing {
    step: u64,
    state: State,
    wait_secs: Option<u64>,
    workspaces: Vec<Of>,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
enum State {
    Asking,
    Allowed,
    Declined,
    Open,
    Wait,
    Often,
    Failed,
    Late,
    #[serde(other)]
    Gone,
}

#[derive(Deserialize)]
struct Of {
    id: String,
    outcome: Outcome,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Outcome {
    Waiting,
    Invited,
    Changed,
    SignedOut,
    AdminsOnly,
    Suspended,
    Limited,
    TooMany,
    Unreachable,
    /// Too old, turned off, or for a reason this app doesn't know.
    #[serde(other)]
    Refused,
}

impl Outcome {
    /// What it comes to, where Desk's part ends it.
    fn fate(self) -> Option<Fate> {
        match self {
            Self::Waiting | Self::Invited => None,
            Self::Changed => Some(Fate::Changed),
            Self::SignedOut => Some(Fate::DeskSignedOut),
            Self::AdminsOnly => Some(Fate::AdminsOnly),
            Self::Suspended => Some(Fate::Suspended),
            Self::Limited => Some(Fate::Limited),
            Self::TooMany => Some(Fate::TooMany),
            Self::Unreachable => Some(Fate::DeskCantReach),
            Self::Refused => Some(Fate::SignInThere),
        }
    }
}

/// One wanted workspace, and what it is joined with.
struct Wanted {
    offer: Offer,
    guest: Guest,
    secret: Arc<Secret>,
}

/// Has the person's computers let this phone in to their workspaces, one
/// computer at a time.
pub struct Through {
    computers: Arc<Computers>,
    hubs: Arc<Hubs>,
    screen: Arc<Screen>,
    runtime: Handle,
    going: Mutex<Going>,
}

#[derive(Default)]
struct Going {
    /// Counts the requests: only the last is shown.
    turn: watch::Sender<u64>,
    shown: watch::Sender<Option<Passage>>,
}

impl Through {
    /// Called on the runtime it is to run on.
    pub fn new(computers: Arc<Computers>, hubs: Arc<Hubs>, screen: Arc<Screen>) -> Arc<Self> {
        Arc::new(Self {
            computers,
            hubs,
            screen,
            runtime: Handle::current(),
            going: Mutex::default(),
        })
    }

    fn going(&self) -> MutexGuard<'_, Going> {
        self.going.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// How it goes, now and each time that changes; none while it isn't.
    pub fn shown(&self) -> watch::Receiver<Option<Passage>> {
        self.going().shown.subscribe()
    }

    /// The workspaces of `computer`, with those this phone has.
    pub async fn offers(&self, computer: Uuid) -> Result<Vec<Offer>, Stopped> {
        let link = self.computers.link_to(computer);
        self.offers_of(&*link.map_err(|_| Stopped::Failed)?).await
    }

    /// Has `computer` let this phone, called `phone`, in to those of its
    /// workspaces with an id in `which`, or to all.
    pub fn connect(self: &Arc<Self>, computer: Uuid, which: Option<Vec<String>>, phone: String) {
        match self.computers.link_to(computer) {
            Ok(link) => self.begin(link, computer, which, phone),
            Err(_) => {
                let turn = self.next(computer);
                let why = Stopped::Failed;
                self.say(turn, |passage| passage.way = Way::Ended { why });
            }
        }
    }

    /// The person has seen how it went, or doesn't wait for it. What was
    /// allowed on the computer goes on; what wasn't yet is taken back there.
    pub fn leave(&self) {
        let going = self.going();
        going.turn.send_modify(|turn| *turn += 1);
        going.shown.send_replace(None);
    }

    fn next(&self, computer: Uuid) -> u64 {
        let going = self.going();
        going.turn.send_modify(|turn| *turn += 1);
        going.shown.send_replace(Some(Passage {
            computer,
            way: Way::Reading,
            wait_secs: None,
            workspaces: Vec::new(),
        }));
        *going.turn.borrow()
    }

    fn begin<D: Desk>(
        self: &Arc<Self>,
        desk: Arc<D>,
        computer: Uuid,
        which: Option<Vec<String>>,
        phone: String,
    ) {
        let turn = self.next(computer);
        let this = Arc::clone(self);
        self.runtime.spawn(async move {
            let _awake = this.screen.awake();
            let way = match this.pass(&*desk, which, &phone, turn).await {
                Ok(()) => Way::Over,
                Err(why) => {
                    tracing::info!(?why, "a computer's workspaces weren't connected");
                    Way::Ended { why }
                }
            };
            this.say(turn, |passage| passage.way = way);
        });
    }

    fn is_on(&self, turn: u64) -> bool {
        *self.going().turn.borrow() == turn
    }

    /// Returns once `turn` isn't what is shown any more.
    async fn left(&self, turn: u64) {
        let mut now = self.going().turn.subscribe();
        // An error only says that nothing is shown at all.
        let _ = now.wait_for(|now| *now != turn).await;
    }

    fn say(&self, turn: u64, change: impl FnOnce(&mut Passage)) {
        let going = self.going();
        if *going.turn.borrow() == turn {
            going.shown.send_modify(|passage| {
                if let Some(passage) = passage {
                    change(passage);
                }
            });
        }
    }

    fn comes_to(&self, turn: u64, id: &str, fate: Fate) {
        self.say(turn, |passage| {
            let mut all = passage.workspaces.iter_mut();
            if let Some(one) = all.find(|one| one.id == id) {
                one.fate = fate;
            }
        });
    }

    async fn offers_of(&self, desk: &impl Desk) -> Result<Vec<Offer>, Stopped> {
        #[derive(Deserialize)]
        struct Listed {
            workspaces: Vec<Theirs>,
        }
        #[derive(Deserialize)]
        struct Theirs {
            id: String,
            name: String,
            address: String,
        }
        self.hubs.open();
        let until = Instant::now() + LISTED_WITHIN;
        let listed: Listed = patiently(desk, &json!({ "do": "list" }), until).await?;
        let offer = |Theirs { id, name, address }| {
            let guest = self.hubs.guest(&address)?;
            Some(Offer {
                id,
                name: shown_name(&name).unwrap_or_else(|_| guest.address()),
                address: guest.address(),
                connected: self.hubs.is_in(&guest),
            })
        };
        Ok(listed.workspaces.into_iter().filter_map(offer).collect())
    }

    /// From the computer's list to the last workspace joined, or why it ended
    /// before the person said yes.
    async fn pass(
        self: &Arc<Self>,
        desk: &impl Desk,
        which: Option<Vec<String>>,
        phone: &str,
        turn: u64,
    ) -> Result<(), Stopped> {
        let offers = self.offers_of(desk).await?.into_iter();
        let is_wanted = |offer: &Offer| {
            let chosen = which.as_ref().is_none_or(|ids| ids.contains(&offer.id));
            chosen && !offer.connected
        };
        let wanted: Vec<Wanted> = offers
            .filter(is_wanted)
            .filter_map(|offer| {
                Some(Wanted {
                    guest: self.hubs.guest(&offer.address)?,
                    offer,
                    secret: Arc::new(Secret::generate()),
                })
            })
            .collect();
        if wanted.is_empty() || !self.is_on(turn) {
            return Ok(());
        }
        self.say(turn, |passage| {
            passage.way = Way::Asking;
            passage.workspaces = wanted
                .iter()
                .map(|w| Passing {
                    id: w.offer.id.clone(),
                    name: w.offer.name.clone(),
                    address: w.offer.address.clone(),
                    fate: Fate::Waiting,
                })
                .collect();
        });
        let mut joins = JoinSet::new();
        let ended = self
            .follow(desk, wanted, phone, turn, &mut joins)
            .await
            .err();
        while joins.join_next().await.is_some() {}
        match ended {
            Some(Lost::Before(why)) => return Err(why),
            // Desk had their yes, and wasn't heard of the rest again.
            Some(Lost::After) => self.say(turn, |passage| {
                let all = passage.workspaces.iter_mut();
                all.filter(|one| one.fate == Fate::Waiting)
                    .for_each(|one| one.fate = Fate::DeskCantReach);
            }),
            None => {}
        }
        Ok(())
    }

    /// Asks Desk, then follows how it stands until Desk has done its part,
    /// joining each workspace as soon as that lets this phone in.
    async fn follow(
        self: &Arc<Self>,
        desk: &impl Desk,
        mut wanted: Vec<Wanted>,
        phone: &str,
        turn: u64,
        joins: &mut JoinSet<()>,
    ) -> Result<(), Lost> {
        let id = Uuid::new_v4();
        let named: Vec<Value> = wanted
            .iter()
            .map(|w| {
                json!({
                    "id": w.offer.id,
                    "address": w.offer.address,
                    "secret_hash": w.secret.hash(),
                })
            })
            .collect();
        let mut ask = json!({ "do": "connect", "id": id, "workspaces": named });
        let until = Instant::now() + ANSWERED_WITHIN;
        let (mut is_allowed, mut is_left) = (false, false);
        loop {
            let said = tokio::select! {
                biased;
                () = self.left(turn), if !is_allowed && !is_left => {
                    is_left = true;
                    ask = json!({ "do": "cancel", "id": id });
                    continue;
                }
                said = patiently(desk, &ask, until) => said,
            };
            let standing: Standing = match said {
                Ok(standing) => standing,
                Err(_) if is_allowed => return Err(Lost::After),
                Err(why) => return Err(Lost::Before(why)),
            };
            match standing.state {
                State::Asking if is_left => return Ok(()),
                State::Asking => {}
                State::Allowed => {
                    if !is_allowed {
                        self.say(turn, |passage| passage.way = Way::Joining);
                    }
                    is_allowed = true;
                }
                _ if is_allowed => return Err(Lost::After),
                State::Declined => return Err(Lost::Before(Stopped::Declined)),
                State::Open => return Err(Lost::Before(Stopped::Open)),
                State::Wait | State::Often => {
                    self.say(turn, |passage| passage.wait_secs = standing.wait_secs);
                    return Err(Lost::Before(match standing.state {
                        State::Often => Stopped::Often,
                        _ => Stopped::Wait,
                    }));
                }
                State::Failed => return Err(Lost::Before(Stopped::Failed)),
                State::Late | State::Gone => return Err(Lost::Before(Stopped::Late)),
            }
            for Of { id, outcome } in &standing.workspaces {
                let Some(at) = wanted.iter().position(|w| w.offer.id == *id) else {
                    continue;
                };
                if let Some(fate) = outcome.fate() {
                    wanted.swap_remove(at);
                    self.comes_to(turn, id, fate);
                } else if *outcome == Outcome::Invited {
                    let Wanted {
                        guest,
                        secret,
                        offer,
                    } = wanted.swap_remove(at);
                    let (this, phone) = (Arc::clone(self), phone.to_owned());
                    joins.spawn(async move {
                        let fate = this.hubs.join(&guest, &secret, &phone).await;
                        this.comes_to(turn, &offer.id, fate);
                    });
                }
            }
            if is_allowed && wanted.is_empty() {
                return Ok(());
            }
            ask = json!({ "do": "standing", "id": id, "seen": standing.step });
        }
    }
}

/// Why Desk wasn't followed to the end: before the person's yes, or after.
enum Lost {
    Before(Stopped),
    After,
}

/// Asks Desk, again where the answer didn't come, until `until`. Asking for
/// the same again changes nothing there.
async fn patiently<T: for<'de> Deserialize<'de>>(
    desk: &impl Desk,
    ask: &Value,
    until: Instant,
) -> Result<T, Stopped> {
    let body = Bytes::from(ask.to_string());
    loop {
        match desk.ask(body.clone()).await {
            Ok(answer) if answer.status == 200 => {
                return serde_json::from_slice(&answer.body).map_err(|_| Stopped::Failed);
            }
            Ok(answer) if matches!(answer.status, 403..=405 | 409) => {
                let said: Value = serde_json::from_slice(&answer.body).unwrap_or_default();
                return Err(match (answer.status, said["error"].as_str()) {
                    (404 | 405, _) | (403, Some("phone_not_allowed")) => Stopped::DeskOld,
                    (409, Some("desk_old")) => Stopped::DeskOld,
                    (409, _) => Stopped::DeskClosed,
                    _ => Stopped::Failed,
                });
            }
            Ok(answer) if !matches!(answer.status, 429 | 500..) => return Err(Stopped::Failed),
            Err(Failed::Refused | Failed::Unsendable) => return Err(Stopped::Failed),
            _ if Instant::now() + ASKED_AGAIN >= until => return Err(Stopped::Unreachable),
            _ => sleep(ASKED_AGAIN).await,
        }
    }
}

#[cfg(test)]
mod tests;
