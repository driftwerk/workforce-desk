use std::time::Duration;

use tokio::time::Instant;

#[cfg(target_vendor = "apple")]
const COUNTS_SLEEP: rustix::time::ClockId = rustix::time::ClockId::Monotonic;
#[cfg(any(target_os = "linux", target_os = "android"))]
const COUNTS_SLEEP: rustix::time::ClockId = rustix::time::ClockId::Boottime;

/// The time, sleep and all: [`Instant`] stands still on a phone that sleeps.
pub struct Clock {
    /// How long the phone has run, asleep or not.
    ran: Box<dyn Fn() -> Duration + Send>,
    began: (Instant, Duration),
}

impl Default for Clock {
    fn default() -> Self {
        #[cfg(any(target_vendor = "apple", target_os = "linux", target_os = "android"))]
        let ran = || {
            let ran = rustix::time::clock_gettime(COUNTS_SLEEP);
            Duration::try_from(ran).unwrap_or_default()
        };
        // Elsewhere no phone runs it, and what the system calls an instant is
        // near enough.
        #[cfg(not(any(target_vendor = "apple", target_os = "linux", target_os = "android")))]
        let ran = {
            let began = std::time::Instant::now();
            move || began.elapsed()
        };
        Self::by(ran)
    }
}

impl Clock {
    pub fn by(ran: impl Fn() -> Duration + Send + 'static) -> Self {
        Self {
            began: (Instant::now(), ran()),
            ran: Box::new(ran),
        }
    }

    pub fn now(&self) -> Instant {
        let (began, had_run) = self.began;
        began + (self.ran)().saturating_sub(had_run)
    }

    /// When a timer is to wake for what is due at `due` of this clock.
    pub fn timer(&self, due: Instant) -> Instant {
        Instant::now() + due.saturating_duration_since(self.now())
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicU64, Ordering};

    use super::*;

    #[tokio::test(start_paused = true)]
    async fn sleep_counts_and_a_timer_wakes_for_what_is_left() {
        let ran = Arc::new(AtomicU64::new(1000));
        let clock = Clock::by({
            let ran = Arc::clone(&ran);
            move || Duration::from_secs(ran.load(Ordering::Relaxed))
        });
        let began = clock.now();
        ran.store(1600, Ordering::Relaxed);
        assert_eq!(clock.now() - began, Duration::from_secs(600));
        let left = clock.timer(began + Duration::from_secs(605)) - Instant::now();
        assert_eq!(left, Duration::from_secs(5));
        assert_eq!(clock.timer(began), Instant::now());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn the_phones_own_counts_from_when_it_started_sleep_and_all() {
        let uptime = std::fs::read_to_string("/proc/uptime").unwrap();
        let uptime: f64 = uptime.split(' ').next().unwrap().parse().unwrap();
        let ran = (Clock::default().ran)().as_secs_f64();
        assert!((ran - uptime).abs() < 5.0, "{ran} is not {uptime}");
    }
}
