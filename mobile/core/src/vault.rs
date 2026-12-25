use zeroize::Zeroizing;

/// Why the vault didn't do as asked: the phone is locked, most often.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("the keychain can't be used: {0}")]
pub struct Unreadable(pub String);

/// Where keys are kept: the iPhone's Keychain, on this phone alone and only
/// while it is unlocked.
pub trait Vault: Send + Sync {
    /// None when there is no such item, which is never said of one that
    /// can't be read.
    fn read(&self, name: &str) -> Result<Option<Zeroizing<Vec<u8>>>, Unreadable>;
    fn write(&self, name: &str, value: &[u8]) -> Result<(), Unreadable>;
    /// Fine with one that isn't there.
    fn delete(&self, name: &str) -> Result<(), Unreadable>;
}

#[cfg(test)]
pub(crate) mod testing {
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex, MutexGuard};

    use super::*;

    #[derive(Clone, Default)]
    pub(crate) struct Keychain {
        pub(crate) items: Arc<Mutex<HashMap<String, Vec<u8>>>>,
        pub(crate) locked: Arc<AtomicBool>,
        /// Whether it deletes nothing, though it can be written.
        pub(crate) keeps: Arc<AtomicBool>,
    }

    impl Keychain {
        fn unlocked(&self) -> Result<MutexGuard<'_, HashMap<String, Vec<u8>>>, Unreadable> {
            match self.locked.load(Ordering::SeqCst) {
                true => Err(Unreadable("locked".into())),
                false => Ok(self.items.lock().unwrap()),
            }
        }
    }

    impl Vault for Keychain {
        fn read(&self, name: &str) -> Result<Option<Zeroizing<Vec<u8>>>, Unreadable> {
            Ok(self.unlocked()?.get(name).cloned().map(Zeroizing::new))
        }

        fn write(&self, name: &str, value: &[u8]) -> Result<(), Unreadable> {
            self.unlocked()?.insert(name.into(), value.into());
            Ok(())
        }

        fn delete(&self, name: &str) -> Result<(), Unreadable> {
            if self.keeps.load(Ordering::SeqCst) {
                return Err(Unreadable("kept".into()));
            }
            self.unlocked()?.remove(name);
            Ok(())
        }
    }
}
