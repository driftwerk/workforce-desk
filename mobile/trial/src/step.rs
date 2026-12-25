use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use crate::bench::Bench;
use crate::ears::{Tally, locked};

/// Makes the steps what is heard goes through.
#[derive(Clone)]
pub(crate) struct Steps {
    pub tally: Arc<Mutex<Tally>>,
    pub bench: Bench,
}

impl Steps {
    pub fn named(&self, name: &'static str) -> Step {
        Step {
            name,
            broke: Arc::default(),
            of: self.clone(),
        }
    }
}

/// One step. It may break without ending the rest: that is noted once, and it
/// isn't taken again.
#[derive(Clone)]
pub(crate) struct Step {
    name: &'static str,
    broke: Arc<AtomicBool>,
    of: Steps,
}

impl Step {
    /// What `work` makes, or none once it broke.
    pub fn take<T>(&self, work: impl FnOnce() -> T) -> Option<T> {
        if self.broke.load(Ordering::Relaxed) {
            return None;
        }
        let made = catch_unwind(AssertUnwindSafe(work)).ok();
        if made.is_none() {
            self.broke.store(true, Ordering::Relaxed);
            locked(&self.of.tally).broke.push(self.name);
            self.of.bench.note(format!(
                "FAILED: {} broke, and the test goes on without it",
                self.name
            ));
        }
        made
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::bench::tests::{Lines, bench};

    pub fn steps() -> (Steps, Lines) {
        let (bench, said) = bench();
        let tally = Arc::default();
        (Steps { tally, bench }, said)
    }

    #[test]
    fn a_step_that_breaks_is_named_once_and_not_taken_again() {
        let (steps, said) = steps();
        let (one, other) = (steps.named("one"), steps.named("another"));
        assert_eq!(one.take(|| 1), Some(1));
        assert_eq!(one.take(|| -> u8 { panic!("on purpose") }), None);
        assert_eq!(one.take(|| 1), None);
        assert_eq!(other.take(|| 2), Some(2));
        assert_eq!(said.lines("FAILED: one broke"), 1);
        assert_eq!(locked(&steps.tally).broke, ["one"]);
    }
}
