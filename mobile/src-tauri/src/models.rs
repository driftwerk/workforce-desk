//! The speech models a spoken conversation runs on, which the page has fetched
//! and removed.

use std::path::Path;
use std::sync::Arc;

use desk_mobile_models::{Fetches, Name, Network, Phone, Shown};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State, Wry};
use tauri_plugin_desk_device::{Device, Online};

use crate::{Command, Following, follow};

type Shared<'a> = State<'a, Arc<Fetches>>;

pub struct IPhone(pub AppHandle);

impl Phone for IPhone {
    fn room(&self, folder: &Path) -> Option<u64> {
        let room = self.0.state::<Device<Wry>>().room(folder);
        room.unwrap_or_else(|why| {
            tracing::warn!(error = %why, "the phone's free space can't be told");
            None
        })
    }

    fn keep_awake(&self, on: bool) {
        if let Err(why) = self.0.state::<Device<Wry>>().keep_awake(on) {
            tracing::warn!(error = %why, on, "whether the screen stays on couldn't be set");
        }
    }
}

pub fn network_of(online: Option<&Online>) -> Network {
    online.map_or(Network::None, |online| {
        Network::of(&online.over, online.costly)
    })
}

#[tauri::command]
pub fn models_follow(models: Shared<'_>, following: State<'_, Following>, events: Channel<Shown>) {
    following.models.replace(follow(models.shown(), events));
}

/// Fetches `set`; `costly`, also over mobile data, a hotspot or a network in
/// Low Data Mode.
#[tauri::command]
pub fn models_fetch(models: Shared<'_>, set: Name, costly: bool) {
    models.fetch(set, costly);
}

#[tauri::command]
pub fn models_cancel(models: Shared<'_>) {
    models.cancel();
}

/// Whether `set` is gone: it stays while a conversation uses it.
#[tauri::command]
pub async fn models_remove(models: Shared<'_>, set: Name) -> Command<bool> {
    models.remove(set).await
}
