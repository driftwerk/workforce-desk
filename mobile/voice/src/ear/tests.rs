use std::sync::atomic::{AtomicUsize, Ordering};

use desk_mobile_sound::Route;

use super::*;
use crate::Sound;
use crate::scripted::{BLOCK, LOUD, Phone, RATE, aloud, paused, running};

const ONE: Duration = Duration::from_millis(20);

struct Test {
    phone: Arc<Phone>,
    ear: Arc<Ear>,
    heard: Arc<Mutex<Vec<Vec<f32>>>>,
    cuts: Arc<AtomicUsize>,
    done: Arc<AtomicUsize>,
}

impl Test {
    fn listening() -> Self {
        let phone = Phone::new();
        let cuts = Arc::new(AtomicUsize::new(0));
        let ear = Ear::on(phone.clone(), {
            let cuts = Arc::clone(&cuts);
            move || {
                cuts.fetch_add(1, Ordering::SeqCst);
            }
        });
        let heard = Arc::new(Mutex::new(Vec::new()));
        ear.gives({
            let heard = Arc::clone(&heard);
            Box::new(move |samples, rate| {
                assert_eq!(rate, RATE);
                heard.lock().unwrap().push(samples.to_vec());
            })
        });
        ear.listens(true);
        Self {
            phone,
            ear,
            heard,
            cuts,
            done: Arc::default(),
        }
    }

    fn says(&self) {
        let done = Arc::clone(&self.done);
        let done = move || {
            done.fetch_add(1, Ordering::SeqCst);
        };
        self.ear.play(&[1.0; 10], RATE, Box::new(done));
    }

    /// Whether what is heard now gets through as it is.
    fn hears(&self) -> bool {
        self.heard.lock().unwrap().clear();
        self.phone.hears(LOUD, ONE);
        match &self.heard.lock().unwrap()[..] {
            [heard] => {
                assert_eq!(heard.len(), BLOCK);
                heard[0] == LOUD
            }
            heard => panic!("{} blocks were heard", heard.len()),
        }
    }

    fn counts(&self) -> (usize, usize) {
        let [done, cuts] = [&self.done, &self.cuts].map(|n| n.load(Ordering::SeqCst));
        (done, cuts)
    }
}

#[test]
fn where_it_would_hear_desk_the_microphone_gives_silence_through_the_tail() {
    let test = Test::listening();
    test.phone.is(aloud(Route::Bluetooth));
    *test.phone.lag.lock().unwrap() = Duration::from_millis(600);
    assert!(test.hears());
    test.says();
    test.says();
    assert!(!test.hears());
    test.phone.plays_out();
    test.phone.plays_out();
    assert!(!test.hears(), "it is still in the air");
    std::thread::sleep(Duration::from_millis(500));
    assert!(
        !test.hears(),
        "it takes longer to be heard than the room does"
    );
    std::thread::sleep(Duration::from_millis(200));
    assert!(test.hears());
}

#[test]
fn by_headphones_it_is_always_heard_and_goes_by_the_route_there_is_now() {
    let test = Test::listening();
    test.says();
    assert!(test.hears());
    test.phone.is(aloud(Route::Bluetooth));
    assert!(!test.hears(), "it goes out another way mid-sentence");
    test.phone.is(running());
    assert!(test.hears());
}

#[test]
fn on_the_phones_own_speaker_desk_is_never_heard_though_echo_is_cancelled() {
    let test = Test::listening();
    test.phone.is(aloud(Route::Phone));
    assert!(test.hears());
    test.says();
    assert!(!test.hears());
    test.phone.plays_out();
    assert!(!test.hears(), "it is in the room still");
    std::thread::sleep(ECHO_TAIL + ONE);
    assert!(test.hears());
}

#[test]
fn who_holds_to_talk_over_desk_is_heard_as_soon_as_it_isnt() {
    let test = Test::listening();
    test.phone.is(aloud(Route::Phone));
    test.says();
    test.ear.is_held(true);
    std::thread::sleep(STOPS_WITHIN + ONE);
    assert!(!test.hears(), "Desk still speaks");
    test.ear.stop();
    std::thread::sleep(STOPS_WITHIN + ONE);
    assert!(test.hears());
}

#[test]
fn holding_shortens_the_tail_only_where_echo_is_cancelled_and_never_below_the_lag() {
    let test = Test::listening();
    let tails = |route, lag| {
        test.phone.is(aloud(route));
        *test.phone.lag.lock().unwrap() = Duration::from_millis(lag);
        [false, true].map(|is_held| test.ear.tail(is_held).as_millis())
    };
    assert_eq!(tails(Route::Phone, 0), [400, 100]);
    assert_eq!(tails(Route::Phone, 50), [400, 150]);
    assert_eq!(tails(Route::Phone, 350), [400, 400]);
    assert_eq!(tails(Route::Phone, 600), [600, 600]);
    assert_eq!(tails(Route::Bluetooth, 50), [400, 400]);
}

