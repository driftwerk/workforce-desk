//! How often a speaker check gets it wrong, measured: misses of the person
//! (false rejects) and acceptances of someone else (false accepts), each with
//! how many trials it rests on and how bad it could still be.

/// The z of a one-sided 95% bound.
const Z: f64 = 1.645;

/// The words as a speech recogniser's output and a transcript are compared:
/// lower case, without punctuation.
pub(crate) fn words(text: &str) -> Vec<String> {
    text.split_whitespace()
        .map(|w| {
            w.chars()
                .filter(|c| c.is_alphanumeric() || *c == '\'')
                .flat_map(char::to_lowercase)
                .collect::<String>()
        })
        .filter(|w| !w.is_empty())
        .collect()
}

/// How many words `heard` gets wrong against `said` (substitutions,
/// deletions and insertions, least possible), and how many `said` has.
pub fn word_errors(said: &str, heard: &str) -> (usize, usize) {
    let (a, b) = (words(said), words(heard));
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, wa) in a.iter().enumerate() {
        let mut diagonal = row[0];
        row[0] = i + 1;
        for (j, wb) in b.iter().enumerate() {
            let above = row[j + 1];
            row[j + 1] = (diagonal + usize::from(wa != wb))
                .min(row[j] + 1)
                .min(above + 1);
            diagonal = above;
        }
    }
    (row[b.len()], a.len())
}

/// Errors out of trials.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rate {
    pub errors: usize,
    pub trials: usize,
}

impl Rate {
    pub fn of(errors: usize, trials: usize) -> Self {
        Self { errors, trials }
    }

    pub fn fraction(self) -> f64 {
        if self.trials == 0 {
            0.0
        } else {
            self.errors as f64 / self.trials as f64
        }
    }

    /// The highest the true rate could be, at 95% confidence (Wilson's
    /// one-sided bound): about 2.7 / trials with no errors at all. 1 with no
    /// trials, since nothing was shown.
    pub fn upper(self) -> f64 {
        if self.trials == 0 {
            return 1.0;
        }
        let n = self.trials as f64;
        let p = self.fraction();
        let z2 = Z * Z;
        let centre = p + z2 / (2.0 * n);
        let spread = Z * (p * (1.0 - p) / n + z2 / (4.0 * n * n)).sqrt();
        ((centre + spread) / (1.0 + z2 / n)).min(1.0)
    }
}

/// Scores of trials known to be the person and known to be someone else.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Scores {
    pub target: Vec<f32>,
    pub impostor: Vec<f32>,
}

/// What a threshold does to some trials.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Outcome {
    pub threshold: f32,
    pub false_reject: Rate,
    pub false_accept: Rate,
}

impl Outcome {
    /// The worse of the two error fractions.
    pub fn worst(&self) -> f64 {
        self.false_reject
            .fraction()
            .max(self.false_accept.fraction())
    }
}

impl Scores {
    pub fn extend(&mut self, other: Scores) {
        self.target.extend(other.target);
        self.impostor.extend(other.impostor);
    }

    /// Accepting scores at or above `threshold`.
    pub fn at(&self, threshold: f32) -> Outcome {
        Outcome {
            threshold,
            false_reject: Rate::of(
                self.target.iter().filter(|s| **s < threshold).count(),
                self.target.len(),
            ),
            false_accept: Rate::of(
                self.impostor.iter().filter(|s| **s >= threshold).count(),
                self.impostor.len(),
            ),
        }
    }

    /// The threshold that makes the worse error least: when the two sets
    /// don't overlap, the middle of the gap between them, the widest margin
    /// either way.
    pub fn best_threshold(&self) -> f32 {
        let mut all: Vec<f32> = self
            .target
            .iter()
            .chain(&self.impostor)
            .copied()
            .filter(|s| s.is_finite())
            .collect();
        all.sort_by(f32::total_cmp);
        all.dedup();
        let candidates = all
            .windows(2)
            .map(|w| (w[0] + w[1]) / 2.0)
            .chain(all.first().map(|s| s - 1e-3))
            .chain(all.last().map(|s| s + 1e-3));
        candidates
            .map(|t| (self.at(t).worst(), self.gap_around(t), t))
            .min_by(|a, b| a.0.total_cmp(&b.0).then(b.1.total_cmp(&a.1)))
            .map_or(0.0, |(_, _, t)| t)
    }

