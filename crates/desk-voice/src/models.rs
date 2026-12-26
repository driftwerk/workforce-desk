//! The speech models: fetched on first use, checked against a pinned size and
//! SHA-256, and unpacked to only the files Desk reads. An address is pinned to
//! a commit wherever its publisher has the file under one: a release's file
//! can be replaced under the same name.

use std::collections::HashMap;
use std::fmt;
use std::fs::{File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError, TryLockError};
use std::time::Duration;

use eyre::{Context, Report, Result, bail, eyre};
use sha2::{Digest, Sha256};
use ureq::{Agent, Body};

pub struct Model {
    pub id: &'static str,
    pub sources: &'static [Source],
    /// Markers of copies installed from sources no longer used, which hold
    /// the same files and so stay installed.
    pub earlier: &'static [&'static str],
}

impl Model {
    /// How much is downloaded for it.
    pub fn size(&self) -> u64 {
        self.sources.iter().map(|s| s.size).sum()
    }
}

pub struct Source {
    pub url: &'static str,
    pub sha256: &'static str,
    pub size: u64,
    pub files: Files,
}

pub enum Files {
    /// The download is the file itself, saved under this name.
    Single(&'static str),
    /// A `.tar.bz2` with one top-level folder; only these members are kept.
    Archive(&'static [&'static str]),
}

pub const VAD: Model = Model {
    id: "silero-vad-v5",
    sources: &[Source {
        url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx",
        sha256: "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6",
        size: 643_854,
        files: Files::Single("silero_vad.onnx"),
    }],
    earlier: &[],
};

pub const KWS: Model = Model {
    id: "kws-zipformer-gigaspeech-3.3M-2024-01-01",
    sources: &[Source {
        url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01.tar.bz2",
        sha256: "f170013b4716e41b62b9bfd809687c207cef798ef9bc6534d524e17af9b6561a",
        size: 17_626_723,
        files: Files::Archive(&[
            "encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx",
            "decoder-epoch-12-avg-2-chunk-16-left-64.onnx",
            "joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx",
            "tokens.txt",
            "bpe.model",
        ]),
    }],
    earlier: &[],
};

pub const ASR: Model = Model {
    id: "parakeet-tdt-transducer-110m-en-int8",
    sources: &[Source {
        url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet_tdt_transducer_110m-en-36000-int8.tar.bz2",
        sha256: "f628312e9fdf8686374cb01a69425c41732529d540860311f16f37cbc32cfe9b",
        size: 108_035_095,
        files: Files::Archive(&[
            "encoder.int8.onnx",
            "decoder.int8.onnx",
            "joiner.int8.onnx",
            "tokens.txt",
        ]),
    }],
    earlier: &[],
};

/// Parakeet TDT 0.6B v3: 25 European languages, Portuguese among them, the
/// language told from each utterance. Fetched only for an agent who listens
/// in more than English ([`crate::voices::Hearing::Multilingual`]).
pub const ASR_MULTI: Model = Model {
    id: "parakeet-tdt-0.6b-v3-int8",
    sources: &[
        Source {
            url: "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/encoder.int8.onnx",
            sha256: "1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479",
            size: 652_282_294,
            files: Files::Single("encoder.int8.onnx"),
        },
        Source {
            url: "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/decoder.int8.onnx",
            sha256: "0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5",
            size: 11_845_274,
            files: Files::Single("decoder.int8.onnx"),
        },
        Source {
            url: "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/joiner.int8.onnx",
            sha256: "cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98",
            size: 6_355_277,
            files: Files::Single("joiner.int8.onnx"),
        },
        Source {
            url: "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/tokens.txt",
            sha256: "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d",
            size: 93_939,
            files: Files::Single("tokens.txt"),
        },
    ],
    // sherpa-onnx's archive, since replaced under the same name. Its files
    // were these, by SHA-256.
    earlier: &["1495e91b59d7fc53ddca91f3431758ec99f8fa253fdb0e1e851be0f72b14b0f9"],
};

pub const TTS: Model = Model {
    id: "kokoro-int8-multi-lang-v1_0",
    sources: &[
        Source {
            url: "https://huggingface.co/csukuangfj/kokoro-int8-multi-lang-v1_0/resolve/57adb37fc0e8d4bd430cfc1b8f8c2294945b9af2/model.int8.onnx",
            sha256: "75635ea3b85a32d00094dcdd61a258aba87c160f7c264c304a7b3ae9d734195e",
            size: 114_202_993,
            files: Files::Single("model.int8.onnx"),
        },
        Source {
            url: "https://huggingface.co/csukuangfj/kokoro-int8-multi-lang-v1_0/resolve/57adb37fc0e8d4bd430cfc1b8f8c2294945b9af2/voices.bin",
            sha256: "1c5a5b983d3d50d8586d437a51f3faa2da7919ce76a013c081e65671a3447c29",
            size: 28_200_960,
            files: Files::Single("voices.bin"),
        },
        Source {
            url: "https://huggingface.co/csukuangfj/kokoro-int8-multi-lang-v1_0/resolve/57adb37fc0e8d4bd430cfc1b8f8c2294945b9af2/tokens.txt",
            sha256: "6ebb6bb288f20f3ae8d004d3c2ca27697da27c037d75e81a60e2a6a663f95425",
            size: 687,
            files: Files::Single("tokens.txt"),
        },
        // The model's own English lexicon lacks names and contractions
        // ("what's", "Allan"), which Kokoro then skips; this one has them.
        Source {
            url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/lexicon-en-us.txt",
            sha256: "8b67ae549a465eee78f92ecb74644ad90c3c58ce65f19c68baf85878a10ef73a",
            size: 6_305_773,
            files: Files::Single("lexicon-en-us.txt"),
        },
    ],
    // sherpa-onnx's archive of the same three files, and the lexicon.
    earlier: &[concat!(
        "72c347230107ef8a31098ec4d468a605244beef5f1ed00db97efa13518800653\n",
        "8b67ae549a465eee78f92ecb74644ad90c3c58ce65f19c68baf85878a10ef73a",
    )],
};

/// WeSpeaker's CAM++-LM speaker embedding, trained on VoxCeleb (CC BY 4.0):
/// Only my voice's voiceprint, fetched when the person first teaches Desk
/// their voice.
pub const SPEAKER: Model = Model {
    id: "wespeaker-en-voxceleb-campp-lm",
    sources: &[Source {
        url: "https://huggingface.co/csukuangfj/speaker-embedding-models/resolve/7829dca2f727a909e19d85983779c16db91a8f98/wespeaker_en_voxceleb_CAM++_LM.onnx",
        sha256: "0be5daa2973ccf935ff75016ac908e78a2b8bba6b0d92a4d51474a6f4e767704",
        size: 29_281_678,
        files: Files::Single("speaker.onnx"),
    }],
    earlier: &[],
};

