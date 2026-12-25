use std::time::{Duration, SystemTime};

use tokio::time::Instant;

/// How far the two clocks may part without the phone having slept.
const DRIFT: Duration = Duration::from_secs(1);

/// The time, sleep and all. [`Instant`] stands still while a phone sleeps, so
/// how far the date went ahead of it is added. A date that is set forward
/// counts as sleep too, by which something may be given back too early but
/// never sent too late; one that is set back changes nothing.
pub struct Clock {
    date: Box<dyn Fn() -> SystemTime + Send>,
    seen: (Instant, SystemTime),
    slept: Duration,
}

impl Clock {
    pub fn by(date: impl Fn() -> SystemTime + Send + 'static) -> Self {
        Self {
            seen: (Instant::now(), date()),
            date: Box::new(date),
            slept: Duration::ZERO,
        }
    }

    pub fn now(&mut self) -> (Instant, SystemTime) {
        let (instant, date) = (Instant::now(), (self.date)());
        let awake = instant.duration_since(self.seen.0);
        let passed = date.duration_since(self.seen.1).unwrap_or_default();
        let slept = passed.saturating_sub(awake);
        if slept > DRIFT {
            self.slept += slept;
        }
        self.seen = (instant, date);
        (instant + self.slept, date)
    }

    /// When a timer is to wake for what is due at `due` of this clock.
    pub fn timer(&self, due: Instant) -> Instant {
        due.checked_sub(self.slept).unwrap_or(self.seen.0)
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicU64, Ordering};

    use super::*;

    #[tokio::test(start_paused = true)]
    async fn sleep_counts_and_a_date_set_back_doesnt() {
        let began = Instant::now();
        let date = Arc::new(AtomicU64::new(10_000));
        let told = Arc::clone(&date);
        let mut clock = Clock::by(move || {
            SystemTime::UNIX_EPOCH + Duration::from_secs(told.load(Ordering::Relaxed))
        });
        let mut at = |set: u64| {
            date.store(set, Ordering::Relaxed);
            let now = clock.now().0;
            assert_eq!(clock.timer(now), Instant::now());
            (now - began).as_secs()
        };
        tokio::time::advance(Duration::from_secs(5)).await;
        assert_eq!(at(10_005), 5);
        assert_eq!(at(10_605), 605);
        assert_eq!(at(9_000), 605);
        tokio::time::advance(Duration::from_secs(5)).await;
        assert_eq!(at(9_005), 610);
    }
}