    /// How far `t` is from the nearest score.
    fn gap_around(&self, t: f32) -> f32 {
        self.target
            .iter()
            .chain(&self.impostor)
            .map(|s| (s - t).abs())
            .fold(f32::INFINITY, f32::min)
    }

    /// The equal error rate: where misses and false accepts cross.
    pub fn equal_error_rate(&self) -> f64 {
        let mut thresholds: Vec<f32> = self.target.iter().chain(&self.impostor).copied().collect();
        thresholds.sort_by(f32::total_cmp);
        thresholds
            .iter()
            .map(|&t| self.at(t))
            .map(|o| {
                let (r, a) = (o.false_reject.fraction(), o.false_accept.fraction());
                ((r - a).abs(), (r + a) / 2.0)
            })
            .min_by(|a, b| a.0.total_cmp(&b.0))
            .map_or(0.0, |(_, eer)| eer)
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn word_errors_count_substitutions_deletions_and_insertions() {
        use super::word_errors;
        assert_eq!(word_errors("THE CAT SAT", "The cat sat."), (0, 3));
        assert_eq!(word_errors("THE CAT SAT", "the bat sat"), (1, 3));
        assert_eq!(word_errors("THE CAT SAT", "the sat"), (1, 3));
        assert_eq!(word_errors("THE CAT SAT", "the big cat sat down"), (2, 3));
        assert_eq!(word_errors("THE CAT", ""), (2, 2));
        assert_eq!(word_errors("", "hi"), (1, 0));
        assert_eq!(word_errors("DON'T GO", "Don't go!"), (0, 2));
    }

    use super::*;

    #[test]
    fn no_errors_in_few_trials_is_still_a_wide_bound() {
        let none = Rate::of(0, 300);
        assert_eq!(none.fraction(), 0.0);
        assert!((none.upper() - 0.0089).abs() < 0.0005, "{}", none.upper());
        assert!(Rate::of(0, 100).upper() > 0.025);
        assert_eq!(Rate::of(0, 0).upper(), 1.0);
        let some = Rate::of(5, 500);
        assert!(some.upper() > some.fraction() && some.upper() < 0.025);
        assert_eq!(Rate::of(10, 10).upper(), 1.0);
    }

    #[test]
    fn a_threshold_counts_misses_below_and_acceptances_at_or_above() {
        let s = Scores {
            target: vec![0.9, 0.7, 0.5],
            impostor: vec![0.1, 0.5, 0.2, 0.3],
        };
        let o = s.at(0.5);
        assert_eq!(o.false_reject, Rate::of(0, 3));
        assert_eq!(o.false_accept, Rate::of(1, 4));
        assert_eq!(s.at(0.6).false_reject, Rate::of(1, 3));
        assert_eq!(s.at(0.6).false_accept, Rate::of(0, 4));
    }

    #[test]
    fn separated_scores_get_the_middle_of_the_gap() {
        let s = Scores {
            target: vec![0.8, 0.9, 0.7],
            impostor: vec![0.1, 0.3, 0.2],
        };
        assert!((s.best_threshold() - 0.5).abs() < 1e-6);
        assert_eq!(s.equal_error_rate(), 0.0);
    }

    #[test]
    fn overlapping_scores_balance_the_worse_error() {
        let s = Scores {
            target: vec![0.9, 0.8, 0.6, 0.4],
            impostor: vec![0.5, 0.3, 0.2, 0.1],
        };
        let o = s.at(s.best_threshold());
        assert_eq!(o.worst(), 0.25);
        assert!((s.equal_error_rate() - 0.25).abs() < 1e-9);
        assert_eq!(Scores::default().best_threshold(), 0.0);
    }
}
