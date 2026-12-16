//! The talking head's model: Desk's own copy of the VRM file the person
//! chose, the only one the face reads.

use std::fs::File;
use std::io::{Read, Seek};
use std::path::Path;

/// The most a model may weigh.
const MOST_BYTES: u64 = 256 << 20;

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

/// Lets the kept model go, when there is one.
pub(super) fn forget(at: &Path) {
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
