pub(crate) mod door;
mod joining;
mod record;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::{Duration, SystemTime};

use desk_net::Unanswered;
use desk_net::pairing::{self, Device, PairedAs, Standing};
use serde::{Deserialize, Serialize};
use tokio::runtime::Handle;
use tokio::sync::watch;
use tokio::time::{sleep, timeout};
use url::Url;
use uuid::Uuid;

pub(crate) use door::Door;
use door::{ANSWER_WITHIN, Look, Reach, Renewal, Revoked, Token};
pub use joining::{End, Joining, Step};
use joining::{Given, address, given};
use record::{Access, Record, shown_address, voices_at};
pub use record::{Hub, HubState};

use crate::records::Records;
use crate::saved::{DataKey, Name, Saved};
use crate::vault::{Unreadable, Vault};

/// The kind of device a hub knows an iPhone as.
const DEVICE_KIND: &str = "ios_device";
/// What is kept beside the hubs of those that couldn't be told.
const UNTOLD: &str = "untold";

const fn every(time: Duration) -> Duration {
    if cfg!(test) {
        Duration::from_millis(20)
    } else {
        time
    }
}

const ASKED_EVERY: Duration = every(Duration::from_secs(2));
/// How long a hub that is asked too often is let be.
const LET_BE: Duration = every(Duration::from_secs(15));
/// How often it is tried to keep what a hub gives only once.
const KEPT_AGAIN: Duration = every(Duration::from_secs(1));
/// iOS cuts connections while the app is away, and the network may take a
/// moment to be back when it returns.
const LOOKED_AGAIN: Duration = every(Duration::from_secs(1));

/// The hubs this phone is connected to, each with what is saved of it, and
/// the one being connected. A token never leaves here but for its own hub.
pub struct Hubs {
    records: Records,
    saved: Saved,
    /// Where [`Kept::given_up`] outlives the app: what the vault refuses can't
    /// be noted there.
    given_up: PathBuf,
    reach: Reach,
    clock: fn() -> SystemTime,
    runtime: Handle,
    in_front: watch::Sender<bool>,
    kept: Mutex<Kept>,
}

#[derive(Default)]
struct Kept {
    /// None until the vault could be read.
    entries: Option<Vec<Entry>>,
    joining: Option<Joining>,
    /// Counts the attempts to connect a hub: only the last has a say.
    turn: u64,
    untold: Vec<Left>,
    /// What was given up, though the vault still has it.
    given_up: Vec<GivenUp>,
    is_offline: bool,
    shown: watch::Sender<Option<Shown>>,
}

struct Entry {
    record: Record,
    state: HubState,
    check: Check,
    /// Whether it said who its token lets in. Until it has, that may be
    /// someone else than whom what is kept is of.
    is_vetted: bool,
}

/// Whether a hub is being asked who this phone is there, and is to be again.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Check {
    Idle,
    Running,
    Again,
}

/// What the page is told of the hubs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Shown {
    pub hubs: Vec<Hub>,
    pub joining: Option<Joining>,
    pub untold: Vec<Untold>,
}

/// A hub let go here that couldn't be told, and may still list this phone.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Untold {
    pub name: Option<String>,
    pub address: String,
}

/// How a code stands with its hub.
enum Stands {
    /// Not yet approved: how long to let the hub be.
    Waits(Duration),
    Ended(End),
    Approved(Access, Option<PairedAs>),
}

/// An [`Untold`] hub, as the vault keeps it.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Left {
    #[serde(flatten)]
    untold: Untold,
    /// What the hub lists this phone by. Connected again by the same, the
    /// phone takes its old place there instead of a second one.
    client_id: Uuid,
}

/// A hub whose code was given up, and which of its codes.
#[derive(Clone, Copy, Serialize, Deserialize)]
struct GivenUp {
    hub: Uuid,
    code: Option<Uuid>,
}

/// One go at connecting the hub at `hub`, kept as `id`.
#[derive(Clone)]
struct Attempt {
    id: Uuid,
    hub: Url,
    turn: u64,
}

impl Entry {
    fn new(record: Record) -> Self {
        Self {
            record,
            state: HubState::Checking,
            check: Check::Idle,
            is_vetted: false,
        }
    }

    fn access(&self) -> Option<&Access> {
        self.record.access.as_ref()
    }

    fn opens_with(&self, token: &Token) -> bool {
        self.access().is_some_and(|access| access.token == *token)
    }
}

impl Kept {
    fn entry(&mut self, id: Uuid) -> Option<&mut Entry> {
        self.entries
            .iter_mut()
            .flatten()
            .find(|entry| entry.record.id == id)
    }

