use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use desk_mobile_core::{Unreadable, Vault};
use desk_mobile_sound::State;
use desk_voice::models::SPEAKER;
use desk_voice::reading::COMMANDS;
use desk_voice::resample::SPEECH_RATE;
use tokio::task::JoinHandle;
use tokio::time::{sleep, timeout};
use zeroize::Zeroizing;

use super::*;
use crate::scripted::{LOUD, Phone, paused, running, running_by};
use crate::sound::Sound;

#[derive(Clone, Default)]
struct Keychain {
    items: Arc<Mutex<HashMap<String, Vec<u8>>>>,
    is_locked: Arc<AtomicBool>,
}

impl Vault for Keychain {
    fn read(&self, name: &str) -> Result<Option<Zeroizing<Vec<u8>>>, Unreadable> {
        match self.is_locked.load(Ordering::SeqCst) {
            true => Err(Unreadable("locked".into())),
            false => Ok(locked(&self.items).get(name).cloned().map(Zeroizing::new)),
        }
    }

    fn write(&self, name: &str, value: &[u8]) -> Result<(), Unreadable> {
        locked(&self.items).insert(name.into(), value.into());
        Ok(())
    }

    fn delete(&self, name: &str) -> Result<(), Unreadable> {
        locked(&self.items).remove(name);
        Ok(())
    }
}

/// A voice is how loud it is, and all that is loud is speech.
struct ByLoudness;

impl Speakers for ByLoudness {
    fn model(&self) -> &str {
        SPEAKER.id
    }

    fn embed(&self, samples: &[f32]) -> Option<Embedding> {
        let mean = samples.iter().sum::<f32>() / samples.len().max(1) as f32;
        Embedding::new(vec![mean.cos(), mean.sin()])
    }
}

impl Tells for ByLoudness {
    fn hears(&self, samples: &[f32], rate: u32) -> Result<Heard> {
        assert_eq!(rate, SPEECH_RATE);
        let is_loud = |sample: &f32| *sample > LOUD / 10.0;
        let from = samples.iter().position(is_loud).unwrap_or(samples.len());
        let to = samples.iter().rposition(is_loud).map_or(from, |at| at + 1);
        let spans = (from < to).then_some(from..to).into_iter().collect();
        let speech = samples.to_vec();
        Ok(Heard { speech, spans })
    }

    fn speakers(&self) -> Arc<dyn Speakers> {
        Arc::new(Self)
    }

    fn comes_through(
        &self,
        _: &Voice,
        _: Thresholds,
        _: &SampleFile,
        speech: &[f32],
        goes_on: &dyn Fn() -> bool,
    ) -> Result<String> {
        assert!(goes_on());
        let is_heard = speech.iter().any(|sample| *sample > LOUD * 2.0);
        Ok(match is_heard {
            true => COMMANDS.join(" "),
            false => String::new(),
        })
    }
}

struct Test {
    mine: Arc<Mine>,
    vault: Keychain,
    phone: Arc<Phone>,
    folder: tempfile::TempDir,
}

fn of(vault: &Keychain, folder: &Path) -> Arc<Mine> {
    let private = Private::new(Box::new(vault.clone()), "voice", folder.join("voice"));
    Mine::new(private, folder, creates, || true)
}

fn creates(file: &Path) -> Result<(), String> {
    let made = std::fs::File::create(file);
    made.map(drop).map_err(|why| why.to_string())
}

/// Waits for `is`.
async fn until(is: impl Fn() -> bool) {
    let waits = async {
        while !is() {
            sleep(Duration::from_millis(2)).await;
        }
    };
    let came = timeout(Duration::from_secs(10), waits).await;
    came.expect("it never came to that");
}

impl Test {
    fn new() -> Self {
        let (vault, folder) = (Keychain::default(), tempfile::tempdir().unwrap());
        Self {
            mine: of(&vault, folder.path()),
            vault,
            phone: Phone::new(),
            folder,
        }
    }

    fn shown(&self) -> Shown {
        self.mine.shown().borrow().clone()
    }

