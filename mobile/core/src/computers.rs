use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::{Duration, SystemTime};

use desk_mobile_link::{Code, Dial, Erase, Known, Link, NotPaired, State, pair};
use serde::Deserialize;
use serde_json::{Map, Value};
use tokio::sync::watch;
use tokio::time::{sleep, timeout};
use uuid::Uuid;

use crate::record::{Computer, LinkState, Record, Unsent};
use crate::saved::{DataKey, Name, Saved};
use crate::vault::{Unreadable, Vault};

/// The vault's list of the computers it has a record of.
const LIST: &str = "computers";
/// A file that is gone with the app, as the vault's items aren't.
const RAN_HERE: &str = "ran-here";
const COUNT_EVERY: Duration = Duration::from_secs(60 * 60);
/// How long, and how often, it is tried to keep a computer just paired: the
/// phone may lock as the person allows it there.
const KEPT_WITHIN: Duration = Duration::from_secs(5 * 60);
const KEPT_AGAIN: Duration = Duration::from_secs(1);

/// No computer of that id, or none that may be asked any more.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("That computer isn't connected to this phone any more.")]
pub struct Unknown;

/// The computers this phone is paired with, each with its link and what is
/// saved of it.
pub struct Computers {
    vault: Box<dyn Vault>,
    saved: Saved,
    dial: Dial,
    clock: fn() -> SystemTime,
    kept: Mutex<Kept>,
}

#[derive(Default)]
struct Kept {
    /// None until the vault could be read: it can't while the phone is
    /// locked, and an app may be started then.
    entries: Option<Vec<Entry>>,
    shown: watch::Sender<Option<Vec<Computer>>>,
    network: Network,
}

/// What the phone is online over.
#[derive(Debug, Default, PartialEq, Eq)]
enum Network {
    #[default]
    Unheard,
    None,
    Over(String),
}

struct Entry {
    record: Record,
    state: State,
    link: Option<Arc<Link>>,
    /// Whether the app was put away since it was last heard to be online: how
    /// long that lasted can't be known.
    put_away: bool,
}

impl Entry {
    fn is_online(&self) -> bool {
        matches!(self.state, State::Online(_)) && !self.put_away
    }
}

impl Kept {
    fn entry(&mut self, id: Uuid) -> Option<&mut Entry> {
        self.entries
            .iter_mut()
            .flatten()
            .find(|entry| entry.record.id == id)
    }

    fn stands(&self, entry: &Entry) -> LinkState {
        match &entry.state {
            _ if entry.record.unsent.is_some() => LinkState::Removed,
            State::Connecting | State::Online(_) | State::Down(_)
                if self.network == Network::None =>
            {
                LinkState::Offline
            }
            state => state.into(),
        }
    }

    fn wake_all(&self) {
        self.entries
            .iter()
            .flatten()
            .filter_map(|entry| entry.link.as_ref())
            .for_each(|link| link.wake());
    }

    fn tell(&self) {
        let now = self.entries.as_ref().map(|entries| {
            let shown = |entry: &Entry| entry.record.shown(self.stands(entry));
            entries.iter().map(shown).collect()
        });
        self.shown.send_replace(now);
    }
}

fn item(id: Uuid) -> String {
    format!("computer-{id}")
}

impl Computers {
    /// Those in `vault`, with what is saved of them in `saved`, reached with
    /// `dial`. Called on the runtime their links are to run on.
    pub fn new(vault: Box<dyn Vault>, saved: Saved, dial: Dial) -> Arc<Self> {
        Self::with_clock(vault, saved, dial, SystemTime::now)
    }

    pub(crate) fn with_clock(
        vault: Box<dyn Vault>,
        saved: Saved,
        dial: Dial,
        clock: fn() -> SystemTime,
    ) -> Arc<Self> {
        let computers = Arc::new(Self {
            vault,
            saved,
            dial,
            clock,
            kept: Mutex::default(),
        });
        computers.open();
        tokio::spawn(counting(Arc::downgrade(&computers)));
        computers
    }

