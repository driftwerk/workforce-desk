//! The person's voice on this phone: Desk is taught it, each setup is tested
//! with it, and conversations are told what came of that. All of it hears
//! through the [`Sound`](crate::Sound) that conversations do. The voice itself
//! is told to nobody.

mod record;
mod setup;
#[cfg(test)]
mod tests;
mod words;

use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use desk_mobile_core::Private;
use desk_mobile_models::Held;
use desk_mobile_sound::Route;
use desk_voice::extract::Extractor;
use desk_voice::only::{Status, Why, decide};
use desk_voice::personal::{Judge, Personal, Thresholds};
use desk_voice::room::{Heard, Part, PartHeard, Session, Verdict};
use desk_voice::voiceprint::sample::{clearest, wav};
use desk_voice::voiceprint::{Cohort, Embedder, Embedding, Enrolment, Speakers, Step, Voiceprint};
use eyre::{Result, eyre};
use serde::{Deserialize, Serialize};
use tokio::sync::watch;
use tokio::task::spawn_blocking;

pub use self::setup::{Setup, Spot};
use crate::shell::Knows;
use crate::sound::SharedSound;
use crate::view::Everyone;
use record::records;

/// How long each passage is recorded, in seconds.
const STEP_SECONDS: f32 = 25.0;
/// What the voice is separated on, besides what transcribes and speaks.
const THREADS: i32 = 1;

/// What the voice is told from others by.
#[derive(Serialize, Deserialize)]
struct Voice {
    print: Voiceprint,
    /// The clearest stretch of it, for taking others out of what is heard.
    sample: Vec<f32>,
}

/// What this phone keeps of it.
#[derive(Default, Serialize, Deserialize)]
struct Kept {
    /// The person wants only them to be heard.
    is_wanted: bool,
    spot: Spot,
    voice: Option<Voice>,
}

/// What hears speech in a recording, and voices.
pub trait Tells: Send + Sync + 'static {
    fn hears(&self, samples: &[f32], rate: u32) -> Result<Heard>;
    fn speakers(&self) -> Arc<dyn Speakers>;
}

/// The models that do.
pub struct Models {
    embedder: Arc<Embedder>,
    talk: Held,
    _mine: Held,
}

impl Models {
    /// `talk` hears speech, and `mine` knows voices.
    pub fn load(talk: Held, mine: Held) -> Result<Self> {
        Ok(Self {
            embedder: Arc::new(Embedder::new(mine.models())?),
            talk,
            _mine: mine,
        })
    }
}

impl Tells for Models {
    fn hears(&self, samples: &[f32], rate: u32) -> Result<Heard> {
        Heard::of(self.talk.models(), samples, rate)
    }

    fn speakers(&self) -> Arc<dyn Speakers> {
        Arc::clone(&self.embedder) as Arc<dyn Speakers>
    }
}

/// What is recorded so far and not yet made anything of.
#[derive(Default)]
struct Work {
    tells: Option<Arc<dyn Tells>>,
    taught: Enrolment,
    test: Session,
    heard: Option<PartHeard>,
}

/// All of it, for the page: never the voice.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    /// What is kept could be read: not while the phone is locked.
    pub is_read: bool,
    pub is_wanted: bool,
    pub spot: Spot,
    /// When Desk was taught the voice, in seconds since 1970.
    pub taught_at: Option<u64>,
    pub setups: Vec<Tested>,
    /// The passages read so far, of a voice being taught.
    pub steps: Vec<Step>,
    pub test: Option<Test>,
    pub doing: Doing,
}

/// A setup that was tested, and what came of it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tested {
    pub setup: Setup,
    pub made: u64,
    pub verdict: Verdict,
}

/// A test that goes on.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Test {
    pub setup: Option<Setup>,
    pub parts: Vec<Part>,
    pub heard: PartHeard,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Doing {
    #[default]
    Nothing,
    /// The microphone is being turned on.
    Opening,
    Recording {
        seconds: f32,
    },
    /// What was heard is made something of.
    Working,
}

