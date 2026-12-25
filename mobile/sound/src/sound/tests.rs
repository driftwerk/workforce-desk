use std::sync::mpsc::{Receiver, channel};

use super::*;
use crate::{Route, Why};

/// A phone that keeps what it is asked, for a test to do in its own time.
#[derive(Default)]
struct Fake {
    asked: Mutex<Vec<String>>,
    given: Mutex<Vec<u64>>,
}

impl Phone for Fake {
    fn ask(&self) {
        locked(&self.asked).push("ask".into());
    }

    fn carry_on(&self) {
        locked(&self.asked).push("carry on".into());
    }

    fn close(&self) {
        locked(&self.asked).push("close".into());
    }

    fn play(&self, id: u64, samples: &[f32]) {
        locked(&self.asked).push(format!("play {}", samples.len()));
        locked(&self.given).push(id);
    }

    fn hush(&self) {
        locked(&self.asked).push("hush".into());
    }
}

const GOING: Facts = Facts {
    running: true,
    cancels_echo: true,
    on_call: false,
    behind: false,
    music_stays_low: false,
    route: Route::Phone,
    latency: Duration::from_millis(10),
};

fn asked(sound: &Sound<Fake>) -> Vec<String> {
    std::mem::take(&mut locked(&sound.phone.asked))
}

fn given(sound: &Sound<Fake>) -> Vec<u64> {
    std::mem::take(&mut locked(&sound.phone.given))
}

fn open() -> (Arc<Sound<Fake>>, Conversation<Fake>) {
    let sound = Arc::new(Sound::new(Fake::default()));
    let conversation = sound.open().unwrap();
    (sound, conversation)
}

fn started() -> (Arc<Sound<Fake>>, Conversation<Fake>) {
    let (sound, conversation) = open();
    assert_eq!(sound.said(Event::Allowed, GOING).act, Act::Start);
    sound.said(Event::Started, GOING);
    asked(&sound);
    (sound, conversation)
}

/// Says each of `counts` samples, and gives where each is told of at its end.
fn say(conversation: &Conversation<Fake>, counts: &[usize]) -> Receiver<usize> {
    let (tx, rx) = channel();
    for count in counts.iter().copied() {
        let tx = tx.clone();
        let done = Box::new(move || {
            let _ = tx.send(count);
        });
        if let Some(done) = conversation.play(vec![0.1; count], done) {
            done();
        }
    }
    rx
}

fn told(done: &Receiver<usize>) -> Vec<usize> {
    done.try_iter().collect()
}

#[test]
fn one_conversation_has_the_sound_until_it_is_dropped() {
    let (sound, conversation) = started();
    let state = conversation.state();
    assert!(matches!(*state.borrow(), State::Running { .. }));
    assert!(matches!(sound.open(), Err(NotOpened::InUse)));
    let done = say(&conversation, &[5]);
    drop(conversation);
    assert_eq!(told(&done), [5]);
    assert_eq!(*state.borrow(), State::Off);
    assert_eq!(asked(&sound), ["play 5", "hush", "close"]);
    assert_eq!(sound.said(Event::Close, GOING).act, Act::Release);
    let over = sound.said(Event::Released, Facts::default());
    assert!(!over.looks && !over.lowers_music);
    assert!(sound.open().is_ok());
}

#[test]
fn speech_is_told_of_once_at_its_own_end() {
    let (sound, conversation) = started();
    let done = say(&conversation, &[5, 6, 0]);
    assert_eq!(told(&done), [0], "nothing to say is said at once");
    let ids = given(&sound);
    sound.played(ids[0]);
    sound.played(ids[0]);
    assert_eq!(told(&done), [5]);
    assert!(!sound.wants(ids[0]) && sound.wants(ids[1]));
    conversation.stop();
    sound.played(ids[1]);
    assert_eq!(told(&done), [6]);
    assert!(!sound.wants(ids[1]), "one still in the queue isn't played");
}

