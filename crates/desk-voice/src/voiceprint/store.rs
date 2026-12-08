//! Where the voiceprint is kept: `voice/voiceprint/` in Desk's folder, with
//! the speech of each enrolment step beside it as 16-bit WAV, so a later
//! model can be given the same voice without the person enrolling again.
//! The folder is replaced whole, so a voiceprint is never half written.

use std::path::{Path, PathBuf};

use eyre::{Context, Result};

use super::{Take, Voiceprint};
use crate::resample::SPEECH_RATE;

const PRINT: &str = "voiceprint.json";

#[derive(Debug, Clone)]
pub struct Store {
    dir: PathBuf,
}

impl Store {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self { dir: dir.into() }
    }

    /// `voice/voiceprint` under Desk's folder.
    pub fn in_desk(paths: &desk_core::Paths) -> Self {
        Self::new(paths.root.join("voice").join("voiceprint"))
    }

    /// The voiceprint, if the person has taught Desk their voice. One Desk
    /// can't read (from a newer Desk) reads as none.
    pub fn read(&self) -> Result<Option<Voiceprint>> {
        match std::fs::read(self.dir.join(PRINT)) {
            Ok(bytes) => Ok(serde_json::from_slice(&bytes)
                .inspect_err(|e| tracing::warn!("voice: the voiceprint can't be read: {e}"))
                .ok()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e).with_context(|| format!("reading {}", self.dir.display())),
        }
    }

    /// Keeps `print` and the speech it was made from, in place of whatever
    /// was kept before.
    pub fn save(&self, print: &Voiceprint, takes: &[Take]) -> Result<()> {
        let parent = self.dir.parent().unwrap_or(Path::new("."));
        std::fs::create_dir_all(parent)?;
        let staging = sibling(&self.dir, "partial");
        remove(&staging)?;
        std::fs::create_dir_all(&staging)?;
        for take in takes {
            write_wav(
                &staging.join(format!("enrol-{}.wav", take.step.name())),
                &take.speech,
            )?;
        }
        std::fs::write(staging.join(PRINT), serde_json::to_vec_pretty(print)?)?;
        let old = sibling(&self.dir, "old");
        remove(&old)?;
        if self.dir.exists() {
            std::fs::rename(&self.dir, &old)?;
        }
        std::fs::rename(&staging, &self.dir)
            .with_context(|| format!("keeping the voiceprint in {}", self.dir.display()))?;
        remove(&old)
    }

    /// Forgets the voice: the voiceprint and every recording kept with it.
    pub fn forget(&self) -> Result<()> {
        remove(&self.dir)?;
        remove(&sibling(&self.dir, "partial"))?;
        remove(&sibling(&self.dir, "old"))
    }
}

fn sibling(dir: &Path, suffix: &str) -> PathBuf {
    let name = dir
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("voiceprint");
    dir.with_file_name(format!(".{name}.{suffix}"))
}

fn remove(path: &Path) -> Result<()> {
    match std::fs::remove_dir_all(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

/// 16 kHz mono 16-bit PCM.
fn write_wav(path: &Path, samples: &[f32]) -> Result<()> {
    let data = (samples.len() * 2) as u32;
    let header = [
        b"RIFF".as_slice(),
        &(36 + data).to_le_bytes(),
        b"WAVEfmt ",
        &16u32.to_le_bytes(),
        &1u16.to_le_bytes(),
        &1u16.to_le_bytes(),
        &SPEECH_RATE.to_le_bytes(),
        &(SPEECH_RATE * 2).to_le_bytes(),
        &2u16.to_le_bytes(),
        &16u16.to_le_bytes(),
        b"data",
        &data.to_le_bytes(),
    ]
    .concat();
    let pcm = samples
        .iter()
        .flat_map(|s| ((s.clamp(-1.0, 1.0) * i16::MAX as f32) as i16).to_le_bytes());
    std::fs::write(path, header.into_iter().chain(pcm).collect::<Vec<u8>>())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voiceprint::Step;
    use crate::voiceprint::tests::{ByLevel, voice};

    #[test]
    fn a_voiceprint_is_kept_with_its_speech_and_forgotten_whole() {
        let root = tempfile::tempdir().unwrap();
        let store = Store::new(root.path().join("voice").join("voiceprint"));
        assert_eq!(store.read().unwrap(), None);
        let takes = [Take::new(Step::QuietClose, None, voice(0.25, 4.0))];
        let print = Voiceprint::of(&ByLevel, &takes, 1).unwrap();
        store.save(&print, &takes).unwrap();
        assert_eq!(store.read().unwrap().as_ref(), Some(&print));
        let wav = store.dir.join("enrol-quiet-close.wav");
        let audio = crate::decode::decode(std::fs::read(&wav).unwrap(), None).unwrap();
        assert_eq!(audio.rate, SPEECH_RATE);
        assert_eq!(audio.samples.len(), takes[0].speech.len());
        assert!((audio.samples[100] - 0.25).abs() < 1e-3);

        let again = [Take::new(Step::RoomFar, None, voice(0.5, 4.0))];
        let newer = Voiceprint::of(&ByLevel, &again, 2).unwrap();
        store.save(&newer, &again).unwrap();
        assert_eq!(store.read().unwrap(), Some(newer));
        assert!(!wav.exists());
        assert_eq!(
            std::fs::read_dir(root.path().join("voice"))
                .unwrap()
                .count(),
            1
        );

        store.forget().unwrap();
        assert_eq!(store.read().unwrap(), None);
        assert!(!store.dir.exists());
        store.forget().unwrap();
    }

    #[test]
    fn a_voiceprint_this_desk_cant_read_is_none() {
        let root = tempfile::tempdir().unwrap();
        let store = Store::new(root.path());
        std::fs::write(root.path().join(PRINT), b"{\"version\": 9}").unwrap();
        assert_eq!(store.read().unwrap(), None);
    }
}
