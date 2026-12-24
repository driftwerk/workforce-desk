use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ring::aead::{Aad, CHACHA20_POLY1305, LessSafeKey, NONCE_LEN, Nonce, UnboundKey};
use serde::{Deserialize, Deserializer, Serialize, Serializer, de};
use uuid::Uuid;
use zeroize::Zeroizing;

/// What is saved of a computer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Name {
    Desk,
    Chat,
    Outbox,
}

impl Name {
    const ALL: [Self; 3] = [Self::Desk, Self::Chat, Self::Outbox];

    fn file(self) -> &'static str {
        match self {
            Self::Desk => "desk",
            Self::Chat => "chat",
            Self::Outbox => "outbox",
        }
    }
}

/// What one computer's data is encrypted with.
#[derive(Clone)]
pub(crate) struct DataKey(Zeroizing<[u8; 32]>);

impl DataKey {
    pub(crate) fn generate() -> Self {
        Self(Zeroizing::new(rand::random()))
    }

    fn cipher(&self) -> io::Result<LessSafeKey> {
        UnboundKey::new(&CHACHA20_POLY1305, self.0.as_slice())
            .map(LessSafeKey::new)
            .map_err(|_| unreadable())
    }
}

impl Serialize for DataKey {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&Zeroizing::new(URL_SAFE_NO_PAD.encode(self.0.as_slice())))
    }
}

impl<'de> Deserialize<'de> for DataKey {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let text = Zeroizing::new(String::deserialize(d)?);
        URL_SAFE_NO_PAD
            .decode(text.as_bytes())
            .map(Zeroizing::new)
            .ok()
            .and_then(|bytes| <[u8; 32]>::try_from(bytes.as_slice()).ok())
            .map(|bytes| Self(Zeroizing::new(bytes)))
            .ok_or_else(|| de::Error::custom("expected 32 bytes in base64url"))
    }
}

fn unreadable() -> io::Error {
    io::Error::new(ErrorKind::InvalidData, "it can't be decrypted")
}

/// The files of what is saved, a folder to a computer, each encrypted under
/// that computer's key and bound to its place.
#[derive(Debug, Clone)]
pub struct Saved(PathBuf);

impl Saved {
    pub fn at(folder: PathBuf) -> Self {
        Self(folder)
    }

    pub fn folder(&self) -> &Path {
        &self.0
    }

    fn path(&self, computer: Uuid, name: Name) -> PathBuf {
        self.0.join(computer.to_string()).join(name.file())
    }

    fn place(computer: Uuid, name: Name) -> Aad<Vec<u8>> {
        Aad::from(format!("{computer}/{}", name.file()).into_bytes())
    }

    /// What was saved, or none: a file cut short or changed is as good as
    /// none.
    pub(crate) fn read(
        &self,
        computer: Uuid,
        name: Name,
        key: &DataKey,
    ) -> io::Result<Option<String>> {
        let file = match fs::read(self.path(computer, name)) {
            Ok(file) => file,
            Err(why) if why.kind() == ErrorKind::NotFound => return Ok(None),
            Err(why) => return Err(why),
        };
        let opened = decrypted(file, Self::place(computer, name), key);
        if opened.is_none() {
            tracing::warn!(
                file = name.file(),
                "what was saved can't be read, and is let go"
            );
        }
        Ok(opened)
    }

    pub(crate) fn write(
        &self,
        computer: Uuid,
        name: Name,
        key: &DataKey,
        value: &str,
    ) -> io::Result<()> {
        let nonce: [u8; NONCE_LEN] = rand::random();
        let mut sealed = value.as_bytes().to_vec();
        key.cipher()?
            .seal_in_place_append_tag(
                Nonce::assume_unique_for_key(nonce),
                Self::place(computer, name),
                &mut sealed,
            )
            .map_err(|_| unreadable())?;
        let path = self.path(computer, name);
        let writing = path.with_extension("new");
        fs::create_dir_all(self.0.join(computer.to_string()))?;
        fs::write(&writing, [nonce.as_slice(), &sealed].concat())?;
        fs::rename(writing, path)
    }

    /// Deletes everything of `computer`.
    pub(crate) fn forget(&self, computer: Uuid) -> io::Result<()> {
        gone(fs::remove_dir_all(self.0.join(computer.to_string())))
    }

    /// Deletes what came from `computer`, but not what the person wrote and
    /// is still to be sent.
    pub(crate) fn forget_received(&self, computer: Uuid) -> io::Result<()> {
        Name::ALL
            .into_iter()
            .filter(|name| *name != Name::Outbox)
            .try_for_each(|name| gone(fs::remove_file(self.path(computer, name))))
    }