/// VoxLock 1.1.1's target-speaker extraction (Apache-2.0): a 27M-parameter
/// causal band-split RNN conditioned on a 3 s sample of the person's voice,
/// in two files (the enroller, and the 8-bit chunk model). Only my voice's
/// extraction, fetched when it is first wanted.
pub const VOXLOCK: Model = Model {
    id: "voxlock-1.1.1-int8",
    sources: &[
        Source {
            url: "https://github.com/arbazsiddiqui/voxlock/releases/download/sherpa-onnx-models/voxlock_enroll.onnx",
            sha256: "5d06048c156bb8cd422d29848e6d38fb26a7b39f6f7fd92eccf2a6ed1ce003c6",
            size: 12_476_014,
            files: Files::Single("voxlock_enroll.onnx"),
        },
        Source {
            url: "https://github.com/arbazsiddiqui/voxlock/releases/download/sherpa-onnx-models/voxlock_chunk_int8.onnx",
            sha256: "df61a9d0062b0adbcf1182302b1eb8b815f15ac47ea4923e8e164c1aff64121d",
            size: 66_608_910,
            files: Files::Single("voxlock_chunk_int8.onnx"),
        },
    ],
    earlier: &[],
};

/// What the cascade always runs on.
pub const CASCADE: [&Model; 4] = [&VAD, &KWS, &ASR, &TTS];

/// What a spoken conversation on a phone runs on, where no name is listened for.
pub const PHONE: [&Model; 3] = [&VAD, &ASR, &TTS];

/// Every model Desk may keep: the cascade's, and those fetched only when
/// wanted. Anything else in the folder is removed.
pub const ALL: [&Model; 7] = [&VAD, &KWS, &ASR, &ASR_MULTI, &TTS, &SPEAKER, &VOXLOCK];

/// What a model download has done so far, across everything missing.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Progress<'a> {
    pub model: &'a str,
    pub done: u64,
    pub total: u64,
}

impl Progress<'_> {
    pub fn fraction(&self) -> f32 {
        if self.total == 0 {
            1.0
        } else {
            (self.done as f64 / self.total as f64) as f32
        }
    }
}

/// `~/Library/Application Support/Desk/voice/models` (or under `DESK_HOME`).
#[cfg(not(target_os = "ios"))]
pub fn default_dir(paths: &desk_core::Paths) -> PathBuf {
    paths.root.join("voice").join("models")
}

/// The folder the models live in.
#[derive(Debug, Clone)]
pub struct Models {
    root: PathBuf,
    /// Set for one that goes on from what is here: how long it waits for a
    /// server that has gone quiet.
    quiet: Option<Duration>,
}

const MARKER: &str = ".installed";
/// The sources a staging folder has whole, by SHA-256.
const FETCHED: &str = ".fetched";

/// How long a phone waits for a server that has gone quiet.
const QUIET: Duration = Duration::from_secs(10);

