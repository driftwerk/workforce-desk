use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};

/// How many words go before a block's samples: its rate, and how many they are.
const HEAD: usize = 2;

/// Blocks of samples from one thread to another. Neither ever waits for the
/// other, and writing allocates nothing, so the thread iOS runs the microphone
/// on may do it. Should iOS ever run two such threads, as it swaps one engine
/// for another, what one gives while the other writes is lost.
pub struct Ring {
    words: Box<[AtomicU32]>,
    /// How many words were ever written and read, going round.
    written: AtomicUsize,
    read: AtomicUsize,
    writing: AtomicBool,
}

impl Ring {
    /// Room for `words`, a power of two.
    pub fn new(words: usize) -> Self {
        assert!(words.is_power_of_two());
        Self {
            words: (0..words).map(|_| AtomicU32::new(0)).collect(),
            written: AtomicUsize::new(0),
            read: AtomicUsize::new(0),
            writing: AtomicBool::new(false),
        }
    }

    fn word(&self, at: usize) -> &AtomicU32 {
        &self.words[at & (self.words.len() - 1)]
    }

    /// Adds a block, if there is room and nobody else is adding one.
    pub fn push(&self, rate: u32, samples: &[f32]) -> bool {
        if self.writing.swap(true, Ordering::Acquire) {
            return false;
        }
        let added = self.write(rate, samples);
        self.writing.store(false, Ordering::Release);
        added
    }

    fn write(&self, rate: u32, samples: &[f32]) -> bool {
        let at = self.written.load(Ordering::Relaxed);
        let used = at.wrapping_sub(self.read.load(Ordering::Acquire));
        if HEAD + samples.len() > self.words.len() - used {
            return false;
        }
        let head = [rate, samples.len() as u32].into_iter();
        let block = head.chain(samples.iter().map(|s| s.to_bits()));
        for (i, word) in block.enumerate() {
            self.word(at.wrapping_add(i)).store(word, Ordering::Relaxed);
        }
        let end = at.wrapping_add(HEAD + samples.len());
        self.written.store(end, Ordering::Release);
        true
    }

    /// Takes the oldest block into `samples`, by the one thread that reads,
    /// and gives its rate.
    pub fn pop(&self, samples: &mut Vec<f32>) -> Option<u32> {
        let at = self.read.load(Ordering::Relaxed);
        if at == self.written.load(Ordering::Acquire) {
            return None;
        }
        let word = |i: usize| self.word(at.wrapping_add(i)).load(Ordering::Relaxed);
        let (rate, count) = (word(0), word(1) as usize);
        samples.clear();
        samples.extend((0..count).map(|i| f32::from_bits(word(HEAD + i))));
        let end = at.wrapping_add(HEAD + count);
        self.read.store(end, Ordering::Release);
        Some(rate)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_come_out_whole_and_in_order_going_round_and_round() {
        let ring = Ring::new(16);
        let mut out = Vec::new();
        assert_eq!(ring.pop(&mut out), None);
        for i in 0..100u8 {
            let block = vec![f32::from(i); usize::from(i % 7)];
            assert!(ring.push(u32::from(i), &block));
            assert_eq!(ring.pop(&mut out), Some(u32::from(i)));
            assert_eq!(out, block);
        }
        assert_eq!(ring.pop(&mut out), None);
    }

    #[test]
    fn a_block_there_is_no_room_for_is_left_out_whole() {
        let ring = Ring::new(16);
        assert!(!ring.push(1, &[0.0; 15]));
        assert!(ring.push(1, &[0.1; 8]));
        assert!(!ring.push(2, &[0.2; 5]));
        assert!(ring.push(3, &[0.3; 4]));
        let mut out = Vec::new();
        assert_eq!(ring.pop(&mut out), Some(1));
        assert_eq!(ring.pop(&mut out), Some(3));
        assert_eq!(out, [0.3; 4]);
        assert_eq!(ring.pop(&mut out), None);
    }

    #[test]
    fn two_that_write_at_once_mix_nothing() {
        let ring = Ring::new(1 << 10);
        let writing = AtomicUsize::new(2);
        std::thread::scope(|threads| {
            for from in [1u8, 2] {
                let (ring, writing) = (&ring, &writing);
                threads.spawn(move || {
                    for _ in 0..200_000 {
                        ring.push(from.into(), &[f32::from(from); 37]);
                    }
                    writing.fetch_sub(1, Ordering::Release);
                });
            }
            let mut out = Vec::new();
            while writing.load(Ordering::Acquire) > 0 {
                if let Some(rate) = ring.pop(&mut out) {
                    assert_eq!(out, [rate as f32; 37]);
                }
            }
        });
    }

    #[test]
    fn two_threads_lose_and_mix_nothing() {
        let ring = Ring::new(1 << 10);
        std::thread::scope(|threads| {
            threads.spawn(|| {
                for i in 0..5_000u16 {
                    while !ring.push(u32::from(i), &[f32::from(i); 37]) {
                        std::thread::yield_now();
                    }
                }
            });
            let mut out = Vec::new();
            for i in 0..5_000u16 {
                let rate = loop {
                    match ring.pop(&mut out) {
                        Some(rate) => break rate,
                        None => std::thread::yield_now(),
                    }
                };
                assert_eq!(rate, u32::from(i));
                assert_eq!(out, [f32::from(i); 37]);
            }
        });
    }
}