    fn opens(&self) -> impl FnOnce() -> Result<SharedSound, String> + Send + use<> {
        let phone = self.phone.clone();
        move || {
            phone.is(running());
            Ok(phone)
        }
    }

    fn begins_step(&self, step: Step) -> JoinHandle<Result<f32, String>> {
        let (mine, opens) = (Arc::clone(&self.mine), self.opens());
        tokio::spawn(async move { mine.teaches(step, opens, || Ok(Arc::new(ByLoudness))).await })
    }

    fn begins_part(&self, part: Part) -> JoinHandle<Result<(), String>> {
        let (mine, opens) = (Arc::clone(&self.mine), self.opens());
        tokio::spawn(async move { mine.listens(part, opens, || Ok(Arc::new(ByLoudness))).await })
    }

    async fn is_recording(&self) {
        until(|| matches!(self.shown().doing, Doing::Recording { .. })).await;
    }

    /// The person reads for all but the first seconds.
    async fn reads(&self, level: f32) {
        self.is_recording().await;
        self.phone.hears(0.0, Duration::from_secs(5));
        self.phone.hears(level, Duration::from_secs(90));
    }

    async fn steps(&self, step: Step, level: f32) -> Result<f32, String> {
        let came = self.begins_step(step);
        self.reads(level).await;
        came.await.unwrap()
    }

    async fn learns(&self) {
        for step in Step::ALL.into_iter().filter(|step| !step.optional()) {
            assert_eq!(self.steps(step, LOUD).await, Ok(20.0));
        }
        assert_eq!(self.mine.learns().await, Ok(()));
    }

    /// `setup` was tested, and `passed`.
    fn tested(&self, setup: Setup, passed: bool) {
        self.came_to(setup, |room| Verdict { passed, ..room });
    }

    /// `setup` passed its test, which comes to what `makes` of that.
    fn came_to(&self, setup: Setup, makes: impl FnOnce(Verdict) -> Verdict) {
        let keeps = self.mine.keeps(|kept| {
            let print = &mut kept.voice.as_mut().unwrap().print;
            let mut room = passed(setup, print);
            room.verdict = makes(room.verdict);
            assert!(print.calibrated(room));
            Ok(())
        });
        keeps.unwrap();
    }
}

/// A test of `setup` with the voice of `print` that passed.
fn passed(setup: Setup, print: &Voiceprint) -> Calibration {
    let counted = desk_voice::room::Counted {
        errors: 0,
        trials: 120,
        upper: 0.02,
    };
    Calibration {
        device: setup.key(),
        made: 5,
        centroid: print.centroid(),
        thresholds: Thresholds::MEASURED,
        verdict: Verdict {
            passed: true,
            missed: counted,
            accepted: counted,
            missed_short: counted,
            accepted_short: counted,
            room_voices: 0,
            reference_voices: 0,
            overlap: None,
            room_level: None,
            speech_above_room: None,
            lost: None,
            wrong: None,
        },
    }
}

#[tokio::test]
async fn a_voice_is_taught_kept_and_forgotten() {
    let test = Test::new();
    assert_eq!(test.mine.learns().await, Err(words::NOT_ALL_READ.into()));
    test.learns().await;
    assert!(locked(&test.mine.work).tells.is_none());
    let shown = test.shown();
    assert!(shown.taught_at.is_some() && shown.is_wanted && shown.steps.is_empty());
    assert_eq!(
        test.mine.at(Route::Phone, Mode::Standard),
        Err(Everyone::NotTested)
    );

    let again = of(&test.vault, test.folder.path());
    let kept = Shown {
        mode: None,
        ..shown
    };
    assert_eq!(*again.shown().borrow(), kept);
    test.mine.forget().unwrap();
    assert_eq!(test.shown().taught_at, None);
    assert_eq!(
        test.mine.at(Route::Phone, Mode::Standard),
        Err(Everyone::Off)
    );
    let left = std::fs::read_dir(test.folder.path()).unwrap();
    assert_eq!(left.count(), 0);
    assert!(locked(&test.vault.items).is_empty());
}