    fn kept(&self) -> MutexGuard<'_, Kept> {
        self.kept.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Reads the vault, once it can be.
    pub fn open(self: &Arc<Self>) {
        let mut kept = self.kept();
        if kept.entries.is_some() {
            return;
        }
        match self.read_all() {
            Ok(records) => {
                let ids: Vec<Uuid> = records.iter().map(|record| record.id).collect();
                if let Err(why) = self.saved.set_aside_others(&ids) {
                    tracing::error!(error = %why, "what is saved of no computer couldn't be put aside");
                }
                kept.entries = Some(
                    records
                        .into_iter()
                        .map(|record| self.entry_of(record))
                        .collect(),
                );
                self.count(&mut kept);
                kept.tell();
            }
            Err(why) => tracing::warn!(error = %why, "the computers can't be read yet"),
        }
    }

    fn read_all(&self) -> Result<Vec<Record>, Unreadable> {
        let ids = self.listed()?;
        let marker = self.saved.folder().with_file_name(RAN_HERE);
        let ran_here = marker.try_exists().map_err(|w| Unreadable(w.to_string()))?;
        if !ran_here {
            for id in &ids {
                self.vault.delete(&item(*id))?;
            }
            self.vault.delete(LIST)?;
            let made = self
                .saved
                .forget_all()
                .and_then(|()| std::fs::create_dir_all(self.saved.folder()))
                .and_then(|()| std::fs::write(marker, []));
            return made
                .map(|()| Vec::new())
                .map_err(|why| Unreadable(why.to_string()));
        }
        ids.into_iter()
            .filter_map(|id| self.read_one(id).transpose())
            .collect()
    }

    fn listed(&self) -> Result<Vec<Uuid>, Unreadable> {
        Ok(self
            .vault
            .read(LIST)?
            .and_then(|list| serde_json::from_slice(&list).ok())
            .unwrap_or_default())
    }

    fn read_one(&self, id: Uuid) -> Result<Option<Record>, Unreadable> {
        Ok(self.vault.read(&item(id))?.and_then(|record| {
            serde_json::from_slice(&record)
                .inspect_err(|_| tracing::error!("a computer's record can't be understood"))
                .ok()
        }))
    }

    fn write(&self, record: &Record) -> Result<(), Unreadable> {
        let value = serde_json::to_vec(record)
            .map(zeroize::Zeroizing::new)
            .map_err(|why| Unreadable(why.to_string()))?;
        self.vault.write(&item(record.id), &value)
    }

    fn write_list(&self, ids: &[Uuid]) -> Result<(), Unreadable> {
        let list = serde_json::to_vec(ids).map_err(|why| Unreadable(why.to_string()))?;
        self.vault.write(LIST, &list)
    }

    /// Writes what can be written again later: when a computer was seen, or
    /// what it calls itself.
    fn write_soon(&self, record: &Record) {
        if let Err(why) = self.write(record) {
            tracing::warn!(error = %why, "a computer's record wasn't updated");
        }
    }

    fn entry_of(self: &Arc<Self>, record: Record) -> Entry {
        let link = record
            .known
            .clone()
            .map(|known| self.link(record.id, known, record.unsent.is_some()));
        Entry {
            record,
            state: State::Connecting,
            link,
            put_away: false,
        }
    }

    fn link(self: &Arc<Self>, id: Uuid, known: Known, removed: bool) -> Arc<Link> {
        let erases = Arc::downgrade(self);
        let erase: Erase = Arc::new(move || erases.upgrade().is_some_and(|c| c.erase(id)));
        let link = Arc::new(Link::keep(known, Arc::clone(&self.dial), erase, removed));
        let hears = Arc::downgrade(self);
        tokio::spawn(link.follow(move |state| {
            if let Some(computers) = hears.upgrade() {
                computers.heard(id, state);
            }
        }));
        link
    }

