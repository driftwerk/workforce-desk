//! The whole trial on the real models, with a phone that isn't there: what it
//! measures is this computer. It fetches about 1 GB.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use desk_mobile_trial::{Condition, Event, Hears, Heat, Phone, Piece, Plan, Run, Tells, Trial};
use desk_voice::resample::Resampler;
use desk_voice::{AudioOut, SharedAudioOut};
use eyre::Result;

const RATE: u32 = 48_000;
const PIECE: Duration = Duration::from_millis(100);

/// What the speaker has yet to play, at the microphone's rate.
type Playing = Arc<Mutex<VecDeque<f32>>>;

/// In a quiet room, its microphone hears its own speaker and nothing else.
#[derive(Default)]
struct Pretend {
    over: Arc<AtomicBool>,
}

struct Speaker(Playing);

impl AudioOut for Speaker {
    fn play(&self, samples: &[f32], rate: u32, done: Box<dyn FnOnce() + Send>) {
        let length = Duration::from_secs_f64(samples.len() as f64 / f64::from(rate));
        let sound = Resampler::new(rate, RATE).process(samples);
        self.0.lock().unwrap().extend(sound);
        std::thread::spawn(move || {
            std::thread::sleep(length);
            done();
        });
    }

    fn stop(&self) {}
}

impl Phone for Pretend {
    fn about(&self) -> Result<String> {
        Ok("no iOS".into())
    }

    fn condition(&self) -> Result<Condition> {
        Ok(Condition::default())
    }

    fn open(&self, hears: Hears, tells: Tells) -> Result<SharedAudioOut> {
        let over = Arc::clone(&self.over);
        let playing = Playing::default();
        let speaker = Speaker(Arc::clone(&playing));
        std::thread::spawn(move || {
            tells(Event::Heat { now: Heat::Fair });
            while !over.load(Ordering::Relaxed) {
                std::thread::sleep(PIECE);
                let samples = {
                    let mut playing = playing.lock().unwrap();
                    (0..RATE / 10)
                        .map(|_| playing.pop_front().unwrap_or_default())
                        .collect()
                };
                let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
                hears(Piece {
                    at: (now - PIECE).as_secs_f64(),
                    rate: RATE,
                    samples,
                });
            }
        });
        Ok(Arc::new(speaker))
    }

    fn close(&self) {
        self.over.store(true, Ordering::Relaxed);
    }
}

#[test]
#[ignore = "fetches the models; run by hand"]
fn everything_is_measured() {
    let dir = tempfile::tempdir().unwrap();
    let plan = Plan {
        length: Duration::from_secs(20),
        every: Duration::from_secs(10),
    };
    let trial = Arc::new(Trial::new(
        dir.path().to_path_buf(),
        Arc::new(Pretend::default()),
        plan,
    ));
    for run in [Run::Fetch, Run::Speed, Run::Sound] {
        trial.start(run, "a computer").unwrap();
        while trial.shown().borrow().running.is_some() {
            std::thread::sleep(PIECE);
        }
        assert_eq!(trial.shown().borrow().problem, None);
    }
    let shown = trial.shown().borrow().clone();
    println!("{}\n{}", shown.speed, shown.sound);
    assert_eq!(shown.missing, 0);
    assert!(shown.speed.ends_with("End: finished\n"));
    assert!(shown.sound.ends_with("End: finished\n"));
    assert_eq!(shown.speed.matches("  Load: ").count(), 7);
    assert_eq!(shown.sound.matches(" round ").count(), 3);
    assert!(!shown.sound.contains("FAILED"));
    assert!(
        shown
            .sound
            .lines()
            .any(|line| line.contains("speech for ") && !line.contains("speech for 0.0 s in 0"))
    );
    trial.remove_models().unwrap();
    assert!(trial.shown().borrow().missing > 0);
}
