//! Where the voiceprint is kept: `voice/voiceprint/` in Desk's folder, with
//! the speech of each enrolment step beside it as 16-bit WAV, so a later
//! model can be given the same voice without the person enrolling again.
//! The folder is replaced whole, so a voiceprint is never half written.

use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};

use eyre::{Context, Result};

use super::sample::clearest;
use super::{Calibration, Take, VERSION, Voiceprint};
use crate::resample::SPEECH_RATE;

const PRINT: &str = "voiceprint.json";
const SAMPLE: &str = "sample.wav";

#[derive(Debug, Clone)]
pub struct Store {
    dir: PathBuf,
}

impl Store {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self { dir: dir.into() }
    }

    /// `voice/voiceprint` under Desk's folder.
    #[cfg(not(target_os = "ios"))]
    pub fn in_desk(paths: &desk_core::Paths) -> Self {
        Self::new(paths.root.join("voice").join("voiceprint"))
    }

    /// The voiceprint, if the person has taught Desk their voice. One Desk
    /// can't read (from a newer Desk) reads as none. A save cut short
    /// between putting the old folder aside and the new one in place is
    /// finished with the old one.
    pub fn read(&self) -> Result<Option<Voiceprint>> {
        let old = sibling(&self.dir, "old");
        if !self.dir.exists() && old.exists() {
            std::fs::rename(&old, &self.dir)
                .with_context(|| format!("restoring {}", self.dir.display()))?;
        }
        match std::fs::read(self.dir.join(PRINT)) {
            Ok(bytes) => Ok(serde_json::from_slice::<Voiceprint>(&bytes)
                .inspect_err(|e| tracing::warn!("voice: the voiceprint can't be read: {e}"))
                .ok()
                .filter(|print| print.version <= VERSION)),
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
            written(
                &staging.join(format!("enrol-{}.wav", take.step.name())),
                &wav(&take.speech),
            )?;
        }
        if let Some(sample) = clearest(print, takes) {
            written(&staging.join(SAMPLE), &wav(&sample))?;
        }
        written(&staging.join(PRINT), &serde_json::to_vec_pretty(print)?)?;
        let old = sibling(&self.dir, "old");
        remove(&old)?;
        if self.dir.exists() {
            std::fs::rename(&self.dir, &old)?;
        }
        std::fs::rename(&staging, &self.dir)
            .with_context(|| format!("keeping the voiceprint in {}", self.dir.display()))?;
        remove(&old)
    }

    /// Keeps `room` with the voiceprint, in place of the one before it for
    /// the same microphone. `false` when there is no voiceprint, or it is
    /// not the one `room` was made with.
    pub fn calibrated(&self, room: Calibration) -> Result<bool> {
        let Some(mut print) = self.read()? else {
            return Ok(false);
        };
        if room.centroid.cosine(&print.centroid()) <= super::SAME_CENTROID {
            return Ok(false);
        }
        print.rooms.retain(|r| r.device != room.device);
        print.rooms.push(room);
        let partial = self.dir.join(".voiceprint.partial");
        written(&partial, &serde_json::to_vec_pretty(&print)?)?;
        std::fs::rename(&partial, self.dir.join(PRINT))?;
        Ok(true)
    }

    /// The 3 s sample of the person's voice target-speaker extraction is
    /// given, as a WAV file. A voiceprint kept before the sample was made is
    /// given one from the speech kept beside it. `None` with no voiceprint,
    /// or when the speech kept is too short to cut a sample from.
    pub fn sample(&self) -> Result<Option<PathBuf>> {
        let Some(print) = self.read()? else {
            return Ok(None);
        };
        let path = self.dir.join(SAMPLE);
        if path.exists() {
            return Ok(Some(path));
        }
        let takes: Vec<Take> = print
            .enrolled
            .iter()
            .filter_map(|e| {
                let bytes =
                    std::fs::read(self.dir.join(format!("enrol-{}.wav", e.step.name()))).ok()?;
                let audio = crate::decode::decode(bytes, None).ok()?;
                Some(Take::new(e.step, e.device.clone(), audio.samples))
            })
            .collect();
        let Some(sample) = clearest(&print, &takes) else {
            return Ok(None);
        };
        let partial = self.dir.join(".sample.partial");
        written(&partial, &wav(&sample))?;
        std::fs::rename(&partial, &path)?;
        Ok(Some(path))
    }

    /// Forgets the voice: the voiceprint and every recording kept with it,
    /// what a save left aside first, so nothing is restored from it.
    pub fn forget(&self) -> Result<()> {
        remove(&sibling(&self.dir, "old"))?;
        remove(&sibling(&self.dir, "partial"))?;
        remove(&self.dir)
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

/// `bytes` at `path`, on the disk before it returns.
fn written(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut file = File::create(path)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    Ok(())
}

/// `samples` as a 16 kHz mono 16-bit PCM WAV file.
pub fn wav(samples: &[f32]) -> Vec<u8> {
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
    header.into_iter().chain(pcm).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voiceprint::tests::{ByLevel, voice};
    use crate::voiceprint::{Embedding, Step};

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

        assert!(store.dir.join(SAMPLE).exists(), "kept with the voiceprint");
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
    fn the_sample_is_kept_with_the_voiceprint_and_made_for_one_kept_before_it() {
        let root = tempfile::tempdir().unwrap();
        let store = Store::new(root.path().join("voiceprint"));
        assert_eq!(store.sample().unwrap(), None);
        let takes = [Take::new(Step::QuietClose, None, voice(0.25, 8.0))];
        let print = Voiceprint::of(&ByLevel, &takes, 1).unwrap();
        store.save(&print, &takes).unwrap();
        let path = store.sample().unwrap().unwrap();
        let audio = crate::decode::decode(std::fs::read(&path).unwrap(), None).unwrap();
        assert_eq!(audio.samples.len(), 3 * SPEECH_RATE as usize);
        assert!((audio.samples[10] - 0.25).abs() < 1e-3);

        std::fs::remove_file(&path).unwrap();
        assert_eq!(store.sample().unwrap().as_deref(), Some(path.as_path()));
        assert_eq!(
            crate::decode::decode(std::fs::read(&path).unwrap(), None)
                .unwrap()
                .samples
                .len(),
            3 * SPEECH_RATE as usize
        );
        assert!(!store.dir.join(".sample.partial").exists());
        store.forget().unwrap();
        assert_eq!(store.sample().unwrap(), None);
    }

    #[test]
    fn a_voiceprint_this_desk_cant_read_is_none() {
        let root = tempfile::tempdir().unwrap();
        let store = Store::new(root.path());
        std::fs::write(root.path().join(PRINT), b"{\"version\": 9}").unwrap();
        assert_eq!(store.read().unwrap(), None);
        let takes = [Take::new(Step::QuietClose, None, voice(0.25, 4.0))];
        let newer = Voiceprint {
            version: VERSION + 1,
            ..Voiceprint::of(&ByLevel, &takes, 1).unwrap()
        };
        std::fs::write(root.path().join(PRINT), serde_json::to_vec(&newer).unwrap()).unwrap();
        assert_eq!(store.read().unwrap(), None);
    }

    #[test]
    fn a_save_cut_short_keeps_the_voiceprint_before_it_and_forget_ends_it() {
        let root = tempfile::tempdir().unwrap();
        let store = Store::new(root.path().join("voiceprint"));
        let takes = [Take::new(Step::QuietClose, None, voice(0.25, 4.0))];
        let print = Voiceprint::of(&ByLevel, &takes, 1).unwrap();
        store.save(&print, &takes).unwrap();
        let old = sibling(&store.dir, "old");
        std::fs::rename(&store.dir, &old).unwrap();
        std::fs::create_dir_all(sibling(&store.dir, "partial")).unwrap();
        assert_eq!(store.read().unwrap(), Some(print));
        assert!(!old.exists());

        std::fs::rename(&store.dir, &old).unwrap();
        store.forget().unwrap();
        assert_eq!(store.read().unwrap(), None);
        assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 0);
    }
    #[test]
    fn a_room_is_kept_with_the_voiceprint_it_was_made_with_and_one_for_each_microphone() {
        use crate::room::{Counted, Verdict};
        let root = tempfile::tempdir().unwrap();
        let store = Store::new(root.path().join("voiceprint"));
        let takes = [Take::new(Step::QuietClose, None, voice(0.25, 4.0))];
        let print = Voiceprint::of(&ByLevel, &takes, 1).unwrap();
        let counted = Counted::from(crate::trials::Rate::of(0, 100));
        let room = |device: &str, passed, centroid| Calibration {
            device: device.into(),
            made: 5,
            centroid,
            thresholds: crate::personal::Thresholds::MEASURED,
            verdict: Verdict {
                passed,
                missed: counted,
                accepted: counted,
                missed_short: counted,
                accepted_short: counted,
                room_voices: 0,
                reference_voices: 0,
                overlap: None,
                room_level: None,
                speech_above_room: None,
            },
        };
        assert!(
            !store
                .calibrated(room("USB", true, print.centroid()))
                .unwrap()
        );
        store.save(&print, &takes).unwrap();
        assert!(
            store
                .calibrated(room("USB", false, print.centroid()))
                .unwrap()
        );
        assert!(
            store
                .calibrated(room("USB", true, print.centroid()))
                .unwrap()
        );
        assert!(
            store
                .calibrated(room("Built-in", false, print.centroid()))
                .unwrap()
        );
        let kept = store.read().unwrap().unwrap();
        assert_eq!(kept.rooms.len(), 2);
        assert!(kept.calibration("USB").is_some());
        assert!(kept.calibration("Built-in").is_none(), "failed");
        assert!(kept.calibration("Other").is_none());
        let other = Embedding::new(vec![0.0, 1.0]).unwrap();
        assert!(!store.calibrated(room("USB", true, other)).unwrap());
        store.save(&print, &takes).unwrap();
        assert!(
            store.read().unwrap().unwrap().rooms.is_empty(),
            "teaching again clears them"
        );
    }
}
