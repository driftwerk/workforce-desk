use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tokio::sync::{Notify, mpsc, watch};
use tokio::task::JoinHandle;
use tokio::time::{Instant, sleep_until};
use workforce_phone_link::envelope::Reason;

use crate::known::Known;
use crate::line::{Open, carry};
use crate::meet::{Greeting, Meeting, Met, meet};
use crate::wire::Dial;

const FIRST_WAIT: Duration = Duration::from_secs(1);
const LONGEST_WAIT: Duration = Duration::from_secs(60);
/// How long the relay asks one that came too often to stay away, and one of
/// two that keep taking each other's place.
const TOO_OFTEN: Duration = Duration::from_secs(60);
const TOO_MANY_NEW: Duration = Duration::from_secs(30 * 60);
/// How long a connection lasts before those that failed until then no longer
/// count.
const STEADY: Duration = Duration::from_secs(60);
/// How long a connection may be gone before the person is told why: most
/// come back sooner.
const SETTLE: Duration = Duration::from_secs(5);

/// Deletes everything this phone keeps from the computer, but for what it
/// takes to reach it: whether it's gone.
pub type Erase = Arc<dyn Fn() -> bool + Send + Sync>;

/// How the connection to a computer stands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum State {
    Connecting,
    Online(Greeting),
    /// Tried again by itself. No reason here means that the phone was removed.
    Down(Reason),
    /// This app is too old for the computer: not tried again until asked to.
    UpdatePhone,
    /// The computer's Desk is too old for this app: the same.
    UpdateComputer,
    /// The person removed this phone there. What came from the computer is
    /// erased and the computer knows: nothing follows this.
    Removed,
}

impl State {
    /// Whether nothing changes until the person does something.
    pub(crate) fn settled(&self) -> bool {
        matches!(
            self,
            Self::UpdatePhone | Self::UpdateComputer | Self::Removed
        )
    }
}

#[derive(Debug, Clone)]
pub(crate) struct Now {
    pub(crate) state: State,
    pub(crate) opens: Option<mpsc::Sender<Open>>,
}

impl From<State> for Now {
    fn from(state: State) -> Self {
        Self { state, opens: None }
    }
}

/// One connection kept to a computer. Dropped, it closes.
pub struct Link {
    pub(crate) now: watch::Receiver<Now>,
    wake: Arc<Notify>,
    heard: Arc<AtomicU64>,
    keeps: JoinHandle<()>,
}

impl Drop for Link {
    fn drop(&mut self) {
        self.keeps.abort();
    }
}

impl Link {
    /// Keeps a connection to `known`, on the runtime this is called on.
    /// `removed` is whether it has already said that it removed this phone.
    pub fn keep(known: Known, dial: Dial, erase: Erase, removed: bool) -> Self {
        let (said, now) = watch::channel(State::Connecting.into());
        let wake = Arc::new(Notify::new());
        let heard = Arc::<AtomicU64>::default();
        let keeps = keep(
            known,
            dial,
            erase,
            removed,
            said,
            Arc::clone(&wake),
            Arc::clone(&heard),
        );
        Self {
            now,
            wake,
            heard,
            keeps: tokio::spawn(keeps),
        }
    }

    pub fn state(&self) -> State {
        self.now.borrow().state.clone()
    }

    /// How many messages came from the computer so far: the same later on means
    /// that nothing at all did.
    pub fn heard(&self) -> u64 {
        self.heard.load(Ordering::Relaxed)
    }

    /// Until the connection there is now has ended, however soon there is
    /// another: at once where there is none.
    pub fn left(&self) -> impl Future<Output = ()> + Send + use<> {
        let mut now = self.now.clone();
        let is_online = matches!(now.borrow_and_update().state, State::Online(_));
        async move {
            // While online, all that is told is that it no longer is.
            if is_online {
                let _ = now.changed().await;
            }
        }
    }

    /// Tells `heard` how it stands, now and at each change, until the link is
    /// gone.
    pub fn follow<F>(&self, mut heard: F) -> impl Future<Output = ()> + Send + use<F>
    where
        F: FnMut(State) + Send + 'static,
    {
        let mut now = self.now.clone();
        async move {
            let mut last = None;
            loop {
                let state = now.borrow_and_update().state.clone();
                if last.as_ref() != Some(&state) {
                    last = Some(state.clone());
                    heard(state);
                }
                if now.changed().await.is_err() {
                    return;
                }
            }
        }
    }

    /// Connects again at once. The phone's clocks stop while it sleeps, so a
    /// connection from before can't be told from one that is long gone.
    pub fn wake(&self) {
        self.wake.notify_one();
    }
}

/// What ended one connection, or kept it from being made.
enum Ended {
    Gone(Reason),
    /// It had been online for so long.
    Left(Reason, Duration),
    /// The relay doesn't let this phone in.
    Refused,
    Settled(State),
    Removed(Meeting),
}

