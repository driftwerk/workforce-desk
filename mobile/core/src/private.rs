use std::fs;
use std::io::{self, ErrorKind};
use std::path::PathBuf;

use ring::aead::Aad;

use crate::saved::{DataKey, decrypted, encrypted, gone, replaced};
use crate::vault::Vault;

/// One thing of the person's own, encrypted on this phone under a key that is
/// in its keychain alone.
pub struct Private {
    vault: Box<dyn Vault>,
    /// What the key is called, and what the file is bound to.
    name: &'static str,
    file: PathBuf,
}

impl Private {
    /// That called `name`, which nothing else in `vault` may be, in `file`.
    pub fn new(vault: Box<dyn Vault>, name: &'static str, file: PathBuf) -> Self {
        Self { vault, name, file }
    }

    fn bound_to(&self) -> Aad<Vec<u8>> {
        Aad::from(self.name.as_bytes().to_vec())
    }

    fn key(&self) -> Result<Option<DataKey>, String> {
        let item = self.vault.read(self.name).map_err(|why| why.to_string())?;
        Ok(item.and_then(|item| serde_json::from_slice(&item).ok()))
    }

    /// What was saved, or none: what can't be decrypted is as good as none. It
    /// fails while the phone is locked.
    pub fn read(&self) -> Result<Option<String>, String> {
        let file = match fs::read(&self.file) {
            Ok(file) => file,
            Err(why) if why.kind() == ErrorKind::NotFound => return Ok(None),
            Err(why) => return Err(why.to_string()),
        };
        let key = self.key()?;
        let opened = key.and_then(|key| decrypted(file, self.bound_to(), &key));
        Ok(opened.and_then(|bytes| String::from_utf8(bytes).ok()))
    }

    /// Whether anything is, though it may not be readable.
    pub fn is_kept(&self) -> bool {
        self.file.exists()
    }

    pub fn write(&self, value: &str) -> Result<(), String> {
        let said = |why: io::Error| why.to_string();
        let key = match self.key()? {
            Some(key) => key,
            None => {
                let key = DataKey::generate();
                let item = serde_json::to_vec(&key).map_err(|why| why.to_string())?;
                let kept = self.vault.write(self.name, &item);
                kept.map_err(|why| why.to_string())?;
                key
            }
        };
        let sealed = encrypted(value.into(), self.bound_to(), &key).map_err(said)?;
        replaced(&self.file, &sealed).map_err(said)
    }

    /// Deletes it, and the key it could be read with.
    pub fn forget(&self) -> Result<(), String> {
        for file in [self.file.clone(), self.file.with_extension("new")] {
            gone(fs::remove_file(file)).map_err(|why| why.to_string())?;
        }
        self.vault.delete(self.name).map_err(|why| why.to_string())
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::Ordering;

    use super::*;
    use crate::vault::testing::Keychain;

    #[test]
    fn it_is_kept_encrypted_and_forgotten_with_its_key() {
        let folder = tempfile::tempdir().unwrap();
        let (vault, file) = (Keychain::default(), folder.path().join("mine/print"));
        let private = Private::new(Box::new(vault.clone()), "print", file.clone());
        assert_eq!(private.read(), Ok(None));
        for value in ["a plain secret", "another"] {
            private.write(value).unwrap();
            assert_eq!(private.read(), Ok(Some(value.to_owned())));
        }
        let on_disk = fs::read(&file).unwrap();
        assert!(!on_disk.windows(4).any(|bytes| bytes == b"noth"));
        vault.locked.store(true, Ordering::SeqCst);
        assert!(private.read().is_err() && private.write("more").is_err());
        vault.locked.store(false, Ordering::SeqCst);

        private.forget().unwrap();
        assert!(!file.exists() && vault.items.lock().unwrap().is_empty());
        fs::write(&file, &on_disk).unwrap();
        assert_eq!(private.read(), Ok(None));
        private.write("anew").unwrap();
        assert_eq!(private.read(), Ok(Some("anew".to_owned())));
        private.forget().unwrap();
        private.forget().unwrap();
    }
}
