//! Fetching the speech models a spoken conversation on the phone runs on
//! ([`Fetches`]). Downloading, checking and unpacking them is `desk-voice`'s;
//! here it is decided when that is done, and what the person is told.

mod set;
mod shown;
mod state;
#[cfg(test)]
mod tests;
mod trial;

use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use desk_voice::Models;
use desk_voice::models::{Cause, Progress};
use serde::Serialize;
use tokio::sync::{Notify, oneshot, watch};
use tokio::task::spawn_blocking;
use tokio::time::{Instant, sleep_until};

pub use set::{Does, Name, SETS, Set};
pub use shown::{Network, Over, Part, SetShown, Shown, Step, Stop, Wait};
use state::{Came, Clear, Here, Plan, State, Wish};
use trial::{Mark, was_cut_short};
pub use trial::{Trying, Unheld};

const MEGABYTE: u64 = 1_000_000;
/// What is left free beside the models, so that fetching them never fills the
/// phone: begun only with all of it, gone on with while half is left.
const SPARE: u64 = 200 * MEGABYTE;
/// How much comes between two looks at the room that is left.
const LOOKS_EVERY: u64 = 8 * MEGABYTE;

/// What is asked of the iPhone itself.
pub trait Phone: Send + Sync + 'static {
    /// The free space where `folder` is, in bytes; none if it can't be told.
    fn room(&self, folder: &Path) -> Option<u64>;

    /// Whether the screen stays on by itself. Each `true` is taken back by one
    /// `false`.
    fn keep_awake(&self, on: bool);
}

/// A model that isn't here, for whoever wants to talk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Missing {
    pub id: &'static str,
    pub bytes: u64,
}

/// The speech models on this phone, and the one fetching of them. iOS stops it
/// soon after the app leaves the front, and it goes on when the app is back.
pub struct Fetches {
    models: Models,
    folder: PathBuf,
    wish: PathBuf,
    /// Is there while the model for more languages is being loaded.
    trial: PathBuf,
    sets: &'static [Set],
    phone: Box<dyn Phone>,
    state: Mutex<State>,
    shown: watch::Sender<Shown>,
    changed: Notify,
}

impl Fetches {
    /// Those kept in `voice`, which backups are to leave out. Called on the
    /// runtime they are to be fetched on.
    pub fn new(voice: &Path, sets: &'static [Set], phone: Box<dyn Phone>) -> Arc<Self> {
        let folder = voice.join("models");
        if let Err(why) = std::fs::create_dir_all(&folder) {
            tracing::warn!(error = %why, "there is no folder for the speech models yet");
        }
        let models = Models::going_on(&folder);
        let wish = voice.join("fetching.json");
        let (here, on_disk) = found(&models, sets);
        let kept = wish_in(&wish, sets);
        if kept.is_none() {
            // A later update could have the size of one no longer good.
            let _ = std::fs::remove_file(&wish);
        }
        let trial = voice.join("loading");
        let mut state = State::new(here, on_disk, kept.clone());
        state.cant_load = was_cut_short(&trial);
        let fetches = Arc::new(Self {
            shown: watch::Sender::new(shown(sets, &state)),
            state: Mutex::new(state),
            changed: Notify::new(),
            models,
            folder,
            wish,
            trial,
            sets,
            phone,
        });
        fetches.tidy();
        tokio::spawn(Arc::clone(&fetches).run(kept));
        fetches
    }

    pub fn shown(&self) -> watch::Receiver<Shown> {
        self.shown.subscribe()
    }

    /// Fetches what is missing of `set`, by the person's choice and at the size
    /// they were shown, over what they chose. Of two sets, the last asked for is
    /// fetched. A model that is here and couldn't be loaded is tried again.
    pub fn fetch(&self, set: Name, over: Over) {
        let bytes = self.set(set).size();
        self.change(|state| {
            if set == Name::Languages {
                self.may_load(state);
            }
            state.wants(Wish { set, over, bytes });
        });
    }

    /// Forgets that the model for more languages couldn't be loaded.
    fn may_load(&self, state: &mut State) {
        if std::mem::take(&mut state.cant_load) {
            let _ = std::fs::remove_file(&self.trial);
        }
    }

