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
    /// The messages whose files are still going up.
    Parcels,
    /// The voices a computer's agents speak in, and those it can speak with.
    Voices,
    /// What the person chose about them that the computer is still to be told.
    VoiceChoices,
}

impl Name {
    /// What came from the place, rather than from the person.
    const RECEIVED: [Self; 3] = [Self::Desk, Self::Chat, Self::Voices];
    /// The messages the person wrote and that are still to be sent.
    pub(crate) const WRITTEN: [Self; 2] = [Self::Outbox, Self::Line];

    fn file(self) -> &'static str {
        match self {
            Self::Desk => "desk",
            Self::Chat => "chat",
            Self::Outbox => "outbox",
            Self::Line => "line",
            Self::Drafts => "drafts",
            Self::Parcels => "parcels",
            Self::Voices => "voices",
            Self::VoiceChoices => "voiceChoices",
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

    fn path(&self, place: Uuid, name: &str) -> PathBuf {
        self.0.join(place.to_string()).join(name)
    }

    fn bound_to(place: Uuid, name: &str) -> Aad<Vec<u8>> {
        Aad::from(format!("{place}/{name}").into_bytes())
    }

    /// What was saved, or none: a file cut short or changed is as good as
    /// none.
    pub(crate) fn read(
        &self,
        place: Uuid,
        name: Name,
        key: &DataKey,
    ) -> io::Result<Option<String>> {
        let opened = self.opened(place, name.file(), key)?;
        Ok(opened.and_then(|bytes| String::from_utf8(bytes).ok()))
    }

    pub(crate) fn write(
        &self,
        place: Uuid,
        name: Name,
        key: &DataKey,
        value: &str,
    ) -> io::Result<()> {
        self.seal(place, name.file(), key, value.as_bytes().to_vec())
    }

    /// The bytes of what the person attached as `file`, or none.
    pub(crate) fn read_file(
        &self,
        place: Uuid,
        file: Uuid,
        key: &DataKey,
    ) -> io::Result<Option<Vec<u8>>> {
        self.opened(place, &in_files(file), key)
    }

    pub(crate) fn write_file(
        &self,
        place: Uuid,
        file: Uuid,
        key: &DataKey,
        bytes: Vec<u8>,
    ) -> io::Result<()> {
        self.seal(place, &in_files(file), key, bytes)
    }

    pub(crate) fn drop_file(&self, place: Uuid, file: Uuid) -> io::Result<()> {
        gone(fs::remove_file(self.path(place, &in_files(file))))
    }

    /// Deletes what was attached at `place` but for `files`.
    pub(crate) fn keep_only(&self, place: Uuid, files: &[Uuid]) -> io::Result<()> {
        folders(&self.path(place, FILES))?
            .into_iter()
            .filter(|(id, _)| id.is_none_or(|id| !files.contains(&id)))
            .try_for_each(|(_, path)| gone(fs::remove_file(path)))
    }

    /// Has what was attached at `from` at `to` too.
    pub(crate) fn copy_files(
        &self,
        (from, old): (Uuid, &DataKey),
        (to, new): (Uuid, &DataKey),
    ) -> io::Result<()> {
        folders(&self.path(from, FILES))?
            .into_iter()
            .filter_map(|(id, _)| id)
            .try_for_each(|id| match self.read_file(from, id, old)? {
                Some(bytes) => self.write_file(to, id, new, bytes),
                None => Ok(()),
            })
    }

    fn opened(&self, place: Uuid, name: &str, key: &DataKey) -> io::Result<Option<Vec<u8>>> {
        let file = match fs::read(self.path(place, name)) {
            Ok(file) => file,
            Err(why) if why.kind() == ErrorKind::NotFound => return Ok(None),
            Err(why) => return Err(why),
        };
        let opened = decrypted(file, Self::bound_to(place, name), key);
        if opened.is_none() {
            tracing::warn!(file = name, "what was saved can't be read, and is let go");
        }
        Ok(opened)
    }

    fn seal(&self, place: Uuid, name: &str, key: &DataKey, bytes: Vec<u8>) -> io::Result<()> {
        let sealed = encrypted(bytes, Self::bound_to(place, name), key)?;
        replaced(&self.path(place, name), &sealed)
    }

    /// Deletes everything of `place`.
    pub(crate) fn forget(&self, place: Uuid) -> io::Result<()> {
        gone(fs::remove_dir_all(self.0.join(place.to_string())))
    }

    /// Deletes what came from `place`, but not what the person wrote and
    /// is still to be sent.
    pub(crate) fn forget_received(&self, place: Uuid) -> io::Result<()> {
        Name::RECEIVED
            .into_iter()
            .try_for_each(|name| gone(fs::remove_file(self.path(place, name.file()))))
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

/// The folder of what the person attached at a place.
const FILES: &str = "files";

fn in_files(file: Uuid) -> String {
    format!("{FILES}/{file}")
}

/// What is in `folder`, each with the id it is named by.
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

pub(crate) fn gone(removed: io::Result<()>) -> io::Result<()> {
    match removed {
        Err(why) if why.kind() == ErrorKind::NotFound => Ok(()),
        removed => removed,
    }
}

/// Has `file` say `bytes`, or what it did if that is cut short.
pub(crate) fn replaced(file: &Path, bytes: &[u8]) -> io::Result<()> {
    let writing = file.with_extension("new");
    if let Some(folder) = file.parent() {
        fs::create_dir_all(folder)?;
    }
    fs::write(&writing, bytes)?;
    fs::rename(writing, file)
}

pub(crate) fn encrypted(
    mut bytes: Vec<u8>,
    place: Aad<Vec<u8>>,
    key: &DataKey,
) -> io::Result<Vec<u8>> {
    let nonce: [u8; NONCE_LEN] = rand::random();
    key.cipher()?
        .seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), place, &mut bytes)
        .map_err(|_| unreadable())?;
    Ok([nonce.as_slice(), &bytes].concat())
}

pub(crate) fn decrypted(mut file: Vec<u8>, place: Aad<Vec<u8>>, key: &DataKey) -> Option<Vec<u8>> {
    let (nonce, sealed) = file.split_at_mut_checked(NONCE_LEN)?;
    let nonce = Nonce::try_assume_unique_for_key(nonce).ok()?;
    let opened = key
        .cipher()
        .ok()?
        .open_in_place(nonce, place, sealed)
        .ok()?;
    Some(opened.to_vec())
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
        let file = fs::read(saved.path(MAC, "chat")).unwrap();
        assert!(!file.windows(6).any(|bytes| bytes == b"secret"));
    }

