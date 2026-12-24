use std::sync::Arc;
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
    keeps: JoinHandle<()>,
}

impl Drop for Link {
    fn drop(&mut self) {
        self.keeps.abort();
    }
}

impl Link {
    /// Keeps a connection to `known`, on the runtime this is called on.
    pub fn keep(known: Known, dial: Dial, erase: Erase) -> Self {
        let (said, now) = watch::channel(State::Connecting.into());
        let wake = Arc::new(Notify::new());
        let keeps = tokio::spawn(keep(known, dial, erase, said, Arc::clone(&wake)));
        Self { now, wake, keeps }
    }

    pub fn state(&self) -> State {
        self.now.borrow().state.clone()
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
    Settled(State),
    Removed(Meeting),
}

async fn keep(known: Known, dial: Dial, erase: Erase, now: watch::Sender<Now>, wake: Arc<Notify>) {
    let mut tries = 0;
    let mut since = Instant::now();
    loop {
        let ended = tokio::select! {
            ended = connection(&known, &dial, &now) => ended,
            () = wake.notified() => {
                (tries, since) = (0, Instant::now());
                now.send_replace(State::Connecting.into());
                continue;
            }
        };
        if matches!(now.borrow().state, State::Online(_)) {
            (tries, since) = (0, Instant::now());
            now.send_replace(State::Connecting.into());
        }
        let state = match ended {
            Ended::Gone(reason) => State::Down(reason),
            Ended::Settled(state) => state,
            Ended::Removed(meeting) => {
                let erase = Arc::clone(&erase);
                let gone = tokio::task::spawn_blocking(move || erase()).await;
                if matches!(gone, Ok(true)) {
                    if let Err(reason) = meeting.erased().await {
                        tracing::info!(
                            ?reason,
                            "a computer may not know that this phone erased it"
                        );
                    }
                    now.send_replace(State::Removed.into());
                    return;
                }
                tracing::error!("what was kept of a computer couldn't be deleted");
                State::Down(Reason::Unavailable)
            }
        };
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

/// Waits until it is worth trying again, having told the person how it stands
/// once it has been so until `told_at`.
async fn wait(state: State, tries: u32, told_at: Instant, now: &watch::Sender<Now>) {
    if state.settled() {
        now.send_replace(state.into());
        return std::future::pending().await;
    }
    let again_at = Instant::now() + backoff(tries);
    if told_at <= again_at {
        sleep_until(told_at).await;
        now.send_replace(state.into());
    }
    sleep_until(again_at).await;
}

/// A second, twice as long each time up to a minute, and up to a quarter
/// less, so that phones a relay dropped together don't come back together.
fn backoff(tries: u32) -> Duration {
    let whole = FIRST_WAIT
        .saturating_mul(1 << tries.min(6))
        .min(LONGEST_WAIT);
    whole.mul_f64(rand::random_range(0.75..=1.0))
}

async fn connection(known: &Known, dial: &Dial, now: &watch::Sender<Now>) -> Ended {
    match meet(known, dial).await {
        Ok(Met::Ready(meeting, greeting, _)) => {
            let (opens, opened) = mpsc::channel(1);
            now.send_replace(Now {
                state: State::Online(greeting),
                opens: Some(opens),
            });
            let (link, way) = meeting.into_parts();
            Ended::Gone(carry(link, way, opened).await)
        }
        Ok(Met::Removed(meeting)) => Ended::Removed(meeting),
        Ok(Met::UpdatePhone) | Err(Reason::UpdatePhone) => Ended::Settled(State::UpdatePhone),
        Ok(Met::UpdateComputer) | Err(Reason::UpdateComputer) => {
            Ended::Settled(State::UpdateComputer)
        }
        Ok(Met::Declined) => Ended::Gone(Reason::Refused),
        Err(reason) => Ended::Gone(reason),
    }
}
