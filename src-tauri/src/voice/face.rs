//! The talking head's models: Desk's own copies of the VRM files the person
//! chose, the usual face's and each agent's own, the only ones the face
//! reads.

use std::collections::{BTreeMap, BTreeSet};
use std::fs::File;
use std::io::{Read, Seek};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use desk_core::Paths;
use sha2::{Digest, Sha256};

use super::lock;

/// The most a model may weigh.
const MOST_BYTES: u64 = 256 << 20;

/// Where Desk keeps its copies, and which agents had a face of their own as
/// settings last said (none until they first have).
pub(super) struct Kept {
    usual: PathBuf,
    agents: PathBuf,
    named: Mutex<Option<BTreeSet<String>>>,
}

impl Kept {
    pub(super) fn new(paths: &Paths) -> Self {
        Self {
            usual: paths.face_model(),
            agents: paths.agent_faces(),
            named: Mutex::new(None),
        }
    }

    /// Where `agent`'s own model is kept, or the usual face's for none. An
    /// agent key holds `/`, so its copy is named by the key's hash.
    pub(super) fn at(&self, agent: Option<&str>) -> PathBuf {
        agent.map_or_else(
            || self.usual.clone(),
            |agent| {
                let hash: String = Sha256::digest(agent.as_bytes())
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect();
                self.agents.join(format!("{hash}.vrm"))
            },
        )
    }

    /// Lets go of the copies settings no longer name: the usual face's when
    /// there's none, and the agents' whose face was taken away. The first
    /// time, every agent's copy no agent names goes; after that only those
    /// of agents named before and not now, so a copy just kept for a choice
    /// the settings don't say yet stays.
    pub(super) fn follow(&self, usual: Option<&str>, agents: &BTreeMap<String, String>) {
        if usual.is_none() {
            forget(&self.usual);
        }
        let named: BTreeSet<String> = agents.keys().cloned().collect();
        match lock(&self.named).replace(named.clone()) {
            Some(before) => before
                .difference(&named)
                .for_each(|agent| forget(&self.at(Some(agent.as_str())))),
            None => self.sweep(&named),
        }
    }

    fn sweep(&self, named: &BTreeSet<String>) {
        let kept: BTreeSet<PathBuf> = named.iter().map(|a| self.at(Some(a.as_str()))).collect();
        let Ok(entries) = std::fs::read_dir(&self.agents) else {
            return;
        };
        entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|x| x == "vrm") && !kept.contains(p))
            .for_each(|p| forget(&p));
    }
}

/// Copies the model at `from` to `to`, whole or not at all, once it's shown
/// to be a binary glTF (as every VRM is) of at most [`MOST_BYTES`].
pub(super) fn keep(from: &Path, to: &Path) -> Result<(), String> {
    let unreadable = |e: std::io::Error| format!("The model can't be read: {e}");
    let mut file = File::open(from).map_err(unreadable)?;
    let size = file.metadata().map_err(unreadable)?.len();
    if size > MOST_BYTES {
        return Err(format!(
            "The model is {} MB: a face can be at most {} MB.",
            size.div_ceil(1 << 20),
            MOST_BYTES >> 20
        ));
    }
    let mut magic = [0; 4];
    if file.read_exact(&mut magic).is_err() || &magic != b"glTF" {
        return Err("That file isn't a VRM model.".into());
    }
    file.rewind().map_err(unreadable)?;
    let unkept = |e: std::io::Error| format!("Desk can't keep the model: {e}");
    if let Some(dir) = to.parent() {
        std::fs::create_dir_all(dir).map_err(unkept)?;
    }
    let part = to.with_extension("part");
    std::io::copy(
        &mut file.take(MOST_BYTES + 1),
        &mut File::create(&part).map_err(unkept)?,
    )
    .and_then(|copied| {
        if copied > MOST_BYTES {
            Err(std::io::Error::other("it grew past the most a face can be"))
        } else {
            std::fs::rename(&part, to)
        }
    })
    .map_err(|e| {
        let _ = std::fs::remove_file(&part);
        unkept(e)
    })
}

/// The kept model's bytes.
pub(super) fn read(at: &Path) -> Result<Vec<u8>, String> {
    std::fs::read(at).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => "No model is chosen for the talking head.".into(),
        _ => format!("The talking head's model can't be read: {e}"),
    })
}

