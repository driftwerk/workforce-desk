//! How a mouth saying some speech looks, frame by frame, from the speech
//! alone: how open (its loudness against the loudest lately), how wide or
//! rounded (where its energy lies: rounded vowels sit low, spread ones carry
//! a strong second formant), and how much it bites (hiss above 3.5 kHz).

use serde::Serialize;

/// One frame every this many milliseconds.
pub const STEP_MS: u32 = 20;

/// Quieter than this is silence: the mouth rests.
const GATE: f32 = 0.004;
/// The loudest lately fades by this much a frame (half in about 3 s).
const PEAK_FADE: f32 = 0.995;
/// Never louder than this is taken for the loudest, so quiet speech still
/// opens the mouth only a little.
const LEAST_PEAK: f32 = 0.04;
/// This far below the loudest lately (dB), the mouth is closed.
const RANGE_DB: f32 = 32.0;

/// A mouth: `open` 0 (closed) to 1, `wide` -1 (rounded) to 1 (spread),
/// `bite` 0 to 1 (teeth together, as for "s" and "f").
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(into = "[f32; 3]")]
pub struct Mouth {
    pub open: f32,
    pub wide: f32,
    pub bite: f32,
}

impl Mouth {
    pub const REST: Mouth = Mouth {
        open: 0.0,
        wide: 0.0,
        bite: 0.0,
    };
}

impl From<Mouth> for [f32; 3] {
    fn from(m: Mouth) -> Self {
        [m.open, m.wide, m.bite].map(|v| (v * 100.0).round() / 100.0)
    }
}

/// A second-order filter (the Audio EQ Cookbook's).
#[derive(Debug, Clone)]
struct Biquad {
    b: [f32; 3],
    a: [f32; 2],
    z: [f32; 2],
}

enum Band {
    Low,
    Pass,
    High,
}

impl Biquad {
    fn new(band: Band, rate: u32, freq: f32, q: f32) -> Self {
        let freq = freq.min(rate as f32 * 0.45);
        let w = std::f32::consts::TAU * freq / rate as f32;
        let (sin, cos) = w.sin_cos();
        let alpha = sin / (2.0 * q);
        let b = match band {
            Band::Low => [(1.0 - cos) / 2.0, 1.0 - cos, (1.0 - cos) / 2.0],
            Band::Pass => [alpha, 0.0, -alpha],
            Band::High => [(1.0 + cos) / 2.0, -(1.0 + cos), (1.0 + cos) / 2.0],
        };
        let a0 = 1.0 + alpha;
        Self {
            b: b.map(|v| v / a0),
            a: [-2.0 * cos / a0, (1.0 - alpha) / a0],
            z: [0.0; 2],
        }
    }

    fn next(&mut self, x: f32) -> f32 {
        let y = self.b[0] * x + self.z[0];
        self.z[0] = self.b[1] * x - self.a[0] * y + self.z[1];
        self.z[1] = self.b[2] * x - self.a[1] * y;
        y
    }
}

/// Mean square energy of a frame, overall and in each band.
#[derive(Debug, Default, Clone, Copy)]
struct Energy {
    all: f32,
    low: f32,
    mid: f32,
    high: f32,
}

/// Reads mouths from speech at one rate, carrying what doesn't fill a frame
/// over to the next samples.
#[derive(Debug, Clone)]
pub struct Lips {
    rate: u32,
    frame: usize,
    bands: [Biquad; 3],
    carry: Vec<f32>,
    peak: f32,
}

impl Lips {
    pub fn new(rate: u32) -> Self {
        Self {
            rate,
            frame: (rate as usize * STEP_MS as usize / 1000).max(1),
            bands: [
                Biquad::new(Band::Low, rate, 1000.0, 0.707),
                Biquad::new(Band::Pass, rate, 2300.0, 1.4),
                Biquad::new(Band::High, rate, 3500.0, 0.707),
            ],
            carry: Vec::new(),
            peak: LEAST_PEAK,
        }
    }

    pub fn rate(&self) -> u32 {
        self.rate
    }

    /// The mouths `samples` make, one per whole frame they complete.
    pub fn feed(&mut self, samples: &[f32]) -> Vec<Mouth> {
        let mut all = std::mem::take(&mut self.carry);
        all.extend_from_slice(samples);
        let whole = all.len() - all.len() % self.frame;
        self.carry = all.split_off(whole);
        all.chunks_exact(self.frame)
            .map(|frame| {
                let energy = self.energy(frame);
                self.mouth(energy)
            })
            .collect()
    }

    fn energy(&mut self, frame: &[f32]) -> Energy {
        let sum = frame.iter().fold(Energy::default(), |e, &x| {
            let [low, mid, high] = [0, 1, 2].map(|i| self.bands[i].next(x));
            Energy {
                all: e.all + x * x,
                low: e.low + low * low,
                mid: e.mid + mid * mid,
                high: e.high + high * high,
            }
        });
        let n = frame.len() as f32;
        Energy {
            all: sum.all / n,
            low: sum.low / n,
            mid: sum.mid / n,
            high: sum.high / n,
        }
    }

    fn mouth(&mut self, e: Energy) -> Mouth {
        let rms = e.all.sqrt();
        self.peak = (self.peak * PEAK_FADE).max(rms).max(LEAST_PEAK);
        if rms < GATE {
            return Mouth::REST;
        }
        let bite = shape(e.high / (e.all + f32::EPSILON), 0.25, 0.65);
        let loud = 1.0 + 20.0 * (rms / self.peak).log10() / RANGE_DB;
        let open = loud.clamp(0.0, 1.0) * (1.0 - 0.6 * bite);
        let tilt = 10.0 * ((e.mid + f32::EPSILON) / (e.low + f32::EPSILON)).log10();
        let wide = ((tilt + 9.0) / 5.0).clamp(-1.0, 1.0);
        Mouth { open, wide, bite }
    }
}

