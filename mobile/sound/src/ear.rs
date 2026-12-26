use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::thread::Thread;
use std::time::{Duration, Instant};

use crate::Hears;
use crate::pieces::{PER_SECOND, Pieces};
use crate::ring::Ring;

/// Over two seconds of 48,000 samples each.
const ROOM: usize = 1 << 17;

pub fn locked<T>(what: &Mutex<T>) -> MutexGuard<'_, T> {
    what.lock().unwrap_or_else(PoisonError::into_inner)
}

/// What the microphone gave last.
#[derive(Debug, Clone, Copy, Default)]
pub struct Heard {
    /// When it last gave anything.
    pub any: Option<Instant>,
    /// When what it gave was last more than nothing at all.
    pub sound: Option<Instant>,
    /// How long a stretch it gives at once.
    pub block: Duration,
}

/// Takes sound from the thread iOS runs the microphone on, which must never
/// wait, to whoever listens, on a thread of its own.
pub struct Ear {
    ring: Ring,
    thread: OnceLock<Thread>,
    heard: Mutex<Heard>,
    /// Whether what is heard is for anyone: not while the sound is paused.
    open: AtomicBool,
    /// Whose it is. It only changes while `to` is locked.
    conversation: AtomicU64,
    /// The last conversation the person muted, unless they had it otherwise.
    muted: AtomicU64,
    to: Mutex<Option<Hears>>,
}

impl Ear {
    pub fn new() -> std::io::Result<Arc<Self>> {
        let ear = Arc::new(Self {
            ring: Ring::new(ROOM),
            thread: OnceLock::new(),
            heard: Mutex::default(),
            open: AtomicBool::new(false),
            conversation: AtomicU64::new(0),
            muted: AtomicU64::new(0),
            to: Mutex::default(),
        });
        let its = Arc::clone(&ear);
        let thread = std::thread::Builder::new()
            .name("desk-ear".into())
            .spawn(move || its.listen())?;
        let _ = ear.thread.set(thread.thread().clone());
        Ok(ear)
    }

    /// Called on iOS's own thread: it neither waits nor allocates. What there
    /// is no room for is lost, after two seconds of nobody taking any. Muted,
    /// it keeps none of it, only that something came.
    pub fn take(&self, samples: &[f32], rate: u32) {
        self.ring
            .push(rate, if self.is_muted() { &[] } else { samples });
        if let Some(thread) = self.thread.get() {
            thread.unpark();
        }
    }

    /// From now on what is heard is for `conversation`, which has a higher
    /// number than any before, and for nobody of the one before.
    pub fn begin(&self, conversation: u64) {
        let before = {
            let mut to = locked(&self.to);
            self.conversation.store(conversation, Ordering::Release);
            to.take()
        };
        drop(before);
    }

    /// From now on what is heard goes to `hears`, or nowhere, if it is still
    /// for `conversation`. Whoever had it before is given no more once this is
    /// back.
    pub fn give(&self, conversation: u64, hears: Option<Hears>) {
        let mut to = locked(&self.to);
        if self.conversation.load(Ordering::Acquire) == conversation {
            let before = std::mem::replace(&mut *to, hears);
            drop(to);
            drop(before);
        }
    }

    /// Gives nobody in `conversation` anything more, once this is back.
    pub fn mute(&self, conversation: u64) {
        self.muted.fetch_max(conversation, Ordering::AcqRel);
        drop(locked(&self.to));
    }

    pub fn unmute(&self, conversation: u64) {
        let is = Ordering::AcqRel;
        let _ = self
            .muted
            .compare_exchange(conversation, 0, is, Ordering::Relaxed);
    }

    fn is_muted(&self) -> bool {
        self.muted.load(Ordering::Acquire) == self.conversation.load(Ordering::Acquire)
    }

    pub fn open(&self, open: bool) {
        self.open.store(open, Ordering::Release);
    }

    pub fn heard(&self) -> Heard {
        *locked(&self.heard)
    }

    /// How long sound waits to be given on.
    pub fn delay(&self) -> Duration {
        self.heard().block + Duration::from_secs(1) / PER_SECOND
    }

    fn listen(&self) {
        let (mut pieces, mut samples) = (Pieces::default(), Vec::new());
        loop {
            while let Some(rate) = self.ring.pop(&mut samples) {
                self.note(&samples, rate);
                let to = locked(&self.to);
                if samples.is_empty() {
                    pieces = Pieces::default();
                    continue;
                }
                pieces.cut(&samples, rate, |piece| {
                    let hears = to.as_ref().filter(|_| self.is_open() && !self.is_muted());
                    if let Some(hears) = hears {
                        hears(piece, rate);
                    }
                });
            }
            std::thread::park();
        }
    }

    fn is_open(&self) -> bool {
        self.open.load(Ordering::Acquire)
    }

    fn note(&self, samples: &[f32], rate: u32) {
        let now = Some(Instant::now());
        let mut heard = locked(&self.heard);
        heard.any = now;
        if samples.is_empty() {
            return;
        }
        if samples.iter().any(|s| *s != 0.0) {
            heard.sound = now;
        }
        heard.block = Duration::from_secs_f64(samples.len() as f64 / f64::from(rate.max(1)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hears(ear: &Ear, sample: f32, when: impl Fn(Heard) -> bool) -> Heard {
        ear.take(&[sample; 480], 48_000);
        let since = Instant::now();
        while !when(ear.heard()) && since.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(1));
        }
        ear.heard()
    }

    #[test]
    fn nothing_at_all_is_told_from_sound() {
        let ear = Ear::new().unwrap();
        ear.begin(1);
        let silent = hears(&ear, 0.0, |heard| heard.any.is_some());
        assert!(silent.any.is_some() && silent.sound.is_none());
        assert_eq!(silent.block, Duration::from_millis(10));
        let sound = hears(&ear, 0.001, |heard| heard.sound.is_some());
        assert!(sound.sound.is_some());
    }
}