/// Lets a kept model go, when there is one.
fn forget(at: &Path) {
    if let Err(e) = std::fs::remove_file(at)
        && e.kind() != std::io::ErrorKind::NotFound
    {
        tracing::warn!("voice: the face's old model can't be removed: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn glb(bytes: usize) -> Vec<u8> {
        let mut glb = b"glTF".to_vec();
        glb.resize(bytes, 7);
        glb
    }

    #[test]
    fn a_vrm_is_kept_whole_read_back_and_forgotten() {
        let dir = tempfile::tempdir().unwrap();
        let (from, to) = (dir.path().join("Atlas.vrm"), dir.path().join("face.vrm"));
        std::fs::write(&from, glb(4096)).unwrap();
        keep(&from, &to).unwrap();
        assert_eq!(read(&to).unwrap(), glb(4096));
        assert!(!to.with_extension("part").exists());
        forget(&to);
        forget(&to);
        assert_eq!(
            read(&to).unwrap_err(),
            "No model is chosen for the talking head."
        );
    }

    #[test]
    fn anything_but_a_binary_gltf_is_refused_and_the_kept_model_stays() {
        let dir = tempfile::tempdir().unwrap();
        let (from, to) = (dir.path().join("id_rsa"), dir.path().join("face.vrm"));
        std::fs::write(&to, glb(64)).unwrap();
        for bytes in [&b"-----BEGIN KEY-----"[..], b"gl", b""] {
            std::fs::write(&from, bytes).unwrap();
            assert_eq!(
                keep(&from, &to).unwrap_err(),
                "That file isn't a VRM model."
            );
        }
        assert!(keep(&dir.path().join("gone.vrm"), &to).is_err());
        assert_eq!(read(&to).unwrap(), glb(64));
    }

    #[test]
    fn a_vrm_is_kept_in_a_folder_made_for_it() {
        let dir = tempfile::tempdir().unwrap();
        let from = dir.path().join("Kai.vrm");
        let to = dir.path().join("faces").join("kai.vrm");
        std::fs::write(&from, glb(64)).unwrap();
        keep(&from, &to).unwrap();
        assert_eq!(read(&to).unwrap(), glb(64));
    }

    #[test]
    fn each_agent_has_a_copy_of_its_own_in_desks_folder() {
        let dir = tempfile::tempdir().unwrap();
        let kept = Kept::new(&Paths::at(dir.path()));
        assert_eq!(kept.at(None), dir.path().join("face.vrm"));
        let kai = kept.at(Some("hub/kai"));
        assert_eq!(kai.parent().unwrap(), dir.path().join("faces"));
        assert_eq!(kai.extension().unwrap(), "vrm");
        assert_eq!(kai, kept.at(Some("hub/kai")));
        assert_ne!(kai, kept.at(Some("hub/kai2")));
        assert_ne!(kept.at(Some("../../etc")).parent().unwrap(), dir.path());
    }

    #[test]
    fn copies_no_longer_named_are_let_go() {
        let dir = tempfile::tempdir().unwrap();
        let kept = Kept::new(&Paths::at(dir.path()));
        let faces = |names: &[&str]| -> BTreeMap<String, String> {
            names
                .iter()
                .map(|n| (n.to_string(), format!("{n}.vrm")))
                .collect()
        };
        let put = |agent: Option<&str>| {
            let at = kept.at(agent);
            std::fs::create_dir_all(at.parent().unwrap()).unwrap();
            std::fs::write(&at, glb(64)).unwrap();
            at
        };
        let (usual, kai, ada, gone) = (
            put(None),
            put(Some("hub/kai")),
            put(Some("hub/ada")),
            put(Some("hub/gone")),
        );

        kept.follow(Some("Atlas.vrm"), &faces(&["hub/kai", "hub/ada"]));
        assert!(usual.exists() && kai.exists() && ada.exists());
        assert!(!gone.exists(), "at first, a copy nobody names goes");

        let new = put(Some("hub/new"));
        kept.follow(Some("Atlas.vrm"), &faces(&["hub/kai"]));
        assert!(!ada.exists(), "a face taken away goes");
        assert!(new.exists(), "a copy kept for a choice not saved yet stays");

        kept.follow(None, &faces(&["hub/kai", "hub/new"]));
        assert!(!usual.exists() && kai.exists() && new.exists());
    }

    #[test]
    fn a_model_too_heavy_is_refused_before_it_is_read() {
        let dir = tempfile::tempdir().unwrap();
        let (from, to) = (dir.path().join("huge.vrm"), dir.path().join("face.vrm"));
        let file = File::create(&from).unwrap();
        file.set_len(MOST_BYTES + 1).unwrap();
        assert_eq!(
            keep(&from, &to).unwrap_err(),
            "The model is 257 MB: a face can be at most 256 MB."
        );
        assert!(!to.exists());
    }
}
