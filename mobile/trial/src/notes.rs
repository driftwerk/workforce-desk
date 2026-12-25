use std::fs::OpenOptions;
use std::io::{ErrorKind, Write};
use std::path::PathBuf;

/// How the last line of notes that weren't cut short starts.
const END: &str = "End: ";

/// What a run found, kept line by line as it finds it, so what iOS closes the
/// app over is still there.
#[derive(Debug, Clone)]
pub(crate) struct Notes(PathBuf);

impl Notes {
    pub fn at(path: PathBuf) -> Self {
        Self(path)
    }

    /// What was kept, ended if the app closed before its run did.
    pub fn read(&self) -> String {
        let mut text = std::fs::read_to_string(&self.0).unwrap_or_else(|why| {
            if why.kind() != ErrorKind::NotFound {
                tracing::warn!(error = %why, "the trial's notes can't be read");
            }
            String::new()
        });
        let cut_short = text.lines().last().is_some_and(|l| !l.starts_with(END));
        if cut_short {
            text.push_str(&self.end("the app closed before this finished"));
        }
        text
    }

    pub fn clear(&self) {
        match std::fs::remove_file(&self.0) {
            Err(why) if why.kind() != ErrorKind::NotFound => {
                tracing::warn!(error = %why, "the trial's old notes can't be removed");
            }
            _ => {}
        }
    }

    /// Keeps `line`, and gives it as it was kept.
    pub fn add(&self, line: &str) -> String {
        let line = format!("{line}\n");
        let kept = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.0)
            .and_then(|mut file| file.write_all(line.as_bytes()));
        if let Err(why) = kept {
            tracing::warn!(error = %why, "the trial's notes can't be kept");
        }
        line
    }

    pub fn end(&self, how: &str) -> String {
        self.add(&format!("{END}{how}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_was_kept_is_read_again_and_a_run_cut_short_says_so() {
        let dir = tempfile::tempdir().unwrap();
        let notes = Notes::at(dir.path().join("speed.txt"));
        assert_eq!(notes.read(), "");
        notes.add("one");
        notes.add("two");
        let cut = "one\ntwo\nEnd: the app closed before this finished\n";
        assert_eq!(notes.read(), cut);
        assert_eq!(notes.read(), cut);
        notes.clear();
        notes.clear();
        notes.add("three");
        notes.end("finished");
        assert_eq!(notes.read(), "three\nEnd: finished\n");
    }
}