#[test]
fn what_was_being_said_as_the_sound_stopped_is_said_again() {
    let (sound, conversation) = started();
    let done = say(&conversation, &[5, 6, 7]);
    let first = given(&sound);
    sound.played(first[0]);
    assert_eq!(told(&done), [5]);
    let stopped = Facts {
        running: false,
        ..GOING
    };
    assert_eq!(sound.said(Event::Changed, stopped).act, Act::Again);
    sound.played(first[1]);
    assert!(told(&done).is_empty(), "the old player's end isn't its end");
    let late = say(&conversation, &[8]);
    asked(&sound);
    given(&sound);
    sound.said(Event::Started, GOING);
    assert_eq!(asked(&sound), ["play 6", "play 7", "play 8"]);
    for id in given(&sound) {
        sound.played(id);
    }
    assert_eq!((told(&done), told(&late)), (vec![6, 7], vec![8]));
}

#[test]
fn speech_before_the_microphone_is_allowed_waits_for_it() {
    let (sound, conversation) = open();
    let done = say(&conversation, &[5]);
    sound.said(Event::Allowed, GOING);
    given(&sound);
    sound.said(Event::Started, GOING);
    assert!(told(&done).is_empty());
    assert_eq!(given(&sound).len(), 1);
}

#[test]
fn a_pause_drops_what_was_to_be_said() {
    let (sound, conversation) = started();
    let done = say(&conversation, &[5, 6]);
    let call = Facts {
        on_call: true,
        running: false,
        ..GOING
    };
    let answer = sound.said(Event::Interrupted { unplugged: false }, call);
    assert!(!answer.lowers_music && answer.looks);
    assert_eq!(told(&done), [5, 6]);
    assert_eq!(told(&say(&conversation, &[7])), [7]);
    assert_eq!(
        *conversation.state().borrow(),
        State::Paused {
            why: Why::PhoneCall,
            needs_tap: false
        }
    );
    conversation.carry_on();
    assert_eq!(asked(&sound), ["play 5", "play 6", "hush", "carry on"]);
}

#[test]
fn music_is_low_only_while_desk_speaks() {
    let (sound, conversation) = started();
    assert!(!sound.said(Event::Look, GOING).lowers_music);
    let _done = say(&conversation, &[5, 6]);
    assert!(sound.said(Event::Speaks, GOING).lowers_music);
    let ids = given(&sound);
    sound.played(ids[0]);
    sound.played(ids[1]);
    assert!(sound.said(Event::Look, GOING).lowers_music, "for a breath");
    std::thread::sleep(BREATH);
    assert!(!sound.said(Event::Look, GOING).lowers_music);
}

#[test]
fn what_is_heard_comes_in_pieces_to_who_listens_now() {
    let (sound, conversation) = started();
    sound.heard(&[0.5; 960], 48_000);
    std::thread::sleep(Duration::from_millis(50));
    let (tx, rx) = channel();
    conversation.hear(Box::new(move |samples, rate| {
        tx.send((samples.to_vec(), rate)).unwrap();
    }));
    let block: Vec<f32> = (0..2_400u16).map(f32::from).collect();
    sound.heard(&block, 48_000);
    let within = Duration::from_secs(5);
    let first = rx.recv_timeout(within).unwrap();
    let second = rx.recv_timeout(within).unwrap();
    assert_eq!((first.1, second.1), (48_000, 48_000));
    assert_eq!([first.0, second.0].concat(), block[..1_920]);
    assert_eq!(conversation.block(), Duration::from_millis(50));
    assert_eq!(conversation.lag(), Duration::from_millis(10 + 50 + 20));
    drop(conversation);
    sound.heard(&block, 48_000);
    assert!(rx.recv_timeout(within).is_err(), "nobody listens any more");
}

/// The phone says how it does on its own queue, which must not come to wait for
/// somebody who reads the state and asks for something in the same breath.
#[test]
fn whoever_reads_the_state_may_ask_for_more_meanwhile() {
    let (sound, conversation) = started();
    let conversation = Arc::new(conversation);
    let (tx, rx) = channel();
    let (reads, says) = (Arc::clone(&conversation), Arc::clone(&sound));
    let done = tx.clone();
    std::thread::spawn(move || {
        let state = reads.state();
        for _ in 0..20_000 {
            let shown = state.borrow();
            reads.lag();
            drop(shown);
        }
        done.send(()).unwrap();
    });
    std::thread::spawn(move || {
        for _ in 0..20_000 {
            says.said(Event::Look, GOING);
        }
        tx.send(()).unwrap();
    });
    for _ in 0..2 {
        rx.recv_timeout(Duration::from_secs(20)).unwrap();
    }
}