    fn ids(&self) -> Vec<Uuid> {
        let entries = self.entries.iter().flatten();
        entries.map(|entry| entry.record.id).collect()
    }

    /// What is said of all hubs but the one at `address`.
    fn untold_but(&self, address: &str) -> Vec<Left> {
        let all = self.untold.iter();
        all.filter(|left| left.untold.address != address)
            .cloned()
            .collect()
    }

    fn is_connected(&self, address: &str) -> bool {
        self.entries.iter().flatten().any(|entry| {
            entry.access().is_some() && shown_address(&entry.record.address) == address
        })
    }

    fn step(&mut self, step: Step) {
        if let Some(joining) = &mut self.joining {
            joining.step = step;
        }
    }

    fn joins(&mut self, record: &Record, step: Step) {
        self.joining = Some(Joining {
            hub: Some(record.id),
            address: shown_address(&record.address),
            name: record.names.shown().cloned(),
            step,
        });
    }

    fn tell(&self) {
        let state = |entry: &Entry| match entry.state {
            HubState::Unreachable if self.is_offline => HubState::Offline,
            state => state,
        };
        let now = self.entries.as_ref().map(|entries| Shown {
            hubs: entries
                .iter()
                .filter(|entry| entry.access().is_some())
                .map(|entry| entry.record.shown(state(entry)))
                .collect(),
            joining: self.joining.clone(),
            untold: self
                .untold
                .iter()
                .filter(|left| !self.is_connected(&left.untold.address))
                .map(|left| left.untold.clone())
                .collect(),
        });
        self.shown.send_if_modified(|shown| {
            let is_news = *shown != now;
            *shown = now;
            is_news
        });
    }
}

impl Hubs {
    /// Those in `vault`; `folder` is theirs alone. Called on the runtime they
    /// are to be asked on.
    pub fn new(vault: Box<dyn Vault>, folder: &Path) -> Arc<Self> {
        Self::reached(vault, folder, Reach::over_https(), SystemTime::now)
    }

    fn reached(
        vault: Box<dyn Vault>,
        folder: &Path,
        reach: Reach,
        clock: fn() -> SystemTime,
    ) -> Arc<Self> {
        let hubs = Arc::new(Self {
            records: Records::new(vault, "hub", folder.join("ran-here")),
            saved: Saved::at(folder.join("saved")),
            given_up: folder.join("given-up"),
            reach,
            clock,
            runtime: Handle::current(),
            in_front: watch::Sender::new(true),
            kept: Mutex::default(),
        });
        hubs.open();
        hubs
    }

    fn kept(&self) -> MutexGuard<'_, Kept> {
        self.kept.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Every hub, and the one being connected, now and each time one
    /// changes; none until the vault could be read.
    pub fn shown(&self) -> watch::Receiver<Option<Shown>> {
        self.kept().shown.subscribe()
    }

    /// Reads the vault, once it can be, and carries on with a code that was
    /// being approved.
    pub fn open(self: &Arc<Self>) {
        let mut kept = self.kept();
        if kept.entries.is_some() {
            return;
        }
        let read = self
            .records
            .read_all(|| {
                self.saved.forget_all().map_err(unkept)?;
                self.records.delete_beside(UNTOLD)
            })
            .and_then(|records| Ok((records, self.records.read_beside(UNTOLD)?)));
        let (mut records, untold): (Vec<Record>, _) = match read {
            Ok(read) => read,
            Err(why) => {
                tracing::warn!(error = %why, "the hubs can't be read yet");
                return;
            }
        };
        let replaced: Vec<Uuid> = records.iter().filter_map(|r| r.replaces).collect();
        records.retain(|record| !replaced.contains(&record.id));
        for record in &mut records {
            if record.replaces.is_some_and(|id| self.erase(id)) {
                record.replaces = None;
                self.records.write_soon(record.id, record);
            }
        }
        let ids: Vec<Uuid> = records.iter().map(|record| record.id).collect();
        if let Err(why) = self.saved.set_aside_others(&ids) {
            tracing::error!(error = %why, "what is saved of no hub couldn't be put aside");
        }
        kept.untold = untold;
        kept.given_up = std::fs::read(&self.given_up)
            .ok()
            .and_then(|given_up| serde_json::from_slice(&given_up).ok())
            .unwrap_or_default();
        records
            .iter_mut()
            .filter(|record| {
                let is_it = |up: &GivenUp| up.hub == record.id && up.code == record.code_id();
                kept.given_up.iter().any(is_it)
            })
            .for_each(|record| record.pending = None);
        let pending = records
            .iter()
            .find_map(|record| Some((record.clone(), record.pending.clone()?)));
        kept.entries = Some(records.into_iter().map(Entry::new).collect());
        self.give_up_all_but(&mut kept, pending.as_ref().map(|(record, _)| record.id));
        self.clear_untold(&mut kept);
        if let Some((record, pending)) = pending {
            let step = Step::Waiting {
                code: pending.code.clone(),
                reached: true,
            };
            kept.joins(&record, step);
            let attempt = Attempt {
                id: record.id,
                hub: record.address,
                turn: kept.turn,
            };
            let hubs = Arc::downgrade(self);
            self.runtime.spawn(collect(hubs, attempt, pending.code));
        }
        kept.tell();
        drop(kept);
        self.check_all(|_| true);
    }