    /// Ends the fetching. The models that are whole stay.
    pub fn cancel(&self) {
        self.change(|state| {
            if let Some(set) = state.unwants() {
                state.clears.push(Clear {
                    set,
                    all: false,
                    done: None,
                });
            }
        });
    }

    /// Removes `set` from the phone, unless a conversation uses the models:
    /// then it is false.
    pub async fn remove(&self, set: Name) -> Result<bool, String> {
        let (done, removed) = oneshot::channel();
        let is_free = self.change(|state| {
            if state.held > 0 {
                return false;
            }
            if state.wish.as_ref().is_some_and(|wish| wish.set == set) {
                state.unwants();
            }
            state.clears.push(Clear {
                set,
                all: true,
                done: Some(done),
            });
            true
        });
        if !is_free {
            return Ok(false);
        }
        removed.await.map_err(|why| why.to_string())??;
        Ok(true)
    }

    /// The models of `set`, for a conversation: while it keeps what this gives,
    /// they aren't removed. Else what is missing.
    pub fn hold(self: &Arc<Self>, set: Name) -> Result<Held, Vec<Missing>> {
        let wanted = self.set(set).models();
        self.change(|state| {
            let missing = match state.clears.iter().any(|clear| clear.set == set) {
                true => wanted,
                false => self.models.missing(&wanted),
            };
            if missing.is_empty() {
                state.held += 1;
                return Ok(Held(Arc::clone(self)));
            }
            let missing = missing.iter().map(|m| Missing {
                id: m.id,
                bytes: m.size(),
            });
            Err(missing.collect())
        })
    }

    /// The model for more languages, to be loaded. One that couldn't be isn't
    /// tried again until the app is opened anew, or the person asks for it.
    pub fn tries_languages(self: &Arc<Self>) -> Result<Trying, Unheld> {
        let held = self
            .hold(Name::Languages)
            .map_err(|_missing| Unheld::Missing)?;
        if self.state().cant_load {
            return Err(Unheld::CantLoad);
        }
        Ok(Trying::new(held, Mark::leaves(&self.trial)))
    }

    pub fn network(&self, network: Network) {
        self.change(|state| state.network(network));
    }

    /// The app is in front again.
    pub fn returns(&self) {
        self.change(State::returns);
    }

    fn set(&self, name: Name) -> &'static Set {
        let set = self.sets.iter().find(|set| set.name == name);
        set.expect("every set is known from the start")
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn change<T>(&self, change: impl FnOnce(&mut State) -> T) -> T {
        let mut state = self.state();
        let came = change(&mut state);
        let now = shown(self.sets, &state);
        self.shown.send_if_modified(|shown| {
            let differs = *shown != now;
            *shown = now;
            differs
        });
        drop(state);
        self.changed.notify_one();
        came
    }

    fn looks_again(&self) {
        let (here, on_disk) = found(&self.models, self.sets);
        self.change(|state| state.finds(here, on_disk));
    }

    async fn run(self: Arc<Self>, mut kept: Option<Wish>) {
        loop {
            self.keep_wish(&mut kept);
            let plan = self.state().plan(Instant::now());
            match plan {
                Plan::Rest => self.changed.notified().await,
                Plan::Until(again) => tokio::select! {
                    () = sleep_until(again) => {}
                    () = self.changed.notified() => {}
                },
                Plan::Clear => self.clear().await,
                Plan::Fetch(set) => self.get(self.set(set), &mut kept).await,
            }
        }
    }

    /// Has the disk say what the person asked for, as it was last `kept`.
    fn keep_wish(&self, kept: &mut Option<Wish>) {
        let wish = self.state().wish.clone();
        if wish == *kept {
            return;
        }
        let came = match &wish {
            Some(wish) => save(&self.wish, wish),
            None => std::fs::remove_file(&self.wish),
        };
        if let Err(why) = came {
            tracing::warn!(error = %why, "an app opened anew won't know what is being fetched");
        }
        *kept = wish;
    }