#[tokio::test]
async fn the_page_is_told_nothing_of_the_voice_itself() {
    let test = Test::new();
    test.learns().await;
    test.tested(Setup::of(Spot::Hand, Route::Phone, Mode::Standard), true);
    let shown = serde_json::to_value(test.shown()).unwrap();
    let mut keys: Vec<_> = shown.as_object().unwrap().keys().cloned().collect();
    keys.sort();
    let told = [
        "doing", "isLost", "isRead", "isWanted", "mode", "setups", "spot", "steps", "taughtAt",
        "test",
    ];
    assert_eq!(keys, told);
    let setup = &shown["setups"][0];
    assert_eq!(
        setup["setup"],
        serde_json::json!({ "spot": "hand", "route": "phone", "mode": "standard" })
    );
    assert!(setup.get("centroid").is_none() && setup.get("thresholds").is_none());
}

#[tokio::test]
async fn a_passage_that_wont_do_is_read_again_and_the_microphone_is_off_after_each() {
    let test = Test::new();
    let silent = test.steps(Step::QuietClose, 0.0).await;
    assert_eq!(
        silent,
        Err("Desk heard no speech. Read the passage again.".into())
    );
    assert_eq!(*test.phone.state().borrow(), State::Off);
    assert_eq!(test.shown().doing, Doing::Nothing);
    assert_eq!(test.steps(Step::QuietClose, LOUD).await, Ok(20.0));
    assert_eq!(test.shown().steps, [Step::QuietClose]);
    let another = test.steps(Step::QuietFar, 1.0 + LOUD * 3.0).await;
    assert!(another.is_err());
    assert_eq!(test.shown().steps, [Step::QuietClose]);
}

#[tokio::test]
async fn a_recording_ends_as_it_is_stopped_and_as_the_sound_goes() {
    let test = Test::new();
    let came = test.begins_step(Step::QuietClose);
    test.is_recording().await;
    let second = test.begins_step(Step::QuietFar).await.unwrap();
    assert_eq!(second, Err(words::BUSY.into()));
    test.mine.stop();
    assert_eq!(came.await.unwrap(), Err(words::CANCELLED.into()));
    assert_eq!(*test.phone.state().borrow(), State::Off);

    let ends = [
        (paused(), words::TAKEN),
        (
            running_by(Route::Bluetooth, Mode::Without),
            words::ANOTHER_WAY,
        ),
    ];
    for (state, says) in ends {
        let came = test.begins_step(Step::QuietClose);
        test.is_recording().await;
        test.phone.is(state);
        assert_eq!(came.await.unwrap(), Err(says.into()));
        assert_eq!(*test.phone.state().borrow(), State::Off);
    }
    assert_eq!(test.shown().steps, []);
}

#[tokio::test]
async fn a_recording_goes_by_one_microphone_mode_once_it_is_known() {
    let test = Test::new();
    let isolated = running_by(Route::Phone, Mode::VoiceIsolation);
    let came = test.begins_step(Step::QuietClose);
    test.is_recording().await;
    test.phone.is(isolated);
    test.reads(LOUD).await;
    assert_eq!(came.await.unwrap(), Ok(20.0));
    assert_eq!(test.shown().mode, Some(Mode::VoiceIsolation));

    let came = test.begins_step(Step::QuietFar);
    test.is_recording().await;
    sleep(Duration::from_millis(2_100)).await;
    test.phone.is(isolated);
    assert_eq!(came.await.unwrap(), Err(words::ANOTHER_WAY.into()));
}

