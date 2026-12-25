use std::sync::mpsc::{RecvTimeoutError, Sender, channel};
use std::thread::JoinHandle;
use std::time::{Duration, SystemTime};

/// How often it is looked at whether the app is running.
const TICK: Duration = Duration::from_secs(1);
/// A tick later than this, and iOS had paused the app.
const LATE: Duration = Duration::from_secs(5);

/// Says each time iOS had paused the app, until dropped.
pub(crate) struct Watch {
    over: Option<Sender<()>>,
    thread: Option<JoinHandle<()>>,
}

impl Watch {
    pub fn new(says: impl Fn(String) + Send + 'static) -> std::io::Result<Self> {
        let (over, rx) = channel();
        let thread = std::thread::Builder::new()
            .name("voice-trial-watch".into())
            .spawn(move || {
                let mut last = SystemTime::now();
                while rx.recv_timeout(TICK) == Err(RecvTimeoutError::Timeout) {
                    let now = SystemTime::now();
                    if let Some(line) = paused(last, now) {
                        says(line);
                    }
                    last = now;
                }
            })?;
        Ok(Self {
            over: Some(over),
            thread: Some(thread),
        })
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        self.over.take();
        if self.thread.take().is_some_and(|t| t.join().is_err()) {
            tracing::error!("the trial's watch broke");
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
        drop(Watch::new(|_| {}).unwrap());
        assert!(started.elapsed() < TICK);
    }
}