    async fn clear(self: &Arc<Self>) {
        let Some((set, all)) = self.state().clears.first().map(|c| (c.set, c.all)) else {
            return;
        };
        let (fetches, set) = (Arc::clone(self), self.set(set));
        let came = spawn_blocking(move || {
            let came = fetches.removes(set, all);
            fetches.looks_again();
            came
        });
        let came = came.await.unwrap_or_else(|why| Err(why.to_string()));
        if let Err(why) = &came {
            tracing::warn!(error = %why, all, "speech models weren't removed");
        }
        // Until now, nobody could hold what was being removed.
        let clear = self.change(|state| state.clears.remove(0));
        if let Some(done) = clear.done {
            let _ = done.send(came);
        }
    }

    fn removes(&self, set: &Set, all: bool) -> Result<(), String> {
        let said = |why| format!("{why:#}");
        for model in set.models() {
            match all {
                true => self.models.remove(model),
                false => self.models.give_up(model),
            }
            .map_err(said)?;
        }
        if all {
            let others = self.sets.iter().filter(|other| other.name != set.name);
            let others: Vec<_> = others.flat_map(Set::models).collect();
            self.models.keep_only(&others).map_err(said)?;
        }
        if all && set.name == Name::Languages {
            self.change(|state| self.may_load(state));
        }
        Ok(())
    }

    /// Fetches `set` until it is whole, or that fails, or is no longer wanted.
    async fn get(self: &Arc<Self>, set: &'static Set, kept: &mut Option<Wish>) {
        let stop = Arc::new(AtomicBool::new(false));
        let mut work = {
            let (fetches, stop) = (Arc::clone(self), Arc::clone(&stop));
            spawn_blocking(move || {
                let came = fetches.work(set, &stop);
                fetches.looks_again();
                came
            })
        };
        let mut awake = Awake::new(&*self.phone);
        let mut is_wanted = true;
        let came = loop {
            tokio::select! {
                came = &mut work => break came,
                () = self.changed.notified() => {
                    self.keep_wish(kept);
                    let state = self.state();
                    is_wanted &= state.plan(Instant::now()) == Plan::Fetch(set.name);
                    let goes = matches!(state.step(set), Step::Fetching | Step::Settling);
                    drop(state);
                    if !is_wanted {
                        stop.store(true, Ordering::Relaxed);
                    }
                    awake.set(is_wanted && goes);
                }
            }
        };
        let came = came.unwrap_or_else(|why| {
            tracing::error!(error = %why, "fetching speech models failed");
            Came::Stopped(Stop::Failed)
        });
        if is_wanted || came == Came::Whole {
            self.change(|state| state.came(set.name, came, Instant::now()));
        }
    }

    fn work(&self, set: &Set, stop: &AtomicBool) -> Came {
        if let Some(more) = self.lacks(set, SPARE) {
            return Came::Stopped(Stop::Full { more });
        }
        let wanted = set.models();
        let missing = self.models.missing(&wanted);
        let to_come: u64 = missing.iter().map(|m| m.size()).sum();
        let whole = set.size() - to_come;
        let ends: Vec<u64> = missing
            .iter()
            .scan(0, |end, m| {
                *end += m.size();
                Some(*end)
            })
            .collect();
        let began: u64 = wanted.iter().map(|m| self.models.here(m)).sum();
        let (mut is_new, mut last, mut told, mut looked) = (false, 0, began, began);
        let mut full = None;
        let mut progress = |Progress { done, .. }: Progress| {
            let here = whole + done;
            // What was here before is told first, on the way to what is new.
            is_new |= here > began || done < last;
            last = done;
            if !is_new {
                return;
            }
            let settles = ends.contains(&done);
            if settles || here / MEGABYTE != told / MEGABYTE {
                told = here;
                self.change(|state| state.gets(set.name, here, settles));
            }
            if here.abs_diff(looked) >= LOOKS_EVERY {
                looked = here;
                if self.lacks(set, SPARE / 2).is_some() {
                    // As much as it takes to begin again.
                    full = self.lacks(set, SPARE);
                    stop.store(true, Ordering::Relaxed);
                }
            }
        };
        let came = self.models.ensure(&wanted, stop, &mut progress);
        let Err(why) = came else {
            self.tidy();
            return Came::Whole;
        };
        if let Some(more) = full {
            return Came::Stopped(Stop::Full { more });
        }
        let cause = Cause::of(&why);
        tracing::warn!(error = %format!("{why:#}"), ?cause, "speech models weren't fetched");
        match cause {
            Cause::Lost => Came::Lost,
            Cause::Damaged => Came::Stopped(Stop::Damaged),
            Cause::Gone => Came::Stopped(Stop::Gone),
            Cause::Refused => Came::Stopped(Stop::Refused),
            Cause::Untrusted => Came::Stopped(Stop::Untrusted),
            Cause::Full => Came::Stopped(Stop::Full {
                more: self.lacks(set, SPARE).unwrap_or(MEGABYTE),
            }),
            Cause::Other => Came::Stopped(Stop::Failed),
        }
    }