#[tokio::test]
async fn the_person_chooses_a_microphone_mode_while_the_microphone_is_on() {
    let test = Test::new();
    let begins = |by: State| {
        let (mine, phone) = (Arc::clone(&test.mine), test.phone.clone());
        tokio::spawn(async move {
            let opens = || {
                phone.is(by);
                Ok(phone as SharedSound)
            };
            mine.chooses(opens, || {}).await
        })
    };
    let is_choosing = || test.shown().doing == Doing::Choosing;
    let came = begins(running());
    until(is_choosing).await;
    test.phone
        .is(running_by(Route::Phone, Mode::VoiceIsolation));
    assert_eq!(came.await.unwrap(), Ok(()));
    assert_eq!(test.shown().mode, Some(Mode::VoiceIsolation));
    assert_eq!(test.shown().doing, Doing::Nothing);
    assert_eq!(*test.phone.state().borrow(), State::Off);

    let came = begins(running());
    until(is_choosing).await;
    test.mine.stop();
    assert_eq!(came.await.unwrap(), Ok(()));
    assert_eq!(test.shown().mode, Some(Mode::Standard));

    let came = begins(running_by(Route::Bluetooth, Mode::Without));
    assert_eq!(came.await.unwrap(), Err(words::NO_MODES.into()));
    assert_eq!(*test.phone.state().borrow(), State::Off);
}

#[tokio::test]
async fn a_pass_counts_only_where_the_phone_was_tested() {
    let test = Test::new();
    test.learns().await;
    let table = Setup::of(Spot::Table, Route::Phone, Mode::Standard);
    test.tested(table, true);
    assert_eq!(
        test.mine.at(Route::Phone, Mode::Standard),
        Err(Everyone::NotTested)
    );
    test.mine.is_at(Spot::Table).unwrap();
    assert_eq!(
        test.mine.at(Route::Phone, Mode::Standard),
        Ok(Thresholds::MEASURED)
    );
    assert_eq!(
        test.mine.at(Route::Bluetooth, Mode::Without),
        Err(Everyone::NotTested)
    );
    assert_eq!(
        test.mine.at(Route::Phone, Mode::VoiceIsolation),
        Err(Everyone::NotTested)
    );
    test.mine.wants(false).unwrap();
    assert_eq!(
        test.mine.at(Route::Phone, Mode::Standard),
        Err(Everyone::Off)
    );
    test.mine.wants(true).unwrap();
    test.tested(table, false);
    assert_eq!(
        test.mine.at(Route::Phone, Mode::Standard),
        Err(Everyone::NotPassed)
    );
    test.tested(table, true);
    test.learns().await;
    assert_eq!(
        test.mine.at(Route::Phone, Mode::Standard),
        Err(Everyone::NotTested)
    );
}

#[tokio::test]
async fn a_test_needs_every_part_and_is_kept_whatever_it_comes_to() {
    let test = Test::new();
    let no_voice = test.begins_part(Part::Quiet).await.unwrap();
    assert_eq!(no_voice, Err(words::NO_VOICE.into()));
    test.learns().await;
    for part in Part::ALL {
        assert_eq!(test.mine.measures().await, Err(words::NOT_ALL_HEARD.into()));
        let came = test.begins_part(part);
        test.reads(LOUD).await;
        assert_eq!(came.await.unwrap(), Ok(()));
        let shown = test.shown().test.unwrap();
        assert_eq!(shown.parts.last(), Some(&part));
        assert_eq!(
            shown.setup,
            Some(Setup::of(Spot::Hand, Route::Phone, Mode::Standard))
        );
        let is_asked_for = shown.heard.next == Some(Part::Read) && shown.heard.more > 0;
        assert_eq!(is_asked_for, part.is_read());
    }
    assert!(locked(&test.mine.work).tells.is_some());
    assert_eq!(test.mine.measures().await, Ok(()));
    assert!(locked(&test.mine.work).tells.is_none());
    let shown = test.shown();
    assert!(shown.test.is_none());
    assert!(
        !shown.setups[0].verdict.passed,
        "it was read far too little"
    );
    assert_eq!(
        test.mine.at(Route::Phone, Mode::Standard),
        Err(Everyone::NotPassed)
    );
}

