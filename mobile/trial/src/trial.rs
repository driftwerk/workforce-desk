use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use desk_voice::Models;
use desk_voice::models::{ASR, ASR_MULTI, Model, SPEAKER, TTS, VAD, VOXLOCK};
use eyre::{Result, eyre};
use serde::{Deserialize, Serialize};
use tokio::sync::watch;

use crate::bench::Bench;
use crate::notes::Notes;
use crate::phone::Phone;
use crate::sound::{self, Plan};
use crate::speed;

const MODELS: [&Model; 6] = [&VAD, &TTS, &ASR, &SPEAKER, &VOXLOCK, &ASR_MULTI];

/// What the trial does, one at a time.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Run {
    Fetch,
    Speed,
    Sound,
}

/// What the page shows of the trial.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    /// What the models it lacks take to fetch, in bytes: none once they are
    /// all here.
    pub missing: u64,
    pub running: Option<Run>,
    /// How much of the models is fetched, in bytes.
    pub fetched: u64,
    /// Why the models couldn't be fetched, or removed.
    pub problem: Option<String>,
    /// What each measured.
    pub speed: String,
    pub sound: String,
}

pub struct Trial {
    folder: PathBuf,
    models: Models,
    phone: Arc<dyn Phone>,
    plan: Plan,
    shown: watch::Sender<Shown>,
    /// Stops what is running.
    stop: Mutex<Arc<AtomicBool>>,
}

impl Trial {
    /// The trial kept in `folder`, which exists.
    pub fn new(folder: PathBuf, phone: Arc<dyn Phone>, plan: Plan) -> Self {
        let models = Models::new(folder.join("models"));
        let shown = Shown {
            missing: missing(&models),
            running: None,
            fetched: 0,
            problem: None,
            speed: Notes::at(folder.join(SPEED)).read(),
            sound: Notes::at(folder.join(SOUND)).read(),
        };
        Self {
            folder,
            models,
            phone,
            plan,
            shown: watch::Sender::new(shown),
            stop: Mutex::default(),
        }
    }

    pub fn shown(&self) -> watch::Receiver<Shown> {
        self.shown.subscribe()
    }

    /// Starts `run` on a thread of its own, on the phone called `phone`.
    /// Refused while another runs.
    pub fn start(self: &Arc<Self>, run: Run, phone: &str) -> Result<(), String> {
        self.claim(run)?;
        let stop = Arc::<AtomicBool>::default();
        *self.stop.lock().unwrap_or_else(PoisonError::into_inner) = Arc::clone(&stop);
        let (trial, phone) = (Arc::clone(self), phone.to_string());
        std::thread::Builder::new()
            .name("voice-trial".into())
            .spawn(move || {
                trial.go(run, &phone, stop);
                trial.shown.send_modify(|shown| {
                    shown.running = None;
                    shown.missing = missing(&trial.models);
                });
            })
            .map(drop)
            .map_err(|why| {
                self.shown.send_modify(|shown| shown.running = None);
                why.to_string()
            })
    }

    pub fn stop(&self) {
        self.stop
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .store(true, Ordering::Relaxed);
    }

    /// Removes the models from the phone, but not what was measured.
    pub fn remove_models(&self) -> Result<(), String> {
        if self.shown.borrow().running.is_some() {
            return Err(BUSY.into());
        }
        let removed = std::fs::remove_dir_all(self.folder.join("models"));
        self.shown.send_modify(|shown| {
            shown.missing = missing(&self.models);
            shown.fetched = 0;
        });
        removed.map_err(|why| why.to_string())
    }

    fn claim(&self, run: Run) -> Result<(), String> {
        let mut refused = None;
        self.shown.send_modify(|shown| {
            refused = if shown.running.is_some() {
                Some(BUSY)
            } else if run != Run::Fetch && shown.missing > 0 {
                Some("The voice models aren't on this phone yet.")
            } else {
                shown.running = Some(run);
                shown.problem = None;
                None
            };
        });
        refused.map_or(Ok(()), |why| Err(why.into()))
    }