    /// The app leaves the front, and iOS may stop it any moment.
    pub fn put_away(&self) {
        self.in_front.send_replace(false);
    }

    /// The app is what the person uses again, if only after being covered.
    /// Never waits, so that it is told in turn with [`Self::put_away`].
    pub fn returns(&self) {
        self.in_front.send_replace(true);
    }

    /// The app came to the front.
    pub fn came_forward(self: &Arc<Self>) {
        self.open();
        let mut kept = self.kept();
        self.settle(&mut kept);
        self.clear_untold(&mut kept);
        drop(kept);
        self.check_all(|_| true);
    }

    /// The phone is online another way than before, or not at all.
    pub fn network(self: &Arc<Self>, is_online: bool) {
        let mut kept = self.kept();
        kept.is_offline = !is_online;
        kept.tell();
        drop(kept);
        if is_online {
            self.check_all(|state| !matches!(state, HubState::Connected | HubState::Checking));
        }
    }

    /// Connects the hub at `address`, which knows this phone as `phone`. One
    /// connected before keeps its place, and its access until it gives a new
    /// one.
    pub fn connect(self: &Arc<Self>, address: &str, phone: &str) {
        self.open();
        let mut kept = self.kept();
        kept.turn += 1;
        match self.begins(&mut kept, address) {
            Ok(record) => {
                kept.joins(&record, Step::Asking);
                let attempt = Attempt {
                    id: record.id,
                    hub: record.address,
                    turn: kept.turn,
                };
                self.runtime.spawn(ask(
                    Arc::downgrade(self),
                    self.reach.clone(),
                    attempt,
                    record.client_id,
                    phone.to_owned(),
                ));
            }
            Err(why) => {
                kept.joining = Some(Joining {
                    hub: None,
                    address: address.to_owned(),
                    name: None,
                    step: Step::Ended { why },
                });
            }
        }
        kept.tell();
    }

    fn begins(&self, kept: &mut Kept, typed: &str) -> Result<Record, End> {
        let hub = address(typed, self.reach.allows)?;
        let entries = kept.entries.as_mut().ok_or(End::Failed)?;
        let known = entries.iter().find(|entry| entry.record.address == hub);
        let record = match known {
            Some(entry) => entry.record.clone(),
            None => {
                let listed = shown_address(&hub);
                let left = kept
                    .untold
                    .iter()
                    .find(|left| left.untold.address == listed);
                let record = Record::new(hub, left.map(|left| left.client_id));
                entries.push(Entry::new(record.clone()));
                record
            }
        };
        self.give_up_all_but(kept, Some(record.id));
        Ok(record)
    }

    /// Stops connecting a hub, or has seen what came of it.
    pub fn stop_connecting(&self) {
        let mut kept = self.kept();
        kept.turn += 1;
        kept.joining = None;
        self.give_up_all_but(&mut kept, None);
        kept.tell();
    }

    /// Forgets the codes of all hubs but `but`, and those of them that never
    /// were connected.
    fn give_up_all_but(&self, kept: &mut Kept, but: Option<Uuid>) {
        let Some(entries) = &mut kept.entries else {
            return;
        };
        let (stay, go): (Vec<_>, Vec<_>) = std::mem::take(entries)
            .into_iter()
            .partition(|entry| entry.access().is_some() || Some(entry.record.id) == but);
        *entries = stay;
        for entry in entries.iter_mut() {
            if Some(entry.record.id) != but && entry.record.pending.is_some() {
                kept.given_up.push(entry.record.gives_up());
            }
        }
        let gone = go.into_iter().map(|mut entry| entry.record.gives_up());
        kept.given_up.extend(gone);
        self.settle(kept);
    }

