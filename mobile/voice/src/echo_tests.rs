//! Desk's own voice coming back by the ear to a real listener, as someone learns
//! Portuguese with it.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use desk_mobile_sound::Route;
use desk_voice::conversation::Timing;
use desk_voice::gate::ECHO_TAIL;
use desk_voice::learner::CloudEars;
use desk_voice::speech::{Heard, Listener};
use desk_voice::{AudioOut, Hearing, Language, ListenMode, Pace};

use crate::ear::Ear;
use crate::engine::hears_desk;
use crate::scripted::{ByLoudness, LOUD, Phone, RATE, aloud, running};
use crate::{Sound, State};

const SENTENCE: &str = "O trem sai da estação às oito.";
/// What the model for English makes of it.
const GARBLED: &str = "Oh trim sigh the stash own.";
const BLOCK: Duration = Duration::from_millis(20);

struct Hears(&'static str);

impl CloudEars for Hears {
    fn transcribe(&self, _samples: &[f32], _language: Language) -> eyre::Result<String> {
        Ok(self.0.to_owned())
    }
}

struct Room {
    phone: Arc<Phone>,
    ear: Arc<Ear>,
    listener: Arc<Mutex<Listener>>,
    heard: Arc<Mutex<Vec<Heard>>>,
}

impl Room {
    /// One where `says` is said, on a phone that may have the second model.
    fn with(state: State, says: &'static str, has_more: bool) -> Self {
        let phone = Phone::new();
        phone.is(state);
        let ear = Ear::on(phone.clone(), || {});
        let here = if has_more { says } else { GARBLED };
        let ears = ByLoudness::new(&[here], &Arc::default());
        let now = Instant::now();
        let mut listener = Listener::with_ears(Box::new(ears), Timing::default(), now)
            .with_pace(Pace::TALK)
            .with_hears_desk(hears_desk(phone.state()))
            .with_cloud(Arc::new(Hears(says)));
        if !has_more {
            listener = listener.where_only_cloud_knows();
        }
        listener.set_claim_hearing(Hearing::Learning(Language::BrazilianPortuguese));
        listener.set_mode(ListenMode::Open, now);
        let listener = Arc::new(Mutex::new(listener));
        let heard: Arc<Mutex<Vec<Heard>>> = Arc::default();
        ear.gives({
            let (listener, heard) = (Arc::clone(&listener), Arc::clone(&heard));
            Box::new(move |samples, _| {
                let mut heard = heard.lock().unwrap();
                listener
                    .lock()
                    .unwrap()
                    .feed(samples, Instant::now(), &mut |h| heard.push(h));
            })
        });
        ear.listens(true);
        Self {
            phone,
            ear,
            listener,
            heard,
        }
    }

    fn begins_to_say(&self) {
        {
            let mut listener = self.listener.lock().unwrap();
            listener.set_lag(self.ear.lag());
            listener.speaking();
            listener.playing(SENTENCE);
        }
        let listener = Arc::clone(&self.listener);
        let done = move || {
            let mut listener = listener.lock().unwrap();
            listener.played();
            listener.spoken(Instant::now(), true);
        };
        self.ear.play(&[1.0; 10], RATE, Box::new(done));
    }

    fn count(&self, of: impl Fn(&Heard) -> bool) -> usize {
        self.heard
            .lock()
            .unwrap()
            .iter()
            .filter(|&heard| of(heard))
            .count()
    }

    fn cuts(&self) -> usize {
        self.count(|heard| *heard == Heard::BargeIn)
    }

    fn sent(&self) -> usize {
        self.count(|heard| matches!(heard, Heard::Utterance(_)))
    }

    fn notices(&self) -> usize {
        self.count(|heard| *heard == Heard::Unclear)
    }

    fn is_quiet(&self, millis: u64) {
        self.phone.hears(0.0, Duration::from_millis(millis));
    }

    fn says_again(&self) {
        self.phone.hears(LOUD, Duration::from_secs(1));
        self.is_quiet(2_000);
    }
}

#[test]
fn by_wire_desk_never_answers_itself() {
    for has_more in [true, false] {
        let room = Room::with(running(), SENTENCE, has_more);
        for _ in 0..3 {
            room.begins_to_say();
            let cuts = room.cuts();
            for _ in 0..75 {
                if room.cuts() == cuts {
                    room.phone.hears(LOUD, BLOCK);
                }
            }
            // As what it is part of does.
            if room.cuts() > cuts {
                room.ear.stop();
            }
            room.phone.plays_out();
            room.is_quiet(2_000);
        }
        assert_eq!(room.sent(), 0, "{has_more}");
        assert_eq!(room.cuts(), usize::from(!has_more), "{has_more}");
        assert_eq!(room.notices(), 3, "{has_more}");
    }
}

#[test]
fn by_a_speaker_that_is_later_than_it_says_desk_never_answers_itself() {
    for has_more in [true, false] {
        let room = Room::with(aloud(Route::Bluetooth), "da estação às oito.", has_more);
        *room.phone.lag.lock().unwrap() = Duration::from_millis(200);
        for _ in 0..3 {
            room.begins_to_say();
            room.phone.hears(LOUD, Duration::from_secs(1));
            room.phone.plays_out();
            // In the time it takes, as the silence is measured by the clock.
            for _ in 0..50 {
                room.phone.hears(LOUD, BLOCK);
                std::thread::sleep(BLOCK);
            }
            room.is_quiet(2_000);
        }
        assert_eq!((room.sent(), room.cuts()), (0, 0), "{has_more}");
        assert_eq!(room.notices(), 3, "{has_more}");
    }
}

#[test]
fn what_a_learner_says_again_is_sent_once() {
    for has_more in [true, false] {
        for pause in [200, 1_000] {
            let room = Room::with(running(), SENTENCE, has_more);
            room.begins_to_say();
            room.is_quiet(1_000);
            room.phone.plays_out();
            room.is_quiet(pause);
            room.says_again();
            assert_eq!(room.sent(), 1, "by wire, after {pause}");
        }
        let room = Room::with(aloud(Route::Phone), SENTENCE, has_more);
        room.begins_to_say();
        room.is_quiet(1_000);
        room.phone.plays_out();
        std::thread::sleep(ECHO_TAIL + BLOCK);
        room.is_quiet(1_000);
        room.says_again();
        assert_eq!(room.sent(), 1, "by the speaker");
    }
}

#[test]
fn what_a_learner_begins_to_say_again_over_the_reply_isnt_sent_and_they_are_told() {
    for has_more in [true, false] {
        let room = Room::with(running(), SENTENCE, has_more);
        room.begins_to_say();
        room.is_quiet(1_000);
        room.phone.hears(LOUD, Duration::from_millis(200));
        room.phone.plays_out();
        room.says_again();
        assert_eq!((room.sent(), room.notices()), (0, 1), "{has_more}");
    }
}