/// Voices are told apart where it passed; what a conversation makes of what the
/// person says is another matter.
#[tokio::test]
async fn a_setup_that_loses_what_the_person_says_doesnt_pass() {
    let test = Test::new();
    test.learns().await;
    let voice = locked(&test.mine.kept)
        .as_ref()
        .and_then(|kept| kept.voice.clone());
    let voice = voice.unwrap();
    let hand = Setup::of(Spot::Hand, Route::Phone, Mode::Standard);
    let tries = |levels: [f32; 2], began| {
        let mut session = Session::default();
        for (part, level) in [Part::Read, Part::ReadOverMusic].into_iter().zip(levels) {
            let speech = vec![level; 90 * SPEECH_RATE as usize];
            let spans = Vec::new();
            session.takes("here", part, Heard { speech, spans });
        }
        let room = passed(hand, &voice.print);
        test.mine.tries(room, &session, &ByLoudness, &voice, began)
    };
    let began = *test.mine.stop.borrow();
    let came = tries([1.0, 1.0], began).unwrap().verdict;
    assert!(came.passed && came.lost.is_some_and(|lost| lost.errors == 0));
    let lost = tries([1.0, 0.0], began).unwrap().verdict;
    assert!(!lost.passed);
    test.came_to(hand, |_| lost);
    assert_eq!(
        test.mine.at(Route::Phone, Mode::Standard),
        Err(Everyone::LosesThem)
    );
    test.mine.makes_way();
    assert_eq!(
        tries([1.0, 1.0], began).err(),
        Some(words::CANCELLED.to_owned())
    );
}

#[tokio::test]
async fn a_test_of_two_setups_is_of_neither() {
    let test = Test::new();
    test.learns().await;
    for (spot, comes_to) in [
        (Spot::Hand, Ok(())),
        (Spot::Table, Err(words::ANOTHER_SETUP.to_owned())),
        (Spot::Table, Ok(())),
    ] {
        test.mine.is_at(spot).unwrap();
        let came = test.begins_part(Part::Quiet);
        test.reads(LOUD).await;
        assert_eq!(came.await.unwrap(), comes_to);
    }
}

#[test]
fn a_locked_phone_neither_forgets_the_voice_nor_says_there_is_none() {
    let (vault, folder) = (Keychain::default(), tempfile::tempdir().unwrap());
    of(&vault, folder.path()).wants(true).unwrap();
    std::fs::write(folder.path().join("sample.wav"), "left").unwrap();
    vault.is_locked.store(true, Ordering::SeqCst);
    let mine = of(&vault, folder.path());
    assert!(!folder.path().join("sample.wav").exists());
    assert!(!mine.shown().borrow().is_read);
    assert_eq!(mine.wants(false), Err(words::LOCKED.into()));
    vault.is_locked.store(false, Ordering::SeqCst);
    mine.open();
    assert!(mine.shown().borrow().is_read && mine.shown().borrow().is_wanted);
}

#[test]
fn a_voice_that_cant_be_read_any_more_is_told_of_until_another_is_there() {
    let (vault, folder) = (Keychain::default(), tempfile::tempdir().unwrap());
    let is_lost = || of(&vault, folder.path()).shown().borrow().is_lost;
    assert!(!is_lost(), "there was none");
    of(&vault, folder.path()).wants(true).unwrap();
    assert!(!is_lost());
    locked(&vault.items).clear();
    assert!(is_lost());
    of(&vault, folder.path()).is_at(Spot::Car).unwrap();
    assert!(is_lost());
    of(&vault, folder.path()).forget().unwrap();
    assert!(!is_lost());
}

#[test]
fn the_sample_is_on_the_disk_only_while_it_is_read() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("sample.wav");
    let file = SampleFile::new(path.clone(), creates);
    let read = file.lends(&[0.5; 100], |path| Ok(std::fs::read(path)?));
    assert_eq!(
        read.unwrap(),
        desk_voice::voiceprint::sample::wav(&[0.5; 100])
    );
    assert!(!path.exists());
    let failed = file.lends(&[0.5; 100], |path| {
        assert!(path.exists());
        Err::<(), _>(eyre::eyre!("no"))
    });
    assert!(failed.is_err() && !path.exists());

    let unprotected = SampleFile::new(path.clone(), |_| Err("locked".into()));
    assert!(unprotected.lends(&[0.5], |_| Ok(())).is_err());
    assert!(!path.exists());
}