    /// Has the vault forget the codes given up. What it refuses now is noted
    /// beside it, and tried again as the app is opened or comes back.
    fn settle(&self, kept: &mut Kept) {
        if kept.given_up.is_empty() {
            return;
        }
        let mut left = std::mem::take(&mut kept.given_up);
        left.retain(|GivenUp { hub, .. }| {
            let forgotten = match kept.entry(*hub) {
                Some(entry) => self.records.write(*hub, &entry.record),
                None => self.records.delete(*hub),
            };
            forgotten
                .inspect_err(|why| tracing::warn!(error = %why, "a hub given up is still kept"))
                .is_err()
        });
        kept.given_up = left;
        self.list(kept);
        self.note_given_up(kept);
    }

    fn note_given_up(&self, kept: &Kept) {
        let noted = match kept.given_up.is_empty() {
            true => match std::fs::remove_file(&self.given_up) {
                Err(why) if why.kind() != std::io::ErrorKind::NotFound => Err(why),
                _ => Ok(()),
            },
            false => serde_json::to_vec(&kept.given_up)
                .map_err(Into::into)
                .and_then(|given_up| {
                    let whole = self.given_up.with_extension("new");
                    std::fs::write(&whole, given_up)?;
                    std::fs::rename(whole, &self.given_up)
                }),
        };
        if let Err(why) = noted {
            tracing::warn!(error = %why, "the hubs given up couldn't be noted");
        }
    }

    fn list(&self, kept: &Kept) {
        if let Err(why) = self.records.write_list(&kept.ids()) {
            tracing::warn!(error = %why, "the list of hubs wasn't updated");
        }
    }

    /// Keeps the code a hub gave, before it is shown: the code.
    fn awaits(&self, attempt: &Attempt, given: Given) -> Result<String, End> {
        let mut kept = self.kept();
        if kept.turn != attempt.turn {
            return Err(End::Failed);
        }
        let ids = kept.ids();
        let entry = kept.entry(attempt.id).ok_or(End::Failed)?;
        let mut record = entry.record.clone();
        let code = given.pending.code.clone();
        record.pending = Some(given.pending);
        record.names.hear(given.name.as_deref());
        self.records
            .write_list(&ids)
            .and_then(|()| self.records.write(record.id, &record))
            .map_err(|why| {
                tracing::error!(error = %why, "a hub's code couldn't be kept");
                End::Failed
            })?;
        entry.record = record.clone();
        let step = Step::Waiting {
            code: code.clone(),
            reached: true,
        };
        kept.joins(&record, step);
        kept.tell();
        Ok(code)
    }

    /// Where the code is approved.
    pub fn approval_page(&self) -> Option<Url> {
        let mut kept = self.kept();
        let id = kept.joining.as_ref()?.hub?;
        let pending = kept.entry(id)?.record.pending.as_ref()?;
        Some(pending.page.clone())
    }

    /// Whether the hub's token could be kept, if it gave it now.
    fn could_keep(&self) -> bool {
        self.records.listed().is_ok()
    }

    fn is_on(&self, attempt: &Attempt) -> bool {
        self.kept().turn == attempt.turn
    }

    async fn stands(&self, attempt: &Attempt, code: &str) -> Stands {
        let asked = pairing::standing(&self.reach.client, &attempt.hub, code);
        let standing = timeout(ANSWER_WITHIN, asked).await;
        self.reached_now(attempt, matches!(standing, Ok(Ok(_))));
        match standing {
            Ok(Ok(Standing::Pending)) => Stands::Waits(ASKED_EVERY),
            Ok(Ok(Standing::Rejected)) => Stands::Ended(End::Refused),
            Ok(Ok(Standing::Expired)) => Stands::Ended(End::Expired),
            Ok(Ok(Standing::Used)) => Stands::Ended(End::Used),
            Ok(Ok(Standing::Approved { token, identity })) => {
                Token::new(token).map_or(Stands::Ended(End::NotAWorkspace), |token| {
                    let renewed_at = (self.clock)();
                    Stands::Approved(Access { token, renewed_at }, identity)
                })
            }
            Ok(Err(Unanswered::Status(429))) => Stands::Waits(LET_BE),
            Ok(Err(_)) | Err(_) => Stands::Waits(ASKED_EVERY),
        }
    }

    fn reached_now(&self, attempt: &Attempt, now: bool) {
        let mut kept = self.kept();
        if kept.turn != attempt.turn {
            return;
        }
        if let Some(Joining {
            step: Step::Waiting { reached, .. },
            ..
        }) = &mut kept.joining
        {
            *reached = now;
        }
        kept.tell();
    }

