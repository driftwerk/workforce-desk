//! What the phone app needs of the iPhone itself. The page can call none of
//! it: only the app's own commands do.

#![cfg(target_os = "ios")]

use std::path::{Path, PathBuf};

use serde::de::IgnoredAny;
use serde::{Deserialize, Serialize};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::plugin::mobile::PluginInvokeError;
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
use tauri::{Manager, Runtime};

tauri::ios_plugin_binding!(init_plugin_desk_device);

type Result<T> = std::result::Result<T, PluginInvokeError>;

/// What came of looking for a code.
#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Scan {
    Seen { text: String },
    Cancelled,
    NoCamera,
}

/// Where the person attaches something from.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    Photos,
    Camera,
    Files,
    Paste,
}

/// Something the person chose, as it is to be sent: a picture is written anew,
/// upright, of a sensible size, and without what else its file told.
#[derive(Debug, Deserialize)]
pub struct Chosen {
    pub path: PathBuf,
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
    /// A small picture of it, as a page shows one.
    pub preview: Option<String>,
}

/// Something the person chose that can't be sent.
#[derive(Debug, Serialize, Deserialize)]
pub struct Refused {
    pub name: String,
    pub why: Unfit,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Unfit {
    TooBig,
    Empty,
    Unreadable,
    /// A picture that takes more memory to draw than there is.
    TooManyPixels,
    /// There were more than was asked for.
    TooMany,
}

/// What came of the person choosing something to attach.
#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Picked {
    /// Nothing, when they changed their mind.
    Picked {
        files: Vec<Chosen>,
        refused: Vec<Refused>,
    },
    NoCamera,
}

/// What the phone is online over.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Online {
    pub over: String,
    /// Whether iOS says that it costs the person: mobile data, a personal
    /// hotspot, or a network in Low Data Mode.
    pub costly: bool,
}

/// How the iPhone draws what is its own: its status bar and keyboard.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Style {
    Light,
    Dark,
    System,
}

/// How hot the phone is, as iOS has it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Heat {
    Fine,
    Serious,
    Critical,
}

#[derive(Serialize)]
struct Follow {
    events: Channel,
}

#[derive(Serialize)]
struct At<'a> {
    path: &'a Path,
}

pub struct Device<R: Runtime>(PluginHandle<R>);

impl<R: Runtime> Device<R> {
    /// Shows the camera behind the page until it sees a QR code.
    pub async fn scan(&self) -> Result<Scan> {
        self.0.run_mobile_plugin_async("scan", ()).await
    }

    /// Doesn't wait for the camera, but one asked for after this is another.
    pub fn stop_scan(&self) -> Result<()> {
        self.0
            .run_mobile_plugin::<IgnoredAny>("stopScan", ())
            .map(drop)
    }

