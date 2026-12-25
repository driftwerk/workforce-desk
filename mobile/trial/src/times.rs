use std::fmt::{Display, Formatter};
use std::time::{Duration, Instant};

use eyre::{Result, eyre};

/// How long each run of the same work took, in the order they ran.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Times(pub Vec<Duration>);

impl Times {
    pub fn median(&self) -> Duration {
        let mut sorted = self.0.clone();
        sorted.sort();
        let half = sorted.len() / 2;
        match sorted.len() {
            0 => Duration::ZERO,
            n if n % 2 == 1 => sorted[half],
            _ => (sorted[half - 1] + sorted[half]) / 2,
        }
    }

    pub fn worst(&self) -> Duration {
        self.0.iter().max().copied().unwrap_or_default()
    }

    /// How they stand against what the design asks for.
    pub fn against(&self, limit: Duration) -> String {
        let word = if self.0.is_empty() {
            return "not measured".into();
        } else if self.median() > limit {
            "TOO SLOW"
        } else if self.worst() > limit {
            "passes, but not every time"
        } else {
            "passes"
        };
        format!("{word} (limit {})", ms(limit))
    }

    /// The median and the worst, as shares of the `sound` they worked on.
    pub fn of_real_time(&self, sound: Duration) -> String {
        let share = |t: Duration| t.as_secs_f64() / sound.as_secs_f64();
        format!(
            "{:.3} of real time, worst {:.3}",
            share(self.median()),
            share(self.worst())
        )
    }
}

impl Display for Times {
    fn fmt(&self, f: &mut Formatter<'_>) -> std::fmt::Result {
        if self.0.is_empty() {
            return f.write_str("never");
        }
        write!(
            f,
            "median {}, worst {}, first {} ({} runs)",
            ms(self.median()),
            ms(self.worst()),
            ms(self.0.first().copied().unwrap_or_default()),
            self.0.len()
        )
    }
}

pub(crate) fn ms(time: Duration) -> String {
    let ms = time.as_secs_f64() * 1_000.0;
    if ms < 10.0 {
        format!("{ms:.1} ms")
    } else {
        format!("{ms:.0} ms")
    }
}

/// `work` done `runs` times: how long each took, and what the last made. What
/// one made is gone before the next starts, outside the time taken.
pub(crate) fn timed<T>(runs: usize, mut work: impl FnMut() -> Result<T>) -> Result<(Times, T)> {
    let mut times = Vec::with_capacity(runs);
    let mut last = None;
    for _ in 0..runs {
        drop(last.take());
        let started = Instant::now();
        let made = work()?;
        times.push(started.elapsed());
        last = Some(made);
    }
    last.map(|made| (Times(times), made))
        .ok_or_else(|| eyre!("nothing was run"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn times(ms: &[u64]) -> Times {
        Times(ms.iter().map(|ms| Duration::from_millis(*ms)).collect())
    }

    #[test]
    fn the_middle_and_the_worst_are_told_with_the_first() {
        assert_eq!(
            times(&[900, 200, 300]).to_string(),
            "median 300 ms, worst 900 ms, first 900 ms (3 runs)"
        );
        assert_eq!(times(&[1, 2, 4, 9]).median(), Duration::from_millis(3));
        assert_eq!(times(&[]).median(), Duration::ZERO);
        assert_eq!(
            times(&[5]).to_string(),
            "median 5.0 ms, worst 5.0 ms, first 5.0 ms (1 runs)"
        );
    }

    #[test]
    fn a_limit_is_met_always_mostly_or_not() {
        let limit = Duration::from_millis(500);
        assert_eq!(times(&[]).against(limit), "not measured");
        assert_eq!(times(&[400, 500]).against(limit), "passes (limit 500 ms)");
        assert_eq!(
            times(&[400, 400, 600]).against(limit),
            "passes, but not every time (limit 500 ms)"
        );
        assert_eq!(
            times(&[400, 501, 600]).against(limit),
            "TOO SLOW (limit 500 ms)"
        );
    }

    #[test]
    fn real_time_is_shared_out() {
        assert_eq!(
            times(&[2_500, 5_000, 2_000]).of_real_time(Duration::from_secs(10)),
            "0.250 of real time, worst 0.500"
        );
    }

    #[test]
    fn each_run_is_timed_and_the_last_is_kept() {
        let mut n = 0;
        let (times, last) = timed(3, || {
            n += 1;
            Ok(n)
        })
        .unwrap();
        assert_eq!((times.0.len(), last), (3, 3));
        assert!(timed(2, || Err::<(), _>(eyre!("no"))).is_err());
        assert!(timed(0, || Ok(())).is_err());
    }
}