pub struct Mine {
    private: Private,
    /// Where the separator is given the sample, and only while it reads it.
    sample: PathBuf,
    has_models: Box<dyn Fn() -> bool + Send + Sync>,
    /// None until it could be read.
    kept: Mutex<Option<Kept>>,
    work: Mutex<Work>,
    /// What is being done is stopped by each change.
    stop: watch::Sender<u64>,
    doing: watch::Sender<Doing>,
    shown: watch::Sender<Shown>,
    changed: watch::Sender<()>,
}

fn locked<T>(what: &Mutex<T>) -> MutexGuard<'_, T> {
    what.lock().unwrap_or_else(PoisonError::into_inner)
}

fn now() -> u64 {
    let since = SystemTime::now().duration_since(UNIX_EPOCH);
    since.map_or(0, |since| since.as_secs())
}

/// What is told of `why`, and what of it is logged: never what was heard.
fn failed(why: impl std::fmt::Display) -> String {
    tracing::warn!(error = %why, "the person's voice couldn't be worked with");
    "Something went wrong with what was recorded. Try it again.".to_owned()
}

/// Does nothing any more, however that ended.
struct Busy<'a>(&'a Mine);

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.doing.send_replace(Doing::Nothing);
        self.0.shows();
    }
}

impl Mine {
    /// What `private` keeps of the person's voice. `folder` is where backups
    /// don't look, and `has_models` whether what tells voices apart is here.
    pub fn new(
        private: Private,
        folder: &Path,
        has_models: impl Fn() -> bool + Send + Sync + 'static,
    ) -> Arc<Self> {
        let sample = folder.join("sample.wav");
        removes(&sample);
        let mine = Self {
            private,
            sample,
            has_models: Box::new(has_models),
            kept: Mutex::default(),
            work: Mutex::default(),
            stop: watch::Sender::default(),
            doing: watch::Sender::default(),
            shown: watch::Sender::new(shown(None, &Work::default(), Doing::Nothing)),
            changed: watch::Sender::default(),
        };
        mine.open();
        Arc::new(mine)
    }

    /// Reads what is kept, if that couldn't be done yet: the phone was locked.
    pub fn open(&self) {
        let mut kept = locked(&self.kept);
        if kept.is_some() {
            return;
        }
        match self.private.read() {
            Ok(file) => {
                let read = file.and_then(|file| serde_json::from_str(&file).ok());
                *kept = Some(read.unwrap_or_default());
            }
            Err(why) => tracing::warn!(error = %why, "the person's voice can't be read yet"),
        }
        drop(kept);
        self.changes();
    }

    pub fn shown(&self) -> watch::Receiver<Shown> {
        self.shown.subscribe()
    }

    fn shows(&self) {
        let now = shown(
            locked(&self.kept).as_ref(),
            &locked(&self.work),
            *self.doing.borrow(),
        );
        self.shown.send_if_modified(|shown| {
            let differs = *shown != now;
            *shown = now;
            differs
        });
    }

    fn changes(&self) {
        self.shows();
        self.changed.send_replace(());
    }

    /// Keeps what `change` makes of it, or leaves all as it was.
    fn keeps(&self, change: impl FnOnce(&mut Kept) -> Result<(), String>) -> Result<(), String> {
        let mut kept = locked(&self.kept);
        let kept_now = kept.as_mut().ok_or(words::LOCKED)?;
        let before = serde_json::to_string(kept_now).map_err(failed)?;
        let came = change(kept_now).and_then(|()| {
            let now = serde_json::to_string(kept_now).map_err(failed)?;
            self.private.write(&now)
        });
        if came.is_err() {
            *kept_now = serde_json::from_str(&before).map_err(failed)?;
        }
        drop(kept);
        self.changes();
        came
    }

    pub fn wants(&self, is_wanted: bool) -> Result<(), String> {
        self.keeps(|kept| {
            kept.is_wanted = is_wanted;
            Ok(())
        })
    }

