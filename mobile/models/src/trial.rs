//! Loading the model for more languages, which a phone may not have the memory
//! for: iOS then ends the app, which can only tell by what it left behind.

use std::path::{Path, PathBuf};
use std::time::Duration;

use super::Held;

/// How long the model is let be after the app ended while it was being loaded.
/// The person may have closed it themselves, so not for good.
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

/// A file that is there for as long as this is.
pub(super) struct Mark(PathBuf);

impl Mark {
    pub fn leaves(at: &Path) -> Self {
        if let Err(why) = std::fs::write(at, "1") {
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

/// Whether the app ended not long ago while `mark` was there.
pub(super) fn was_cut_short(mark: &Path) -> bool {
    let left = std::fs::metadata(mark).and_then(|mark| mark.modified());
    let age = left.ok().and_then(|at| at.elapsed().ok());
    age.is_some_and(|age| age < LET_BE_FOR)
}
