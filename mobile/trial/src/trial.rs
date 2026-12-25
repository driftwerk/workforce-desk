use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use desk_voice::Models;
use desk_voice::models::{ASR, ASR_MULTI, Model, SPEAKER, TTS, VAD, VOXLOCK};
use eyre::{Result, eyre};
use serde::{Deserialize, Serialize};
use tokio::sync::watch;

use crate::bench::{Bench, Says};
use crate::notes::Notes;
use crate::pause::Watch;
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
    /// The models would come over mobile data, which the person hasn't allowed.
    pub mobile_data: bool,
    /// Something of the trial is on the phone besides what it measured.
    pub holds: bool,
    /// How many minutes the sound test has left: none until the microphone is
    /// known to work and the test has begun.
    pub minutes_left: Option<u32>,
    /// Why the last thing it did failed.
    pub problem: Option<String>,
    /// What each measured, every time it ran.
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
            mobile_data: false,
            holds: holds(&folder),
            minutes_left: None,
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

    /// Starts `run` on a thread of its own, on the phone called `phone`; models
    /// are fetched over mobile data only if that is `allowed`. Refused while
    /// another runs.
    pub fn start(self: &Arc<Self>, run: Run, phone: &str, allowed: bool) -> Result<(), String> {
        self.claim(run)?;
        let stop = Arc::<AtomicBool>::default();
        *self.stop.lock().unwrap_or_else(PoisonError::into_inner) = Arc::clone(&stop);
        let (trial, phone) = (Arc::clone(self), phone.to_string());
        std::thread::Builder::new()
            .name("voice-trial".into())
            .spawn(move || {
                match run {
                    Run::Fetch => trial.fetch(&stop, allowed),
                    Run::Speed | Run::Sound => trial.measure(run, &phone, stop),
                }
                trial.shown.send_modify(|shown| {
                    shown.running = None;
                    shown.minutes_left = None;
                    shown.missing = missing(&trial.models);
                    shown.holds = holds(&trial.folder);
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

    /// Removes all there is of the trial, but not what was measured.
    pub fn remove(&self) -> Result<(), String> {
        if self.shown.borrow().running.is_some() {
            return Err(BUSY.into());
        }
        let removed = held(&self.folder).try_for_each(|path| {
            if path.is_dir() {
                std::fs::remove_dir_all(path)
            } else {
                std::fs::remove_file(path)
            }
        });
        self.shown.send_modify(|shown| {
            shown.missing = missing(&self.models);
            shown.holds = holds(&self.folder);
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
                shown.mobile_data = false;
                None
            };
        });
        refused.map_or(Ok(()), |why| Err(why.into()))
    }

    fn measure(self: &Arc<Self>, run: Run, phone: &str, stop: Arc<AtomicBool>) {
        let sound = run == Run::Sound;
        let (name, title) = if sound {
            (SOUND, "Sound test")
        } else {
            (SPEED, "Speed of the voice models")
        };
        let notes = Notes::at(self.folder.join(name));
        let show = move |shown: &watch::Sender<Shown>, line: String| {
            shown.send_modify(|shown| {
                let text = if sound {
                    &mut shown.sound
                } else {
                    &mut shown.speed
                };
                text.push_str(&line);
            });
        };
        if !notes.read().is_empty() {
            show(&self.shown, notes.add(""));
        }
        let says: Says = {
            let (trial, notes) = (Arc::clone(self), notes.clone());
            Arc::new(move |line| show(&trial.shown, notes.add(&line)))
        };
        let trial = Arc::clone(self);
        let bench = Bench {
            models: self.models.clone(),
            phone: Arc::clone(&self.phone),
            folder: self.folder.clone(),
            stop,
            says,
            lefts: Arc::new(move |time| trial.left(time)),
            since: Arc::default(),
        };
        let measured = caught(|| {
            bench.say(format!("{title}\n{phone}, {}", self.phone.about()?));
            let noting = bench.clone();
            let _watch = Watch::new(move |line| noting.note(line))?;
            if sound {
                sound::run(&bench, &self.plan)
            } else {
                speed::run(&bench)
            }
        });
        let how = match measured {
            _ if bench.stopped() => "stopped by hand".into(),
            Ok(()) => "finished".into(),
            Err(why) => {
                let why = format!("{why:#}");
                self.shown
                    .send_modify(|shown| shown.problem = Some(why.clone()));
                format!("FAILED: {why}")
            }
        };
        show(&self.shown, notes.end(&how));
        // Last: a locked phone may pause the app once its sound is over.
        if sound {
            self.phone.close();
        }
    }

    fn left(&self, time: Duration) {
        let minutes = Some(time.as_secs().div_ceil(60) as u32);
        self.shown.send_if_modified(|shown| {
            let moved = shown.minutes_left != minutes;
            shown.minutes_left = minutes;
            moved
        });
    }

    /// Whether models may be fetched now. When the phone doesn't say over
    /// what, the person is asked.
    fn may_fetch(&self, allowed: bool) -> bool {
        allowed || self.phone.condition().is_ok_and(|now| !now.mobile_data)
    }

    fn fetch(&self, stop: &AtomicBool, allowed: bool) {
        self.shown.send_modify(|shown| shown.fetched = 0);
        let ask = || {
            stop.store(true, Ordering::Relaxed);
            self.shown.send_modify(|shown| shown.mobile_data = true);
        };
        if !self.may_fetch(allowed) {
            return ask();
        }
        let fetched = caught(|| {
            self.models.ensure(&MODELS, stop, &mut |progress| {
                // Said each hundredth: the page draws it, and is told of each.
                let step = (progress.total / 100).max(1);
                let moved = self.shown.send_if_modified(|shown| {
                    let moved = progress.done / step != shown.fetched / step;
                    if moved {
                        shown.fetched = progress.done;
                    }
                    moved
                });
                if moved && !self.may_fetch(allowed) {
                    ask();
                }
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

/// What the trial keeps in `folder` besides what it measured.
fn held(folder: &Path) -> impl Iterator<Item = PathBuf> {
    std::fs::read_dir(folder)
        .into_iter()
        .flatten()
        .filter_map(|entry| Some(entry.ok()?.path()))
        .filter(|path| !path.ends_with(SPEED) && !path.ends_with(SOUND))
}

fn holds(folder: &Path) -> bool {
    held(folder).next().is_some()
}

fn missing(models: &Models) -> u64 {
    models.missing(&MODELS).iter().map(|m| m.size()).sum()
}

/// What `work` came to, though it break.
fn caught(work: impl FnOnce() -> Result<()>) -> Result<()> {
    catch_unwind(AssertUnwindSafe(work)).unwrap_or_else(|_| Err(eyre!("it broke")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::phone::tests::Bare;
    use crate::phone::{Condition, Hears, Played, Tells};

    fn trial(folder: &Path, phone: impl Phone + 'static) -> Arc<Trial> {
        Arc::new(Trial::new(
            folder.to_path_buf(),
            Arc::new(phone),
            Plan::default(),
        ))
    }

    fn wait(trial: &Trial) -> Shown {
        while trial.shown().borrow().running.is_some() {
            std::thread::sleep(Duration::from_millis(10));
        }
        trial.shown().borrow().clone()
    }

    #[test]
    fn it_says_what_there_is_to_fetch_and_measures_nothing_before_it_is_here() {
        let dir = tempfile::tempdir().unwrap();
        let trial = trial(dir.path(), Bare(None));
        assert_eq!(trial.shown().borrow().missing, 1_026_281_518);
        assert!(trial.start(Run::Speed, "iPhone", false).is_err());
        assert_eq!(trial.shown().borrow().running, None);
    }

    #[test]
    fn one_thing_runs_at_a_time() {
        let dir = tempfile::tempdir().unwrap();
        let trial = trial(dir.path(), Bare(None));
        trial.claim(Run::Fetch).unwrap();
        assert_eq!(trial.claim(Run::Fetch), Err(BUSY.into()));
        assert_eq!(trial.remove(), Err(BUSY.into()));
    }

    #[test]
    fn what_failed_is_shown_and_kept_and_the_next_run_goes_below_it() {
        let dir = tempfile::tempdir().unwrap();
        let once = "Speed of the voice models\niPhone 14, iOS 1\nEnd: FAILED: no phone\n";
        let first = trial(dir.path(), Bare(None));
        first.measure(Run::Speed, "iPhone 14", Arc::default());
        assert_eq!(first.shown().borrow().problem.as_deref(), Some("no phone"));
        let again = trial(dir.path(), Bare(None));
        assert_eq!(again.shown().borrow().speed, once);
        again.measure(Run::Speed, "iPhone 14", Arc::default());
        let twice = format!("{once}\n{once}");
        assert_eq!(again.shown().borrow().speed, twice);
        let kept = trial(dir.path(), Bare(None)).shown().borrow().clone();
        assert_eq!((kept.speed, kept.sound), (twice, String::new()));
    }

    #[test]
    fn what_breaks_is_said_rather_than_left_running() {
        assert!(caught(|| panic!("on purpose")).is_err());
    }

    /// Says what was kept of the sound test as its sound is closed.
    struct Closing(PathBuf, Arc<Mutex<String>>);

    impl Phone for Closing {
        fn about(&self) -> Result<String> {
            Ok("iOS 1".into())
        }

        fn condition(&self) -> Result<Condition> {
            Ok(Condition::default())
        }

        fn open(&self, _: Hears, _: Tells) -> Result<()> {
            Ok(())
        }

        fn play(&self, _: &[f32], _: u32, played: Played) {
            played(false);
        }

        fn close(&self) {
            *self.1.lock().unwrap() = std::fs::read_to_string(&self.0).unwrap();
        }
    }

    #[test]
    fn the_end_is_kept_before_the_sound_closes() {
        let dir = tempfile::tempdir().unwrap();
        let kept = Arc::<Mutex<String>>::default();
        let phone = Closing(dir.path().join(SOUND), Arc::clone(&kept));
        trial(dir.path(), phone).measure(Run::Sound, "iPhone", Arc::default());
        let kept = kept.lock().unwrap();
        assert!(kept.lines().last().unwrap().starts_with("End: "), "{kept}");
    }

    #[test]
    fn mobile_data_is_used_only_once_the_person_says_so() {
        let dir = tempfile::tempdir().unwrap();
        let away = Condition {
            mobile_data: true,
            ..Condition::default()
        };
        for phone in [Bare(Some(away)), Bare(None)] {
            let trial = trial(dir.path(), phone);
            trial.start(Run::Fetch, "iPhone", false).unwrap();
            let shown = wait(&trial);
            assert!(shown.mobile_data);
            assert_eq!((shown.problem, shown.fetched), (None, 0));
            assert!(!dir.path().join("models").exists());
            assert!(trial.may_fetch(true));
        }
        let home = trial(dir.path(), Bare(Some(Condition::default())));
        assert!(home.may_fetch(false));
    }

    #[test]
    fn all_but_what_was_measured_can_be_removed_though_only_part_was_fetched() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!trial(dir.path(), Bare(None)).shown().borrow().holds);
        let part = dir.path().join("models/.some-model.partial");
        std::fs::create_dir_all(&part).unwrap();
        std::fs::write(part.join(".download"), "half").unwrap();
        std::fs::write(dir.path().join("sample.wav"), "a voice").unwrap();
        std::fs::write(dir.path().join(SOUND), "a test\nEnd: finished\n").unwrap();
        let trial = trial(dir.path(), Bare(None));
        assert!(trial.shown().borrow().holds);
        trial.remove().unwrap();
        assert!(!trial.shown().borrow().holds);
        let left: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(left, [SOUND]);
        trial.remove().unwrap();
    }

    #[test]
    fn the_minutes_left_are_counted_down() {
        let dir = tempfile::tempdir().unwrap();
        let trial = trial(dir.path(), Bare(None));
        assert_eq!(trial.shown().borrow().minutes_left, None);
        for (seconds, minutes) in [(900, 15), (841, 15), (840, 14), (1, 1), (0, 0)] {
            trial.left(Duration::from_secs(seconds));
            assert_eq!(trial.shown().borrow().minutes_left, Some(minutes));
        }
    }
}
