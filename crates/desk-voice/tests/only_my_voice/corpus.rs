//! The freely licensed recordings the measurements are made from, fetched
//! once into `DESK_VOICE_EVAL` and checked against their pinned digests:
//! LibriSpeech's speakers (CC BY 4.0) and DEMAND's rooms (CC BY 4.0).

use std::collections::BTreeMap;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use desk_voice::models::{Files, Source, download};
use desk_voice::resample::SPEECH_RATE;

pub struct Split {
    pub name: &'static str,
    pub source: Source,
}

pub const TEST_CLEAN: Split = Split {
    name: "test-clean",
    source: Source {
        url: "https://www.openslr.org/resources/12/test-clean.tar.gz",
        sha256: "39fde525e59672dc6d1551919b1478f724438a95aa55f874b576be21967e6c23",
        size: 346_663_984,
        files: Files::Single("test-clean.tar.gz"),
    },
};

pub const TEST_OTHER: Split = Split {
    name: "test-other",
    source: Source {
        url: "https://www.openslr.org/resources/12/test-other.tar.gz",
        sha256: "d09c181bba5cf717b3dee7d4d592af11a3ee3a09e08ae025c5506f6ebe961c29",
        size: 328_757_843,
        files: Files::Single("test-other.tar.gz"),
    },
};

/// The AS-norm cohort's speakers: none of them is enrolled or heard as an
/// impostor. dev-other is kept apart for Test my room's reference voices.
pub const DEV_CLEAN: Split = Split {
    name: "dev-clean",
    source: Source {
        url: "https://www.openslr.org/resources/12/dev-clean.tar.gz",
        sha256: "76f87d090650617fca0cac8f88b9416e0ebf80350acb97b343a85fa903728ab3",
        size: 337_926_286,
        files: Files::Single("dev-clean.tar.gz"),
    },
};

/// Test my room's reference impostors: dev-other's speakers, in no other set.
pub const DEV_OTHER: Split = Split {
    name: "dev-other",
    source: Source {
        url: "https://www.openslr.org/resources/12/dev-other.tar.gz",
        sha256: "12661c48e8c3fe1de2c1caa4c3e135193bfb1811584f11f569dd12645aa84365",
        size: 314_305_928,
        files: Files::Single("dev-other.tar.gz"),
    },
};

pub struct Room {
    pub name: &'static str,
    pub source: Source,
}

pub const ROOMS: [Room; 4] = [
    Room {
        name: "PCAFETER",
        source: Source {
            url: "https://zenodo.org/api/records/1227121/files/PCAFETER_16k.zip/content",
            sha256: "89be7194b83cd583c4b12f4bf7c19e9cf0e612b95312e9f4aedc968cd811bcd5",
            size: 107_431_494,
            files: Files::Single("PCAFETER_16k.zip"),
        },
    },
    Room {
        name: "OOFFICE",
        source: Source {
            url: "https://zenodo.org/api/records/1227121/files/OOFFICE_16k.zip/content",
            sha256: "7570c952f621990d0d71b8398107d9a78066254f883a5569abec9c233ffda358",
            size: 88_995_191,
            files: Files::Single("OOFFICE_16k.zip"),
        },
    },
    Room {
        name: "OMEETING",
        source: Source {
            url: "https://zenodo.org/api/records/1227121/files/OMEETING_16k.zip/content",
            sha256: "512016cad3a42511a0fb7e3c74d6924e6efde4921a6101361f1306bf90bf2e5a",
            size: 82_703_355,
            files: Files::Single("OMEETING_16k.zip"),
        },
    },
    Room {
        name: "DLIVING",
        source: Source {
            url: "https://zenodo.org/api/records/1227121/files/DLIVING_16k.zip/content",
            sha256: "2b1726fe06e41551ce2397f2aaf3e4fb692c912d81914b04708df0bbb5252338",
            size: 80_170_627,
            files: Files::Single("DLIVING_16k.zip"),
        },
    },
];

