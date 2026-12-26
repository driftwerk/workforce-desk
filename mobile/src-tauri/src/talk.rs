use std::path::PathBuf;
use std::sync::Arc;

use desk_mobile_core::{Hubs, Places};
use desk_mobile_talk::{Outgoing, Reached};
use desk_mobile_voice::{
    Heat, Listening, Missing, Person, SharedSound, Start, Talks, Times, View, load, missing,
};
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_desk_audio::Audio;
use tauri_plugin_desk_device::Heat as OfPhone;
use uuid::Uuid;

use super::{Command, Following, follow, said};

pub type Shared<'a> = State<'a, Arc<Talks>>;

/// Where the speech models are.
pub struct Models(pub PathBuf);

pub fn heat_of(phone: OfPhone) -> Heat {
    match phone {
        OfPhone::Fine => Heat::Fine,
        OfPhone::Serious => Heat::Serious,
        OfPhone::Critical => Heat::Critical,
    }
}

/// Whether a conversation begins, or which speech models it lacks.
#[derive(Serialize)]
pub struct Started {
    missing: Vec<Missing>,
}

// It isn't async: iOS lets the microphone be turned on only while the app is
// in front, and by the time another thread gets to it that may be over.
#[tauri::command]
pub fn talk_start(
    app: AppHandle,
    place: Uuid,
    agent: String,
    held: Vec<Outgoing>,
) -> Command<Started> {
    let folder = app.state::<Models>().0.clone();
    let missing = missing(&folder);
    if !missing.is_empty() {
        return Ok(Started { missing });
    }
    // Now, as an old token can't be renewed while the phone is locked.
    app.state::<Arc<Hubs>>().check_quietly(place);
    let places = Arc::clone(app.state::<Arc<Places>>().inner());
    let audio = app.state::<Audio>();
    let start = Start { place, agent, held };
    app.state::<Arc<Talks>>().start(
        start,
        Arc::new(Reached { places, id: place }),
        || audio.open().map(|sound| sound as SharedSound).map_err(said),
        move |events, opens| load(&folder, events, opens),
    )?;
    Ok(Started { missing })
}

#[tauri::command]
pub fn talk_end(talks: Shared<'_>) {
    talks.end();
}

#[tauri::command]
pub fn talk_interrupt(talks: Shared<'_>) -> Command {
    talks.asks(Person::Interrupt)
}

#[tauri::command]
pub fn talk_mute(talks: Shared<'_>, on: bool) -> Command {
    talks.asks(Person::Mute(on))
}

#[tauri::command]
pub fn talk_carry_on(talks: Shared<'_>) -> Command {
    talks.asks(Person::CarryOn)
}

#[tauri::command]
pub fn talk_hold(talks: Shared<'_>, on: bool) -> Command {
    talks.asks(Person::Hold(on))
}

#[tauri::command]
pub fn talk_listen(talks: Shared<'_>, how: Listening) -> Command {
    talks.asks(Person::Listen(how))
}

#[tauri::command]
pub fn talk_typed(talks: Shared<'_>, message: Outgoing) -> Command {
    talks.asks(Person::Typed(message))
}

#[tauri::command]
pub fn talk_taken_back(talks: Shared<'_>) {
    talks.taken_back();
}

#[tauri::command]
pub fn talk_times(talks: Shared<'_>) -> Vec<Times> {
    talks.times()
}

#[tauri::command]
pub fn talk_follow(
    talks: Shared<'_>,
    following: State<'_, Following>,
    events: Channel<Option<View>>,
) {
    following.talk.replace(follow(talks.shown(), events));
}
