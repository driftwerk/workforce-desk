use std::sync::Arc;

use desk_mobile_core::{Front, Hubs, Places};
use desk_mobile_models::{Fetches, Name};
use desk_mobile_talk::{Outgoing, Reached};
use desk_mobile_voice::{
    Asked, Computer, Ending, Heat, Listening, Mine, Person, Refusal, Refused, SharedSound, Start,
    Talks, Times, View, When, load,
};
use tauri::async_runtime::spawn;
use tauri::ipc::{Channel, InvokeBody, Request};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_desk_audio::Audio;
use tauri_plugin_desk_device::Heat as OfPhone;
use uuid::Uuid;

use super::{Command, Following, myvoice, said};

pub type Shared<'a> = State<'a, Arc<Talks>>;

pub fn heat_of(phone: OfPhone) -> Heat {
    match phone {
        OfPhone::Fine => Heat::Fine,
        OfPhone::Serious => Heat::Serious,
        OfPhone::Critical => Heat::Critical,
    }
}

const NO_PLACE: &str = "That isn’t connected to this phone any more.";

// It isn't async: iOS lets the microphone be turned on only while the app is
// in front, and by the time another thread gets to it that may be over.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub fn talk_start(
    app: AppHandle,
    place: Uuid,
    agent: String,
    held: Vec<Outgoing>,
    listens: Option<Listening>,
    speaker: Option<Uuid>,
    page: Uuid,
    at: u64,
) -> Result<(), Refusal> {
    let places = Arc::clone(app.state::<Arc<Places>>().inner());
    if !places.has(place) {
        return Err(Refusal::new(Refused::NoSuch, NO_PLACE));
    }
    let models = app.state::<Arc<Fetches>>().hold(Name::Talk);
    let models = models.map_err(Refusal::missing)?;
    // Now, as an old token can't be renewed while the phone is locked.
    app.state::<Arc<Hubs>>().check_quietly(place);
    let speaker = places.speaker(place, speaker).map(|speaker| {
        let at = speaker.place.clone();
        (Arc::new(speaker) as Arc<dyn Computer>, at)
    });
    let audio = app.state::<Audio>();
    let start = Start {
        place,
        agent,
        listens,
        held,
        knows: app.state::<Arc<Mine>>().inner().clone(),
        speaker,
        when: When { page, at },
    };
    let mine = app.state::<Arc<Mine>>();
    let telling = myvoice::telling(&app);
    app.state::<Arc<Talks>>().start(
        start,
        Arc::new(Reached { places, id: place }),
        || audio.open().map(|sound| sound as SharedSound).map_err(said),
        move |events, opens| load(models, telling, events, opens),
    )?;
    // What it still made of a test takes what the conversation needs.
    mine.stop();
    Ok(())
}

/// It takes the request itself, `{page, at, asks}`: whatever is wrong with that,
/// the microphone goes off. `at` counts among what the page asked for, by which
/// it is told which conversation is meant.
#[tauri::command]
pub fn talk_end(talks: Shared<'_>, request: Request<'_>) {
    talks.end(match request.body() {
        InvokeBody::Json(said) => said.into(),
        InvokeBody::Raw(_) => Ending::default(),
    });
}

#[tauri::command]
pub fn talk_interrupt(talks: Shared<'_>) -> Command {
    talks.asks(Person::Interrupt)
}

/// Has iOS show its microphone modes. It offers them for the conversation that
/// goes on.
#[tauri::command]
pub fn talk_modes(audio: State<'_, Audio>) {
    audio.shows_modes();
}

/// `page` says again what wasn't answered yet, as what it says may come in
/// another order, or not at all.
#[tauri::command]
pub fn talk_asks(talks: Shared<'_>, page: Uuid, asks: Vec<Asked>) -> Command {
    talks.page_asks(page, asks)
}

#[tauri::command]
pub fn talk_carry_on(talks: Shared<'_>) -> Command {
    talks.asks(Person::CarryOn)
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
    front: State<'_, Arc<Front>>,
    following: State<'_, Following>,
    page: Uuid,
    events: Channel<Option<View>>,
) {
    talks.follows(page);
    let tells = move |view| {
        let _ = events.send(view);
    };
    let follows = front.follows(talks.shown(), tells);
    following.talk.replace(spawn(follows));
}
