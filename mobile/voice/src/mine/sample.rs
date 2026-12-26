//! The clearest stretch of the person's voice, in the one file that the separator
//! reads it from, and only while it does.

use std::fs::{OpenOptions, remove_file};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use desk_voice::voiceprint::sample::wav;
use eyre::{Result, eyre};

type Creates = Box<dyn Fn(&Path) -> Result<(), String> + Send + Sync>;

pub struct SampleFile {
    path: PathBuf,
    /// Makes it, empty, so that it can't be read while the phone is locked.
    creates: Creates,
    /// A conversation may want it while a test is still at it.
    is_lent: Mutex<()>,
}

/// It is there for no longer than this.
struct Lent<'a>(&'a SampleFile);

impl Drop for Lent<'_> {
    fn drop(&mut self) {
        self.0.removes();
    }
}

impl SampleFile {
    /// What was left at `path` when the app was ended is removed.
    pub fn new(
        path: PathBuf,
        creates: impl Fn(&Path) -> Result<(), String> + Send + Sync + 'static,
    ) -> Self {
        let file = Self {
            path,
            creates: Box::new(creates),
            is_lent: Mutex::default(),
        };
        file.removes();
        file
    }

    /// What `reads` makes of `sample`.
    pub fn lends<T>(&self, sample: &[f32], reads: impl FnOnce(&Path) -> Result<T>) -> Result<T> {
        let _is_lent = self.is_lent.lock().unwrap_or_else(PoisonError::into_inner);
        let _lent = Lent(self);
        (self.creates)(&self.path).map_err(|why| eyre!(why))?;
        let mut file = OpenOptions::new().write(true).open(&self.path)?;
        file.write_all(&wav(sample))?;
        drop(file);
        reads(&self.path).map_err(|why| eyre!("{why:#}"))
    }

    pub fn removes(&self) {
        match remove_file(&self.path) {
            Err(why) if why.kind() != ErrorKind::NotFound => {
                tracing::error!(error = %why, "a sample of the person's voice wasn't removed");
            }
            _ => {}
        }
    }
}
