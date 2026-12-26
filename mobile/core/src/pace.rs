use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use tokio::time::Instant;

/// How many may come together, and how often another may after them. All day at
/// this pace is less than the computer lets one phone have.
const TOGETHER: u32 = 20;
const ANOTHER_EVERY: Duration = Duration::from_secs(120);

/// Holds the page to a pace for what costs the person money.
pub struct Pace {
    /// Until when what was let through has used it up.
    used_until: Mutex<Instant>,
}

impl Default for Pace {
    fn default() -> Self {
        Self {
            used_until: Mutex::new(Instant::now()),
        }
    }
}

impl Pace {
    /// Whether one more may go now, which counts it.
    pub fn lets(&self) -> bool {
        let now = Instant::now();
        let mut used_until = self
            .used_until
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let next = (*used_until).max(now) + ANOTHER_EVERY;
        let may = next <= now + ANOTHER_EVERY * TOGETHER;
        if may {
            *used_until = next;
        }
        may
    }
}

#[cfg(test)]
mod tests {
    use tokio::time::advance;

    use super::*;

    #[tokio::test(start_paused = true)]
    async fn some_may_come_together_and_then_one_now_and_then() {
        let pace = Pace::default();
        let lets = || (0..100).filter(|_| pace.lets()).count();
        assert_eq!(lets(), 20);
        advance(ANOTHER_EVERY).await;
        assert_eq!(lets(), 1);
        advance(Duration::from_secs(24 * 60 * 60)).await;
        assert_eq!(lets(), 20);
    }
}
