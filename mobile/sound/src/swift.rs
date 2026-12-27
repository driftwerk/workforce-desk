//! What the phone's own part, in Swift, has to keep to: nothing else would say
//! where the two differ.

use crate::{Event, Mode, Route};

const MICROPHONE: &str = include_str!("../../audio/ios/Sources/Microphone.swift");

/// The cases of the Swift enum `name`, in order.
fn cases(name: &str) -> Vec<&'static str> {
    let (_, body) = MICROPHONE
        .split_once(&format!("enum {name}: UInt32 {{"))
        .unwrap();
    let (body, _) = body.split_once('}').unwrap();
    let cases = body.replace("case", "").replace(char::is_whitespace, "");
    let cases: &'static str = cases.leak();
    cases.split(',').collect()
}

/// `value` as Swift would name it.
fn name(value: impl std::fmt::Debug) -> String {
    let said = format!("{value:?}");
    let name = said.split_whitespace().next().unwrap();
    let (first, rest) = name.split_at(1);
    first.to_lowercase() + rest
}

#[test]
fn both_number_events_routes_and_modes_alike() {
    let events = cases("Event");
    for (code, case) in (0..).zip(&events) {
        assert_eq!(name(Event::read(code, false).unwrap()), *case);
    }
    assert_eq!(Event::read(events.len() as u32, false), None);
    let routes = cases("Route");
    for (code, case) in (0..).zip(&routes) {
        assert_eq!(name(Route::read(code)), *case);
    }
    assert_eq!(routes.last(), Some(&"plugged"));
    assert_eq!(Route::read(routes.len() as u32), Route::Other);
    let modes = cases("Mode");
    for (code, case) in (0..).zip(&modes) {
        assert_eq!(name(Mode::read(code)), *case);
    }
    assert_eq!(modes.last(), Some(&"voiceIsolation"));
    assert_eq!(Mode::read(modes.len() as u32), Mode::Without);
}

/// Asking for a headset's microphone puts a car or a headset in phone-call
/// mode, which ruins its music.
#[test]
fn a_headsets_own_microphone_is_never_asked_for() {
    assert!(MICROPHONE.contains(".defaultToSpeaker, .allowBluetoothA2DP, .mixWithOthers"));
    assert_eq!(MICROPHONE.matches("allowBluetooth").count(), 1);
    let modes = MICROPHONE.matches("mode: .").count();
    assert_eq!(modes, MICROPHONE.matches("mode: .default").count());
    assert_eq!(MICROPHONE.matches("setCategory(").count(), modes);
}
