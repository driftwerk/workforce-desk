use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};

use desk_mobile_link::key32;
use ring::aead::{Aad, CHACHA20_POLY1305, LessSafeKey, NONCE_LEN, Nonce, UnboundKey};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use uuid::Uuid;
use zeroize::Zeroizing;

/// What is saved of a place.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Name {
    Desk,
    Chat,
    Outbox,
    /// What the person wrote to sessions, still to be sent.
    Line,
    /// What the person is writing to sessions, and what of theirs they
    /// answered.
    Drafts,
}

impl Name {
    const ALL: [Self; 5] = [
        Self::Desk,
        Self::Chat,
        Self::Outbox,
        Self::Line,
        Self::Drafts,
    ];
    /// What the person wrote and is still to be sent.
    pub(crate) const WRITTEN: [Self; 2] = [Self::Outbox, Self::Line];

    fn file(self) -> &'static str {
        match self {
            Self::Desk => "desk",
            Self::Chat => "chat",
            Self::Outbox => "outbox",
            Self::Line => "line",
            Self::Drafts => "drafts",
        }
    }
}

/// What one place's data is encrypted with.
#[derive(Clone, PartialEq)]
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
        key32::serialize(&self.0, s)
    }
}

impl<'de> Deserialize<'de> for DataKey {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        key32::deserialize(d).map(Self)
    }
}

fn unreadable() -> io::Error {
    io::Error::new(ErrorKind::InvalidData, "it can't be decrypted")
}

/// The files of what is saved of places of one kind, computers or hubs: a
/// folder to each, whose files are encrypted under its key and bound to where
/// they are.
#[derive(Debug, Clone)]
pub struct Saved(PathBuf);

impl Saved {
    pub fn at(folder: PathBuf) -> Self {
        Self(folder)
    }

    pub fn folder(&self) -> &Path {
        &self.0
    }

    fn path(&self, place: Uuid, name: Name) -> PathBuf {
        self.0.join(place.to_string()).join(name.file())
    }

    fn bound_to(place: Uuid, name: Name) -> Aad<Vec<u8>> {
        Aad::from(format!("{place}/{}", name.file()).into_bytes())
    }

    /// What was saved, or none: a file cut short or changed is as good as
    /// none.
    pub(crate) fn read(
        &self,
        place: Uuid,
        name: Name,
        key: &DataKey,
    ) -> io::Result<Option<String>> {
        let file = match fs::read(self.path(place, name)) {
            Ok(file) => file,
            Err(why) if why.kind() == ErrorKind::NotFound => return Ok(None),
            Err(why) => return Err(why),
        };
        let opened = decrypted(file, Self::bound_to(place, name), key);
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
        place: Uuid,
        name: Name,
        key: &DataKey,
        value: &str,
    ) -> io::Result<()> {
        let nonce: [u8; NONCE_LEN] = rand::random();
        let mut sealed = value.as_bytes().to_vec();
        key.cipher()?
            .seal_in_place_append_tag(
                Nonce::assume_unique_for_key(nonce),
                Self::bound_to(place, name),
                &mut sealed,
            )
            .map_err(|_| unreadable())?;
        let path = self.path(place, name);
        let writing = path.with_extension("new");
        fs::create_dir_all(self.0.join(place.to_string()))?;
        fs::write(&writing, [nonce.as_slice(), &sealed].concat())?;
        fs::rename(writing, path)
    }

    /// Deletes everything of `place`.
    pub(crate) fn forget(&self, place: Uuid) -> io::Result<()> {
        gone(fs::remove_dir_all(self.0.join(place.to_string())))
    }

    /// Deletes what came from `place`, but not what the person wrote and
    /// is still to be sent.
    pub(crate) fn forget_received(&self, place: Uuid) -> io::Result<()> {
        Name::ALL
            .into_iter()
            .filter(|name| !Name::WRITTEN.contains(name))
            .try_for_each(|name| gone(fs::remove_file(self.path(place, name))))
    }

    fn aside(&self) -> PathBuf {
        self.0.with_file_name("aside")
    }

    /// Puts aside everything but what is of `places`. What was put aside
    /// the last time is deleted now, unless it is of one of them after all.
    pub(crate) fn set_aside_others(&self, places: &[Uuid]) -> io::Result<()> {
        let ours = |of: &Option<Uuid>| of.is_some_and(|of| places.contains(&of));
        let aside = self.aside();
        for (of, path) in folders(&aside)? {
            let back = self.0.join(path.file_name().unwrap_or_default());
            if ours(&of) && !back.try_exists()? {
                fs::create_dir_all(&self.0)?;
                fs::rename(path, back)?;
            } else {
                gone(fs::remove_dir_all(path))?;
            }
        }
        for (_, path) in folders(&self.0)?.into_iter().filter(|(of, _)| !ours(of)) {
            fs::create_dir_all(&aside)?;
            fs::rename(&path, aside.join(path.file_name().unwrap_or_default()))?;
        }
        Ok(())
    }

    /// Deletes everything of every place.
    pub(crate) fn forget_all(&self) -> io::Result<()> {
        gone(fs::remove_dir_all(self.aside()))?;
        gone(fs::remove_dir_all(&self.0))
    }
}

/// What is in `folder`, by the place each is of.
fn folders(folder: &Path) -> io::Result<Vec<(Option<Uuid>, PathBuf)>> {
    let entries = match fs::read_dir(folder) {
        Err(why) if why.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        entries => entries?,
    };
    entries
        .map(|entry| {
            let entry = entry?;
            let of = entry.file_name().to_str().and_then(|n| n.parse().ok());
            Ok((of, entry.path()))
        })
        .collect()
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
            for name in Name::WRITTEN {
                saved.write(computer, name, &key, "[]").unwrap();
            }
        }
        saved.forget_received(MAC).unwrap();
        assert_eq!(saved.read(MAC, Name::Desk, &key).unwrap(), None);
        let has = |name| saved.read(MAC, name, &key).unwrap().is_some();
        assert!(Name::WRITTEN.into_iter().all(has));
        saved.forget(MAC).unwrap();
        assert!(!Name::WRITTEN.into_iter().any(has));
        assert!(saved.read(OTHER, Name::Desk, &key).unwrap().is_some());
        saved.forget_all().unwrap();
        saved.forget_all().unwrap();
        assert_eq!(saved.read(OTHER, Name::Desk, &key).unwrap(), None);
    }

    #[test]
    fn what_is_of_no_computer_is_kept_aside_once() {
        let (_folder, saved, key) = saved();
        let keep = || {
            for computer in [MAC, OTHER] {
                saved.write(computer, Name::Desk, &key, "desk").unwrap();
            }
        };
        let has = |computer| saved.read(computer, Name::Desk, &key).unwrap().is_some();
        saved.set_aside_others(&[]).unwrap();
        keep();
        saved.set_aside_others(&[OTHER]).unwrap();
        assert!(!has(MAC) && has(OTHER));
        saved.set_aside_others(&[MAC, OTHER]).unwrap();
        assert!(has(MAC) && has(OTHER));

        saved.set_aside_others(&[]).unwrap();
        saved.set_aside_others(&[OTHER]).unwrap();
        saved.set_aside_others(&[MAC, OTHER]).unwrap();
        assert!(!has(MAC) && has(OTHER));
        saved.set_aside_others(&[]).unwrap();
        saved.forget_all().unwrap();
        saved.set_aside_others(&[OTHER]).unwrap();
        assert!(!has(OTHER));
    }
}
