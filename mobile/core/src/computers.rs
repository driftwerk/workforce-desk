use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::{Duration, SystemTime};

use desk_mobile_link::{Code, Dial, Erase, Known, Link, NotPaired, State, pair};
use serde::Deserialize;
use serde::de::{DeserializeOwned, IgnoredAny};
use serde_json::{Map, Value};
use tokio::sync::{Mutex as AsyncMutex, watch};
use tokio::time::{sleep, timeout};
use uuid::Uuid;

use crate::record::{Computer, LinkState, Record, Unsent};
use crate::records::Records;
use crate::saved::{DataKey, Name, Saved};
use crate::vault::{Unreadable, Vault};
use crate::voice_keys::{Told, VoiceKeys, lets_nothing};

const COUNT_EVERY: Duration = Duration::from_secs(60 * 60);
/// How long, and how often, it is tried to keep a computer just paired: the
/// phone may lock as the person allows it there.
const KEPT_WITHIN: Duration = Duration::from_secs(5 * 60);
const KEPT_AGAIN: Duration = Duration::from_secs(1);
/// How long after a computer couldn't say what its voice key is it is asked
/// again, in turn: after the last, once it is connected to anew or its voices
/// change.
const KEY_AGAIN: [Duration; 3] = [
    Duration::from_secs(5),
    Duration::from_secs(30),
    Duration::from_secs(120),
];
const KEY: &str = "/api/desk/voices/key";
const VOICES: &str = "/api/desk/voices";

/// No computer of that id, or none that may be asked any more.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("That computer isn't connected to this phone any more.")]
pub struct Unknown;

/// The computers this phone is paired with, each with its link and what is
/// saved of it.
pub struct Computers {
    records: Records,
    saved: Saved,
    voice_keys: VoiceKeys,
    dial: Dial,
    clock: fn() -> SystemTime,
    kept: Mutex<Kept>,
    /// Told each time the person chose a voice that is yet to be taken, or one
    /// was.
    chosen: watch::Sender<()>,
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
    /// Held while it is asked for its voice key: of two answers the later
    /// counts.
    asks_for_key: Arc<AsyncMutex<()>>,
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

    /// What things of a computer that hasn't removed this phone are saved under.
    fn key(&mut self, id: Uuid) -> Result<DataKey, String> {
        self.entry(id)
            .map(|entry| &entry.record)
            .filter(|record| record.unsent.is_none())
            .map(|record| record.key.clone())
            .ok_or_else(|| Unknown.to_string())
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

    fn wake_all(&self, but: Option<Uuid>) {
        self.entries
            .iter()
            .flatten()
            .filter_map(|entry| Some((entry.record.id, entry.link.as_ref()?)))
            .filter(|(id, link)| Some(*id) != but || matches!(link.state(), State::Down(_)))
            .for_each(|(_, link)| link.wake());
    }

    fn tell(&self) {
        let now = self.entries.as_ref().map(|entries| {
            let shown = |entry: &Entry| entry.record.shown(self.stands(entry));
            entries.iter().map(shown).collect()
        });
        self.shown.send_replace(now);
    }
}

impl Computers {
    /// Those in `vault`, with what is saved of them in `saved` and the keys
    /// they gave in `voice_keys`, reached with `dial`. Called on the runtime
    /// their links are to run on.
    pub fn new(
        vault: Box<dyn Vault>,
        voice_keys: VoiceKeys,
        saved: Saved,
        dial: Dial,
    ) -> Arc<Self> {
        Self::with_clock(vault, voice_keys, saved, dial, SystemTime::now)
    }

