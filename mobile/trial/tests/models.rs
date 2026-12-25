//! The whole trial on the real models, with a phone that isn't there: what it
//! measures is this computer. It fetches about 1 GB.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use desk_mobile_trial::{
    Condition, Event, Hears, Phone, Piece, Plan, Played, Run, Shown, Tells, Trial,
};
use desk_voice::resample::Resampler;
use eyre::{Result, bail};

const RATE: u32 = 48_000;
const PIECE: Duration = Duration::from_millis(100);
/// How long a microphone takes to give more than silence.
const DEAF: Duration = Duration::from_secs(3);

/// How the pretend phone's microphone does.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Microphone {
    /// In a quiet room, it hears its own speaker and a little noise.
    Works,
    /// It stops for good after so long.
    Dies(Duration),
    /// It is never allowed.
    Refused,
}

/// A phone that isn't there. Its microphone gives only silence at first.
struct Pretend {
    microphone: Mutex<Microphone>,
    over: Mutex<Arc<AtomicBool>>,
    /// What the speaker has yet to play, at the microphone's rate.
    playing: Arc<Mutex<VecDeque<f32>>>,
    opened: Mutex<Option<Instant>>,
}

impl Pretend {
    fn new() -> Self {
        Self {
            microphone: Mutex::new(Microphone::Works),
            over: Mutex::default(),
            playing: Arc::default(),
            opened: Mutex::default(),
        }
    }
}

impl Phone for Pretend {
    fn about(&self) -> Result<String> {
        Ok("no iOS".into())
    }

    fn condition(&self) -> Result<Condition> {
        Ok(Condition::default())
    }

    fn open(&self, hears: Hears, tells: Tells) -> Result<()> {
        let microphone = *self.microphone.lock().unwrap();
        if microphone == Microphone::Refused {
            bail!("not allowed");
        }
        let over = Arc::<AtomicBool>::default();
        *self.over.lock().unwrap() = Arc::clone(&over);
        let playing = Arc::clone(&self.playing);
        let opened = Instant::now();
        *self.opened.lock().unwrap() = Some(opened);
        tells(Event::Started {
            why: "at first".into(),
            route: "in nothing, out nothing".into(),
            cancels_echo: false,
        });
        std::thread::spawn(move || {
            let dead = |at: Duration| matches!(microphone, Microphone::Dies(after) if at > after);
            while !over.load(Ordering::Relaxed) && !dead(opened.elapsed()) {
                std::thread::sleep(PIECE);
                let deaf = opened.elapsed() < DEAF;
                let mut playing = playing.lock().unwrap();
                let samples = (0..RATE / 10)
                    .map(|n| {
                        let noise = if n % 2 == 0 { 1e-4 } else { -1e-4 };
                        let heard = playing.pop_front().unwrap_or_default() + noise;
                        if deaf { 0.0 } else { heard }
                    })
                    .collect();
                drop(playing);
                let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
                hears(Piece {
                    at: (now - PIECE).as_secs_f64(),
                    rate: RATE,
                    samples,
                });
            }
        });
        Ok(())
    }

    fn play(&self, samples: &[f32], rate: u32, played: Played) {
        let length = Duration::from_secs_f64(samples.len() as f64 / f64::from(rate));
        let sound = Resampler::new(rate, RATE).process(samples);
        self.playing.lock().unwrap().extend(sound);
        std::thread::spawn(move || {
            std::thread::sleep(length);
            played(true);
        });
    }

    fn close(&self) {
        self.over.lock().unwrap().store(true, Ordering::Relaxed);
    }
}

/// Runs `run` to its end: what is shown then, and when the test was first said
/// to have begun.
fn done(trial: &Arc<Trial>, run: Run) -> (Shown, Option<Instant>) {
    trial.start(run, "a computer", false).unwrap();
    let mut begun = None;
    loop {
        let shown = trial.shown().borrow().clone();
        if begun.is_none() && shown.minutes_left.is_some() {
            begun = Some(Instant::now());
        }
        if shown.running.is_none() {
            return (shown, begun);
        }
        std::thread::sleep(PIECE);
    }
}

#[test]
#[ignore = "fetches the models; run by hand"]
fn everything_is_measured() {
    let dir = tempfile::tempdir().unwrap();
    let plan = Plan {
        length: Duration::from_secs(40),
        every: Duration::from_secs(20),
        microphone: true,
    };
    let phone = Arc::new(Pretend::new());
    let trial = Arc::new(Trial::new(
        dir.path().to_path_buf(),
        Arc::clone(&phone) as Arc<dyn Phone>,
        plan,
    ));
    let (shown, _) = done(&trial, Run::Fetch);
    assert_eq!((shown.problem, shown.missing), (None, 0));

    let (shown, _) = done(&trial, Run::Speed);
    println!("{}", shown.speed);
    assert_eq!(shown.problem, None);
    assert!(shown.speed.ends_with("End: finished\n"));
    assert_eq!(shown.speed.matches("  Load: ").count(), 13);
    for threads in [1, 2, 4] {
        let on = format!("threads: {threads},");
        assert!(shown.speed.matches(&on).count() >= 3, "{on}");
    }
    assert!(shown.speed.contains("gave back "));
    assert!(!shown.speed.contains("DIDN'T WORK"));
    assert!(!shown.speed.contains("NO WORDS"));
    assert!(!shown.speed.contains("found in 0.0 s"));

    let (shown, begun) = done(&trial, Run::Sound);
    println!("{}", shown.sound);
    assert_eq!((shown.problem, shown.minutes_left), (None, None));
    assert!(begun.unwrap() - phone.opened.lock().unwrap().unwrap() >= DEAF);
    assert!(shown.sound.ends_with("End: finished\n"));
    assert_eq!(shown.sound.matches(" round ").count(), 3);
    assert!(shown.sound.contains("Microphone: PASSED"));
    assert!(shown.sound.contains("Rounds: PASSED: 3 of 3"));
    assert!(!shown.sound.contains("NO WORDS"));
    assert!(!shown.sound.contains("NOT PLAYED"));
    let lines = |words: &str, none: &str| {
        shown
            .sound
            .lines()
            .any(|line| line.contains(words) && !line.contains(none))
    };
    assert!(lines("speech for ", "speech for 0.0 s in 0"));
    assert!(lines("VoxLock on ", "VoxLock on 0.0 s"));
    assert!(lines("Voice separation: busy ", "not measured"));
    assert!(shown.sound.matches(" load: ").count() >= 3);
    let earlier = shown.sound;

    *phone.microphone.lock().unwrap() = Microphone::Dies(Duration::from_secs(30));
    let (shown, _) = done(&trial, Run::Sound);
    let dead = shown.sound.strip_prefix(&earlier).unwrap();
    println!("{dead}");
    assert!(dead.contains("Microphone: FAILED"));
    assert!(dead.contains("the microphone has gone quiet"));
    assert!(dead.ends_with("End: finished\n"));

    *phone.microphone.lock().unwrap() = Microphone::Refused;
    let (shown, begun) = done(&trial, Run::Sound);
    assert_eq!(shown.problem.as_deref(), Some("not allowed"));
    assert!(begun.is_none());

    trial.remove().unwrap();
    let shown = trial.shown().borrow().clone();
    assert!(shown.missing > 0 && !shown.holds);
    assert!(!shown.sound.is_empty());
}
