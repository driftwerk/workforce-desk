use std::sync::Arc;

use desk_mobile_core::{Computers, model_name};
use desk_mobile_link::{Code, NotPaired, shown_name};
use serde::Serialize;
use tauri::async_runtime::spawn;
use tauri::ipc::Channel;
use tauri::plugin::mobile::PluginInvokeError;
use tauri::{AppHandle, Manager, State, Wry};
use tauri_plugin_desk_device::{Device, Scan};
use uuid::Uuid;

use crate::latest::Latest;
use crate::{Command, Phone, said};

/// The pairing under way.
#[derive(Default)]
pub struct Pairing(Latest);

impl Pairing {
    /// Stops it, and the camera.
    pub fn stop(&self, device: &Device<Wry>) -> Result<(), PluginInvokeError> {
        self.0.stop();
        device.stop_scan()
    }
}

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Step {
    Scanned,
    Words { words: [&'static str; 3] },
    Paired { computer: Uuid },
    Ended { why: End },
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum End {
    Cancelled,
    NoCamera,
    NotACode,
    Expired,
    Declined,
    Late,
    Offline,
    Unreachable,
    UpdatePhone,
    UpdateDesk,
    Failed,
}

impl End {
    fn of(why: NotPaired, offline: bool) -> Self {
        match why {
            NotPaired::Expired => Self::Expired,
            NotPaired::Declined => Self::Declined,
            NotPaired::Late => Self::Late,
            NotPaired::Unreachable if offline => Self::Offline,
            NotPaired::Unreachable => Self::Unreachable,
            NotPaired::UpdatePhone => Self::UpdatePhone,
            NotPaired::UpdateComputer => Self::UpdateDesk,
            NotPaired::Failed => Self::Failed,
        }
    }
}

/// What this phone is called on a computer, unless the person says otherwise.
#[tauri::command]
pub async fn phone_name(device: Phone<'_>) -> Command<&'static str> {
    let model = device.model().await.map_err(said)?;
    Ok(model_name(&model))
}

#[tauri::command]
pub fn pair_scan(app: AppHandle, pairing: State<'_, Pairing>, name: String, events: Channel<Step>) {
    pairing.0.stop();
    pairing.0.replace(spawn(async move {
        let last = match paired(&app, &name, &events).await {
            Ok(computer) => Step::Paired { computer },
            Err(why) => Step::Ended { why },
        };
        let _ = events.send(last);
    }));
}

#[tauri::command]
pub fn pair_cancel(device: Phone<'_>, pairing: State<'_, Pairing>) -> Command {
    pairing.stop(&device).map_err(said)
}

/// Keeps the screen on until it is dropped: the person looks from it to the
/// computer meanwhile, and a phone that locks loses its connection.
struct Awake<'a>(&'a Device<Wry>);

impl<'a> Awake<'a> {
    fn keep(device: &'a Device<Wry>) -> Self {
        let awake = Self(device);
        awake.set(true);
        awake
    }

    fn set(&self, on: bool) {
        if let Err(why) = self.0.keep_awake(on) {
            tracing::warn!(error = %why, on, "whether the screen stays on couldn't be set");
        }
    }
}

impl Drop for Awake<'_> {
    fn drop(&mut self) {
        self.set(false);
    }
}

async fn paired(app: &AppHandle, name: &str, events: &Channel<Step>) -> Result<Uuid, End> {
    let device = app.state::<Device<Wry>>();
    let _awake = Awake::keep(&device);
    let failed = |why| {
        tracing::error!(error = %why, "a code couldn't be scanned");
        End::Failed
    };
    let text = match device.scan().await.map_err(failed)? {
        Scan::Seen { text } => text,
        Scan::Cancelled => return Err(End::Cancelled),
        Scan::NoCamera => return Err(End::NoCamera),
    };
    let code = Code::read(&text).ok_or(End::NotACode)?;
    let phone = shown_name(name).unwrap_or_else(|_| model_name("").into());
    let tell = |step| {
        let _ = events.send(step);
    };
    tell(Step::Scanned);
    let computers = Arc::clone(app.state::<Arc<Computers>>().inner());
    computers
        .pair(&code, &phone, |words| tell(Step::Words { words }))
        .await
        .map_err(|why| End::of(why, computers.is_offline()))
}
