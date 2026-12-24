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
