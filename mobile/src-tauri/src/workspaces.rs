//! The person's hubs, which the page calls workspaces. It is told of them
//! and never of their tokens.

use std::sync::Arc;

use desk_mobile_core::{Hubs, Shown};
use desk_mobile_link::shown_name;
use tauri::State;
use tauri::ipc::Channel;
use uuid::Uuid;

use crate::{Command, Following, Phone, follow, said, talk};

type Shared<'a> = State<'a, Arc<Hubs>>;

#[tauri::command]
pub fn workspaces_follow(
    hubs: Shared<'_>,
    following: State<'_, Following>,
    events: Channel<Option<Shown>>,
) {
    following.hubs.replace(follow(hubs.shown(), events));
}

#[tauri::command]
pub fn workspace_connect(hubs: Shared<'_>, address: String, name: String) -> Command {
    let phone = shown_name(&name).map_err(|_| "That can't be a phone's name.")?;
    hubs.connect(&address, &phone);
    Ok(())
}

#[tauri::command]
pub fn workspace_connect_stop(hubs: Shared<'_>) {
    hubs.stop_connecting();
}

/// Opens the page the phone is approved on, in the browser, where the person
/// is signed in.
#[tauri::command]
pub async fn workspace_approve(hubs: Shared<'_>, device: Phone<'_>) -> Command {
    let page = hubs.approval_page().ok_or("There is nothing to approve.")?;
    device.open(page.as_str()).await.map_err(said)
}

#[tauri::command]
pub fn workspace_check(hubs: Shared<'_>, id: Uuid, quietly: bool) {
    match quietly {
        true => hubs.check_quietly(id),
        false => hubs.check(id),
    }
}

/// Whether `name` is what the workspace is called now: not every name can be
/// shown.
#[tauri::command]
pub fn workspace_rename(hubs: Shared<'_>, id: Uuid, name: String) -> Command<bool> {
    hubs.rename(id, &name).map_err(said)
}

#[tauri::command]
pub async fn workspace_disconnect(hubs: Shared<'_>, talks: talk::Shared<'_>, id: Uuid) -> Command {
    hubs.disconnect(id).await.map_err(said)?;
    talks.removes(id);
    Ok(())
}

#[tauri::command]
pub fn workspace_untold_seen(hubs: Shared<'_>, address: String) -> Command {
    hubs.untold_seen(&address).map_err(said)
}