    /// Has the person choose at most `most` things to attach, each of no more
    /// than `bytes`, and writes them to `folder`.
    pub async fn pick(&self, from: Source, most: u32, bytes: u64, folder: &Path) -> Result<Picked> {
        #[derive(Serialize)]
        struct Args<'a> {
            from: Source,
            most: u32,
            bytes: u64,
            folder: &'a Path,
        }
        let args = Args {
            from,
            most,
            bytes,
            folder,
        };
        self.0.run_mobile_plugin_async("pick", args).await
    }

    /// Whether a picture or a file was copied, which iOS tells without asking
    /// the person.
    pub async fn can_paste(&self) -> Result<bool> {
        #[derive(Deserialize)]
        struct Copied {
            is: bool,
        }
        let copied: Copied = self.0.run_mobile_plugin_async("canPaste", ()).await?;
        Ok(copied.is)
    }

    /// Shows the person the file at `path`, until they close it.
    pub async fn show(&self, path: &Path) -> Result<()> {
        self.does("show", At { path }).await
    }

    /// Tells `hears` what the phone is online over, or none, now and at each
    /// change.
    pub fn follow_network(
        &self,
        hears: impl Fn(Option<Online>) + Send + Sync + 'static,
    ) -> Result<()> {
        #[derive(Deserialize)]
        struct Path {
            over: Option<String>,
            #[serde(default)]
            costly: bool,
        }
        let events = Channel::new(move |body| {
            if let InvokeResponseBody::Json(path) = body {
                let Path { over, costly } = serde_json::from_str(&path)?;
                hears(over.map(|over| Online { over, costly }));
            }
            Ok(())
        });
        self.0
            .run_mobile_plugin::<IgnoredAny>("followNetwork", Follow { events })
            .map(drop)
    }

    /// Tells `hears` each time the app is what the person uses again: come to
    /// the front, or no longer covered by Control Center or a call.
    pub fn follow_active(&self, hears: impl Fn() + Send + Sync + 'static) -> Result<()> {
        let events = Channel::new(move |_| {
            hears();
            Ok(())
        });
        self.0
            .run_mobile_plugin::<IgnoredAny>("followActive", Follow { events })
            .map(drop)
    }

    /// Tells `hears` whether the app is in front, now and each time that
    /// changes: it isn't once it was put away or the phone locked, and still is
    /// where [`Device::follow_active`] speaks of it as covered.
    pub fn follow_front(&self, hears: impl Fn(bool) + Send + Sync + 'static) -> Result<()> {
        #[derive(Deserialize)]
        struct Now {
            front: bool,
        }
        let events = Channel::new(move |body| {
            if let InvokeResponseBody::Json(now) = body {
                hears(serde_json::from_str::<Now>(&now)?.front);
            }
            Ok(())
        });
        self.0
            .run_mobile_plugin::<IgnoredAny>("followFront", Follow { events })
            .map(drop)
    }

    /// Tells `hears` how hot the phone is, now and at each change.
    pub fn follow_heat(&self, hears: impl Fn(Heat) + Send + Sync + 'static) -> Result<()> {
        #[derive(Deserialize)]
        struct Now {
            heat: Heat,
        }
        let events = Channel::new(move |body| {
            if let InvokeResponseBody::Json(now) = body {
                hears(serde_json::from_str::<Now>(&now)?.heat);
            }
            Ok(())
        });
        self.0
            .run_mobile_plugin::<IgnoredAny>("followHeat", Follow { events })
            .map(drop)
    }

    /// Whether the screen stays on by itself.
    pub fn keep_awake(&self, on: bool) -> Result<()> {
        #[derive(Serialize)]
        struct Awake {
            on: bool,
        }
        self.0
            .run_mobile_plugin::<IgnoredAny>("keepAwake", Awake { on })
            .map(drop)
    }

    pub async fn set_style(&self, style: Style) -> Result<()> {
        #[derive(Serialize)]
        struct Args {
            style: Style,
        }
        self.does("setStyle", Args { style }).await
    }

    pub async fn open(&self, url: &str) -> Result<()> {
        #[derive(Serialize)]
        struct Address<'a> {
            url: &'a str,
        }
        self.does("open", Address { url }).await
    }

    pub async fn open_settings(&self) -> Result<()> {
        self.does("openSettings", ()).await
    }

    /// Makes `folder`, and has the phone's backups leave it out.
    pub fn keep_out_of_backups(&self, folder: &Path) -> Result<()> {
        self.0
            .run_mobile_plugin::<IgnoredAny>("keepOutOfBackups", At { path: folder })
            .map(drop)
    }

    /// Makes `file`, empty, so that nothing reads it while the phone is locked.
    pub fn create_private(&self, file: &Path) -> Result<()> {
        self.0
            .run_mobile_plugin::<IgnoredAny>("createPrivate", At { path: file })
            .map(drop)
    }

    /// The free space where `folder` is, in bytes, with what iOS would clear for
    /// something the person asked for.
    pub fn room(&self, folder: &Path) -> Result<Option<u64>> {
        #[derive(Deserialize)]
        struct Room {
            bytes: Option<u64>,
        }
        self.0
            .run_mobile_plugin::<Room>("room", At { path: folder })
            .map(|room| room.bytes)
    }

    /// Which model of iPhone this is, as iOS has it: `iPhone17,1`.
    pub async fn model(&self) -> Result<String> {
        #[derive(Deserialize)]
        struct Known {
            model: String,
        }
        let known: Known = self.0.run_mobile_plugin_async("model", ()).await?;
        Ok(known.model)
    }

    async fn does(&self, command: &str, args: impl Serialize) -> Result<()> {
        self.0
            .run_mobile_plugin_async::<IgnoredAny>(command, args)
            .await
            .map(drop)
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("desk-device")
        .setup(|app, api| {
            app.manage(Device(api.register_ios_plugin(init_plugin_desk_device)?));
            Ok(())
        })
        .build()
}