    fn heard(&self, id: Uuid, state: State) {
        let now = (self.clock)();
        let mut kept = self.kept();
        let Some(entry) = kept.entry(id) else { return };
        let was_online = entry.is_online();
        match &state {
            State::Online(greeting) => entry.record.greeted(greeting, now),
            State::Removed => entry.record.known = None,
            _ if was_online => entry.record.seen(now),
            _ => {}
        }
        if was_online || matches!(state, State::Online(_) | State::Removed) {
            self.write_soon(&entry.record);
        }
        entry.state = state;
        entry.put_away = false;
        kept.tell();
    }

    /// Deletes what is saved of a computer that removed this phone, and the
    /// key to it. It is marked first, so that nothing is saved of it after; one
    /// stopped halfway is told again by the computer, and starts over.
    fn erase(&self, id: Uuid) -> bool {
        let mut kept = self.kept();
        let Some(entry) = kept.entry(id) else {
            return true;
        };
        if entry.record.unsent.is_none() {
            entry.record.unsent = Some(self.unsent(&entry.record));
        }
        entry.record.key = DataKey::generate();
        let erased = self
            .write(&entry.record)
            .map_err(|why| why.to_string())
            .and_then(|()| self.saved.forget(id).map_err(|why| why.to_string()));
        if let Err(why) = &erased {
            tracing::error!(error = %why, "what is saved of a computer couldn't be deleted");
        }
        kept.tell();
        erased.is_ok()
    }

    fn unsent(&self, record: &Record) -> Unsent {
        #[derive(Deserialize)]
        struct Outgoing {
            state: String,
            #[serde(default)]
            tried: bool,
        }
        self.saved
            .read(record.id, Name::Outbox, &record.key)
            .ok()
            .flatten()
            .and_then(|outbox| serde_json::from_str::<Vec<Outgoing>>(&outbox).ok())
            .map_or_else(Unsent::default, |outbox| {
                let count = |tried: bool| {
                    let left = outbox.iter().filter(|m| m.state != "kept");
                    let left = left.filter(|m| m.tried == tried).count();
                    u32::try_from(left).unwrap_or(u32::MAX)
                };
                Unsent {
                    never: count(false),
                    unsure: count(true),
                }
            })
    }

    fn count(&self, kept: &mut Kept) {
        let now = (self.clock)();
        for entry in kept.entries.iter_mut().flatten() {
            if entry.is_online() {
                entry.record.seen(now);
            } else if entry.record.count(now)
                && let Err(why) = self.saved.forget_received(entry.record.id)
            {
                tracing::error!(error = %why, "what is saved of a computer couldn't be deleted");
            }
            self.write_soon(&entry.record);
        }
    }

    /// Every computer, now and each time one changes; none until the vault
    /// could be read.
    pub fn shown(&self) -> watch::Receiver<Option<Vec<Computer>>> {
        self.kept().shown.subscribe()
    }

    /// The app leaves the front, and iOS may stop it any moment.
    pub fn put_away(&self) {
        let now = (self.clock)();
        for entry in self.kept().entries.iter_mut().flatten() {
            if entry.is_online() {
                entry.record.seen(now);
                entry.put_away = true;
                self.write_soon(&entry.record);
            }
        }
    }

    /// The app was only covered for a moment, as by Control Center.
    pub fn uncovered(&self) {
        for entry in self.kept().entries.iter_mut().flatten() {
            entry.put_away = false;
        }
    }

    /// The app is about to come to the front: what was online as it was put
    /// away isn't known to be any more.
    pub fn returns(&self) {
        let mut kept = self.kept();
        for entry in kept.entries.iter_mut().flatten().filter(|e| e.put_away) {
            entry.state = State::Connecting;
            entry.put_away = false;
        }
        kept.tell();
    }