    #[test]
    fn a_file_changed_cut_moved_or_under_another_key_is_none() {
        let (_folder, saved, key) = saved();
        let path = saved.path(MAC, "chat");
        saved.write(MAC, Name::Chat, &key, "hello").unwrap();
        let file = fs::read(&path).unwrap();
        assert_eq!(
            saved.read(MAC, Name::Chat, &DataKey::generate()).unwrap(),
            None
        );

        fs::copy(&path, saved.path(MAC, "desk")).unwrap();
        assert_eq!(saved.read(MAC, Name::Desk, &key).unwrap(), None);
        fs::create_dir_all(saved.0.join(OTHER.to_string())).unwrap();
        fs::copy(&path, saved.path(OTHER, "chat")).unwrap();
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
    fn a_file_is_kept_apart_from_the_rest_until_it_is_dropped() {
        let (_folder, saved, key) = saved();
        let [photo, notes, left] = [10, 11, 12].map(Uuid::from_u128);
        let read = |file| saved.read_file(MAC, file, &key).unwrap();
        for file in [photo, notes, left] {
            saved
                .write_file(MAC, file, &key, vec![0, 159, 146, 150])
                .unwrap();
        }
        saved.write(MAC, Name::Parcels, &key, "[]").unwrap();
        saved.forget_received(MAC).unwrap();
        assert_eq!(read(photo), Some(vec![0, 159, 146, 150]));
        assert!(saved.read(MAC, Name::Parcels, &key).unwrap().is_some());

        fs::write(saved.path(MAC, "files/half.new"), "half of one").unwrap();
        fs::copy(
            saved.path(MAC, &in_files(photo)),
            saved.path(MAC, &in_files(notes)),
        )
        .unwrap();
        assert_eq!(read(notes), None);
        saved.keep_only(MAC, &[photo]).unwrap();
        let left = fs::read_dir(saved.path(MAC, FILES)).unwrap().count();
        assert_eq!((left, read(photo).is_some()), (1, true));

        let new = DataKey::generate();
        saved.copy_files((MAC, &key), (OTHER, &new)).unwrap();
        saved.drop_file(MAC, photo).unwrap();
        saved.drop_file(MAC, photo).unwrap();
        assert_eq!(read(photo), None);
        assert!(saved.read_file(OTHER, photo, &new).unwrap().is_some());
        saved.keep_only(Uuid::from_u128(3), &[]).unwrap();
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