impl Models {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self {
            root: root.into(),
            quiet: None,
        }
    }

    /// As [`Models::new`], for a phone: what was fetched of a model stays when
    /// that is cut short, and [`Models::ensure`] goes on from it. A server that
    /// goes quiet is given up on, as a phone's connection ends without a word.
    pub fn going_on(root: impl Into<PathBuf>) -> Self {
        Self {
            root: root.into(),
            quiet: Some(QUIET),
        }
    }

    pub fn file(&self, model: &Model, name: &str) -> PathBuf {
        self.root.join(model.id).join(name)
    }

    pub fn file_str(&self, model: &Model, name: &str) -> String {
        self.file(model, name).to_string_lossy().into_owned()
    }

    pub fn installed(&self, model: &Model) -> bool {
        let dir = self.root.join(model.id);
        std::fs::read_to_string(dir.join(MARKER))
            .is_ok_and(|m| m == marker(model) || model.earlier.contains(&m.as_str()))
            && kept_files(model).all(|f| dir.join(f).is_file())
    }

    pub fn missing(&self, wanted: &[&'static Model]) -> Vec<&'static Model> {
        wanted
            .iter()
            .copied()
            .filter(|m| !self.installed(m))
            .collect()
    }

    /// How much of what is downloaded for `model` is here.
    pub fn here(&self, model: &Model) -> u64 {
        if self.installed(model) {
            return model.size();
        }
        let staging = self.staging(model);
        let here = |s: &Source| match is_fetched(&staging, s) {
            true => s.size,
            false => size_of(&partial(&staging, s)).min(s.size),
        };
        model.sources.iter().map(here).sum()
    }

    /// The free space it takes to fetch what is missing of `wanted`: an archive
    /// and what is in it are there together for a while.
    pub fn room_for(&self, wanted: &[&'static Model]) -> u64 {
        let missing = self.missing(wanted);
        let left: u64 = missing.iter().map(|m| m.size() - self.here(m)).sum();
        let unpacked: u64 = missing
            .iter()
            .flat_map(|m| m.sources.iter().map(|s| (self.staging(m), s)))
            .filter(|(staging, s)| matches!(s.files, Files::Archive(_)) && !is_fetched(staging, s))
            .map(|(_, s)| s.size + s.size / 2)
            .sum();
        left + unpacked
    }

    /// The space all that is in the folder takes up.
    pub fn on_disk(&self) -> u64 {
        std::fs::read_dir(&self.root)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|folder| std::fs::read_dir(folder.path()).ok())
            .flat_map(|files| files.flatten())
            .filter_map(|file| file.metadata().ok())
            .map(|file| file.len())
            .sum()
    }

    /// Removes `model`, and what is here of it if it isn't whole.
    pub fn remove(&self, model: &'static Model) -> Result<()> {
        self.give_up(model)?;
        remove(&self.root.join(model.id))
    }

    /// Removes what is here of `model` if it isn't whole.
    pub fn give_up(&self, model: &'static Model) -> Result<()> {
        let lock = installing(model);
        let _only = lock.lock().unwrap_or_else(PoisonError::into_inner);
        remove(&self.staging(model))
    }

    fn staging(&self, model: &Model) -> PathBuf {
        self.root.join(format!(".{}.partial", model.id))
    }

    /// Downloads whichever of `wanted` is missing, then removes anything in
    /// the folder that no model uses. A model another caller is installing is
    /// waited for, not fetched again beside it.
    pub fn ensure(
        &self,
        wanted: &[&'static Model],
        cancel: &AtomicBool,
        progress: &mut dyn FnMut(Progress),
    ) -> Result<()> {
        std::fs::create_dir_all(&self.root)
            .with_context(|| format!("creating {}", self.root.display()))?;
        let missing = self.missing(wanted);
        let total = missing.iter().map(|m| m.size()).sum();
        let mut done = 0;
        for model in missing {
            let lock = installing(model);
            let _only = wait_for(&lock, cancel)?;
            if !self.installed(model) {
                self.install(model, cancel, &mut |n| {
                    progress(Progress {
                        model: model.id,
                        done: done + n,
                        total,
                    });
                })?;
            }
            done += model.size();
        }
        self.keep_only(&ALL)
    }

    fn install(
        &self,
        model: &Model,
        cancel: &AtomicBool,
        progress: &mut dyn FnMut(u64),
    ) -> Result<()> {
        let staging = self.staging(model);
        if self.quiet.is_none() {
            remove(&staging)?;
        }
        std::fs::create_dir_all(&staging)?;
        forget_others(&staging, model)?;
        let mut before = 0;
        for source in model.sources {
            if is_fetched(&staging, source) {
                progress(before + source.size);
            } else {
                let download = partial(&staging, source);
                fetch(source, &download, self.quiet, cancel, &mut |n| {
                    progress(before + n)
                })
                .with_context(|| format!("downloading {}", source.url))?;
                match source.files {
                    Files::Single(name) => std::fs::rename(&download, staging.join(name))?,
                    Files::Archive(members) => unpack(&download, members, &staging)
                        .with_context(|| format!("unpacking {}", source.url))?,
                }
                let mut fetched = OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(staging.join(FETCHED))?;
                writeln!(fetched, "{}", source.sha256)?;
                remove(&download)?;
            }
            before += source.size;
        }
        for entry in std::fs::read_dir(&staging)? {
            let entry = entry?;
            let mut kept = kept_files(model).chain([FETCHED]);
            if !kept.any(|f| entry.file_name() == f) {
                remove(&entry.path())?;
            }
        }
        std::fs::write(staging.join(MARKER), marker(model))?;
        let dir = self.root.join(model.id);
        remove(&dir)?;
        std::fs::rename(&staging, &dir)?;
        remove(&dir.join(FETCHED))
    }

    /// Removes anything in the folder that isn't of `models`.
    pub fn keep_only(&self, models: &[&Model]) -> Result<()> {
        for entry in std::fs::read_dir(&self.root)? {
            let entry = entry?;
            let name = entry.file_name();
            // A known model's staging folder may be another download under
            // way; installing that model again clears a stale one.
            let known = |id: &str| name == id || name.to_str() == Some(&format!(".{id}.partial"));
            if !models.iter().any(|m| known(m.id)) {
                remove(&entry.path())?;
            }
        }
        Ok(())
    }
}

/// Held while `model` is installed, so two installs never share its staging
/// folder.
fn installing(model: &'static Model) -> Arc<Mutex<()>> {
    type Installs = Mutex<HashMap<&'static str, Arc<Mutex<()>>>>;
    static INSTALLING: LazyLock<Installs> = LazyLock::new(Mutex::default);
    INSTALLING
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .entry(model.id)
        .or_default()
        .clone()
}

/// `lock`, once nobody else holds it; an error once `cancel` is set first.
fn wait_for<'a>(lock: &'a Mutex<()>, cancel: &AtomicBool) -> Result<MutexGuard<'a, ()>> {
    loop {
        match lock.try_lock() {
            Ok(guard) => return Ok(guard),
            Err(TryLockError::Poisoned(e)) => return Ok(e.into_inner()),
            Err(TryLockError::WouldBlock) if cancel.load(Ordering::Relaxed) => bail!("cancelled"),
            Err(TryLockError::WouldBlock) => std::thread::sleep(Duration::from_millis(100)),
        }
    }
}

fn marker(model: &Model) -> String {
    model
        .sources
        .iter()
        .map(|s| s.sha256)
        .collect::<Vec<_>>()
        .join("\n")
}

fn kept_files(model: &Model) -> impl Iterator<Item = &'static str> {
    model.sources.iter().flat_map(files_of)
}

fn files_of(source: &Source) -> Vec<&'static str> {
    match source.files {
        Files::Single(name) => vec![name],
        Files::Archive(members) => members.to_vec(),
    }
}

/// Where `source` is downloaded to, before it is known to be whole.
fn partial(staging: &Path, source: &Source) -> PathBuf {
    staging.join(format!(".{}.download", source.sha256))
}

/// Whether `staging` has all of `source`, checked and in place.
fn is_fetched(staging: &Path, source: &Source) -> bool {
    std::fs::read_to_string(staging.join(FETCHED))
        .is_ok_and(|fetched| fetched.lines().any(|sha256| sha256 == source.sha256))
        && files_of(source).iter().all(|f| staging.join(f).is_file())
}

/// Has `staging` forget the sources it has whole that `model` has no longer:
/// one that takes a file's place would else count as the one before it.
fn forget_others(staging: &Path, model: &Model) -> Result<()> {
    let list = staging.join(FETCHED);
    let Ok(fetched) = std::fs::read_to_string(&list) else {
        return Ok(());
    };
    let is_ours = |line: &&str| model.sources.iter().any(|s| s.sha256 == *line);
    let ours: Vec<&str> = fetched.lines().filter(is_ours).collect();
    if ours.len() < fetched.lines().count() {
        remove(&list)?;
        std::fs::write(
            &list,
            ours.iter().map(|s| format!("{s}\n")).collect::<String>(),
        )?;
    }
    Ok(())
}

fn size_of(file: &Path) -> u64 {
    std::fs::metadata(file).map_or(0, |m| m.len())
}

fn remove(path: &Path) -> Result<()> {
    match std::fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() => std::fs::remove_dir_all(path)?,
        Ok(_) => std::fs::remove_file(path)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.into()),
    }
    Ok(())
}

/// Downloads `source` to `to`, refusing anything but its pinned size and
/// SHA-256.
pub fn download(source: &Source, to: &Path, cancel: &AtomicBool) -> Result<()> {
    fetch(source, to, None, cancel, &mut |_| {})
        .with_context(|| format!("downloading {}", source.url))
}