    pub fn is_at(&self, spot: Spot) -> Result<(), String> {
        self.keeps(|kept| {
            kept.spot = spot;
            Ok(())
        })
    }

    /// Turns the microphone off, if it records here. What was recorded before
    /// stays.
    pub fn stop(&self) {
        self.stop.send_modify(|stopped| *stopped += 1);
    }

    /// Lets go of all that was recorded and not made anything of, and of the
    /// models.
    pub fn cancel(&self) {
        self.stop();
        *locked(&self.work) = Work::default();
        self.shows();
    }

    /// Forgets the voice, and every setup that was tested with it.
    pub fn forget(&self) -> Result<(), String> {
        self.cancel();
        removes(&self.sample);
        let mut kept = locked(&self.kept);
        let came = self.private.forget();
        *kept = came.is_ok().then(Kept::default);
        drop(kept);
        self.changes();
        came
    }

    /// The step `step` of teaching, recorded by what `opens` turns on: how many
    /// seconds of speech it had, or what to do about it.
    pub async fn teaches(
        self: &Arc<Self>,
        step: Step,
        opens: impl FnOnce() -> Result<SharedSound, String>,
        loads: impl FnOnce() -> Result<Arc<dyn Tells>, String> + Send + 'static,
    ) -> Result<f32, String> {
        self.hears(STEP_SECONDS, opens, loads, move |work, tells, setup, heard| {
            let (speakers, key) = (tells.speakers(), Some(setup.key()));
            let spans = &heard.spans;
            let came = work.taught.take(&*speakers, step, key, &heard.speech, spans);
            came.map_err(words::refused)
        })
        .await
    }

    /// Makes the voice of the steps taken, in place of the one before it, whose
    /// tests go with it.
    pub async fn learns(self: &Arc<Self>) -> Result<(), String> {
        self.works(|mine, began| {
            let voice = {
                let work = locked(&mine.work);
                let tells = work.tells.as_ref().ok_or(words::NOT_ALL_READ)?;
                let made = work.taught.finish(&*tells.speakers(), now());
                let (print, takes) = made.ok_or(words::NOT_ALL_READ)?;
                let sample = clearest(&print, &takes).ok_or(words::NOT_ALL_READ)?;
                Voice { print, sample }
            };
            mine.keeps(|kept| {
                mine.goes_on(began)?;
                kept.voice = Some(voice);
                kept.is_wanted = true;
                Ok(())
            })?;
            let mut work = locked(&mine.work);
            work.taught = Enrolment::default();
            work.test = Session::default();
            work.heard = None;
            Ok(())
        })
        .await
    }

    /// A part of the test of the setup the phone is in, recorded as
    /// [`teaches`](Self::teaches) does.
    pub async fn listens(
        self: &Arc<Self>,
        part: Part,
        opens: impl FnOnce() -> Result<SharedSound, String>,
        loads: impl FnOnce() -> Result<Arc<dyn Tells>, String> + Send + 'static,
    ) -> Result<(), String> {
        let has_voice = |kept: &Option<Kept>| kept.as_ref().is_some_and(|k| k.voice.is_some());
        if !has_voice(&locked(&self.kept)) {
            return Err(words::NO_VOICE.to_owned());
        }
        self.hears(part.seconds(), opens, loads, move |work, _, setup, heard| {
            work.heard = work.test.takes(&setup.key(), part, heard);
            let went_on = work.heard.as_ref().map(|_| ());
            went_on.ok_or_else(|| words::ANOTHER_SETUP.to_owned())
        })
        .await
    }