    pub(crate) fn with_clock(
        vault: Box<dyn Vault>,
        voice_keys: VoiceKeys,
        saved: Saved,
        dial: Dial,
        clock: fn() -> SystemTime,
    ) -> Arc<Self> {
        let ran_here = saved.folder().with_file_name("ran-here");
        let computers = Arc::new(Self {
            records: Records::new(vault, "computer", ran_here),
            saved,
            voice_keys,
            dial,
            clock,
            kept: Mutex::default(),
            chosen: watch::Sender::default(),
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
        let records = self.records.read_all(|| {
            self.voice_keys.forget_all()?;
            let forgotten = self.saved.forget_all();
            forgotten.map_err(|why| Unreadable(why.to_string()))
        });
        match records {
            Ok(records) => {
                let ids: Vec<Uuid> = records.iter().map(|record: &Record| record.id).collect();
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
            asks_for_key: Arc::default(),
        }
    }

    fn link(self: &Arc<Self>, id: Uuid, known: Known, removed: bool) -> Arc<Link> {
        let erases = Arc::downgrade(self);
        let erase: Erase = Arc::new(move || erases.upgrade().is_some_and(|c| c.erase(id)));
        let link = Arc::new(Link::keep(known, Arc::clone(&self.dial), erase, removed));
        let hears = Arc::downgrade(self);
        tokio::spawn(link.follow(move |state| {
            if let Some(computers) = hears.upgrade() {
                let is_online = matches!(state, State::Online(_));
                computers.heard(id, state);
                if is_online {
                    computers.asks_for_key(id);
                }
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
            self.records.write_soon(entry.record.id, &entry.record);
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
        // First, as it can be deleted even while the phone is locked.
        let forgotten = self.voice_keys.forget(id);
        let erased = self
            .records
            .write(id, &entry.record)
            .and(forgotten)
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
        let written: Vec<Outgoing> = Name::WRITTEN
            .into_iter()
            .flat_map(|name| self.waiting(record, name))
            .collect();
        let left = |tried: bool| {
            written
                .iter()
                .filter(|m| !matches!(m.state.as_str(), "kept" | "stopped"))
                .filter(|m| m.tried == tried)
                .count()
        };
        let parcels: Vec<IgnoredAny> = self.waiting(record, Name::Parcels);
        let count = |messages| u32::try_from(messages).unwrap_or(u32::MAX);
        Unsent {
            never: count(left(false) + parcels.len()),
            unsure: count(left(true)),
        }
    }

    /// What is saved of a computer as `name`, a list; empty when that can't be
    /// read.
    fn waiting<T: DeserializeOwned>(&self, record: &Record, name: Name) -> Vec<T> {
        self.saved
            .read(record.id, name, &record.key)
            .ok()
            .flatten()
            .and_then(|list| serde_json::from_str(&list).ok())
            .unwrap_or_default()
    }

    fn count(&self, kept: &mut Kept) {
        let now = (self.clock)();
        for entry in kept.entries.iter_mut().flatten() {
            if entry.is_online() {
                entry.record.seen(now);
            } else if entry.record.count(now) {
                if let Err(why) = self.saved.forget_received(entry.record.id) {
                    tracing::error!(error = %why, "what is saved of a computer couldn't be deleted");
                }
                self.forget_key(entry.record.id);
            }
            self.records.write_soon(entry.record.id, &entry.record);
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
                self.records.write_soon(entry.record.id, &entry.record);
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

    /// The app came to the front. All are connected to anew but the one `dialed`
    /// since, unless that failed.
    pub fn came_forward(self: &Arc<Self>, dialed: Option<Uuid>) {
        self.open();
        let mut kept = self.kept();
        self.count(&mut kept);
        kept.wake_all(dialed);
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
            kept.wake_all(None);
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

    /// The first there is of those that may still be asked.
    pub fn first(&self) -> Option<Uuid> {
        let kept = self.kept();
        let mut entries = kept.entries.iter().flatten();
        entries
            .find(|entry| entry.record.unsent.is_none() && entry.link.is_some())
            .map(|entry| entry.record.id)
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
            self.records.write(id, &renamed)?;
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
        self.voice_keys.forget(id).map_err(|why| why.to_string())?;
        self.saved.forget(id).map_err(|why| why.to_string())?;
        self.records.delete(id).map_err(|why| why.to_string())?;
        if let Some(entries) = &mut kept.entries {
            entries.retain(|entry| entry.record.id != id);
            let ids: Vec<Uuid> = entries.iter().map(|entry| entry.record.id).collect();
            if let Err(why) = self.records.write_list(&ids) {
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
        self.records.listed()?;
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
        self.records
            .write_list(&ids.collect::<Vec<_>>())
            .map_err(|why| why.to_string())?;
        let before: Vec<Record> = entries
            .iter()
            .map(|entry| &entry.record)
            .filter(|old| old.paired().is_some_and(|old| old.same_computer(known)))
            .cloned()
            .collect();
        for old in &before {
            record.take_over(old);
            self.move_unsent(old, &record)
                .map_err(|why| why.to_string())?;
        }
        self.records
            .write(id, &record)
            .map_err(|why| why.to_string())?;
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

    /// What the person wrote before pairing again is still to be sent, and what
    /// they were writing is still being written.
    fn move_unsent(&self, from: &Record, to: &Record) -> std::io::Result<()> {
        let saved = |name| self.saved.read(from.id, name, &from.key);
        Name::WRITTEN
            .into_iter()
            .try_for_each(|name| match saved(name)? {
                Some(outbox) => self.saved.write(to.id, name, &to.key, &doubted(outbox)),
                None => Ok(()),
            })?;
        for name in [Name::Drafts, Name::VoiceChoices] {
            if let Some(theirs) = saved(name)? {
                self.saved.write(to.id, name, &to.key, &theirs)?;
            }
        }
        let Some(parcels) = saved(Name::Parcels)? else {
            return Ok(());
        };
        self.saved
            .copy_files((from.id, &from.key), (to.id, &to.key))?;
        self.saved.write(to.id, Name::Parcels, &to.key, &parcels)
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
        let key = kept.key(id)?;
        self.saved
            .write(id, name, &key, value)
            .map_err(|why| why.to_string())?;
        if name == Name::VoiceChoices {
            self.chosen.send_replace(());
        }
        Ok(())
    }

    /// Hears each time what is saved of the voices chosen changes.
    pub(crate) fn chosen(&self) -> watch::Receiver<()> {
        self.chosen.subscribe()
    }

    pub(crate) fn voice_keys(&self) -> &VoiceKeys {
        &self.voice_keys
    }

    fn forget_key(&self, id: Uuid) {
        if let Err(why) = self.voice_keys.forget(id) {
            tracing::error!(error = %why, "a voice key couldn't be deleted");
        }
    }

    /// Asks a computer for the key its agents speak with, so that the phone
    /// can ask for their voices itself. It may have changed.
    pub(crate) fn asks_for_key(self: &Arc<Self>, id: Uuid) {
        let computers = Arc::downgrade(self);
        tokio::spawn(async move {
            for again in KEY_AGAIN.into_iter().map(Some).chain([None]) {
                let Some(computers) = computers.upgrade() else {
                    return;
                };
                if !computers.has_to_ask_again(id).await {
                    return;
                }
                drop(computers);
                match again {
                    Some(after) => sleep(after).await,
                    None => tracing::warn!("a computer couldn't say what its voice key is"),
                }
            }
        });
    }

    /// Asks once; whether the computer couldn't say.
    async fn has_to_ask_again(&self, id: Uuid) -> bool {
        let Some(asks) = self
            .kept()
            .entry(id)
            .map(|entry| Arc::clone(&entry.asks_for_key))
        else {
            return false;
        };
        let _asks = asks.lock().await;
        let Ok(link) = self.link_to(id) else {
            return false;
        };
        let has = self.voice_keys.hash(id);
        let asks = serde_json::json!({ "has": has }).to_string();
        let body = Some(("application/json", asks.into()));
        let Ok(answer) = link.request("POST", KEY, body).await else {
            return matches!(link.state(), State::Online(_));
        };
        let mut told = Told::of(&answer);
        if told == Told::Refused {
            let Ok(voices) = link.request("GET", VOICES, None).await else {
                return matches!(link.state(), State::Online(_));
            };
            told = match lets_nothing(&voices) {
                true => Told::None,
                false => Told::Stays,
            };
        }
        // Nothing is kept of one that removed this phone meanwhile.
        let mut kept = self.kept();
        if kept.key(id).is_err() {
            return false;
        }
        match told {
            Told::Key(key) => {
                if let Err(why) = self.voice_keys.keep(id, key) {
                    tracing::warn!(error = %why, "a voice key wasn't kept");
                }
                false
            }
            Told::None => {
                self.forget_key(id);
                false
            }
            Told::Stays | Told::Refused => false,
            Told::Again => true,
        }
    }

    /// Where what is saved of a computer is, and the key it is under.
    pub(crate) fn keeps(&self, id: Uuid) -> Result<(&Saved, DataKey), String> {
        let key = self.kept().key(id)?;
        Ok((&self.saved, key))
    }

    /// What the person attached at a computer as `file`.
    pub(crate) fn read_file(&self, id: Uuid, file: Uuid) -> Result<Option<Vec<u8>>, String> {
        let key = self.kept().entry(id).map(|entry| entry.record.key.clone());
        key.map_or(Ok(None), |key| {
            self.saved
                .read_file(id, file, &key)
                .map_err(|why| why.to_string())
        })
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
