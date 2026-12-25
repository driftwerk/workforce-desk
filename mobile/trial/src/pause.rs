use std::sync::mpsc::{RecvTimeoutError, Sender, channel};
use std::thread::JoinHandle;
use std::time::{Duration, SystemTime};

/// How often it is looked at whether the app is running.
const TICK: Duration = Duration::from_secs(1);
/// A tick later than this, and iOS had paused the app.
const LATE: Duration = Duration::from_secs(5);

/// Does something every so often on a thread of its own, until dropped.
pub(crate) struct Ticks {
    over: Option<Sender<()>>,
    thread: Option<JoinHandle<()>>,
}

impl Ticks {
    pub fn every(each: Duration, mut act: impl FnMut() + Send + 'static) -> std::io::Result<Self> {
        let (over, rx) = channel();
        let thread = std::thread::Builder::new()
            .name("voice-trial-ticks".into())
            .spawn(move || {
                while rx.recv_timeout(each) == Err(RecvTimeoutError::Timeout) {
                    act();
                }
            })?;
        Ok(Self {
            over: Some(over),
            thread: Some(thread),
        })
    }
}

/// Says each time iOS had paused the app, until dropped.
pub(crate) fn pauses(says: impl Fn(String) + Send + 'static) -> std::io::Result<Ticks> {
    let mut last = SystemTime::now();
    Ticks::every(TICK, move || {
        let now = SystemTime::now();
        if let Some(line) = paused(last, now) {
            says(line);
        }
        last = now;
    })
}

impl Drop for Ticks {
    fn drop(&mut self) {
        self.over.take();
        if self.thread.take().is_some_and(|t| t.join().is_err()) {
            tracing::error!("what the trial does every so often broke");
        }
    }
}

/// What is said of two ticks that far apart, if iOS had paused the app.
fn paused(last: SystemTime, now: SystemTime) -> Option<String> {
    let gone = now.duration_since(last).ok()?.checked_sub(TICK)?;
    (gone > LATE).then(|| {
        format!(
            "iOS paused Desk for {:.1} minutes: what was being timed just then doesn't count",
            gone.as_secs_f64() / 60.0
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tick_that_comes_much_too_late_was_a_pause() {
        let last = SystemTime::now();
        assert_eq!(paused(last, last + TICK), None);
        assert_eq!(paused(last, last + Duration::from_secs(5)), None);
        assert_eq!(paused(last, last - TICK), None, "the clock was set back");
        assert!(
            paused(last, last + Duration::from_secs(181))
                .unwrap()
                .starts_with("iOS paused Desk for 3.0 minutes")
        );
    }

    #[test]
    fn it_ends_as_soon_as_it_is_dropped() {
        let started = std::time::Instant::now();
        drop(pauses(|_| {}).unwrap());
        assert!(started.elapsed() < TICK);
    }
}