#[test]
fn who_holds_just_after_desk_spoke_is_heard_sooner_and_only_as_they_hold() {
    let test = Test::listening();
    test.phone.is(aloud(Route::Phone));
    *test.phone.lag.lock().unwrap() = Duration::from_secs(60);
    test.says();
    test.phone.plays_out();
    *test.phone.lag.lock().unwrap() = Duration::ZERO;
    std::thread::sleep(STOPS_WITHIN + ONE);
    assert!(!test.hears());
    test.ear.is_held(true);
    assert!(test.hears());
    *test.phone.lag.lock().unwrap() = Duration::from_secs(60);
    test.ear.is_held(false);
    assert!(!test.hears());
}

/// How many sentences the phone was given to say of one that was ready while
/// someone talked, before `then` was done.
fn ready_as_they_talk(test: &Test, then: impl FnOnce()) -> usize {
    test.ear.is_talked_to(true);
    std::thread::scope(|scope| {
        let says = scope.spawn(|| test.says());
        std::thread::sleep(Duration::from_millis(200));
        let given = test.phone.said().len();
        let hears = test.hears();
        then();
        says.join().unwrap();
        assert!(hears, "they are heard meanwhile");
        given
    })
}

#[test]
fn desk_lets_whoever_talks_finish_and_then_speaks() {
    let test = Test::listening();
    test.phone.is(aloud(Route::Phone));
    let given = ready_as_they_talk(&test, || test.ear.is_talked_to(false));
    assert_eq!((given, test.phone.said().len()), (0, 1));
    assert!(!test.hears());
    test.ear.is_talked_to(true);
    test.says();
    assert_eq!(test.phone.still_plays(), 2, "it is shut to them already");
}

#[test]
fn what_waits_for_someone_who_talks_is_dropped_as_desk_is_stopped() {
    let test = Test::listening();
    test.phone.is(aloud(Route::Phone));
    let given = ready_as_they_talk(&test, || test.ear.stop());
    assert_eq!((given, test.phone.said().len()), (0, 0));
    assert_eq!(test.counts(), (1, 0));
    assert!(test.hears(), "nothing was said that could be heard");
}

#[test]
fn what_waits_as_a_call_comes_or_they_mute_is_told_of_once() {
    let waits = |then: fn(&Phone)| {
        let test = Test::listening();
        test.phone.is(aloud(Route::Phone));
        let given = ready_as_they_talk(&test, || {
            then(&test.phone);
            test.ear.is_talked_to(false);
        });
        assert_eq!(given, 0);
        test
    };
    let test = waits(Phone::pauses);
    assert_eq!(test.phone.said().len(), 0);
    assert_eq!(test.counts(), (0, 1), "it is said again after the call");

    let test = waits(|phone| phone.mute(true));
    assert_eq!(test.counts(), (0, 0), "it is said now");
    assert!(test.phone.plays_out());
    assert_eq!(test.counts(), (1, 0));
    assert_eq!(test.phone.still_plays(), 0);
}

#[test]
fn a_noise_that_goes_on_keeps_desk_from_speaking_only_for_so_long() {
    let test = Test::listening();
    test.phone.is(aloud(Route::Phone));
    test.ear.is_talked_to(true);
    let since = Instant::now();
    test.says();
    assert!(since.elapsed() >= HEARD_OUT_FOR - ONE);
    assert_eq!(test.phone.said().len(), 1);
}

#[test]
fn by_headphones_or_on_a_call_nothing_waits_for_whoever_talks() {
    let test = Test::listening();
    test.ear.is_talked_to(true);
    let since = Instant::now();
    test.says();
    assert_eq!(test.phone.said().len(), 1);
    test.phone.pauses();
    test.says();
    assert_eq!(test.counts(), (0, 2), "refused at once");
    assert!(since.elapsed() < HEARD_OUT_FOR);
}

#[test]
fn nothing_is_given_while_it_doesnt_listen() {
    let test = Test::listening();
    test.ear.listens(false);
    test.phone.hears(LOUD, ONE);
    assert!(test.heard.lock().unwrap().is_empty());
    test.ear.listens(true);
    assert!(test.hears());
}

#[test]
fn what_a_pause_cuts_is_told_of_and_never_said_to_be_done() {
    let test = Test::listening();
    test.says();
    test.says();
    test.phone.plays_out();
    test.phone.pauses();
    assert_eq!(test.counts(), (1, 1));
    test.says();
    assert_eq!(test.counts(), (1, 2), "refused at once");
    test.phone.is(running());
    test.says();
    test.ear.stop();
    assert_eq!(test.counts(), (2, 2), "one that is stopped is over");
    test.phone.is(paused());
    test.phone.is(aloud(Route::Bluetooth));
    std::thread::sleep(ECHO_TAIL * 2);
    assert!(test.hears(), "none is thought to be said still");
}

#[test]
fn the_sound_is_let_go_of_with_the_ear() {
    let test = Test::listening();
    let sound = Arc::downgrade(&test.phone);
    drop(test);
    assert_eq!(sound.strong_count(), 0);
}
