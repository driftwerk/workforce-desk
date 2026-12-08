//! Levels and mixes of speech: how loud a stretch is, and one sound put
//! under another at a chosen ratio. What Only my voice's measurements build
//! their trials from.

/// Root mean square; 0 for nothing.
pub fn rms(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    (samples.iter().map(|s| s * s).sum::<f32>() / samples.len() as f32).sqrt()
}

/// How far `signal` is above `noise`, in dB; `None` when either is silent.
pub fn ratio_db(signal: &[f32], noise: &[f32]) -> Option<f32> {
    let (s, n) = (rms(signal), rms(noise));
    (s > 0.0 && n > 0.0).then(|| 20.0 * (s / n).log10())
}

/// `under` scaled so that `over` is `db` above it.
pub fn scaled_under(over: &[f32], under: &[f32], db: f32) -> Vec<f32> {
    let (o, u) = (rms(over), rms(under));
    let gain = if u > 0.0 {
        o / u / 10f32.powf(db / 20.0)
    } else {
        0.0
    };
    under.iter().map(|s| s * gain).collect()
}

/// `over` with `under` beneath it at `db` below, `under` looped or cut to
/// `over`'s length.
pub fn mixed(over: &[f32], under: &[f32], db: f32) -> Vec<f32> {
    if under.is_empty() {
        return over.to_vec();
    }
    let bed: Vec<f32> = under.iter().copied().cycle().take(over.len()).collect();
    over.iter()
        .zip(scaled_under(over, &bed, db))
        .map(|(a, b)| a + b)
        .collect()
}

/// The level of each `frame`-sample stretch, in order.
pub fn levels(samples: &[f32], frame: usize) -> Vec<f32> {
    samples.chunks_exact(frame.max(1)).map(rms).collect()
}

/// The value `fraction` of the way up `values` once sorted; `None` for none.
pub fn percentile(values: &[f32], fraction: f32) -> Option<f32> {
    let mut sorted = values.to_vec();
    sorted.sort_by(f32::total_cmp);
    let last = sorted.len().checked_sub(1)?;
    sorted
        .get((fraction.clamp(0.0, 1.0) * last as f32).round() as usize)
        .copied()
}

/// The fraction of samples at or past full scale.
pub fn clipped(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    samples.iter().filter(|s| s.abs() >= 0.999).count() as f32 / samples.len() as f32
}

/// Every `len`-sample stretch of `samples`, `hop` apart; a shorter input is
/// one stretch of itself.
pub fn windows(samples: &[f32], len: usize, hop: usize) -> Vec<&[f32]> {
    if samples.len() <= len || hop == 0 {
        return vec![samples];
    }
    (0..=(samples.len() - len) / hop)
        .map(|i| &samples[i * hop..i * hop + len])
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(n: usize, amplitude: f32) -> Vec<f32> {
        (0..n)
            .map(|i| amplitude * (i as f32 * 0.05).sin())
            .collect()
    }

    #[test]
    fn levels_are_root_mean_square() {
        assert_eq!(rms(&[]), 0.0);
        assert!((rms(&[0.5, -0.5, 0.5, -0.5]) - 0.5).abs() < 1e-6);
        assert!((ratio_db(&tone(16_000, 0.5), &tone(16_000, 0.05)).unwrap() - 20.0).abs() < 0.01);
        assert_eq!(ratio_db(&[0.0; 4], &[0.1; 4]), None);
    }

    #[test]
    fn what_goes_under_sits_at_the_ratio_asked() {
        let (over, under) = (tone(16_000, 0.3), tone(9_000, 0.9));
        for db in [20.0, 5.0, 0.0, -5.0] {
            let scaled = scaled_under(&over, &under, db);
            assert!(
                (ratio_db(&over, &scaled).unwrap() - db).abs() < 0.01,
                "{db} dB"
            );
        }
        let mix = mixed(&over, &under, 10.0);
        assert_eq!(mix.len(), over.len());
        let bed: Vec<f32> = mix.iter().zip(&over).map(|(m, o)| m - o).collect();
        assert!((ratio_db(&over, &bed).unwrap() - 10.0).abs() < 0.1);
        assert_eq!(mixed(&over, &[], 0.0), over);
        assert!(
            scaled_under(&over, &[0.0; 8], 0.0)
                .iter()
                .all(|s| *s == 0.0)
        );
    }

    #[test]
    fn levels_are_per_frame_and_percentiles_pick_from_the_sorted() {
        assert_eq!(levels(&[0.5, -0.5, 0.1, 0.1, 9.0], 2), [0.5, 0.1]);
        assert_eq!(percentile(&[3.0, 1.0, 2.0, 5.0, 4.0], 0.5), Some(3.0));
        assert_eq!(percentile(&[3.0, 1.0, 2.0], 0.0), Some(1.0));
        assert_eq!(percentile(&[3.0, 1.0, 2.0], 1.0), Some(3.0));
        assert_eq!(percentile(&[], 0.5), None);
    }

    #[test]
    fn clipping_counts_full_scale_samples() {
        assert_eq!(clipped(&[]), 0.0);
        assert_eq!(clipped(&[1.0, -1.0, 0.2, 0.1]), 0.5);
    }

    #[test]
    fn windows_step_through_and_a_short_input_is_one() {
        let samples: Vec<f32> = (0..10).map(|i| i as f32).collect();
        let w = windows(&samples, 4, 3);
        assert_eq!(w.len(), 3);
        assert_eq!(w[2], [6.0, 7.0, 8.0, 9.0]);
        assert_eq!(windows(&samples[..3], 4, 2), vec![&samples[..3]]);
    }
}