    fn ended(self: &Arc<Self>, attempt: &Attempt, why: End) {
        let mut kept = self.kept();
        if kept.turn != attempt.turn {
            return;
        }
        let why = match why {
            End::Unreachable if kept.is_offline => End::Offline,
            why => why,
        };
        tracing::info!(?why, "a hub wasn't connected");
        let given_up = kept
            .entry(attempt.id)
            .filter(|entry| entry.record.pending.is_some())
            .map(|entry| entry.record.gives_up());
        if let Some(given_up) = given_up {
            kept.given_up.push(given_up);
            self.settle(&mut kept);
        }
        kept.step(Step::Ended { why });
        kept.tell();
        drop(kept);
        self.check(attempt.id);
    }

    /// Keeps the token of a hub that was approved, and only then says so:
    /// whether there still is such a hub.
    fn admits(
        self: &Arc<Self>,
        id: Uuid,
        access: &Access,
        person: Option<&PairedAs>,
    ) -> Result<bool, Unreadable> {
        let mut kept = self.kept();
        let Some(entry) = kept.entry(id) else {
            return Ok(false);
        };
        let mut record = entry.record.clone();
        record.access = Some(access.clone());
        record.pending = None;
        record.is_of(person.cloned());
        self.records.write(id, &record)?;
        entry.record = record;
        entry.state = HubState::Checking;
        entry.is_vetted = false;
        self.clear_untold(&mut kept);
        if kept.joining.as_ref().is_some_and(|j| j.hub == Some(id)) {
            kept.turn += 1;
            kept.step(Step::Connected);
        }
        kept.tell();
        drop(kept);
        self.check(id);
        Ok(true)
    }

    fn check_all(self: &Arc<Self>, which: impl Fn(HubState) -> bool) {
        let ids: Vec<Uuid> = {
            let kept = self.kept();
            let entries = kept.entries.iter().flatten();
            entries
                .filter(|entry| which(entry.state))
                .map(|entry| entry.record.id)
                .collect()
        };
        ids.into_iter().for_each(|id| self.check(id));
    }

    /// Asks a hub who this phone is there, then renews a token that is
    /// old. One already asking does it again after, and never beside.
    pub fn check(self: &Arc<Self>, id: Uuid) {
        if let Some(entry) = self.kept().entry(id)
            && entry.state != HubState::Connected
        {
            entry.state = HubState::Checking;
        }
        self.check_quietly(id);
    }

    /// As [`Self::check`], but says nothing of asking: where the hub stands
    /// changes only by what it answers.
    pub fn check_quietly(self: &Arc<Self>, id: Uuid) {
        let mut kept = self.kept();
        let Some(entry) = kept.entry(id).filter(|entry| entry.access().is_some()) else {
            return;
        };
        let is_idle = entry.check == Check::Idle;
        entry.check = match is_idle {
            true => Check::Running,
            false => Check::Again,
        };
        kept.tell();
        if is_idle {
            self.runtime.spawn(Arc::clone(self).checks(id));
        }
    }

    async fn checks(self: Arc<Self>, id: Uuid) {
        while let Some(door) = self.door(id) {
            let look = match door.look().await {
                Look::Unreachable => {
                    sleep(LOOKED_AGAIN).await;
                    door.look().await
                }
                look => look,
            };
            let is_known = matches!(look, Look::Known { .. });
            self.looked(id, &door.token, look);
            if is_known {
                self.renew(id, &door).await;
            }
            if !self.is_asked_again(id) {
                return;
            }
        }
    }

    /// Renews the token of `door` if that is due. Only for a hub that has just
    /// answered: the answer to this can't be had twice.
    async fn renew(&self, id: Uuid, door: &Door) {
        if !self.is_due(id) || !self.could_keep() {
            return;
        }
        match door.renew().await {
            Renewal::New(token) => {
                while let Err(why) = self.replaces(id, &door.token, &token) {
                    tracing::warn!(error = %why, "a hub's new token couldn't be kept yet");
                    sleep(KEPT_AGAIN).await;
                }
            }
            Renewal::Superseded => {
                if let Err(why) = self.replaces(id, &door.token, &door.token) {
                    tracing::warn!(error = %why, "a hub's record wasn't updated");
                }
            }
            Renewal::Later => {}
        }
    }