/// What was wrong with what came, or that it stopped coming.
#[derive(Debug)]
enum Fault {
    Short {
        got: u64,
        expected: u64,
    },
    TooLong {
        expected: u64,
    },
    /// Told before any of it came.
    OtherSize {
        declared: u64,
        expected: u64,
    },
    Other {
        sha256: String,
        expected: String,
    },
    Broken(io::Error),
}

impl fmt::Display for Fault {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Self::Short { got, expected } => write!(f, "got {got} bytes, expected {expected}"),
            Self::TooLong { expected } => write!(f, "larger than the expected {expected} bytes"),
            Self::OtherSize { declared, expected } => {
                write!(f, "it is {declared} bytes there, expected {expected}")
            }
            Self::Other { sha256, expected } => {
                write!(f, "SHA-256 is {sha256}, expected {expected}")
            }
            Self::Broken(why) => why.fmt(f),
        }
    }
}

impl std::error::Error for Fault {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Broken(why) => why.source(),
            _ => None,
        }
    }
}

/// Why [`Models::ensure`] failed, as far as it matters to what is done next.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cause {
    /// The connection, or the server for now: asking again may do.
    Lost,
    /// What came isn't what is pinned.
    Damaged,
    /// The address has nothing.
    Gone,
    /// The server won't give it.
    Refused,
    /// No secure connection could be made: something in between answered.
    Untrusted,
    /// The disk has no room left.
    Full,
    Other,
}

impl Cause {
    pub fn of(why: &Report) -> Self {
        let is_full = |e: &io::Error| {
            matches!(
                e.kind(),
                io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded
            )
        };
        if let Some(fault) = why.downcast_ref::<Fault>() {
            return match fault {
                Fault::Short { .. } | Fault::Broken(_) => Self::Lost,
                Fault::TooLong { .. } | Fault::OtherSize { .. } | Fault::Other { .. } => {
                    Self::Damaged
                }
            };
        }
        match why.downcast_ref::<ureq::Error>() {
            Some(ureq::Error::StatusCode(401 | 404 | 410 | 451)) => Self::Gone,
            Some(ureq::Error::StatusCode(408 | 425 | 429)) => Self::Lost,
            Some(ureq::Error::StatusCode(400..500) | ureq::Error::TooManyRedirects) => {
                Self::Refused
            }
            Some(ureq::Error::Tls(_) | ureq::Error::Rustls(_)) => Self::Untrusted,
            // What a handshake went wrong with comes as this.
            Some(ureq::Error::Io(e)) if e.kind() == io::ErrorKind::InvalidData => Self::Untrusted,
            Some(_) => Self::Lost,
            None if why.downcast_ref::<io::Error>().is_some_and(is_full) => Self::Full,
            None => Self::Other,
        }
    }
}

/// Downloads `source` to `to`; with `quiet`, from where `to` ends, and given up
/// on once nothing comes for so long.
fn fetch(
    source: &Source,
    to: &Path,
    quiet: Option<Duration>,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(u64),
) -> Result<()> {
    let mut hasher = Sha256::new();
    let mut n = 0;
    if quiet.is_some() && (1..=source.size).contains(&size_of(to)) {
        n = hash(to, &mut hasher)?;
        progress(n);
    }
    if n < source.size {
        if cancel.load(Ordering::Relaxed) {
            bail!("cancelled");
        }
        let (body, from) = match quiet {
            Some(quiet) => ask(&impatient(quiet), source, n)?,
            None => (ureq::get(source.url).call()?.into_body(), 0),
        };
        if from == 0 {
            hasher = Sha256::new();
            n = 0;
        }
        let mut body = body.into_reader();
        let mut file = match from {
            0 => File::create(to)?,
            _ => OpenOptions::new().append(true).open(to)?,
        };
        let mut buf = vec![0u8; 1 << 16];
        loop {
            if cancel.load(Ordering::Relaxed) {
                bail!("cancelled");
            }
            let read = body.read(&mut buf).map_err(Fault::Broken)?;
            if read == 0 {
                break;
            }
            n += read as u64;
            if n > source.size {
                break;
            }
            hasher.update(&buf[..read]);
            file.write_all(&buf[..read])?;
            progress(n);
        }
        file.sync_all()?;
    }
    let fits = verify(n, &hex(&hasher.finalize()), source);
    if matches!(fits, Err(Fault::TooLong { .. } | Fault::Other { .. })) {
        remove(to)?;
    }
    Ok(fits?)
}

/// Gives `hasher` all of `file`, and says how much that is.
fn hash(file: &Path, hasher: &mut Sha256) -> io::Result<u64> {
    let mut file = File::open(file)?;
    let mut buf = vec![0u8; 1 << 16];
    let mut n = 0;
    loop {
        match file.read(&mut buf)? {
            0 => return Ok(n),
            read => {
                hasher.update(&buf[..read]);
                n += read as u64;
            }
        }
    }
}

fn impatient(quiet: Duration) -> Agent {
    Agent::config_builder()
        .timeout_resolve(Some(quiet))
        .timeout_connect(Some(quiet))
        .timeout_recv_response(Some(2 * quiet))
        .timeout_per_read(Some(quiet))
        .timeout_per_write(Some(quiet))
        .build()
        .into()
}

/// What is at the address of `source` from its byte `from` on, or from its
/// start if the server can't do that, and which of the two it is.
fn ask(agent: &Agent, source: &Source, from: u64) -> Result<(Body, u64)> {
    let get = || agent.get(source.url).header("Accept-Encoding", "identity");
    if from > 0 {
        match get().header("Range", format!("bytes={from}-")).call() {
            Ok(answer) if answer.status() != 206 => return Ok((sized(answer, source)?, 0)),
            Ok(answer) if starts_at(&answer, from) => return Ok((sized(answer, source)?, from)),
            Ok(_) | Err(ureq::Error::StatusCode(416)) => {}
            Err(why) => return Err(why.into()),
        }
    }
    Ok((sized(get().call()?, source)?, 0))
}

/// What comes with `answer`, unless it says that all of it is another size than
/// `source` is.
fn sized(answer: ureq::http::Response<Body>, source: &Source) -> Result<Body, Fault> {
    let header = |name| answer.headers().get(name).and_then(|h| h.to_str().ok());
    let declared = match answer.status().as_u16() {
        206 => header("Content-Range").and_then(|range| range.rsplit('/').next()),
        _ if header("Content-Encoding").is_some() => None,
        _ => header("Content-Length"),
    };
    match declared.and_then(|size| size.parse().ok()) {
        Some(declared) if declared != source.size => Err(Fault::OtherSize {
            declared,
            expected: source.size,
        }),
        _ => Ok(answer.into_body()),
    }
}

