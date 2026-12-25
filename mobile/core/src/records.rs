use std::io;
use std::path::PathBuf;

use serde::Serialize;
use serde::de::DeserializeOwned;
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::vault::{Unreadable, Vault};

/// The vault's records of one kind: each an item of its own, and a list of
/// those there are.
pub(crate) struct Records {
    vault: Box<dyn Vault>,
    kind: &'static str,
    /// A file that is gone with the app, as the vault's items aren't.
    ran_here: PathBuf,
}

impl Records {
    pub(crate) fn new(vault: Box<dyn Vault>, kind: &'static str, ran_here: PathBuf) -> Self {
        Self {
            vault,
            kind,
            ran_here,
        }
    }

    fn list(&self) -> String {
        format!("{}s", self.kind)
    }

    fn beside(&self, name: &str) -> String {
        format!("{}-{name}", self.list())
    }

    fn item(&self, id: Uuid) -> String {
        format!("{}-{id}", self.kind)
    }

    /// Every record. Those of an app that was deleted since are let go, with
    /// whatever else `forget` does.
    pub(crate) fn read_all<T: DeserializeOwned>(
        &self,
        forget: impl FnOnce() -> Result<(), Unreadable>,
    ) -> Result<Vec<T>, Unreadable> {
        let failed = |why: io::Error| Unreadable(why.to_string());
        let ids = self.listed()?;
        if self.ran_here.try_exists().map_err(failed)? {
            return ids
                .into_iter()
                .filter_map(|id| self.read(id).transpose())
                .collect();
        }
        for id in ids {
            self.delete(id)?;
        }
        self.vault.delete(&self.list())?;
        forget()?;
        self.ran_here
            .parent()
            .map_or(Ok(()), std::fs::create_dir_all)
            .and_then(|()| std::fs::write(&self.ran_here, []))
            .map(|()| Vec::new())
            .map_err(failed)
    }

    /// Fails while the vault can't be used.
    pub(crate) fn listed(&self) -> Result<Vec<Uuid>, Unreadable> {
        self.read_or_default(&self.list())
    }

    fn read<T: DeserializeOwned>(&self, id: Uuid) -> Result<Option<T>, Unreadable> {
        Ok(self.vault.read(&self.item(id))?.and_then(|record| {
            serde_json::from_slice(&record)
                .inspect_err(|_| tracing::error!(kind = self.kind, "a record can't be understood"))
                .ok()
        }))
    }

    pub(crate) fn write(&self, id: Uuid, record: &impl Serialize) -> Result<(), Unreadable> {
        let value = serde_json::to_vec(record)
            .map(Zeroizing::new)
            .map_err(|why| Unreadable(why.to_string()))?;
        self.vault.write(&self.item(id), &value)
    }

    /// Writes what can be written again later.
    pub(crate) fn write_soon(&self, id: Uuid, record: &impl Serialize) {
        if let Err(why) = self.write(id, record) {
            tracing::warn!(kind = self.kind, error = %why, "a record wasn't updated");
        }
    }

    pub(crate) fn write_list(&self, ids: &[Uuid]) -> Result<(), Unreadable> {
        self.write_plain(&self.list(), &ids)
    }

    /// What is kept beside the records as `name`: nothing at first.
    pub(crate) fn read_beside<T: DeserializeOwned + Default>(
        &self,
        name: &str,
    ) -> Result<T, Unreadable> {
        self.read_or_default(&self.beside(name))
    }

    fn read_or_default<T: DeserializeOwned + Default>(&self, name: &str) -> Result<T, Unreadable> {
        Ok(self
            .vault
            .read(name)?
            .and_then(|value| serde_json::from_slice(&value).ok())
            .unwrap_or_default())
    }

    pub(crate) fn write_beside(
        &self,
        name: &str,
        value: &impl Serialize,
    ) -> Result<(), Unreadable> {
        self.write_plain(&self.beside(name), value)
    }

    fn write_plain(&self, name: &str, value: &impl Serialize) -> Result<(), Unreadable> {
        let value = serde_json::to_vec(value).map_err(|why| Unreadable(why.to_string()))?;
        self.vault.write(name, &value)
    }

    pub(crate) fn delete_beside(&self, name: &str) -> Result<(), Unreadable> {
        self.vault.delete(&self.beside(name))
    }

    pub(crate) fn delete(&self, id: Uuid) -> Result<(), Unreadable> {
        self.vault.delete(&self.item(id))
    }
}