    /// Whether a check was asked for as one ran, which is to run now.
    fn is_asked_again(&self, id: Uuid) -> bool {
        let mut kept = self.kept();
        let Some(entry) = kept.entry(id) else {
            return false;
        };
        let again = entry.check == Check::Again;
        entry.check = match again {
            true => Check::Running,
            false => Check::Idle,
        };
        again
    }

    fn is_due(&self, id: Uuid) -> bool {
        let now = (self.clock)();
        self.kept()
            .entry(id)
            .and_then(|entry| entry.access())
            .is_some_and(|access| access.is_due(now))
    }

    /// Keeps `new` in place of `old`, and only then goes by it. A hub that
    /// goes by another by now, or is let go, is left as it is.
    fn replaces(&self, id: Uuid, old: &Token, new: &Token) -> Result<(), Unreadable> {
        let mut kept = self.kept();
        let Some(entry) = kept.entry(id).filter(|entry| entry.opens_with(old)) else {
            return Ok(());
        };
        let mut record = entry.record.clone();
        record.access = Some(Access {
            token: new.clone(),
            renewed_at: (self.clock)(),
        });
        self.records.write(id, &record)?;
        entry.record = record;
        Ok(())
    }

    /// Takes in what a hub made of `token`, unless it goes by another by now.
    fn looked(&self, id: Uuid, token: &Token, look: Look) {
        let mut kept = self.kept();
        let Some(entry) = kept.entry(id).filter(|entry| entry.opens_with(token)) else {
            return;
        };
        entry.state = match look {
            Look::Known {
                person,
                id: person_id,
                workspace,
            } => {
                if person_id.is_some()
                    && entry.record.person_id.is_some()
                    && person_id != entry.record.person_id
                {
                    return self.passes_on(&mut kept, id, person_id, person);
                }
                let mut record = entry.record.clone();
                record.person_id = person_id.or(record.person_id);
                record.is_of(person);
                record.names.hear(workspace.as_deref());
                if record != entry.record {
                    self.records.write_soon(id, &record);
                    entry.record = record;
                }
                entry.is_vetted = true;
                HubState::Connected
            }
            Look::Nobody => HubState::SignedOut,
            Look::Unreachable => HubState::Unreachable,
            Look::Unwell => HubState::Unwell,
        };
        kept.tell();
    }

    /// The hub `id` is someone else's now: it goes by a new id, and all that
    /// was kept of it is deleted.
    fn passes_on(
        &self,
        kept: &mut Kept,
        id: Uuid,
        person_id: Option<String>,
        person: Option<PairedAs>,
    ) {
        let mut ids = kept.ids();
        let Some(entry) = kept.entry(id) else { return };
        let mut record = entry.record.of_another();
        record.person_id = person_id;
        record.is_of(person);
        ids.push(record.id);
        let written = self.records.write_list(&ids);
        if let Err(why) = written.and_then(|()| self.records.write(record.id, &record)) {
            tracing::warn!(error = %why, "that a hub is someone else's couldn't be kept yet");
            entry.state = HubState::Unwell;
            entry.is_vetted = false;
            return kept.tell();
        }
        if let Some(joining) = kept.joining.as_mut().filter(|j| j.hub == Some(id)) {
            joining.hub = Some(record.id);
        }
        if let Some(entry) = kept.entry(id) {
            *entry = Entry {
                state: HubState::Connected,
                is_vetted: true,
                ..Entry::new(record)
            };
        }
        self.list(kept);
        self.erase(id);
        kept.tell();
    }

    /// Deletes all that was kept of a hub's last person. What can't be is
    /// tried again as the app is next opened: whether all was.
    fn erase(&self, id: Uuid) -> bool {
        let forgotten = self.saved.forget(id).map_err(unkept);
        forgotten
            .and_then(|()| self.records.delete(id))
            .inspect_err(|why| {
                tracing::error!(error = %why, "what was kept of a hub's last person couldn't be deleted");
            })
            .is_ok()
    }

    /// What the voices of the agents at the hub `id` are kept under.
    pub fn voices_at(&self, id: Uuid) -> Option<String> {
        let mut kept = self.kept();
        kept.entry(id)
            .and_then(|entry| voices_at(&entry.record.address))
    }

    pub fn read(&self, id: Uuid, name: Name) -> Result<Option<String>, String> {
        let mut kept = self.kept();
        let key = kept.entry(id).and_then(|entry| entry.record.data.clone());
        key.map_or(Ok(None), |key| {
            self.saved
                .read(id, name, &key)
                .map_err(|why| why.to_string())
        })
    }

