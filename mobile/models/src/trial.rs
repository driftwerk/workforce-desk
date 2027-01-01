//! Loading the model for more languages, which a phone may not have the memory
//! for: iOS then ends the app, which can only tell by what it left behind.

use std::path::{Path, PathBuf};
use std::time::Duration;

use super::Held;

/// How often in a row the app may end while the model is being loaded before
/// that is let be, and for how long. The person may have closed it themselves,
/// so not at once, and not for good.
const MAY_END: u32 = 2;
const LET_BE_FOR: Duration = Duration::from_secs(24 * 60 * 60);

/// Why there is no model for more languages to load.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unheld {
    Missing,
    /// It is here, and couldn't be loaded.
    CantLoad,
}

/// The model for more languages, while the voice is being loaded with it.
pub struct Trying {
    held: Held,
    _mark: Mark,
}

impl Trying {
    pub(super) fn new(held: Held, mark: Mark) -> Self {
        Self { held, _mark: mark }
    }

    /// The whole voice is loaded.
    pub fn loaded(self) -> Held {
        self.held
    }

    /// The model couldn't be loaded.
    pub fn failed(self) {
        self.held.0.change(|state| state.cant_load = true);
    }
}

/// A file that is there for as long as this is. It says how often in a row the
/// app will have ended with it there, should it end now.
pub(super) struct Mark(PathBuf);

impl Mark {
    pub fn leaves(at: &Path) -> Self {
        let count = ended_with(at).saturating_add(1);
        if let Err(why) = std::fs::write(at, count.to_string()) {
            tracing::warn!(error = %why, "an app opened anew won't know if loading ended this one");
        }
        Self(at.to_owned())
    }
}

impl Drop for Mark {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn ended_with(mark: &Path) -> u32 {
    let count = std::fs::read_to_string(mark).ok();
    count
        .and_then(|count| count.trim().parse().ok())
        .unwrap_or(0)
}

/// Whether the app ended too often while `mark` was there, and not long ago.
pub(super) fn was_cut_short(mark: &Path) -> bool {
    if ended_with(mark) < MAY_END {
        return false;
    }
    let left = std::fs::metadata(mark).and_then(|mark| mark.modified());
    let age = left.ok().and_then(|at| at.elapsed().ok());
    age.is_some_and(|age| age < LET_BE_FOR)
}
