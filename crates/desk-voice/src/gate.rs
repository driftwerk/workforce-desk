//! Whether Desk is speaking, for a microphone that hears it, with no echo
//! canceller or with one that leaves too much of it: what it hears is replaced
//! with silence while Desk speaks, and for a moment after, so Desk never hears
//! itself.

use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

/// How long the microphone stays quiet after Desk stops speaking: the tail
/// of the speech still in the room.
pub const ECHO_TAIL: Duration = Duration::from_millis(400);

fn millis(time: Duration) -> u64 {
    time.as_millis() as u64
}

pub struct Speaking {
    queued: AtomicUsize,
    made: Instant,
    /// When Desk last stopped speaking, by [`Self::clock`]; 0 before it has.
    ended: AtomicU64,
    /// In milliseconds.
    tail: AtomicU64,
}

impl Default for Speaking {
    fn default() -> Self {
        Self::with_tail(ECHO_TAIL)
    }
}

impl Speaking {
    /// The microphone stays quiet for `tail` after Desk stops speaking.
    pub fn with_tail(tail: Duration) -> Self {
        Self {
            queued: AtomicUsize::default(),
            made: Instant::now(),
            ended: AtomicU64::default(),
            tail: AtomicU64::new(millis(tail)),
        }
    }

    /// The same from now on, for speech that has just stopped too.
    pub fn set_tail(&self, tail: Duration) {
        self.tail.store(millis(tail), Ordering::SeqCst);
    }

    /// A buffer of speech was queued to play.
    pub fn started(&self) {
        self.queued.fetch_add(1, Ordering::SeqCst);
    }

    /// A queued buffer finished playing.
    pub fn finished(&self) {
        // First, or there would be a moment with nothing queued and no tail.
        self.fades();
        let _ = self
            .queued
            .try_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_sub(1));
    }

    /// Playback was stopped, dropping whatever was queued.
    pub fn stopped(&self) {
        self.fades();
        self.queued.store(0, Ordering::SeqCst);
    }

    fn fades(&self) {
        self.ended.store(self.clock(), Ordering::SeqCst);
    }

    /// In milliseconds, from 1.
    fn clock(&self) -> u64 {
        1 + millis(self.made.elapsed())
    }

    /// Whether what Desk said last may still be in the room.
    fn lingers(&self) -> bool {
        let ended = self.ended.load(Ordering::SeqCst);
        ended > 0 && self.clock() < ended + self.tail.load(Ordering::SeqCst)
    }

    /// Whether anything queued is still to play.
    pub fn pending(&self) -> usize {
        self.queued.load(Ordering::SeqCst)
    }

    /// Whether the microphone should be quiet now.
    pub fn now(&self) -> bool {
        self.queued.load(Ordering::SeqCst) > 0 || self.lingers()
    }

    /// `heard`, or silence of its length while Desk speaks.
    pub fn gated<'a>(&self, heard: &'a [f32], silence: &'a mut Vec<f32>) -> &'a [f32] {
        if self.now() {
            silence.clear();
            silence.resize(heard.len(), 0.0);
            silence
        } else {
            heard
        }
    }

    #[cfg(test)]
    fn tail_over(&self) {
        self.ended.store(0, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_microphone_is_quiet_while_desk_speaks_and_just_after() {
        let s = Speaking::default();
        assert!(!s.now());
        s.started();
        s.started();
        assert!(s.now());
        s.finished();
        assert!(s.now(), "one buffer still playing");
        s.finished();
        assert!(s.now(), "the tail of the speech is still in the room");
        s.tail_over();
        assert!(!s.now());
        s.started();
        s.stopped();
        s.tail_over();
        assert!(!s.now(), "stopping clears what was queued");
        s.finished();
        s.tail_over();
        assert!(!s.now(), "a late completion after stop never goes negative");
    }

    #[test]
    fn the_tail_is_as_long_as_it_is_given() {
        let speaks = |tail| {
            let s = Speaking::with_tail(tail);
            s.started();
            s.finished();
            s.now()
        };
        assert!(!speaks(Duration::ZERO));
        assert!(speaks(Duration::from_secs(60)));

        let s = Speaking::with_tail(Duration::ZERO);
        s.set_tail(Duration::from_secs(60));
        s.stopped();
        assert!(s.now());
        s.set_tail(Duration::ZERO);
        assert!(!s.now(), "one that has begun is as short as it is now");
        s.started();
        assert!(s.now(), "it is quiet while Desk speaks, whatever the tail");
    }

    #[test]
    fn what_is_heard_while_speaking_becomes_silence() {
        let s = Speaking::default();
        let mut silence = Vec::new();
        assert_eq!(s.gated(&[0.5, -0.5], &mut silence), [0.5, -0.5]);
        s.started();
        assert_eq!(s.gated(&[0.5, -0.5], &mut silence), [0.0, 0.0]);
    }
}