    /// How much more room it takes to fetch what is missing of `set` and leave
    /// `spare`; none if there is enough.
    fn lacks(&self, set: &Set, spare: u64) -> Option<u64> {
        let takes = self.models.room_for(&set.models());
        let room = self.phone.room(&self.folder)?;
        (takes + spare)
            .checked_sub(room)
            .filter(|more| takes > 0 && *more > 0)
    }

    /// Removes what no set has any longer, once each set begun is whole: until
    /// then nothing takes its place.
    fn tidy(&self) {
        let is_settled = |set: &Set| {
            let models = set.models();
            self.models.missing(&models).is_empty()
                || models.iter().all(|m| self.models.here(m) == 0)
        };
        let is_whole = |set: &Set| self.models.missing(&set.models()).is_empty();
        if !(self.sets.iter().all(is_settled) && self.sets.iter().any(is_whole)) {
            return;
        }
        let ours: Vec<_> = self.sets.iter().flat_map(Set::models).collect();
        if let Err(why) = self.models.keep_only(&ours) {
            tracing::warn!(error = %format!("{why:#}"), "old speech models are still here");
        }
    }
}

/// The models in use by a conversation, for as long as it keeps this.
pub struct Held(Arc<Fetches>);

impl Held {
    pub fn models(&self) -> &Models {
        &self.0.models
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        self.0.change(|state| state.held -= 1);
    }
}

/// Keeps the screen on while something comes: a phone that locks stops it.
struct Awake<'a> {
    phone: &'a dyn Phone,
    on: bool,
}

impl<'a> Awake<'a> {
    fn new(phone: &'a dyn Phone) -> Self {
        Self { phone, on: false }
    }

    fn set(&mut self, on: bool) {
        if self.on != on {
            self.on = on;
            self.phone.keep_awake(on);
        }
    }
}

impl Drop for Awake<'_> {
    fn drop(&mut self) {
        self.set(false);
    }
}

fn found(models: &Models, sets: &[Set]) -> (Vec<(Name, Here)>, u64) {
    let here = |set: &Set| Here {
        whole: set.models().iter().map(|m| models.installed(m)).collect(),
        bytes: set.models().iter().map(|m| models.here(m)).sum(),
    };
    let all = sets.iter().map(|set| (set.name, here(set))).collect();
    (all, models.on_disk())
}

fn shown(sets: &[Set], state: &State) -> Shown {
    let set = |set: &Set| {
        let here = state.of(set.name);
        let parts = set.parts.iter().zip(&here.whole);
        SetShown {
            name: set.name,
            bytes: set.size(),
            here: here.bytes,
            parts: parts
                .map(|((does, model), whole)| Part {
                    does: *does,
                    bytes: model.size(),
                    here: *whole,
                })
                .collect(),
            over: state.over(set.name),
            step: state.step(set),
        }
    };
    Shown {
        sets: sets.iter().map(set).collect(),
        network: state.network,
        on_disk: state.on_disk,
        in_use: state.held > 0,
        cant_load: state.cant_load,
    }
}

/// What was being fetched as the app ended, unless what they'd get is no longer
/// what they were told.
fn wish_in(file: &Path, sets: &[Set]) -> Option<Wish> {
    let wish: Wish = serde_json::from_slice(&std::fs::read(file).ok()?).ok()?;
    let is_same = |set: &Set| set.name == wish.set && set.size() == wish.bytes;
    sets.iter().any(is_same).then_some(wish)
}

fn save(file: &Path, wish: &Wish) -> io::Result<()> {
    let new = file.with_extension("new");
    std::fs::write(&new, serde_json::to_vec(wish)?)?;
    std::fs::rename(new, file)
}