    /// The app came to the front.
    pub fn came_forward(self: &Arc<Self>) {
        self.open();
        let mut kept = self.kept();
        self.count(&mut kept);
        kept.wake_all();
    }

    /// The phone is online `over` something, or over nothing. A connection
    /// made over something else is no use any more.
    pub fn network(&self, over: Option<String>) {
        let network = over.map_or(Network::None, Network::Over);
        let mut kept = self.kept();
        if kept.network == network {
            return;
        }
        let before = std::mem::replace(&mut kept.network, network);
        if before != Network::Unheard && kept.network != Network::None {
            kept.wake_all();
        }
        kept.tell();
    }

    pub fn is_offline(&self) -> bool {
        self.kept().network == Network::None
    }

    pub fn reconnect(&self, id: Uuid) -> Result<(), Unknown> {
        self.link_to(id).map(|link| link.wake())
    }

    /// The link to a computer that may still be asked.
    pub fn link_to(&self, id: Uuid) -> Result<Arc<Link>, Unknown> {
        self.kept()
            .entry(id)
            .filter(|entry| entry.record.unsent.is_none())
            .and_then(|entry| entry.link.clone())
            .ok_or(Unknown)
    }

    /// Whether `name` can be shown, and is what the computer is called now.
    pub fn rename(&self, id: Uuid, name: &str) -> Result<bool, Unreadable> {
        let mut kept = self.kept();
        let Some(entry) = kept.entry(id) else {
            return Ok(false);
        };
        let mut renamed = entry.record.clone();
        let fits = renamed.rename(name);
        if fits {
            self.write(&renamed)?;
            entry.record = renamed;
            kept.tell();
        }
        Ok(fits)
    }

    /// Lets a computer go: its keys and all that is saved of it.
    pub fn remove(&self, id: Uuid) -> Result<(), String> {
        self.remove_from(&mut self.kept(), id)
    }

    fn remove_from(&self, kept: &mut Kept, id: Uuid) -> Result<(), String> {
        if kept.entry(id).is_none() {
            return Ok(());
        }
        self.saved.forget(id).map_err(|why| why.to_string())?;
        self.vault
            .delete(&item(id))
            .map_err(|why| why.to_string())?;
        if let Some(entries) = &mut kept.entries {
            entries.retain(|entry| entry.record.id != id);
            let ids: Vec<Uuid> = entries.iter().map(|entry| entry.record.id).collect();
            if let Err(why) = self.write_list(&ids) {
                tracing::warn!(error = %why, "a computer let go is still listed");
            }
        }
        kept.tell();
        Ok(())
    }