fn starts_at(answer: &ureq::http::Response<Body>, from: u64) -> bool {
    answer
        .headers()
        .get("Content-Range")
        .and_then(|range| range.to_str().ok())
        .is_some_and(|range| range.starts_with(&format!("bytes {from}-")))
}

fn verify(size: u64, sha256: &str, source: &Source) -> Result<(), Fault> {
    let expected = source.size;
    match size {
        _ if size < expected => Err(Fault::Short {
            got: size,
            expected,
        }),
        _ if size > expected => Err(Fault::TooLong { expected }),
        _ if sha256 != source.sha256 => Err(Fault::Other {
            sha256: sha256.into(),
            expected: source.sha256.into(),
        }),
        _ => Ok(()),
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The member's name when it sits directly in the archive's one top-level
/// folder (`./top/name` or `top/name`); anything else is not a model file.
pub fn member_name(path: &Path) -> Option<&str> {
    let mut parts = path
        .components()
        .filter(|c| !matches!(c, Component::CurDir));
    match (parts.next(), parts.next(), parts.next()) {
        (Some(Component::Normal(_)), Some(Component::Normal(name)), None) => name.to_str(),
        _ => None,
    }
}

fn unpack(archive: &Path, members: &[&str], into: &Path) -> Result<()> {
    let mut tar = tar::Archive::new(bzip2::read::BzDecoder::new(File::open(archive)?));
    let mut found = Vec::new();
    for entry in tar.entries()? {
        let mut entry = entry?;
        if !entry.header().entry_type().is_file() {
            continue;
        }
        let path = entry.path()?.into_owned();
        let Some(name) = member_name(&path).and_then(|n| members.iter().find(|m| **m == n)) else {
            continue;
        };
        let mut out = File::create(into.join(name))?;
        std::io::copy(&mut entry, &mut out)?;
        out.sync_all()?;
        found.push(*name);
    }
    match members.iter().find(|m| !found.contains(m)) {
        Some(m) => Err(eyre!("{m} is not in the archive")),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc::{Receiver, channel};

    use super::*;

    #[test]
    fn members_are_files_directly_in_the_top_folder() {
        assert_eq!(
            member_name(Path::new("./kokoro/model.onnx")),
            Some("model.onnx")
        );
        assert_eq!(
            member_name(Path::new("kokoro/tokens.txt")),
            Some("tokens.txt")
        );
        assert_eq!(member_name(Path::new("kokoro/test_wavs/0.wav")), None);
        assert_eq!(member_name(Path::new("tokens.txt")), None);
        assert_eq!(member_name(Path::new("kokoro/../../etc/passwd")), None);
        assert_eq!(member_name(Path::new("/abs/tokens.txt")), None);
    }

    #[test]
    fn a_download_must_match_its_pin() {
        let s = &VAD.sources[0];
        assert!(verify(s.size, s.sha256, s).is_ok());
        assert!(verify(s.size - 1, s.sha256, s).is_err());
        assert!(verify(s.size, &"0".repeat(64), s).is_err());
        assert_eq!(
            hex(&Sha256::digest(b"abc")),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn unpacks_only_the_listed_members() {
        let dir = tempfile::tempdir().unwrap();
        let archive = dir.path().join("m.tar.bz2");
        {
            let bz = bzip2::write::BzEncoder::new(
                File::create(&archive).unwrap(),
                bzip2::Compression::fast(),
            );
            let mut tar = tar::Builder::new(bz);
            for (path, body) in [
                ("./top/keep.txt", "k"),
                ("./top/skip.txt", "s"),
                ("./top/sub/keep.txt", "x"),
            ] {
                let mut h = tar::Header::new_gnu();
                h.set_size(body.len() as u64);
                h.set_mode(0o644);
                h.set_cksum();
                tar.append_data(&mut h, path, body.as_bytes()).unwrap();
            }
            tar.into_inner().unwrap().finish().unwrap();
        }
        let out = dir.path().join("out");
        std::fs::create_dir(&out).unwrap();
        unpack(&archive, &["keep.txt"], &out).unwrap();
        assert_eq!(std::fs::read_to_string(out.join("keep.txt")).unwrap(), "k");
        assert!(!out.join("skip.txt").exists());
        assert!(unpack(&archive, &["absent.txt"], &out).is_err());
    }

    #[test]
    fn the_extraction_model_is_kept_but_never_part_of_the_cascade() {
        assert!(ALL.iter().any(|m| m.id == VOXLOCK.id));
        assert!(!CASCADE.iter().any(|m| m.id == VOXLOCK.id));
        assert_eq!(VOXLOCK.sources.len(), 2);
    }

    #[test]
    fn each_model_has_one_install_at_a_time() {
        assert!(Arc::ptr_eq(&installing(&TTS), &installing(&TTS)));
        assert!(!Arc::ptr_eq(&installing(&TTS), &installing(&ASR)));
    }

    #[test]
    fn waiting_for_another_install_stops_once_cancelled() {
        let lock = Mutex::new(());
        let held = lock.lock().unwrap();
        assert!(wait_for(&lock, &AtomicBool::new(true)).is_err());
        drop(held);
        assert!(wait_for(&lock, &AtomicBool::new(true)).is_ok());
    }

    #[test]
    fn prune_keeps_only_known_models() {
        let dir = tempfile::tempdir().unwrap();
        let models = Models::new(dir.path());
        std::fs::create_dir_all(dir.path().join(VAD.id)).unwrap();
        std::fs::create_dir_all(dir.path().join(ASR_MULTI.id)).unwrap();
        std::fs::create_dir_all(dir.path().join("old-model")).unwrap();
        std::fs::write(dir.path().join(".stale.partial"), "").unwrap();
        let fetching = format!(".{}.partial", ASR_MULTI.id);
        std::fs::create_dir_all(dir.path().join(&fetching)).unwrap();
        models.keep_only(&ALL).unwrap();
        assert!(dir.path().join(&fetching).exists());
        assert!(dir.path().join(VAD.id).exists());
        assert!(dir.path().join(ASR_MULTI.id).exists());
        assert!(!dir.path().join("old-model").exists());
        assert!(!dir.path().join(".stale.partial").exists());
    }

    /// An address that answers each caller in turn with what is written here,
    /// and hangs up; and what each asked.
    fn scripted(answers: Vec<String>) -> (&'static str, Receiver<String>) {
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let at = format!("http://{}/model", server.local_addr().unwrap());
        let (tell, asked) = channel();
        std::thread::spawn(move || {
            for answer in answers {
                let (mut caller, _) = server.accept().unwrap();
                let mut request = [0; 1024];
                let n = caller.read(&mut request).unwrap();
                let _ = tell.send(String::from_utf8_lossy(&request[..n]).to_lowercase());
                let _ = caller.write_all(answer.as_bytes());
            }
        });
        (at.leak(), asked)
    }

    fn answer(status: &str, body: &str, declared: usize) -> String {
        format!(
            "HTTP/1.1 {status}\r\nContent-Length: {declared}\r\nConnection: close\r\n\r\n{body}"
        )
    }

    /// What the address answers each caller in turn: all of the body it
    /// declared, or only its start before hanging up.
    fn serving(answers: &[(&str, usize)]) -> &'static str {
        let answers = answers
            .iter()
            .map(|(body, declared)| answer("200 OK", body, *declared));
        scripted(answers.collect()).0
    }

    /// What is after the first byte of `abc`, with where the server says it is.
    fn rest(range: &str) -> String {
        answer(
            &format!("206 Partial Content\r\nContent-Range: bytes {range}"),
            "bc",
            2,
        )
    }

    const ABC: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

    fn abc(url: &'static str, files: Files) -> Source {
        Source {
            url,
            sha256: ABC,
            size: 3,
            files,
        }
    }

    fn made_of(sources: Vec<Source>) -> &'static Model {
        Box::leak(Box::new(Model {
            id: VAD.id,
            sources: sources.leak(),
            earlier: &[],
        }))
    }

    fn ensure(models: &Models, model: &'static Model) -> Result<(), Cause> {
        models
            .ensure(&[model], &AtomicBool::new(false), &mut |_| {})
            .map_err(|why| Cause::of(&why))
    }

    fn names(folder: &Path) -> Vec<String> {
        let entries = std::fs::read_dir(folder).unwrap();
        let mut names: Vec<_> = entries
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn a_phone_goes_on_from_where_it_was_cut_off() {
        let (url, asked) = scripted(vec![
            answer("200 OK", "abc", 3),
            answer("200 OK", "a", 3),
            rest("1-2/3"),
        ]);
        let model = made_of(vec![
            abc(url, Files::Single("one")),
            abc(url, Files::Single("two")),
        ]);
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(
            ensure(&Models::going_on(dir.path()), model),
            Err(Cause::Lost)
        );
        let models = Models::going_on(dir.path());
        assert!(!models.installed(model));
        assert_eq!((models.here(model), model.size()), (4, 6));
        assert_eq!(models.on_disk(), 4 + ABC.len() as u64 + 1);
        assert_eq!(models.room_for(&[model]), 2);
        let mut said = Vec::new();
        models
            .ensure(&[model], &AtomicBool::new(false), &mut |p| {
                said.push(p.done)
            })
            .unwrap();
        assert_eq!(said, [3, 4, 6]);
        let ranges: Vec<bool> = asked
            .iter()
            .map(|a| a.contains("range: bytes=1-"))
            .collect();
        assert_eq!(ranges, [false, false, true]);
        assert!(models.installed(model));
        assert_eq!(names(dir.path()), [model.id]);
        assert_eq!(names(&dir.path().join(model.id)), [MARKER, "one", "two"]);
        assert_eq!(std::fs::read(models.file(model, "two")).unwrap(), b"abc");
        assert_eq!((models.here(model), models.room_for(&[model])), (6, 0));
    }

    #[test]
    fn a_redirect_is_asked_for_the_rest_too() {
        let (url, asked) = scripted(vec![rest("1-2/3")]);
        let moved = answer(&format!("302 Found\r\nLocation: {url}"), "", 0);
        let (first, _) = scripted(vec![answer("200 OK", "a", 3), moved]);
        let model = made_of(vec![abc(first, Files::Single("one"))]);
        let dir = tempfile::tempdir().unwrap();
        let models = Models::going_on(dir.path());
        assert_eq!(ensure(&models, model), Err(Cause::Lost));
        ensure(&models, model).unwrap();
        assert!(asked.recv().unwrap().contains("range: bytes=1-"));
    }

    #[test]
    fn a_server_that_cannot_go_on_is_asked_from_the_start() {
        let whole = answer("200 OK", "abc", 3);
        for refusal in [
            vec![],
            vec![answer("416 Range Not Satisfiable", "", 0)],
            vec![rest("0-1/3")],
            vec![answer("206 Partial Content", "bc", 2)],
        ] {
            let mut answers = vec![answer("200 OK", "x", 3)];
            answers.extend(refusal);
            answers.push(whole.clone());
            let model = made_of(vec![abc(scripted(answers).0, Files::Single("one"))]);
            let dir = tempfile::tempdir().unwrap();
            let models = Models::going_on(dir.path());
            assert_eq!(ensure(&models, model), Err(Cause::Lost));
            ensure(&models, model).unwrap();
            assert_eq!(std::fs::read(models.file(model, "one")).unwrap(), b"abc");
        }
    }

    #[test]
    fn what_came_wrong_is_not_gone_on_from() {
        for (wrong, declared) in [("abd", 3), ("abcd", 4)] {
            let (url, asked) = scripted(vec![
                answer("200 OK", wrong, declared),
                answer("200 OK", "abc", 3),
            ]);
            let model = made_of(vec![abc(url, Files::Single("one"))]);
            let dir = tempfile::tempdir().unwrap();
            let models = Models::going_on(dir.path());
            assert_eq!(ensure(&models, model), Err(Cause::Damaged));
            assert_eq!((models.here(model), models.installed(model)), (0, false));
            ensure(&models, model).unwrap();
            assert!(!asked.iter().any(|a| a.contains("range:")));
        }
    }

    #[test]
    fn a_file_all_here_is_checked_and_not_asked_for() {
        let model = made_of(vec![abc("http://127.0.0.1:1/none", Files::Single("one"))]);
        let dir = tempfile::tempdir().unwrap();
        let models = Models::going_on(dir.path());
        let staging = models.staging(model);
        std::fs::create_dir_all(&staging).unwrap();
        std::fs::write(partial(&staging, &model.sources[0]), "abc").unwrap();
        ensure(&models, model).unwrap();
        assert!(models.installed(model));
    }

    #[test]
    fn what_was_begun_for_another_file_is_left_out() {
        let old = Source {
            sha256: "old",
            ..abc("", Files::Single("one"))
        };
        let model = made_of(vec![abc(serving(&[("abc", 3)]), Files::Single("one"))]);
        let dir = tempfile::tempdir().unwrap();
        let models = Models::going_on(dir.path());
        let staging = models.staging(model);
        std::fs::create_dir_all(&staging).unwrap();
        std::fs::write(staging.join("one"), "old").unwrap();
        std::fs::write(staging.join(FETCHED), "old\n").unwrap();
        std::fs::write(partial(&staging, &old), "ol").unwrap();
        assert_eq!(models.here(model), 0);
        ensure(&models, model).unwrap();
        assert_eq!(names(&dir.path().join(model.id)), [MARKER, "one"]);
        assert_eq!(std::fs::read(models.file(model, "one")).unwrap(), b"abc");
    }

    #[test]
    fn an_archive_needs_room_for_what_is_in_it_too() {
        let model = made_of(vec![
            abc("", Files::Archive(&["one"])),
            Source {
                sha256: "two",
                size: 10,
                ..abc("", Files::Single("two"))
            },
        ]);
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(Models::going_on(dir.path()).room_for(&[model]), 3 + 4 + 10);
    }

    #[test]
    fn a_model_is_removed_with_what_was_begun_of_it() {
        let dir = tempfile::tempdir().unwrap();
        let models = Models::going_on(dir.path());
        let whole = made_of(vec![abc(serving(&[("abc", 3)]), Files::Single("one"))]);
        ensure(&models, whole).unwrap();
        std::fs::create_dir_all(models.staging(whole)).unwrap();
        models.give_up(whole).unwrap();
        assert_eq!(names(dir.path()), [whole.id]);
        std::fs::create_dir_all(models.staging(whole)).unwrap();
        models.remove(whole).unwrap();
        assert!(names(dir.path()).is_empty());
    }

    #[test]
    fn why_nothing_came_is_told_apart() {
        for (status, cause) in [
            ("404 Not Found", Cause::Gone),
            ("403 Forbidden", Cause::Refused),
            ("429 Too Many Requests", Cause::Lost),
            ("503 Service Unavailable", Cause::Lost),
        ] {
            let url = scripted(vec![answer(status, "", 0)]).0;
            let model = made_of(vec![abc(url, Files::Single("one"))]);
            let dir = tempfile::tempdir().unwrap();
            assert_eq!(ensure(&Models::going_on(dir.path()), model), Err(cause));
        }
    }

    #[test]
    fn an_address_that_only_leads_elsewhere_is_not_asked_again() {
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let at: &str = format!("http://{}/model", server.local_addr().unwrap()).leak();
        std::thread::spawn(move || {
            for caller in server.incoming() {
                let mut caller = caller.unwrap();
                let _ = caller.read(&mut [0; 1024]);
                let moved = answer(&format!("302 Found\r\nLocation: {at}"), "", 0);
                let _ = caller.write_all(moved.as_bytes());
            }
        });
        let model = made_of(vec![abc(at, Files::Single("one"))]);
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(
            ensure(&Models::going_on(dir.path()), model),
            Err(Cause::Refused)
        );
    }

    #[test]
    fn a_network_that_answers_in_the_servers_place_is_not_trusted() {
        let plain = scripted(vec![answer("200 OK", "abc", 3)]).0;
        let secure = plain.replace("http://", "https://").leak();
        let model = made_of(vec![abc(secure, Files::Single("one"))]);
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(
            ensure(&Models::going_on(dir.path()), model),
            Err(Cause::Untrusted)
        );
    }

    #[test]
    fn a_server_that_goes_quiet_is_given_up_on() {
        for said in ["", "HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\na"] {
            let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let at = format!("http://{}/model", server.local_addr().unwrap()).leak();
            let (done, tells) = channel::<()>();
            std::thread::spawn(move || {
                let (mut caller, _) = server.accept().unwrap();
                let _ = caller.read(&mut [0; 1024]);
                let _ = caller.write_all(said.as_bytes());
                let _ = tells.recv_timeout(Duration::from_secs(20));
            });
            let model = made_of(vec![abc(at, Files::Single("one"))]);
            let dir = tempfile::tempdir().unwrap();
            let models = Models {
                quiet: Some(Duration::from_millis(200)),
                ..Models::going_on(dir.path())
            };
            let began = std::time::Instant::now();
            assert_eq!(ensure(&models, model), Err(Cause::Lost), "{said}");
            assert!(began.elapsed() < Duration::from_secs(10), "{said}");
            drop(done);
        }
    }

    #[test]
    fn a_file_of_another_size_there_is_not_fetched() {
        let other = |status: &str, body: &str| answer(status, body, body.len());
        for refusal in [
            other("200 OK", "ab"),
            other("200 OK", "abcd"),
            other("206 Partial Content\r\nContent-Range: bytes 1-3/4", "bcd"),
        ] {
            let url = scripted(vec![answer("200 OK", "a", 3), refusal]).0;
            let model = made_of(vec![abc(url, Files::Single("one"))]);
            let dir = tempfile::tempdir().unwrap();
            let models = Models::going_on(dir.path());
            assert_eq!(ensure(&models, model), Err(Cause::Lost));
            assert_eq!(ensure(&models, model), Err(Cause::Damaged));
            assert_eq!((models.here(model), models.installed(model)), (1, false));
        }
    }

    #[test]
    fn more_than_was_told_of_is_not_kept() {
        let url = scripted(vec![
            "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\nabcd".into(),
        ])
        .0;
        let model = made_of(vec![abc(url, Files::Single("one"))]);
        let dir = tempfile::tempdir().unwrap();
        let models = Models::going_on(dir.path());
        assert_eq!(ensure(&models, model), Err(Cause::Damaged));
        assert_eq!(models.here(model), 0);
    }

    #[test]
    fn nothing_is_asked_once_cancelled() {
        let (url, asked) = scripted(vec![answer("200 OK", "abc", 3)]);
        let model = made_of(vec![
            abc("http://127.0.0.1:1/none", Files::Single("one")),
            Source {
                sha256: "two",
                ..abc(url, Files::Single("two"))
            },
        ]);
        let dir = tempfile::tempdir().unwrap();
        let models = Models::going_on(dir.path());
        let staging = models.staging(model);
        std::fs::create_dir_all(&staging).unwrap();
        std::fs::write(partial(&staging, &model.sources[0]), "abc").unwrap();
        let cancel = AtomicBool::new(false);
        let came = models.ensure(&[model], &cancel, &mut |_| {
            cancel.store(true, Ordering::Relaxed);
        });
        assert!(came.is_err());
        assert_eq!(models.here(model), 3);
        assert!(asked.recv_timeout(Duration::from_millis(200)).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn what_was_not_moved_into_place_is_still_whole() {
        use std::os::unix::fs::PermissionsExt;

        let url = scripted(vec![answer("200 OK", "abc", 3)]).0;
        let model = made_of(vec![abc(url, Files::Single("one"))]);
        let dir = tempfile::tempdir().unwrap();
        let models = Models::going_on(dir.path());
        std::fs::create_dir_all(models.staging(model)).unwrap();
        let may = |mode| {
            std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(mode)).unwrap();
        };
        may(0o500);
        let came = ensure(&models, model);
        may(0o700);
        assert_eq!(came, Err(Cause::Other));
        assert_eq!(models.here(model), 3);
        ensure(&models, model).unwrap();
        assert_eq!(names(&dir.path().join(model.id)), [MARKER, "one"]);
    }

    #[test]
    fn a_file_in_the_place_of_an_older_one_does_not_count_as_it() {
        let old = made_of(vec![
            Source {
                sha256: "old",
                ..abc("", Files::Single("one"))
            },
            abc("http://127.0.0.1:1/none", Files::Single("two")),
        ]);
        let url = scripted(vec![answer("200 OK", "abc", 3)]).0;
        let new = made_of(vec![
            abc(url, Files::Single("one")),
            Source {
                sha256: "new",
                ..abc("http://127.0.0.1:1/none", Files::Single("two"))
            },
        ]);
        let dir = tempfile::tempdir().unwrap();
        let models = Models::going_on(dir.path());
        let staging = models.staging(old);
        std::fs::create_dir_all(&staging).unwrap();
        std::fs::write(staging.join("one"), "old").unwrap();
        std::fs::write(staging.join(FETCHED), "old\n").unwrap();
        assert_eq!(models.here(old), 3);
        assert!(ensure(&models, new).is_err());
        assert_eq!(std::fs::read(staging.join("one")).unwrap(), b"abc");
        assert_eq!(models.here(old), 0, "an app put back to the one before");
        assert_eq!(models.here(new), 3);
    }

    #[test]
    fn a_computer_begins_anew() {
        let (url, asked) = scripted(vec![answer("200 OK", "abc", 3)]);
        let model = made_of(vec![abc(url, Files::Single("one"))]);
        let dir = tempfile::tempdir().unwrap();
        let models = Models::new(dir.path());
        let staging = models.staging(model);
        std::fs::create_dir_all(&staging).unwrap();
        std::fs::write(staging.join("one"), "???").unwrap();
        std::fs::write(staging.join(FETCHED), format!("{ABC}\n")).unwrap();
        ensure(&models, model).unwrap();
        let asked = asked.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(!asked.contains("range:"));
        assert_eq!(std::fs::read(models.file(model, "one")).unwrap(), b"abc");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_full_disk_is_told_apart() {
        let source = abc(serving(&[("abc", 3)]), Files::Single("one"));
        let full = Path::new("/dev/full");
        let why = fetch(
            &source,
            full,
            Some(QUIET),
            &AtomicBool::new(false),
            &mut |_| {},
        )
        .unwrap_err();
        assert_eq!(Cause::of(&why.wrap_err("downloading")), Cause::Full);
    }

    #[test]
    fn an_interrupted_download_is_made_again() {
        let url = serving(&[("abc", 3), ("a", 3), ("abc", 3), ("abc", 3)]);
        let source = |name| abc(url, Files::Single(name));
        let model = made_of(vec![source("one"), source("two")]);
        let dir = tempfile::tempdir().unwrap();
        let models = Models::new(dir.path());
        let ensure = || models.ensure(&[model], &AtomicBool::new(false), &mut |_| {});
        assert!(ensure().is_err());
        assert!(!models.installed(model));
        ensure().unwrap();
        assert!(models.installed(model));
        assert_eq!(
            std::fs::read_to_string(models.file(model, "two")).unwrap(),
            "abc"
        );
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn a_copy_installed_from_an_archive_since_left_is_not_fetched_again() {
        let dir = tempfile::tempdir().unwrap();
        let models = Models::new(dir.path());
        let installed: [(&'static Model, &str); 2] = [
            (
                &ASR_MULTI,
                "1495e91b59d7fc53ddca91f3431758ec99f8fa253fdb0e1e851be0f72b14b0f9",
            ),
            (
                &TTS,
                "72c347230107ef8a31098ec4d468a605244beef5f1ed00db97efa13518800653\n\
                 8b67ae549a465eee78f92ecb74644ad90c3c58ce65f19c68baf85878a10ef73a",
            ),
        ];
        for (model, marker) in installed {
            std::fs::create_dir_all(dir.path().join(model.id)).unwrap();
            for file in kept_files(model) {
                std::fs::write(models.file(model, file), "old").unwrap();
            }
            std::fs::write(models.file(model, MARKER), marker).unwrap();
        }
        let wanted = installed.map(|(model, _)| model);
        assert!(models.missing(&wanted).is_empty());
        models
            .ensure(&wanted, &AtomicBool::new(false), &mut |p| {
                panic!("{} is fetched", p.model)
            })
            .unwrap();
        assert!(wanted.iter().all(|m| models.installed(m)));
        std::fs::write(models.file(&TTS, MARKER), ASR_MULTI.earlier[0]).unwrap();
        assert!(!models.installed(&TTS), "another model's marker");
    }

    #[test]
    fn what_is_fetched_from_hugging_face_is_fetched_from_a_commit() {
        let revisions: Vec<&str> = ALL
            .iter()
            .flat_map(|m| m.sources)
            .filter_map(|s| s.url.strip_prefix("https://huggingface.co/"))
            .map(|path| path.split('/').nth(3).unwrap())
            .collect();
        assert_eq!(revisions.len(), 8);
        assert!(
            revisions
                .iter()
                .all(|r| r.len() == 40 && r.bytes().all(|b| b.is_ascii_hexdigit()))
        );
    }

    #[test]
    fn a_model_is_installed_only_with_its_marker_and_files() {
        let dir = tempfile::tempdir().unwrap();
        let models = Models::new(dir.path());
        assert!(!models.installed(&VAD));
        std::fs::create_dir_all(dir.path().join(VAD.id)).unwrap();
        std::fs::write(models.file(&VAD, "silero_vad.onnx"), "x").unwrap();
        assert!(!models.installed(&VAD));
        std::fs::write(models.file(&VAD, MARKER), marker(&VAD)).unwrap();
        assert!(models.installed(&VAD));
        assert_eq!(models.missing(&CASCADE).len(), 3);
        assert!(models.missing(&[&VAD]).is_empty());
    }
}