/// Where everything is kept between runs: `DESK_VOICE_EVAL`, which must be
/// outside anything a build syncs or prunes.
pub fn home() -> PathBuf {
    let dir = std::env::var_os("DESK_VOICE_EVAL")
        .map(PathBuf::from)
        .expect("set DESK_VOICE_EVAL to a folder kept between runs");
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// `source`, downloaded into `home` unless it already is.
fn fetched(home: &Path, source: &Source) -> PathBuf {
    let Files::Single(name) = source.files else {
        unreachable!("the corpus is single files")
    };
    let to = home.join("downloads").join(name);
    if to.with_extension("ok").exists() {
        return to;
    }
    std::fs::create_dir_all(to.parent().unwrap()).unwrap();
    let partial = to.with_extension("partial");
    download(source, &partial, &AtomicBool::new(false)).unwrap();
    std::fs::rename(&partial, &to).unwrap();
    File::create(to.with_extension("ok")).unwrap();
    to
}

/// One person's recordings, in the order LibriSpeech numbers them.
pub struct Speaker {
    pub id: String,
    pub utterances: Vec<Vec<f32>>,
    /// What each utterance says, in the transcript's words.
    pub texts: Vec<String>,
}

/// Each of `split`'s speakers, with up to `most` of their recordings.
pub fn speakers(home: &Path, split: &Split, most: usize) -> Vec<Speaker> {
    let dir = home.join(split.name);
    if !dir.join(".unpacked").exists() {
        let archive = fetched(home, &split.source);
        let gz = flate2::read::GzDecoder::new(File::open(archive).unwrap());
        tar::Archive::new(gz).unpack(&dir).unwrap();
        File::create(dir.join(".unpacked")).unwrap();
    }
    let mut files: BTreeMap<String, Vec<PathBuf>> = BTreeMap::new();
    collect(&dir, &mut |path| {
        if path.extension().is_some_and(|e| e == "flac") {
            let name = path.file_name().unwrap().to_string_lossy();
            let speaker = name.split('-').next().unwrap().to_string();
            files.entry(speaker).or_default().push(path.to_path_buf());
        }
    });
    files
        .into_iter()
        .map(|(id, mut paths)| {
            paths.sort();
            paths.truncate(most);
            Speaker {
                id,
                utterances: paths.iter().map(|p| audio(p)).collect(),
                texts: paths.iter().map(|p| said(p)).collect(),
            }
        })
        .collect()
}

/// Five minutes of each room, from its first microphone.
pub fn rooms(home: &Path) -> Vec<(&'static str, Vec<f32>)> {
    ROOMS
        .iter()
        .map(|room| {
            let wav = home.join("rooms").join(format!("{}.wav", room.name));
            if !wav.exists() {
                let zip = fetched(home, &room.source);
                let mut archive = zip::ZipArchive::new(File::open(zip).unwrap()).unwrap();
                let mut member = archive.by_name(&format!("{}/ch01.wav", room.name)).unwrap();
                std::fs::create_dir_all(wav.parent().unwrap()).unwrap();
                let partial = wav.with_extension("partial");
                std::io::copy(&mut member, &mut File::create(&partial).unwrap()).unwrap();
                std::fs::rename(&partial, &wav).unwrap();
            }
            (room.name, audio(&wav))
        })
        .collect()
}

fn collect(dir: &Path, found: &mut dyn FnMut(&Path)) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            collect(&path, found);
        } else {
            found(&path);
        }
    }
}

/// What the recording at `path` says, from its chapter's transcript.
fn said(path: &Path) -> String {
    let name = path.file_stem().unwrap().to_string_lossy().to_string();
    let chapter = name.rsplit_once('-').unwrap().0;
    let transcript = path.with_file_name(format!("{chapter}.trans.txt"));
    std::fs::read_to_string(transcript)
        .unwrap()
        .lines()
        .find_map(|l| l.strip_prefix(&format!("{name} ")))
        .unwrap_or_default()
        .to_string()
}

fn audio(path: &Path) -> Vec<f32> {
    let decoded = desk_voice::decode::decode(std::fs::read(path).unwrap(), None).unwrap();
    assert_eq!(decoded.rate, SPEECH_RATE, "{}", path.display());
    decoded.samples
}
