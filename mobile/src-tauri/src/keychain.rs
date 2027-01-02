use desk_mobile_core::{Unreadable, Vault};
use security_framework::access_control::{ProtectionMode, SecAccessControl};
use security_framework::base::Error;
use security_framework::passwords::{
    PasswordOptions, delete_generic_password, generic_password, set_generic_password,
    set_generic_password_options,
};
use security_framework_sys::base::errSecItemNotFound;
use zeroize::Zeroizing;

/// The iPhone's Keychain, in which each of these has items of its own. What is
/// put there never leaves this phone.
#[derive(Clone, Copy)]
pub enum Keychain {
    /// What opens the computers and hubs: read only while the phone is
    /// unlocked.
    Places,
    /// What voices are asked for with. A conversation goes on while the phone
    /// is locked, so it is read once the phone was unlocked since it started.
    Voices,
}

impl Keychain {
    fn service(self) -> &'static str {
        match self {
            Self::Places => "computers",
            Self::Voices => "voices",
        }
    }

    fn protection(self) -> ProtectionMode {
        match self {
            Self::Places => ProtectionMode::AccessibleWhenUnlockedThisDeviceOnly,
            Self::Voices => ProtectionMode::AccessibleAfterFirstUnlockThisDeviceOnly,
        }
    }
}

fn unreadable(why: Error) -> Unreadable {
    Unreadable(why.to_string())
}

fn found<T>(item: Result<T, Error>) -> Result<Option<T>, Unreadable> {
    match item {
        Ok(item) => Ok(Some(item)),
        Err(why) if why.code() == errSecItemNotFound => Ok(None),
        Err(why) => Err(unreadable(why)),
    }
}

impl Vault for Keychain {
    fn read(&self, name: &str) -> Result<Option<Zeroizing<Vec<u8>>>, Unreadable> {
        let item = generic_password(PasswordOptions::new_generic_password(self.service(), name));
        found(item.map(Zeroizing::new))
    }

    /// One already there keeps its protection when it is written again.
    fn write(&self, name: &str, value: &[u8]) -> Result<(), Unreadable> {
        if self.read(name)?.is_some() {
            return set_generic_password(self.service(), name, value).map_err(unreadable);
        }
        let protection = SecAccessControl::create_with_protection(Some(self.protection()), 0)
            .map_err(unreadable)?;
        let mut options = PasswordOptions::new_generic_password(self.service(), name);
        options.set_access_control(protection);
        set_generic_password_options(value, options).map_err(unreadable)
    }

    fn delete(&self, name: &str) -> Result<(), Unreadable> {
        found(delete_generic_password(self.service(), name)).map(drop)
    }
}