    /// Saves something of a hub that is connected.
    pub fn save(&self, id: Uuid, name: Name, value: &str) -> Result<(), String> {
        let mut kept = self.kept();
        let key = self.key(&mut kept, id)?;
        self.saved
            .write(id, name, &key, value)
            .map_err(|why| why.to_string())
    }

    /// Where what is saved of a hub is, and the key it is under.
    pub(crate) fn keeps(&self, id: Uuid) -> Result<(&Saved, DataKey), String> {
        let key = self.key(&mut self.kept(), id)?;
        Ok((&self.saved, key))
    }

    /// The key that something of a hub that is connected is saved under, which
    /// is kept before anything is. None before the hub said whose it is: only
    /// by that is it told from the next person's.
    fn key(&self, kept: &mut Kept, id: Uuid) -> Result<DataKey, String> {
        let entry = kept
            .entry(id)
            .filter(|entry| entry.access().is_some())
            .ok_or("That workspace isn't connected to this phone any more.")?;
        if entry.record.person_id.is_none() {
            return Err("That workspace hasn't said whose it is.".into());
        }
        if let Some(key) = entry.record.data.clone() {
            return Ok(key);
        }
        let key = DataKey::generate();
        let mut record = entry.record.clone();
        record.data = Some(key.clone());
        self.records
            .write(id, &record)
            .map_err(|why| why.to_string())?;
        entry.record = record;
        Ok(key)
    }

    /// What the person attached at a hub as `file`.
    pub(crate) fn read_file(&self, id: Uuid, file: Uuid) -> Result<Option<Vec<u8>>, String> {
        let mut kept = self.kept();
        let key = kept.entry(id).and_then(|entry| entry.record.data.clone());
        drop(kept);
        key.map_or(Ok(None), |key| {
            self.saved
                .read_file(id, file, &key)
                .map_err(|why| why.to_string())
        })
    }

    pub(crate) fn has(&self, id: Uuid) -> bool {
        self.kept().entry(id).is_some()
    }

    /// The way into a hub for the page: none until it has said whose it is.
    pub(crate) fn page_door(&self, id: Uuid) -> Option<Door> {
        self.kept().entry(id).filter(|entry| entry.is_vetted)?;
        self.door(id)
    }

    /// The way into a hub that is connected.
    pub(crate) fn door(&self, id: Uuid) -> Option<Door> {
        let mut kept = self.kept();
        let entry = kept.entry(id)?;
        let access = entry.access()?;
        Some(self.reach.door(&entry.record.address, &access.token))
    }

    /// Whether `name` can be shown, and is what the hub is called now.
    pub fn rename(&self, id: Uuid, name: &str) -> Result<bool, Unreadable> {
        let mut kept = self.kept();
        let Some(entry) = kept.entry(id) else {
            return Ok(false);
        };
        let mut record = entry.record.clone();
        let fits = record.names.rename(name);
        if fits {
            self.records.write(id, &record)?;
            entry.record = record;
            kept.tell();
        }
        Ok(fits)
    }

    /// Has a hub forget this phone, then lets it go here, whether it could be
    /// told or not.
    pub async fn disconnect(&self, id: Uuid) -> Result<(), Unreadable> {
        let Some(door) = self.door(id) else {
            return Ok(());
        };
        let revoked = door.revoke().await;
        let mut kept = self.kept();
        let Some(entry) = kept.entry(id) else {
            return Ok(());
        };
        let record = entry.record.clone();
        let is_told = match revoked {
            Revoked::Yes => true,
            // A code approved since took this token's place.
            Revoked::Nobody => record.pending.is_none(),
            Revoked::Unheard => false,
        };
        let address = shown_address(&record.address);
        let mut untold = kept.untold_but(&address);
        if !is_told {
            untold.push(Left {
                untold: Untold {
                    name: record.names.shown().cloned(),
                    address,
                },
                client_id: record.client_id,
            });
        }
        self.write_untold(&mut kept, untold)?;
        self.saved.forget(id).map_err(unkept)?;
        self.records.delete(id)?;
        if let Some(entries) = &mut kept.entries {
            entries.retain(|entry| entry.record.id != id);
        }
        self.list(&kept);
        if kept.joining.as_ref().is_some_and(|j| j.hub == Some(id)) {
            kept.turn += 1;
            kept.joining = None;
        }
        kept.tell();
        Ok(())
    }

    /// The person has read of the hub at `address`, which couldn't be told.
    pub fn untold_seen(&self, address: &str) -> Result<(), Unreadable> {
        let mut kept = self.kept();
        let untold = kept.untold_but(address);
        self.write_untold(&mut kept, untold)?;
        kept.tell();
        Ok(())
    }

