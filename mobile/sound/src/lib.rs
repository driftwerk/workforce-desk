//! The iPhone's microphone and speaker. The page can call none of it: only
//! the voice trial does.

#![cfg(target_os = "ios")]

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError, RwLock};

use desk_mobile_trial::{Condition, Event, Hears, Phone, Piece, Tells};
use desk_voice::{AudioOut, SharedAudioOut};
use eyre::Result;
use serde::de::{DeserializeOwned, IgnoredAny};
use serde::{Deserialize, Serialize};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
use tauri::{Manager, Runtime};

tauri::ios_plugin_binding!(init_plugin_desk_sound);

// The sound itself passes as samples, not as the text the plugin's own
// commands are.
unsafe extern "C" {
    fn desk_sound_hears(heard: extern "C" fn(f64, f64, *const f32, usize));
    fn desk_sound_play(
        rate: f64,
        samples: *const f32,
        count: usize,
        id: u64,
        played: extern "C" fn(u64),
    );
    fn desk_sound_quiet();
}

type Done = Box<dyn FnOnce() + Send>;

/// Who is given what the microphone hears.
static HEARS: RwLock<Option<Hears>> = RwLock::new(None);
/// Who is told as each piece of speech has been played.
static PLAYING: LazyLock<Mutex<HashMap<u64, Done>>> = LazyLock::new(Mutex::default);
static NEXT: AtomicU64 = AtomicU64::new(0);

fn playing() -> MutexGuard<'static, HashMap<u64, Done>> {
    PLAYING.lock().unwrap_or_else(PoisonError::into_inner)
}

fn set_hears(hears: Option<Hears>) {
    *HEARS.write().unwrap_or_else(PoisonError::into_inner) = hears;
}

extern "C" fn heard(at: f64, rate: f64, samples: *const f32, count: usize) {
    if samples.is_null() || count == 0 {
        return;
    }
    // SAFETY: the phone gives `count` samples that stay as they are until this
    // returns, and they are copied before it does.
    let samples = unsafe { std::slice::from_raw_parts(samples, count) }.to_vec();
    let hears = HEARS.read().unwrap_or_else(PoisonError::into_inner);
    if let Some(hears) = &*hears {
        hears(Piece {
            at,
            rate: rate as u32,
            samples,
        });
    }
}

extern "C" fn played(id: u64) {
    let done = playing().remove(&id);
    if let Some(done) = done {
        done();
    }
}

struct Speaker;

impl AudioOut for Speaker {
    fn play(&self, samples: &[f32], rate: u32, done: Done) {
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        playing().insert(id, done);
        // SAFETY: the phone copies the samples before it returns.
        unsafe {
            desk_sound_play(f64::from(rate), samples.as_ptr(), samples.len(), id, played);
        }
    }

    fn stop(&self) {
        // SAFETY: it takes nothing.
        unsafe { desk_sound_quiet() }
    }
}

pub struct Sound<R: Runtime>(PluginHandle<R>);

impl<R: Runtime> Sound<R> {
    fn ask<T: DeserializeOwned>(&self, command: &str, args: impl Serialize) -> Result<T> {
        Ok(self.0.run_mobile_plugin(command, args)?)
    }
}

impl<R: Runtime> Phone for Sound<R> {
    fn about(&self) -> Result<String> {
        #[derive(Deserialize)]
        struct About {
            about: String,
        }
        self.ask::<About>("about", ()).map(|a| a.about)
    }

    fn condition(&self) -> Result<Condition> {
        self.ask("condition", ())
    }

    fn open(&self, hears: Hears, tells: Tells) -> Result<SharedAudioOut> {
        #[derive(Serialize)]
        struct Open {
            events: Channel,
        }
        let events = Channel::new(move |body| {
            if let InvokeResponseBody::Json(event) = body {
                tells(serde_json::from_str::<Event>(&event)?);
            }
            Ok(())
        });
        set_hears(Some(hears));
        self.ask::<IgnoredAny>("open", Open { events })
            .inspect_err(|_| set_hears(None))?;
        Ok(Arc::new(Speaker))
    }

    fn close(&self) {
        if let Err(why) = self.ask::<IgnoredAny>("close", ()) {
            tracing::warn!(error = %why, "the sound couldn't be closed");
        }
        set_hears(None);
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("desk-sound")
        .setup(|app, api| {
            // SAFETY: `heard` is there for as long as the app is.
            unsafe { desk_sound_hears(heard) }
            app.manage(Arc::new(Sound(
                api.register_ios_plugin(init_plugin_desk_sound)?,
            )));
            Ok(())
        })
        .build()
}