/// 0 at or below `from`, 1 at or above `to`, straight between.
fn shape(x: f32, from: f32, to: f32) -> f32 {
    ((x - from) / (to - from)).clamp(0.0, 1.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 24_000;

    /// `seconds` of a vowel: a 120 Hz voice's harmonics, shaped by the
    /// formants given as (Hz, amplitude), at `gain`.
    fn vowel(formants: &[(f32, f32)], seconds: f32, gain: f32) -> Vec<f32> {
        let n = (RATE as f32 * seconds) as usize;
        let harmonics: Vec<(f32, f32)> = (1..40)
            .map(|h| 120.0 * h as f32)
            .map(|f| {
                let amp = formants
                    .iter()
                    .map(|&(at, a)| a / (1.0 + ((f - at) / 90.0).powi(2)))
                    .sum::<f32>();
                (f, amp)
            })
            .collect();
        let total: f32 = harmonics.iter().map(|(_, a)| a).sum();
        (0..n)
            .map(|i| {
                let t = i as f32 / RATE as f32;
                gain * harmonics
                    .iter()
                    .map(|(f, a)| a * (std::f32::consts::TAU * f * t).sin())
                    .sum::<f32>()
                    / total
            })
            .collect()
    }

    fn hiss(seconds: f32, gain: f32) -> Vec<f32> {
        let mut seed = 0x2545_f491_u32;
        let noise: Vec<f32> = (0..(RATE as f32 * seconds) as usize)
            .map(|_| {
                seed ^= seed << 13;
                seed ^= seed >> 17;
                seed ^= seed << 5;
                seed as f32 / u32::MAX as f32 * 2.0 - 1.0
            })
            .collect();
        let mut high = Biquad::new(Band::High, RATE, 4000.0, 0.707);
        noise.into_iter().map(|x| gain * high.next(x)).collect()
    }

    /// How the mouth settles on `samples`: the mean of its later frames.
    fn settled(samples: &[f32]) -> Mouth {
        let mouths = Lips::new(RATE).feed(samples);
        let later = &mouths[mouths.len() / 2..];
        let n = later.len() as f32;
        let sum = later.iter().fold(Mouth::REST, |s, m| Mouth {
            open: s.open + m.open,
            wide: s.wide + m.wide,
            bite: s.bite + m.bite,
        });
        Mouth {
            open: sum.open / n,
            wide: sum.wide / n,
            bite: sum.bite / n,
        }
    }

    const EE: &[(f32, f32)] = &[(270.0, 1.0), (2290.0, 0.5), (3010.0, 0.2)];
    const AH: &[(f32, f32)] = &[(730.0, 1.0), (1090.0, 0.6), (2440.0, 0.1)];
    const OO: &[(f32, f32)] = &[(300.0, 1.0), (870.0, 0.4), (2240.0, 0.05)];

    #[test]
    fn silence_leaves_the_mouth_at_rest() {
        let mouths = Lips::new(RATE).feed(&vec![0.0; RATE as usize / 2]);
        assert_eq!(mouths.len(), 25);
        assert!(mouths.iter().all(|m| *m == Mouth::REST));
    }

    #[test]
    fn a_frame_is_made_only_once_its_samples_have_all_come() {
        let mut lips = Lips::new(RATE);
        let speech = vowel(AH, 0.1, 0.3);
        let (first, rest) = speech.split_at(700);
        assert_eq!(lips.feed(first).len(), 1);
        assert_eq!(lips.feed(rest).len(), 4);
    }

    #[test]
    fn loud_speech_opens_the_mouth_more_than_quiet_speech_after_it() {
        let mut lips = Lips::new(RATE);
        let loud = lips.feed(&vowel(AH, 0.4, 0.3));
        let quiet = lips.feed(&vowel(AH, 0.4, 0.03));
        let last = |m: &[Mouth]| m.last().copied().unwrap_or(Mouth::REST);
        assert!(last(&loud).open > 0.9, "{:?}", last(&loud));
        assert!(last(&quiet).open < 0.4, "{:?}", last(&quiet));
        assert!(last(&quiet).open > 0.0, "{:?}", last(&quiet));
    }

    #[test]
    fn spread_vowels_are_wider_than_open_ones_and_rounded_ones_narrowest() {
        let (ee, ah, oo) = (
            settled(&vowel(EE, 0.4, 0.2)),
            settled(&vowel(AH, 0.4, 0.2)),
            settled(&vowel(OO, 0.4, 0.2)),
        );
        assert!(ee.wide > 0.3, "ee {ee:?}");
        assert!(oo.wide < -0.3, "oo {oo:?}");
        assert!(
            ee.wide > ah.wide && ah.wide > oo.wide,
            "{ee:?} {ah:?} {oo:?}"
        );
        assert!([ee, ah, oo].iter().all(|m| m.bite < 0.2));
    }

    #[test]
    fn hiss_bites_and_barely_opens() {
        let s = settled(&hiss(0.4, 0.2));
        assert!(s.bite > 0.8, "{s:?}");
        assert!(s.open < 0.45, "{s:?}");
    }

    #[test]
    fn a_mouth_goes_out_as_three_numbers_to_two_places() {
        let m = Mouth {
            open: 0.123_456,
            wide: -0.987_654,
            bite: 0.0,
        };
        assert_eq!(serde_json::to_string(&m).unwrap(), "[0.12,-0.99,0.0]");
    }
}