    /// Deletes everything but what is of `computers`.
    pub(crate) fn forget_others(&self, computers: &[Uuid]) -> io::Result<()> {
        let entries = match fs::read_dir(&self.0) {
            Err(why) if why.kind() == ErrorKind::NotFound => return Ok(()),
            entries => entries?,
        };
        for entry in entries {
            let entry = entry?;
            let of = entry.file_name().to_str().and_then(|n| n.parse().ok());
            if of.is_none_or(|of| !computers.contains(&of)) {
                gone(fs::remove_dir_all(entry.path()))?;
            }
        }
        Ok(())
    }

    /// Deletes everything of every computer.
    pub(crate) fn forget_all(&self) -> io::Result<()> {
        gone(fs::remove_dir_all(&self.0))
    }
}

fn gone(removed: io::Result<()>) -> io::Result<()> {
    match removed {
        Err(why) if why.kind() == ErrorKind::NotFound => Ok(()),
        removed => removed,
    }
}

fn decrypted(mut file: Vec<u8>, place: Aad<Vec<u8>>, key: &DataKey) -> Option<String> {
    let (nonce, sealed) = file.split_at_mut_checked(NONCE_LEN)?;
    let nonce = Nonce::try_assume_unique_for_key(nonce).ok()?;
    let opened = key
        .cipher()
        .ok()?
        .open_in_place(nonce, place, sealed)
        .ok()?;
    String::from_utf8(opened.to_vec()).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    const MAC: Uuid = Uuid::from_u128(1);
    const OTHER: Uuid = Uuid::from_u128(2);

    fn saved() -> (tempfile::TempDir, Saved, DataKey) {
        let folder = tempfile::tempdir().unwrap();
        let saved = Saved::at(folder.path().join("saved"));
        (folder, saved, DataKey::generate())
    }

    #[test]
    fn it_is_read_back_and_replaced() {
        let (_folder, saved, key) = saved();
        assert_eq!(saved.read(MAC, Name::Chat, &key).unwrap(), None);
        for value in ["one", "héllo ".repeat(10_000).as_str(), ""] {
            saved.write(MAC, Name::Chat, &key, value).unwrap();
            let back = saved.read(MAC, Name::Chat, &key).unwrap();
            assert_eq!(back.as_deref(), Some(value));
        }
        assert_eq!(saved.read(MAC, Name::Desk, &key).unwrap(), None);
    }

    #[test]
    fn nothing_of_it_is_on_the_disk_as_it_was_written() {
        let (_folder, saved, key) = saved();
        saved
            .write(MAC, Name::Chat, &key, "a plain secret")
            .unwrap();
        let file = fs::read(saved.path(MAC, Name::Chat)).unwrap();
        assert!(!file.windows(6).any(|bytes| bytes == b"secret"));
    }

    #[test]
    fn a_file_changed_cut_moved_or_under_another_key_is_none() {
        let (_folder, saved, key) = saved();
        let path = saved.path(MAC, Name::Chat);
        saved.write(MAC, Name::Chat, &key, "hello").unwrap();
        let file = fs::read(&path).unwrap();
        assert_eq!(
            saved.read(MAC, Name::Chat, &DataKey::generate()).unwrap(),
            None
        );

        fs::copy(&path, saved.path(MAC, Name::Desk)).unwrap();
        assert_eq!(saved.read(MAC, Name::Desk, &key).unwrap(), None);
        fs::create_dir_all(saved.0.join(OTHER.to_string())).unwrap();
        fs::copy(&path, saved.path(OTHER, Name::Chat)).unwrap();
        assert_eq!(saved.read(OTHER, Name::Chat, &key).unwrap(), None);

        for length in [0, 5, NONCE_LEN, file.len() - 1] {
            fs::write(&path, &file[..length]).unwrap();
            assert_eq!(saved.read(MAC, Name::Chat, &key).unwrap(), None, "{length}");
        }
    }

    #[test]
    fn forgetting_one_computer_leaves_the_others() {
        let (_folder, saved, key) = saved();
        for computer in [MAC, OTHER] {
            saved.write(computer, Name::Desk, &key, "desk").unwrap();
            saved.write(computer, Name::Outbox, &key, "[]").unwrap();
        }
        saved.forget_received(MAC).unwrap();
        assert_eq!(saved.read(MAC, Name::Desk, &key).unwrap(), None);
        assert!(saved.read(MAC, Name::Outbox, &key).unwrap().is_some());
        saved.forget_others(&[OTHER]).unwrap();
        saved.forget(MAC).unwrap();
        assert_eq!(saved.read(MAC, Name::Outbox, &key).unwrap(), None);
        assert!(saved.read(OTHER, Name::Desk, &key).unwrap().is_some());
        saved.forget_all().unwrap();
        saved.forget_all().unwrap();
        assert_eq!(saved.read(OTHER, Name::Desk, &key).unwrap(), None);
    }
}
