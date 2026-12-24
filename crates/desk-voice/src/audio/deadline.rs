//! Audio calls that may block (Core Audio's can, for minutes, when a device
//! is in a bad way) run on a thread of their own and are waited on for a
//! while only. One that overruns is left to finish by itself: what it gives
//! is dropped on its own thread, and until it has finished no new audio is
//! opened, since the system isn't answering.

use std::sync::atomic::{AtomicU8, AtomicUsize, Ordering};
use std::sync::{Arc, mpsc};
use std::time::Duration;

/// The call didn't finish in time.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Overran;

const RUNNING: u8 = 0;
const FINISHED: u8 = 1;
const LEFT: u8 = 2;

/// The calls that overran and are still running.
pub(crate) struct Calls {
    overrunning: AtomicUsize,
}

/// Desk's audio calls.
pub(crate) static AUDIO: Calls = Calls::new();

impl Calls {
    pub(crate) const fn new() -> Self {
        Self {
            overrunning: AtomicUsize::new(0),
        }
    }

    /// Whether every call made so far has finished or was answered in time.
    pub(crate) fn answering(&self) -> bool {
        self.overrunning.load(Ordering::SeqCst) == 0
    }

    /// `f`'s answer, if it comes within `limit`.
    pub(crate) fn within<T: Send + 'static>(
        &'static self,
        limit: Duration,
        f: impl FnOnce() -> T + Send + 'static,
    ) -> Result<T, Overran> {
        let call = Arc::new(Call::new(self));
        let (tx, rx) = mpsc::sync_channel(1);
        let finishing = Finishing(call.clone());
        std::thread::Builder::new()
            .name("voice-audio-call".into())
            .spawn(move || {
                let answer = f();
                if !finishing.0.finish() {
                    let _ = tx.send(answer);
                }
            })
            .map_err(|_| Overran)?;
        match rx.recv_timeout(limit) {
            Ok(answer) => Ok(answer),
            Err(mpsc::RecvTimeoutError::Disconnected) => Err(Overran),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if call.leave() {
                    Err(Overran)
                } else {
                    rx.recv().map_err(|_| Overran)
                }
            }
        }
    }
}

/// One call: running until it finishes, or until it's left to finish by
/// itself, counted as overrunning till then.
struct Call {
    state: AtomicU8,
    calls: &'static Calls,
}

impl Call {
    const fn new(calls: &'static Calls) -> Self {
        Self {
            state: AtomicU8::new(RUNNING),
            calls,
        }
    }

    /// Stops waiting on the call: whether it was still running.
    fn leave(&self) -> bool {
        self.calls.overrunning.fetch_add(1, Ordering::SeqCst);
        let left = self
            .state
            .compare_exchange(RUNNING, LEFT, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok();
        if !left {
            self.calls.overrunning.fetch_sub(1, Ordering::SeqCst);
        }
        left
    }

    /// Marks the call finished, once however often it's said: whether it
    /// had been left.
    fn finish(&self) -> bool {
        let left = self.state.swap(FINISHED, Ordering::SeqCst) == LEFT;
        if left {
            self.calls.overrunning.fetch_sub(1, Ordering::SeqCst);
        }
        left
    }
}

/// A call's end, however it comes (a panic too).
struct Finishing(Arc<Call>);

impl Drop for Finishing {
    fn drop(&mut self) {
        self.0.finish();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn an_answer_in_time_is_given() {
        static CALLS: Calls = Calls::new();
        assert_eq!(CALLS.within(Duration::from_secs(5), || 7), Ok(7));
        assert!(CALLS.answering());
    }

    #[test]
    fn a_call_that_overruns_is_left_and_nothing_more_is_opened_until_it_ends() {
        static CALLS: Calls = Calls::new();
        let (release, wait) = mpsc::channel::<()>();
        let dropped = Arc::new(AtomicUsize::new(0));
        struct Counted(Arc<AtomicUsize>);
        impl Drop for Counted {
            fn drop(&mut self) {
                self.0.fetch_add(1, Ordering::SeqCst);
            }
        }
        let counted = Counted(dropped.clone());
        let started = Instant::now();
        let answer = CALLS.within(Duration::from_millis(50), move || {
            let _ = wait.recv();
            counted
        });
        assert!(answer.is_err());
        assert!(started.elapsed() < Duration::from_secs(5));
        assert!(!CALLS.answering());
        release.send(()).unwrap();
        wait_for(|| CALLS.answering() && dropped.load(Ordering::SeqCst) == 1);
        assert!(CALLS.answering());
        assert_eq!(dropped.load(Ordering::SeqCst), 1, "dropped where it ran");
    }

    #[test]
    fn a_call_that_overruns_then_panics_still_ends() {
        static CALLS: Calls = Calls::new();
        let (release, wait) = mpsc::channel::<()>();
        let answer: Result<(), Overran> = CALLS.within(Duration::from_millis(50), move || {
            let _ = wait.recv();
            panic!("the audio call failed");
        });
        assert_eq!(answer, Err(Overran));
        assert!(!CALLS.answering());
        release.send(()).unwrap();
        wait_for(|| CALLS.answering());
        assert!(CALLS.answering());
    }

    #[test]
    fn a_call_finishing_as_its_wait_runs_out_counts_once() {
        static CALLS: Calls = Calls::new();
        // Finished just before the wait ran out: answered, never counted.
        let call = Finishing(Arc::new(Call::new(&CALLS)));
        assert!(!call.0.finish());
        assert!(!call.0.leave());
        drop(call);
        assert!(CALLS.answering());
        // Left, then finished: counted until then, and only once.
        let call = Finishing(Arc::new(Call::new(&CALLS)));
        assert!(call.0.leave());
        assert!(!CALLS.answering());
        assert!(call.0.finish());
        drop(call);
        assert!(CALLS.answering());
        // Left, then ended by a panic.
        let call = Finishing(Arc::new(Call::new(&CALLS)));
        assert!(call.0.leave());
        drop(call);
        assert!(CALLS.answering());
    }

    fn wait_for(done: impl Fn() -> bool) {
        let until = Instant::now() + Duration::from_secs(5);
        while !done() && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}