    fn write_untold(&self, kept: &mut Kept, untold: Vec<Left>) -> Result<(), Unreadable> {
        if untold != kept.untold {
            self.records.write_beside(UNTOLD, &untold)?;
            kept.untold = untold;
        }
        Ok(())
    }

    /// Forgets what was said of hubs that are connected again.
    fn clear_untold(&self, kept: &mut Kept) {
        let untold = kept
            .untold
            .iter()
            .filter(|left| !kept.is_connected(&left.untold.address))
            .cloned()
            .collect();
        if let Err(why) = self.write_untold(kept, untold) {
            tracing::warn!(error = %why, "what was said of a hub is still kept");
        }
    }

    /// Waits until the hub `id` is let go here.
    pub(crate) fn gone(&self, id: Uuid) -> impl Future<Output = ()> + Send + 'static {
        let mut shown = self.shown();
        async move {
            let is_gone = |now: &Option<Shown>| {
                now.as_ref()
                    .is_some_and(|now| now.hubs.iter().all(|hub| hub.id != id))
            };
            let _ = shown.wait_for(is_gone).await;
        }
    }
}

fn unkept(why: std::io::Error) -> Unreadable {
    Unreadable(why.to_string())
}

/// Asks a hub for a code, then waits for it to be approved.
async fn ask(hubs: Weak<Hubs>, reach: Reach, attempt: Attempt, client_id: Uuid, phone: String) {
    let client_id = client_id.to_string();
    let device = Device {
        device_name: &phone,
        device_kind: DEVICE_KIND,
        client_id: Some(&client_id),
        identity_hint: None,
    };
    let asked = pairing::request(&reach.client, &attempt.hub, &device);
    let given = match timeout(ANSWER_WITHIN, asked).await {
        Ok(answer) => given(&attempt.hub, answer),
        Err(_) => Err(End::Unreachable),
    };
    let Some(now) = hubs.upgrade() else { return };
    let code = given.and_then(|given| now.awaits(&attempt, given));
    match code {
        Ok(code) => {
            drop(now);
            collect(hubs, attempt, code).await;
        }
        Err(why) => now.ended(&attempt, why),
    }
}

/// Asks a hub how `code` stands, while the app is in front, until it has
/// ended: a token is given only once, and iOS could stop the app as it comes.
async fn collect(hubs: Weak<Hubs>, attempt: Attempt, code: String) {
    let Some(mut in_front) = hubs.upgrade().map(|hubs| hubs.in_front.subscribe()) else {
        return;
    };
    loop {
        if in_front.wait_for(|in_front| *in_front).await.is_err() {
            return;
        }
        let Some(now) = hubs.upgrade().filter(|hubs| hubs.is_on(&attempt)) else {
            return;
        };
        let stands = match now.could_keep() {
            true => now.stands(&attempt, &code).await,
            false => Stands::Waits(ASKED_EVERY),
        };
        let wait = match stands {
            Stands::Waits(wait) => wait,
            Stands::Ended(why) => return now.ended(&attempt, why),
            Stands::Approved(access, person) => {
                drop(now);
                return admit(hubs, attempt, access, person).await;
            }
        };
        drop(now);
        tokio::select! {
            () = sleep(wait) => {}
            () = comes_back(&mut in_front) => {}
        }
    }
}

/// Keeps what an approved hub gave, however long that takes: it is given only
/// once. One the person gave up meanwhile is told so.
async fn admit(hubs: Weak<Hubs>, attempt: Attempt, access: Access, person: Option<PairedAs>) {
    while let Some(now) = hubs.upgrade() {
        match now.admits(attempt.id, &access, person.as_ref()) {
            Ok(true) => return,
            Ok(false) => {
                let revoked = now.reach.door(&attempt.hub, &access.token).revoke().await;
                if matches!(revoked, Revoked::Yes)
                    && let Err(why) = now.untold_seen(&shown_address(&attempt.hub))
                {
                    tracing::warn!(error = %why, "what was said of a hub is still kept");
                }
                return;
            }
            Err(why) => tracing::warn!(error = %why, "a hub's token couldn't be kept yet"),
        }
        drop(now);
        sleep(KEPT_AGAIN).await;
    }
}

async fn comes_back(in_front: &mut watch::Receiver<bool>) {
    let _ = in_front.wait_for(|in_front| !in_front).await;
    let _ = in_front.wait_for(|in_front| *in_front).await;
}

#[cfg(test)]
mod fake;
#[cfg(test)]
mod tests;
