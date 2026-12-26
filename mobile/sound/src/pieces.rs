/// How many pieces there are to a second.
pub const PER_SECOND: u32 = 50;

/// The microphone's sound, cut into 20 ms pieces however iOS hands it over.
#[derive(Default)]
pub struct Pieces {
    rate: u32,
    rest: Vec<f32>,
}

impl Pieces {
    /// Gives `hears` each piece that `samples` complete. What is left of
    /// another rate is dropped: it can't be joined to them.
    pub fn cut(&mut self, samples: &[f32], rate: u32, mut hears: impl FnMut(&[f32])) {
        if rate != self.rate {
            self.rate = rate;
            self.rest.clear();
        }
        let piece = (rate / PER_SECOND) as usize;
        if piece == 0 {
            return;
        }
        let mut samples = samples;
        if !self.rest.is_empty() {
            let (first, others) = samples.split_at(samples.len().min(piece - self.rest.len()));
            self.rest.extend_from_slice(first);
            if self.rest.len() < piece {
                return;
            }
            hears(&self.rest);
            self.rest.clear();
            samples = others;
        }
        let whole = samples.chunks_exact(piece);
        self.rest.extend_from_slice(whole.remainder());
        whole.for_each(hears);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cut(blocks: &[(usize, u32)]) -> Vec<Vec<f32>> {
        let (mut pieces, mut all, mut next) = (Pieces::default(), Vec::new(), 0u16);
        for (count, rate) in blocks {
            let block: Vec<f32> = (0..*count)
                .map(|_| {
                    next += 1;
                    f32::from(next)
                })
                .collect();
            pieces.cut(&block, *rate, |piece| all.push(piece.to_vec()));
        }
        all
    }

    #[test]
    fn whatever_comes_is_cut_into_twenty_milliseconds_with_nothing_lost() {
        for size in [1, 159, 160, 161, 512, 1024] {
            let pieces = cut(&[(size, 8_000); 9]);
            assert_eq!(pieces.len(), size * 9 / 160);
            assert!(pieces.iter().all(|p| p.len() == 160));
            let all = pieces.concat();
            assert!(all.iter().zip(1u16..).all(|(s, i)| *s == f32::from(i)));
        }
    }

    #[test]
    fn a_new_rate_begins_afresh() {
        let pieces = cut(&[(100, 8_000), (320, 16_000)]);
        assert_eq!(pieces.len(), 1);
        assert_eq!((pieces[0].len(), pieces[0][0]), (320, 101.0));
        assert!(cut(&[(100, 0)]).is_empty());
    }
}
