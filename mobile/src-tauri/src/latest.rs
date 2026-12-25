use std::sync::{Mutex, PoisonError};

use tauri::async_runtime::JoinHandle;

/// The one task of its kind: the next takes its place.
#[derive(Default)]
pub struct Latest(Mutex<Option<JoinHandle<()>>>);

impl Latest {
    pub fn stop(&self) {
        self.set(None);
    }

    pub fn replace(&self, with: JoinHandle<()>) {
        self.set(Some(with));
    }

    fn set(&self, task: Option<JoinHandle<()>>) {
        let mut latest = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(before) = std::mem::replace(&mut *latest, task) {
            before.abort();
        }
    }
}
