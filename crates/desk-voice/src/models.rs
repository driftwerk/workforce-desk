//! The speech models: fetched on first use, checked against a pinned size and
//! SHA-256, and unpacked to only the files Desk reads. An address is pinned to
//! a commit wherever its publisher has the file under one: a release's file
//! can be replaced under the same name.

use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError, TryLockError};
use std::time::Duration;

use eyre::{Context, Result, bail, eyre};
use sha2::{Digest, Sha256};

pub struct Model {
    pub id: &'static str,
    pub sources: &'static [Source],
    /// Markers of copies installed from sources no longer used, which hold
    /// the same files and so stay installed.
    pub earlier: &'static [&'static str],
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
}

const MARKER: &str = ".installed";

impl Models {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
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
        let total = missing.iter().flat_map(|m| m.sources).map(|s| s.size).sum();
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
            done += model.sources.iter().map(|s| s.size).sum::<u64>();
        }
        self.prune()
    }

    fn install(
        &self,
        model: &Model,
        cancel: &AtomicBool,
        progress: &mut dyn FnMut(u64),
    ) -> Result<()> {
        let staging = self.root.join(format!(".{}.partial", model.id));
        remove(&staging)?;
        std::fs::create_dir_all(&staging)?;
        let mut before = 0;
        for source in model.sources {
            let download = staging.join(".download");
            fetch(source.url, &download, source, cancel, &mut |n| {
                progress(before + n)
            })
            .with_context(|| format!("downloading {}", source.url))?;
            match source.files {
                Files::Single(name) => std::fs::rename(&download, staging.join(name))?,
                Files::Archive(members) => {
                    unpack(&download, members, &staging)
                        .with_context(|| format!("unpacking {}", source.url))?;
                    std::fs::remove_file(&download)?;
                }
            }
            before += source.size;
        }
        std::fs::write(staging.join(MARKER), marker(model))?;
        let dir = self.root.join(model.id);
        remove(&dir)?;
        std::fs::rename(&staging, &dir)?;
        Ok(())
    }

    fn prune(&self) -> Result<()> {
        for entry in std::fs::read_dir(&self.root)? {
            let entry = entry?;
            let name = entry.file_name();
            // A known model's staging folder may be another download under
            // way; installing that model again clears a stale one.
            let known = |id: &str| name == id || name.to_str() == Some(&format!(".{id}.partial"));
            if !ALL.iter().any(|m| known(m.id)) {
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
    model.sources.iter().flat_map(|s| match s.files {
        Files::Single(name) => vec![name],
        Files::Archive(members) => members.to_vec(),
    })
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
    fetch(source.url, to, source, cancel, &mut |_| {})
        .with_context(|| format!("downloading {}", source.url))
}

fn fetch(
    url: &str,
    to: &Path,
    source: &Source,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(u64),
) -> Result<()> {
    let response = ureq::get(url).call()?;
    let mut body = response.into_body().into_reader();
    let mut file = File::create(to)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 16];
    let mut n = 0u64;
    loop {
        if cancel.load(Ordering::Relaxed) {
            bail!("cancelled");
        }
        let read = body.read(&mut buf)?;
        if read == 0 {
            break;
        }
        n += read as u64;
        if n > source.size {
            bail!("larger than the expected {} bytes", source.size);
        }
        hasher.update(&buf[..read]);
        file.write_all(&buf[..read])?;
        progress(n);
    }
    file.sync_all()?;
    verify(n, &hex(&hasher.finalize()), source)
}

fn verify(size: u64, sha256: &str, source: &Source) -> Result<()> {
    if size != source.size {
        bail!("got {size} bytes, expected {}", source.size);
    }
    if sha256 != source.sha256 {
        bail!("SHA-256 is {sha256}, expected {}", source.sha256);
    }
    Ok(())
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
        found.push(*name);
    }
    match members.iter().find(|m| !found.contains(m)) {
        Some(m) => Err(eyre!("{m} is not in the archive")),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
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
        models.prune().unwrap();
        assert!(dir.path().join(&fetching).exists());
        assert!(dir.path().join(VAD.id).exists());
        assert!(dir.path().join(ASR_MULTI.id).exists());
        assert!(!dir.path().join("old-model").exists());
        assert!(!dir.path().join(".stale.partial").exists());
    }

    /// What the address answers each caller in turn: all of the body it
    /// declared, or only its start before hanging up.
    fn serving(answers: &'static [(&str, usize)]) -> &'static str {
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let at = format!("http://{}/model", server.local_addr().unwrap());
        std::thread::spawn(move || {
            for (body, declared) in answers {
                let (mut caller, _) = server.accept().unwrap();
                let _ = caller.read(&mut [0; 1024]);
                let _ = write!(
                    caller,
                    "HTTP/1.1 200 OK\r\nContent-Length: {declared}\r\nConnection: close\r\n\r\n{body}"
                );
            }
        });
        at.leak()
    }

    #[test]
    fn an_interrupted_download_is_made_again() {
        let url = serving(&[("abc", 3), ("a", 3), ("abc", 3), ("abc", 3)]);
        let source = |name| Source {
            url,
            sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            size: 3,
            files: Files::Single(name),
        };
        let model: &'static Model = Box::leak(Box::new(Model {
            id: VAD.id,
            sources: vec![source("one"), source("two")].leak(),
            earlier: &[],
        }));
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
