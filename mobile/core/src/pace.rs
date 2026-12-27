use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use tokio::time::Instant;

use crate::asks::Asks;

/// How many may come together, and how often another may after them. All day at
/// this pace is less than the computer lets one phone have.
const TOGETHER: u32 = 40;
const ANOTHER_EVERY: Duration = Duration::from_secs(120);

/// Holds the page to a pace for what costs the person money.
pub struct Pace(Mutex<Used>);

struct Used {
    /// Until when what was let through has used it up.
    until: Instant,
    /// How many voices were looked up and not added since.
    looked_up: u32,
}

impl Default for Pace {
    fn default() -> Self {
        Self(Mutex::new(Used {
            until: Instant::now(),
            looked_up: 0,
        }))
    }
}

impl Pace {
    /// Whether one more may go now, which counts it. To add a voice that was
    /// just looked up always may.
    pub fn lets(&self, asks: Asks) -> bool {
        let now = Instant::now();
        let mut used = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let next = used.until.max(now) + ANOTHER_EVERY;
        let may =
            next <= now + ANOTHER_EVERY * TOGETHER || (asks == Asks::Adds && used.looked_up > 0);
        if may {
            used.until = next;
            used.looked_up = match asks {
                Asks::LooksUp => (used.looked_up + 1).min(TOGETHER),
                Asks::Adds => used.looked_up.saturating_sub(1),
            };
        }
        may
    }
}

#[cfg(test)]
mod tests {
    use tokio::time::advance;

    use super::*;

    fn lets(pace: &Pace, asks: Asks) -> usize {
        (0..100).filter(|_| pace.lets(asks)).count()
    }

    #[tokio::test(start_paused = true)]
    async fn some_may_come_together_and_then_one_now_and_then() {
        let pace = Pace::default();
        assert_eq!(lets(&pace, Asks::LooksUp), 40);
        advance(ANOTHER_EVERY).await;
        assert_eq!(lets(&pace, Asks::LooksUp), 1);
        advance(Duration::from_secs(24 * 60 * 60)).await;
        assert_eq!(lets(&pace, Asks::LooksUp), 40);
    }

    #[tokio::test(start_paused = true)]
    async fn a_voice_that_was_looked_up_may_be_added_and_counts() {
        let pace = Pace::default();
        assert_eq!(lets(&pace, Asks::Adds), 40);
        advance(ANOTHER_EVERY).await;
        assert!(pace.lets(Asks::LooksUp));
        assert_eq!(lets(&pace, Asks::Adds), 1);
        advance(ANOTHER_EVERY).await;
        assert!(!pace.lets(Asks::LooksUp));
        advance(ANOTHER_EVERY).await;
        assert!(pace.lets(Asks::LooksUp));
    }
}
