use std::sync::atomic::{AtomicUsize, Ordering};

use desk_mobile_sound::{Mode, Route};

use super::*;
use crate::scripted::{BLOCK, LOUD, Phone, RATE, paused, running};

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
fn how_long_it_is_heard_ends_with_what_is_said() {
    let test = Test::listening();
    let second = [1.0; RATE as usize];
    let says = || test.ear.play(&second, RATE, Box::new(|| {}));
    assert_eq!(test.ear.still_heard(), Duration::ZERO);
    says();
    says();
    let heard = test.ear.still_heard();
    assert!(heard > Duration::from_millis(1_500) && heard <= Duration::from_secs(2));
    test.ear.stop();
    assert_eq!(test.ear.still_heard(), Duration::ZERO);
    says();
    test.phone.pauses();
    assert_eq!(test.ear.still_heard(), Duration::ZERO);
}

fn aloud() -> State {
    State::Running {
        route: Route::Bluetooth,
        hears_desk: true,
        muted: false,
        music_stays_low: false,
        mode: Mode::Without,
    }
}

#[test]
fn where_it_would_hear_desk_the_microphone_gives_silence_through_the_tail() {
    let test = Test::listening();
    test.phone.is(aloud());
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
fn where_the_phone_takes_desk_out_it_is_always_heard_as_the_route_is_now() {
    let test = Test::listening();
    test.says();
    assert!(test.hears());
    test.phone.is(aloud());
    assert!(!test.hears(), "it goes out another way mid-sentence");
    test.phone.is(running());
    assert!(test.hears());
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
    test.phone.is(aloud());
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