    /// Pairs with the computer that shows `code`: its id. One paired before
    /// takes the place of what this phone had of it.
    pub async fn pair(
        self: &Arc<Self>,
        code: &Code,
        phone: &str,
        words: impl FnOnce([&'static str; 3]) + Send,
    ) -> Result<Uuid, NotPaired> {
        let before = self.paired_by(code).map_err(|why| {
            tracing::error!(error = %why, "no computer can be kept now");
            NotPaired::Failed
        })?;
        let (known, greeting) = pair(code, phone, before.as_ref(), &self.dial, words).await?;
        let now = (self.clock)();
        let mut record = Record::new(known.clone(), code.computer.clone(), now);
        record.greeted(&greeting, now);
        let kept = async {
            while let Err(why) = self.add(record.clone(), &known) {
                tracing::warn!(error = %why, "a paired computer couldn't be kept yet");
                sleep(KEPT_AGAIN).await;
            }
        };
        timeout(KEPT_WITHIN, kept).await.map_err(|_| {
            tracing::error!("a paired computer couldn't be kept");
            NotPaired::Failed
        })?;
        Ok(record.id)
    }

    /// How the computer that shows `code` is reached, if it is one of these.
    /// Fails while none could be kept.
    fn paired_by(self: &Arc<Self>, code: &Code) -> Result<Option<Known>, Unreadable> {
        self.open();
        self.listed()?;
        let kept = self.kept();
        let entries = kept.entries.as_ref();
        let entries = entries.ok_or_else(|| Unreadable("it wasn't read yet".into()))?;
        Ok(entries
            .iter()
            .filter_map(|entry| entry.record.paired())
            .find(|known| known.shows(code))
            .cloned())
    }

    fn add(self: &Arc<Self>, mut record: Record, known: &Known) -> Result<(), String> {
        let id = record.id;
        let mut kept = self.kept();
        let entries = kept
            .entries
            .as_ref()
            .ok_or("the computers can't be read yet")?;
        let ids = entries.iter().map(|entry| entry.record.id).chain([id]);
        self.write_list(&ids.collect::<Vec<_>>())
            .map_err(|why| why.to_string())?;
        let before: Vec<Record> = entries
            .iter()
            .map(|entry| &entry.record)
            .filter(|old| old.paired().is_some_and(|old| old.same_computer(known)))
            .cloned()
            .collect();
        for old in &before {
            record.take_over(old);
            self.move_outbox(old, &record)
                .map_err(|why| why.to_string())?;
        }
        self.write(&record).map_err(|why| why.to_string())?;
        kept.entries
            .get_or_insert_default()
            .push(self.entry_of(record));
        for old in before {
            if let Err(why) = self.remove_from(&mut kept, old.id) {
                tracing::warn!(error = %why, "a computer paired again is still kept as before too");
            }
        }
        kept.tell();
        Ok(())
    }

    /// What the person wrote before pairing again is still to be sent.
    fn move_outbox(&self, from: &Record, to: &Record) -> std::io::Result<()> {
        match self.saved.read(from.id, Name::Outbox, &from.key)? {
            Some(outbox) => self
                .saved
                .write(to.id, Name::Outbox, &to.key, &doubted(outbox)),
            None => Ok(()),
        }
    }

    pub fn read(&self, id: Uuid, name: Name) -> Result<Option<String>, String> {
        let mut kept = self.kept();
        let Some(record) = kept.entry(id).map(|entry| &entry.record) else {
            return Ok(None);
        };
        self.saved
            .read(id, name, &record.key)
            .map_err(|why| why.to_string())
    }

    /// Saves something of a computer that hasn't removed this phone.
    pub fn save(&self, id: Uuid, name: Name, value: &str) -> Result<(), String> {
        let mut kept = self.kept();
        let record = kept
            .entry(id)
            .map(|entry| &entry.record)
            .filter(|record| record.unsent.is_none())
            .ok_or_else(|| Unknown.to_string())?;
        self.saved
            .write(id, name, &record.key, value)
            .map_err(|why| why.to_string())
    }
}

/// `outbox` for a computer paired again, which knows this phone as another: it
/// can't tell a message it had from this phone before, so one it may have is
/// the person's to send again.
fn doubted(outbox: String) -> String {
    let Ok(mut messages) = serde_json::from_str::<Vec<Map<String, Value>>>(&outbox) else {
        return outbox;
    };
    for message in &mut messages {
        let is_on_its_way = message
            .get("state")
            .and_then(Value::as_str)
            .is_some_and(|state| matches!(state, "waiting" | "sending" | "held"));
        if is_on_its_way && message.get("tried") == Some(&Value::Bool(true)) {
            message.insert("state".into(), "unsure".into());
            message.remove("why");
        }
    }
    serde_json::to_string(&messages).unwrap_or(outbox)
}

/// Counts the hours while the app is in front.
async fn counting(computers: Weak<Computers>) {
    loop {
        tokio::time::sleep(COUNT_EVERY).await;
        let Some(computers) = computers.upgrade() else {
            return;
        };
        computers.count(&mut computers.kept());
    }
}

#[cfg(test)]
mod tests;