    fn go(self: &Arc<Self>, run: Run, phone: &str, stop: Arc<AtomicBool>) {
        let (name, kept, title): (_, fn(&mut Shown) -> &mut String, _) = match run {
            Run::Fetch => return self.fetch(&stop),
            Run::Speed => (SPEED, |shown| &mut shown.speed, "Speed of the voice models"),
            Run::Sound => (SOUND, |shown| &mut shown.sound, "Sound test"),
        };
        let notes = Notes::at(self.folder.join(name));
        notes.clear();
        self.shown.send_modify(|shown| kept(shown).clear());
        let show = move |shown: &watch::Sender<Shown>, line: String| {
            shown.send_modify(|shown| kept(shown).push_str(&line));
        };
        let says = {
            let (trial, notes) = (Arc::clone(self), notes.clone());
            Arc::new(move |line: String| show(&trial.shown, notes.add(&line)))
        };
        let bench = Bench::new(
            self.models.clone(),
            Arc::clone(&self.phone),
            self.folder.clone(),
            stop,
            says,
        );
        let measured = caught(|| {
            bench.say(format!("{title}\n{phone}, {}", self.phone.about()?));
            match run {
                Run::Sound => sound::run(&bench, &self.plan),
                Run::Fetch | Run::Speed => speed::run(&bench),
            }
        });
        let how = match measured {
            _ if bench.stopped() => "stopped by hand".into(),
            Ok(()) => "finished".into(),
            Err(why) => format!("FAILED: {why:#}"),
        };
        show(&self.shown, notes.end(&how));
    }

    fn fetch(&self, stop: &AtomicBool) {
        self.shown.send_modify(|shown| shown.fetched = 0);
        let fetched = caught(|| {
            self.models.ensure(&MODELS, stop, &mut |progress| {
                // Said each hundredth: the page draws it, and is told of each.
                let step = (progress.total / 100).max(1);
                self.shown.send_if_modified(|shown| {
                    let moved = progress.done / step != shown.fetched / step;
                    if moved {
                        shown.fetched = progress.done;
                    }
                    moved
                });
            })
        });
        if let Err(why) = fetched
            && !stop.load(Ordering::Relaxed)
        {
            tracing::warn!(error = %why, "the voice models couldn't be fetched");
            self.shown
                .send_modify(|shown| shown.problem = Some(format!("{why:#}")));
        }
    }
}

const SPEED: &str = "speed.txt";
const SOUND: &str = "sound.txt";
const BUSY: &str = "The trial is still running.";

fn missing(models: &Models) -> u64 {
    models.missing(&MODELS).iter().map(|m| m.size()).sum()
}

/// What `work` came to, though it break.
fn caught(work: impl FnOnce() -> Result<()>) -> Result<()> {
    catch_unwind(AssertUnwindSafe(work)).unwrap_or_else(|_| Err(eyre!("it broke")))
}

#[cfg(test)]
mod tests {
    use desk_voice::SharedAudioOut;

    use super::*;
    use crate::phone::{Condition, Hears, Tells};

    struct NoPhone;

    impl Phone for NoPhone {
        fn about(&self) -> Result<String> {
            Ok("iOS 1".into())
        }

        fn condition(&self) -> Result<Condition> {
            Err(eyre!("no phone"))
        }

        fn open(&self, _: Hears, _: Tells) -> Result<SharedAudioOut> {
            Err(eyre!("no phone"))
        }

        fn close(&self) {}
    }

    fn trial(folder: &std::path::Path) -> Arc<Trial> {
        Arc::new(Trial::new(
            folder.to_path_buf(),
            Arc::new(NoPhone),
            Plan::default(),
        ))
    }

    #[test]
    fn it_says_what_there_is_to_fetch_and_measures_nothing_before_it_is_here() {
        let dir = tempfile::tempdir().unwrap();
        let trial = trial(dir.path());
        assert_eq!(trial.shown().borrow().missing, 1_026_281_518);
        assert!(trial.start(Run::Speed, "iPhone").is_err());
        assert_eq!(trial.shown().borrow().running, None);
    }

    #[test]
    fn one_thing_runs_at_a_time() {
        let dir = tempfile::tempdir().unwrap();
        let trial = trial(dir.path());
        trial.claim(Run::Fetch).unwrap();
        assert_eq!(trial.claim(Run::Fetch), Err(BUSY.into()));
        assert_eq!(trial.remove_models(), Err(BUSY.into()));
    }

    #[test]
    fn what_failed_is_kept_with_why_for_the_next_time_the_app_opens() {
        let dir = tempfile::tempdir().unwrap();
        trial(dir.path()).go(Run::Speed, "iPhone 14", Arc::default());
        let shown = trial(dir.path()).shown().borrow().clone();
        assert_eq!(
            shown.speed,
            "Speed of the voice models\niPhone 14, iOS 1\nEnd: FAILED: no phone\n"
        );
        assert_eq!(shown.sound, "");
    }

    #[test]
    fn what_breaks_is_said_rather_than_left_running() {
        assert!(caught(|| panic!("on purpose")).is_err());
    }
}