    /// What the test comes to, which is kept in place of the one before it of
    /// the same setup.
    pub async fn measures(self: &Arc<Self>) -> Result<(), String> {
        self.works(|mine, began| {
            let (session, tells) = {
                let work = locked(&mine.work);
                (work.test.clone(), work.tells.clone())
            };
            let is_whole = Part::ALL.into_iter().all(|part| session.has(part));
            let tells = tells.filter(|_| is_whole).ok_or(words::NOT_ALL_HEARD)?;
            let print = locked(&mine.kept)
                .as_ref()
                .and_then(|kept| kept.voice.as_ref())
                .map(|voice| voice.print.clone());
            let measured = session.measured(&tells.speakers(), print.as_ref(), now());
            let room = measured.map_err(words::unmeasured)?;
            mine.keeps(|kept| {
                mine.goes_on(began)?;
                let voice = kept.voice.as_mut().ok_or(words::NO_VOICE)?;
                match voice.print.calibrated(room) {
                    true => Ok(()),
                    false => Err(words::CHANGED.to_owned()),
                }
            })?;
            let mut work = locked(&mine.work);
            work.test = Session::default();
            work.heard = None;
            Ok(())
        })
        .await
    }

    /// Says that it is busy until what this gives is dropped; none if it was.
    fn begins(&self, doing: Doing) -> Result<Busy<'_>, String> {
        let is_free = self.doing.send_if_modified(|now| {
            let is_free = *now == Doing::Nothing;
            if is_free {
                *now = doing;
            }
            is_free
        });
        if !is_free {
            return Err(words::BUSY.to_owned());
        }
        self.shows();
        Ok(Busy(self))
    }

    /// Fails once what began at `began` was stopped.
    fn goes_on(&self, began: u64) -> Result<(), String> {
        match *self.stop.borrow() == began {
            true => Ok(()),
            false => Err(words::CANCELLED.to_owned()),
        }
    }

    fn is_doing(&self, doing: Doing) {
        self.doing.send_replace(doing);
        self.shows();
    }

    /// `work`, on a thread it may block, told what [`goes_on`](Self::goes_on)
    /// takes.
    async fn works<T: Send + 'static>(
        self: &Arc<Self>,
        work: impl FnOnce(&Self, u64) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let _busy = self.begins(Doing::Working)?;
        let (mine, began) = (Arc::clone(self), *self.stop.borrow());
        let came = spawn_blocking(move || work(&mine, began)).await;
        came.map_err(failed)?
    }

    /// Records `seconds`, and has `makes` something of it.
    async fn hears<T: Send + 'static>(
        self: &Arc<Self>,
        seconds: f32,
        opens: impl FnOnce() -> Result<SharedSound, String>,
        loads: impl FnOnce() -> Result<Arc<dyn Tells>, String> + Send + 'static,
        makes: impl FnOnce(&mut Work, &dyn Tells, Setup, Heard) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let _busy = self.begins(Doing::Opening)?;
        let mut stop = self.stop.subscribe();
        let began = *stop.borrow_and_update();
        let sound = opens()?;
        let begins = || self.is_doing(Doing::Recording { seconds });
        let recorded = records(&sound, seconds, &mut stop, begins).await?;
        self.is_doing(Doing::Working);
        let mine = Arc::clone(self);
        let came = spawn_blocking(move || {
            let had = locked(&mine.work).tells.clone();
            let tells = had.map_or_else(loads, Ok)?;
            let heard = tells.hears(&recorded.samples, recorded.rate);
            let heard = heard.map_err(failed)?;
            let spot = locked(&mine.kept).as_ref().map(|kept| kept.spot);
            let setup = Setup::of(spot.ok_or(words::LOCKED)?, recorded.route);
            let mut work = locked(&mine.work);
            mine.goes_on(began)?;
            work.tells = Some(Arc::clone(&tells));
            makes(&mut work, &*tells, setup, heard)
        });
        came.await.map_err(failed)?
    }

    /// What tells the person's voice from others' in a conversation, which
    /// `mine` are the models for; none unless they want that and it can be in
    /// some setup.
    pub fn telling(self: &Arc<Self>, mine: Held) -> Option<Telling> {
        let kept = locked(&self.kept);
        let kept = kept.as_ref().filter(|kept| kept.is_wanted)?;
        let voice = kept.voice.as_ref()?;
        let rooms = &voice.print.rooms;
        let is_passed = rooms
            .iter()
            .any(|room| voice.print.calibration(&room.device).is_some());
        is_passed.then(|| Telling {
            mine: Arc::clone(self),
            held: mine,
            centroid: voice.print.centroid(),
            sample: voice.sample.clone(),
        })
    }
}