async fn keep(
    known: Known,
    dial: Dial,
    erase: Erase,
    mut removed: bool,
    now: watch::Sender<Now>,
    wake: Arc<Notify>,
    heard: Arc<AtomicU64>,
) {
    let mut tries = 0;
    let mut since = Instant::now();
    loop {
        let ended = tokio::select! {
            ended = connection(&known, &dial, &now, &heard) => ended,
            () = wake.notified() => {
                (tries, since) = (0, Instant::now());
                now.send_replace(State::Connecting.into());
                continue;
            }
        };
        let state = match ended {
            Ended::Gone(reason) => State::Down(reason),
            Ended::Left(reason, lasted) => {
                since = Instant::now();
                now.send_replace(State::Connecting.into());
                if lasted >= STEADY {
                    tries = 0;
                }
                State::Down(reason)
            }
            Ended::Refused if removed && erased(&erase).await => State::Removed,
            Ended::Refused => State::Down(Reason::Refused),
            Ended::Settled(state) => state,
            Ended::Removed(meeting) => {
                removed = true;
                let told = match erased(&erase).await {
                    true => meeting.erased().await,
                    false => Err(Reason::Unavailable),
                };
                told.map_or_else(State::Down, |()| State::Removed)
            }
        };
        if state == State::Removed {
            now.send_replace(state.into());
            return;
        }
        tracing::debug!(?state, tries, "a computer's connection ended");
        tokio::select! {
            () = wait(state, tries, since + SETTLE, &now) => tries += 1,
            () = wake.notified() => {
                (tries, since) = (0, Instant::now());
                now.send_replace(State::Connecting.into());
            }
        }
    }
}

async fn erased(erase: &Erase) -> bool {
    let erase = Arc::clone(erase);
    let gone = tokio::task::spawn_blocking(move || erase()).await;
    let gone = matches!(gone, Ok(true));
    if !gone {
        tracing::error!("what was kept of a computer couldn't be deleted");
    }
    gone
}

/// Waits until it is worth trying again, having told the person how it stands
/// once it has been so until `told_at`.
async fn wait(state: State, tries: u32, told_at: Instant, now: &watch::Sender<Now>) {
    if state.settled() {
        now.send_replace(state.into());
        return std::future::pending().await;
    }
    // Up to a quarter more, so that phones a relay dropped together don't come
    // back together.
    let again_at = Instant::now() + pause(&state, tries).mul_f64(rand::random_range(1.0..=1.25));
    if told_at <= again_at {
        sleep_until(told_at).await;
        now.send_replace(state.into());
    }
    sleep_until(again_at).await;
}

/// The least to wait after `state` ended the last of `tries`: a second, twice
/// as long each time up to a minute, and no less than the relay asks for.
fn pause(state: &State, tries: u32) -> Duration {
    let asked = match state {
        State::Down(Reason::TooMany | Reason::Replaced) => TOO_OFTEN,
        State::Down(Reason::TooManyNew) => TOO_MANY_NEW,
        _ => Duration::ZERO,
    };
    FIRST_WAIT
        .saturating_mul(1 << tries.min(6))
        .min(LONGEST_WAIT)
        .max(asked)
}

async fn connection(
    known: &Known,
    dial: &Dial,
    now: &watch::Sender<Now>,
    heard: &AtomicU64,
) -> Ended {
    match meet(known, dial).await {
        Ok(Met::Ready(meeting, greeting, _)) => {
            let (opens, opened) = mpsc::channel(1);
            let from = Instant::now();
            now.send_replace(Now {
                state: State::Online(greeting),
                opens: Some(opens),
            });
            let (link, way) = meeting.into_parts();
            let reason = carry(link, way, opened, heard).await;
            Ended::Left(reason, from.elapsed())
        }
        Ok(Met::Removed(meeting)) => Ended::Removed(meeting),
        Ok(Met::UpdatePhone) | Err(Reason::UpdatePhone) => Ended::Settled(State::UpdatePhone),
        Ok(Met::UpdateComputer) | Err(Reason::UpdateComputer) => {
            Ended::Settled(State::UpdateComputer)
        }
        Ok(Met::Declined) => Ended::Gone(Reason::Refused),
        Err(Reason::Refused) => Ended::Refused,
        Err(reason) => Ended::Gone(reason),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_wait_is_longer_each_time_and_never_less_than_the_relay_asks() {
        let after = |reason, tries| pause(&State::Down(reason), tries).as_secs();
        let waits = [0, 1, 2, 5, 6, 40].map(|tries| after(Reason::Lost, tries));
        assert_eq!(waits, [1, 2, 4, 32, 60, 60]);
        assert_eq!(after(Reason::TooMany, 0), 60);
        assert_eq!(after(Reason::Replaced, 3), 60);
        assert_eq!(after(Reason::TooManyNew, 0), 1_800);
    }
}
