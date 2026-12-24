use desk_mobile_core::{Unreadable, Vault};
use security_framework::access_control::{ProtectionMode, SecAccessControl};
use security_framework::base::Error;
use security_framework::passwords::{
    PasswordOptions, delete_generic_password, generic_password, set_generic_password,
    set_generic_password_options,
};
use security_framework_sys::base::errSecItemNotFound;
use zeroize::Zeroizing;

const SERVICE: &str = "computers";

/// The iPhone's Keychain. What is put there never leaves this phone, and is
/// read only while it is unlocked.
pub struct Keychain;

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
        let item = generic_password(PasswordOptions::new_generic_password(SERVICE, name));
        found(item.map(Zeroizing::new))
    }

    /// One already there keeps its protection when it is written again.
    fn write(&self, name: &str, value: &[u8]) -> Result<(), Unreadable> {
        if self.read(name)?.is_some() {
            return set_generic_password(SERVICE, name, value).map_err(unreadable);
        }
        let mode = ProtectionMode::AccessibleWhenUnlockedThisDeviceOnly;
        let protection =
            SecAccessControl::create_with_protection(Some(mode), 0).map_err(unreadable)?;
        let mut options = PasswordOptions::new_generic_password(SERVICE, name);
        options.set_access_control(protection);
        set_generic_password_options(value, options).map_err(unreadable)
    }

    fn delete(&self, name: &str) -> Result<(), Unreadable> {
        found(delete_generic_password(SERVICE, name)).map(drop)
    }
}