impl Knows for Mine {
    fn at(&self, route: Route) -> Result<Thresholds, Everyone> {
        let kept = locked(&self.kept);
        let kept = kept.as_ref().ok_or(Everyone::NotTaught)?;
        let key = Setup::of(kept.spot, route).key();
        let print = kept.voice.as_ref().map(|voice| &voice.print);
        match decide(kept.is_wanted, Some(&key), print) {
            (Status::Off, _) => Err(Everyone::Off),
            _ if !(self.has_models)() => Err(Everyone::NoModels),
            (_, Some(plan)) => Ok(plan.thresholds),
            (Status::Paused { why, tried, .. }, _) => Err(match (why, tried) {
                (Why::NoVoiceprint, _) => Everyone::NotTaught,
                (Why::NotTested, None) => Everyone::NotTested,
                (Why::NotTested, Some(_)) => Everyone::NotPassed,
            }),
            (Status::On { .. }, None) => Err(Everyone::NotTested),
        }
    }

    fn changed(&self) -> watch::Receiver<()> {
        self.changed.subscribe()
    }
}

/// What tells the person's voice from others' in one conversation, still to be
/// loaded.
pub struct Telling {
    mine: Arc<Mine>,
    held: Held,
    centroid: Embedding,
    sample: Vec<f32>,
}

impl Telling {
    /// It, and what it needs for as long as it is there.
    pub fn loads(self) -> Result<(Box<dyn Judge>, Held)> {
        let models = self.held.models();
        let extractor = {
            let file = Sample(&self.mine.sample);
            std::fs::write(file.0, wav(&self.sample))?;
            Extractor::voxlock(models, file.0, THREADS)
        };
        let personal = Personal::new(
            Box::new(Embedder::new(models)?),
            self.centroid,
            Cohort::pinned().norm,
            Thresholds::MEASURED,
        );
        let judge = personal.only_extracted(extractor.map_err(|why| eyre!("{why:#}"))?);
        Ok((Box::new(judge), self.held))
    }
}

/// The sample of the voice, on the disk for no longer than this is there.
struct Sample<'a>(&'a Path);

impl Drop for Sample<'_> {
    fn drop(&mut self) {
        removes(self.0);
    }
}

fn removes(file: &Path) {
    match std::fs::remove_file(file) {
        Err(why) if why.kind() != ErrorKind::NotFound => {
            tracing::error!(error = %why, "a sample of the person's voice wasn't removed");
        }
        _ => {}
    }
}

fn shown(kept: Option<&Kept>, work: &Work, doing: Doing) -> Shown {
    let voice = kept.and_then(|kept| kept.voice.as_ref());
    let rooms = voice.map(|voice| voice.print.rooms.as_slice());
    let setups = rooms.unwrap_or_default().iter().filter_map(|room| {
        Some(Tested {
            setup: Setup::read(&room.device)?,
            made: room.made,
            verdict: room.verdict.clone(),
        })
    });
    let parts = Part::ALL.into_iter().filter(|part| work.test.has(*part));
    Shown {
        is_read: kept.is_some(),
        is_wanted: kept.is_some_and(|kept| kept.is_wanted),
        spot: kept.map(|kept| kept.spot).unwrap_or_default(),
        taught_at: voice.map(|voice| voice.print.made),
        setups: setups.collect(),
        steps: work.taught.steps(),
        test: work.heard.clone().map(|heard| Test {
            setup: work.test.device().and_then(Setup::read),
            parts: parts.collect(),
            heard,
        }),
        doing,
    }
}
