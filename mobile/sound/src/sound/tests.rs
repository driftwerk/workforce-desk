use std::sync::Weak;
use std::sync::mpsc::{Receiver, Sender, channel};

use super::*;
use crate::{Route, Why};

/// A phone that keeps what it is asked, for a test to do in its own time.
#[derive(Default)]
struct Fake {
    asked: Mutex<Vec<String>>,
    given: Mutex<Vec<u64>>,
    /// To see that nothing is locked as the microphone is asked for.
    sound: OnceLock<Weak<Sound<Fake>>>,
    /// Told of each stretch about to be turned, and waited for.
    turns: Mutex<Option<(Sender<usize>, Receiver<()>)>>,
}

impl Phone for Fake {
    fn ask(&self) {
        let sound = self.sound.get().and_then(Weak::upgrade).unwrap();
        // Another thread may hold the lock a moment; under this one, it
        // never comes free.
        let free = (0..1000).any(|_| {
            let free = sound.inner.try_lock().is_ok();
            if !free {
                std::thread::sleep(Duration::from_millis(1));
            }
            free
        });
        assert!(free, "iOS is asked under a lock");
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

    fn converts(&self, rate: u32) -> Converts {
        locked(&self.asked).push(format!("converts {rate}"));
        let turns = locked(&self.turns).take();
        let twice = (SPEAKER_RATE / rate) as usize;
        Box::new(move |samples| {
            if let Some((tx, rx)) = &turns {
                tx.send(samples.len()).unwrap();
                rx.recv().unwrap();
            }
            samples.iter().flat_map(|s| vec![*s; twice]).collect()
        })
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
    let asked = std::mem::take(&mut *locked(&sound.phone.asked));
    let but_converts = asked.into_iter().filter(|a| !a.starts_with("converts"));
    but_converts.collect()
}

fn given(sound: &Sound<Fake>) -> Vec<u64> {
    std::mem::take(&mut locked(&sound.phone.given))
}

fn open() -> (Arc<Sound<Fake>>, Conversation<Fake>) {
    let sound = Arc::new(Sound::new(Fake::default()));
    let _ = sound.phone.sound.set(Arc::downgrade(&sound));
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

type Told = (usize, Ended);

/// Says each of `counts` samples, and gives where each is told of at its end.
fn say(conversation: &Conversation<Fake>, counts: &[usize]) -> Receiver<Told> {
    let (tx, rx) = channel();
    for count in counts.iter().copied() {
        let tx = tx.clone();
        let done = Box::new(move |how| {
            let _ = tx.send((count, how));
        });
        conversation.play(&vec![0.1; count], SPEAKER_RATE, done);
    }
    rx
}

/// What has ended by now, however it did.
fn told(done: &Receiver<Told>) -> Vec<usize> {
    done.try_iter().map(|(count, _)| count).collect()
}

fn how(done: &Receiver<Told>) -> Vec<Ended> {
    done.try_iter().map(|(_, how)| how).collect()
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
    assert!(told(&done).is_empty(), "even nothing has its turn");
    let ids = given(&sound);
    sound.played(ids[0]);
    sound.played(ids[0]);
    assert_eq!(told(&done), [5]);
    assert!(!sound.wants(ids[0]) && sound.wants(ids[1]));
    conversation.stop();
    assert_eq!(asked(&sound), ["play 5", "play 6", "hush"]);
    sound.played(ids[1]);
    assert_eq!(told(&done), [6, 0]);
    assert!(!sound.wants(ids[1]), "one still in the queue isn't played");
    assert_eq!(told(&say(&conversation, &[0])), [0]);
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
    let meanwhile = say(&conversation, &[6]);
    let early = given(&sound);
    sound.said(Event::Started, GOING);
    assert!(told(&done).is_empty() && told(&meanwhile).is_empty());
    assert_eq!(given(&sound).len(), 2);
    let twice = early.into_iter().any(|id| sound.wants(id));
    assert!(!twice, "what the phone had already isn't said twice");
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
            needs_tap: false,
            muted: false,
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

const WIRED: Facts = Facts {
    cancels_echo: false,
    route: Route::Wired,
    ..GOING
};
const STOPPED: Facts = Facts {
    running: false,
    ..GOING
};

/// Says all it was given, as the phone would.
fn plays(sound: &Sound<Fake>) {
    for id in given(sound) {
        sound.played(id);
    }
}

fn listened(conversation: &Conversation<Fake>) -> Receiver<usize> {
    let (tx, rx) = channel();
    conversation.hear(Box::new(move |samples, _| {
        let _ = tx.send(samples.len());
    }));
    rx
}

fn muted(state: State) -> Option<bool> {
    match state {
        State::Running { muted, .. } | State::Paused { muted, .. } => Some(muted),
        _ => None,
    }
}

const SOON: Duration = Duration::from_millis(200);

#[test]
fn a_headset_pulled_out_ends_what_was_being_said() {
    let (sound, conversation) = open();
    sound.said(Event::Allowed, WIRED);
    sound.said(Event::Started, WIRED);
    let heard = listened(&conversation);
    let done = say(&conversation, &[5, 6]);
    asked(&sound);
    let pulled = Facts {
        route: Route::Phone,
        ..WIRED
    };
    assert_eq!(sound.said(Event::Speaks, pulled).act, Act::Release);
    assert_eq!(told(&done), [5, 6]);
    assert_eq!(asked(&sound), ["hush"]);
    assert_eq!(
        *conversation.state().borrow(),
        State::Paused {
            why: Why::Unplugged,
            needs_tap: true,
            muted: false,
        }
    );
    sound.heard(&[0.5; 960], 48_000);
    assert!(heard.recv_timeout(SOON).is_err());
}

#[test]
fn nobody_hears_a_paused_conversation() {
    let (sound, conversation) = started();
    let heard = listened(&conversation);
    let rings = Facts {
        on_call: true,
        route: Route::Bluetooth,
        ..GOING
    };
    let rerouted = Event::Rerouted { unplugged: false };
    assert_eq!(sound.said(rerouted, rings).act, Act::Stop);
    sound.heard(&[0.5; 960], 48_000);
    assert!(heard.recv_timeout(SOON).is_err());
    let over = Event::InterruptionOver { may_resume: true };
    assert_ne!(sound.said(over, STOPPED).act, Act::Nothing);
    sound.said(Event::Started, GOING);
    sound.heard(&[0.5; 960], 48_000);
    assert_eq!(heard.recv_timeout(Duration::from_secs(5)), Ok(960));
}

#[test]
fn an_ended_conversation_is_over_for_all_who_hold_it() {
    let (sound, conversation) = started();
    let conversation = Arc::new(conversation);
    let copy = Arc::clone(&conversation);
    let heard = listened(&conversation);
    let done = say(&conversation, &[5]);
    asked(&sound);
    conversation.end();
    conversation.end();
    assert_eq!(asked(&sound), ["hush", "close"]);
    assert_eq!(told(&done), [5]);
    assert_eq!(*copy.state().borrow(), State::Off);
    sound.heard(&[0.5; 960], 48_000);
    assert!(heard.recv_timeout(SOON).is_err());

    let next = sound.open().unwrap();
    sound.said(Event::Allowed, GOING);
    sound.said(Event::Started, GOING);
    let next_heard = listened(&next);
    let next_done = say(&next, &[7]);
    asked(&sound);
    let nobody = listened(&copy);
    assert_eq!(told(&say(&copy, &[6])), [6]);
    copy.stop();
    copy.carry_on();
    copy.end();
    drop((copy, conversation));
    assert!(asked(&sound).is_empty(), "the next is left alone");
    assert!(told(&next_done).is_empty());
    assert!(matches!(*next.state().borrow(), State::Running { .. }));
    sound.heard(&[0.5; 960], 48_000);
    assert_eq!(next_heard.recv_timeout(Duration::from_secs(5)), Ok(960));
    assert!(nobody.try_recv().is_err());
}

#[test]
fn a_sentence_is_begun_before_all_of_it_is_turned_and_stopped_at_once() {
    let (sound, conversation) = started();
    let (tx, turned) = channel();
    let (go, rx) = channel();
    *locked(&sound.phone.turns) = Some((tx, rx));
    let conversation = Arc::new(conversation);
    let says = Arc::clone(&conversation);
    let (tx, done) = channel();
    let ended = tx.clone();
    let saying = std::thread::spawn(move || {
        let done = Box::new(move |_| tx.send("done").unwrap());
        says.play(&[0.1; 24_000], 24_000, done);
    });
    let within = Duration::from_secs(5);
    for _ in 0..2 {
        assert_eq!(turned.recv_timeout(within), Ok(2_400), "100 ms at once");
        go.send(()).unwrap();
    }
    assert_eq!(turned.recv_timeout(within), Ok(2_400));
    assert_eq!(asked(&sound), ["play 4800"; 2]);
    let stops = Arc::clone(&conversation);
    std::thread::spawn(move || {
        stops.stop();
        ended.send("stopped").unwrap();
    });
    assert_eq!(
        done.recv_timeout(within),
        Ok("done"),
        "with one half turned"
    );
    assert_eq!(done.recv_timeout(within), Ok("stopped"));
    go.send(()).unwrap();
    saying.join().unwrap();
    assert_eq!(asked(&sound), ["hush"], "none of the rest is played");
    let next = say(&conversation, &[5]);
    plays(&sound);
    assert_eq!(told(&next), [5]);
}

#[test]
fn what_turns_speech_is_kept_from_one_sentence_to_the_next() {
    let (sound, conversation) = started();
    let turned = |conversation: &Conversation<Fake>, rate| {
        conversation.play(&[0.1; 10], rate, Box::new(|_| {}));
        let asked = std::mem::take(&mut *locked(&sound.phone.asked));
        asked.iter().any(|a| a.starts_with("converts"))
    };
    assert!(turned(&conversation, 24_000));
    assert!(!turned(&conversation, 24_000));
    assert!(turned(&conversation, 16_000));
    conversation.stop();
    assert!(
        turned(&conversation, 16_000),
        "nothing is left of one dropped"
    );
}

/// Has the microphone give something, so that the sound isn't one that never
/// starts.
fn hears(sound: &Sound<Fake>) {
    std::thread::sleep(Duration::from_millis(5));
    sound.heard(&[0.5; 960], 48_000);
    std::thread::sleep(Duration::from_millis(20));
}

/// iOS stops the sound, and it is started again.
fn stopped(sound: &Sound<Fake>) -> Vec<String> {
    hears(sound);
    assert_eq!(sound.said(Event::Changed, STOPPED).act, Act::Again);
    sound.said(Event::Started, GOING);
    asked(sound)
}

/// It is taken up where it was, and given up when that leads nowhere.
#[test]
fn a_sentence_ios_keeps_stopping_is_not_said_for_ever() {
    let (sound, conversation) = started();
    let done = say(&conversation, &[SPEAKER_RATE as usize / 5, 7]);
    let ids = given(&sound);
    assert_eq!(ids.len(), 3);
    sound.played(ids[0]);
    asked(&sound);
    for _ in 0..TAKEN_UP {
        assert_eq!(stopped(&sound), ["play 4800", "play 7"]);
    }
    assert!(told(&done).is_empty());
    assert_eq!(stopped(&sound), ["play 7"]);
    assert_eq!(told(&done), [9_600]);
    given(&sound);
    assert_eq!(stopped(&sound), ["play 7"]);
    plays(&sound);
    assert_eq!(told(&done), [7]);
    say(&conversation, &[5]);
    let asked = locked(&sound.phone.asked);
    assert_eq!(
        asked[0], "converts 48000",
        "nothing is left of one given up"
    );
}

/// The phone has yet to stop the last one's microphone.
#[test]
fn one_opened_at_once_hears_nothing_before_it_is_started() {
    let (sound, conversation) = started();
    conversation.end();
    let next = sound.open().unwrap();
    let heard = listened(&next);
    sound.heard(&[0.5; 960], 48_000);
    assert!(heard.recv_timeout(SOON).is_err());
}

#[test]
fn a_muted_microphone_gives_nothing_to_anyone_and_speech_goes_on() {
    let (sound, conversation) = started();
    let state = conversation.state();
    let (tx, heard) = channel();
    conversation.hear(Box::new(move |samples, _| {
        let _ = tx.send(samples[0]);
    }));
    let within = Duration::from_secs(5);
    let hears = |sample: f32| sound.heard(&[sample; 960], 48_000);
    hears(0.1);
    assert_eq!(heard.recv_timeout(within), Ok(0.1));
    // Half a piece, which mustn't be joined to what is heard afterwards.
    sound.heard(&[0.2; 480], 48_000);
    let done = say(&conversation, &[5, 6]);

    conversation.mute(true);
    assert_eq!(muted(*state.borrow()), Some(true));
    hears(0.3);
    plays(&sound);
    assert_eq!(told(&done), [5, 6]);
    assert!(heard.recv_timeout(SOON).is_err());
    assert_eq!(conversation.block(), Duration::from_millis(10));
    hears(0.3);
    conversation.mute(false);
    assert_eq!(muted(*state.borrow()), Some(false));
    hears(0.4);
    assert_eq!(heard.recv_timeout(within), Ok(0.4));
    assert!(heard.recv_timeout(SOON).is_err(), "nor is it given later");
    assert_eq!(asked(&sound), ["play 5", "play 6"], "nothing was stopped");
}

/// What it was giving as it was muted is over by the time that is said.
#[test]
fn muted_is_said_only_once_it_is() {
    let (sound, conversation) = started();
    let conversation = Arc::new(conversation);
    let (tx, hearing) = channel();
    let (go, waits) = channel::<()>();
    let waits = Mutex::new(waits);
    conversation.hear(Box::new(move |_, _| {
        tx.send(()).unwrap();
        let _ = locked(&waits).recv();
    }));
    sound.heard(&[0.5; 1_920], 48_000);
    let within = Duration::from_secs(5);
    hearing.recv_timeout(within).unwrap();
    sound.heard(&[0.5; 960], 48_000);
    let mutes = Arc::clone(&conversation);
    let (tx, is_muted) = channel();
    std::thread::spawn(move || {
        mutes.mute(true);
        tx.send(()).unwrap();
    });
    assert!(is_muted.recv_timeout(SOON).is_err());
    assert_eq!(muted(*conversation.state().borrow()), Some(false));
    go.send(()).unwrap();
    is_muted.recv_timeout(within).unwrap();
    assert_eq!(muted(*conversation.state().borrow()), Some(true));
    std::thread::sleep(SOON);
    let more = hearing.try_iter().count();
    assert_eq!(more, 0, "what still waited isn't given");
}

#[test]
fn it_stays_muted_through_pauses_and_new_starts_until_the_person_has_it_otherwise() {
    let (sound, conversation) = open();
    let state = conversation.state();
    let heard = listened(&conversation);
    let silent = |facts| {
        assert_eq!(muted(*state.borrow()), Some(true), "{facts:?}");
        sound.heard(&[0.5; 960], 48_000);
        assert!(heard.recv_timeout(SOON).is_err());
    };
    conversation.mute(true);
    sound.said(Event::Allowed, WIRED);
    sound.said(Event::Started, WIRED);
    silent(WIRED);
    assert_eq!(sound.said(Event::ServicesReset, WIRED).act, Act::Release);
    assert_eq!(muted(*state.borrow()), Some(true), "for when it goes on");
    assert_eq!(sound.said(Event::CarryOn, GOING).act, Act::Start);
    sound.said(Event::Started, GOING);
    silent(GOING);
    let interrupted = Event::Interrupted { unplugged: false };
    assert_eq!(sound.said(interrupted, GOING).act, Act::Stop);
    conversation.mute(false);
    assert_eq!(muted(*state.borrow()), Some(false));
    let over = Event::InterruptionOver { may_resume: true };
    sound.said(over, STOPPED);
    sound.said(Event::Started, GOING);
    assert_eq!(muted(*state.borrow()), Some(false));
    sound.heard(&[0.5; 960], 48_000);
    assert_eq!(heard.recv_timeout(Duration::from_secs(5)), Ok(960));
}

#[test]
fn one_conversation_mutes_no_other() {
    let (sound, conversation) = started();
    conversation.mute(true);
    conversation.end();
    let next = sound.open().unwrap();
    sound.said(Event::Allowed, GOING);
    sound.said(Event::Started, GOING);
    let heard = listened(&next);
    conversation.mute(true);
    assert_eq!(muted(*next.state().borrow()), Some(false));
    sound.heard(&[0.5; 960], 48_000);
    assert_eq!(heard.recv_timeout(Duration::from_secs(5)), Ok(960));
    next.mute(true);
    conversation.mute(true);
    conversation.mute(false);
    assert_eq!(muted(*next.state().borrow()), Some(true));
    sound.heard(&[0.5; 960], 48_000);
    assert!(heard.recv_timeout(SOON).is_err());
}

/// Between giving the sound back and showing that it did, `end` waits for
/// whoever still hears, and another conversation may begin.
#[test]
fn one_that_ends_as_another_begins_is_shown_as_off() {
    let (sound, conversation) = started();
    let state = conversation.state();
    let within = Duration::from_secs(5);
    let (tx, hearing) = channel();
    let (go, waits) = channel::<()>();
    let waits = Mutex::new(waits);
    conversation.hear(Box::new(move |_, _| {
        tx.send(()).unwrap();
        let _ = locked(&waits).recv();
    }));
    sound.heard(&[0.5; 960], 48_000);
    hearing.recv_timeout(within).unwrap();
    let holds = |wanted: fn(Option<u64>) -> bool| {
        let since = Instant::now();
        while !wanted(locked(&sound.inner).holder) {
            assert!(since.elapsed() < within);
            std::thread::sleep(Duration::from_millis(1));
        }
    };
    let ending = std::thread::spawn(move || conversation.end());
    holds(|holder| holder.is_none());
    let opens = Arc::clone(&sound);
    let opening = std::thread::spawn(move || opens.open().unwrap());
    holds(|holder| holder.is_some());
    go.send(()).unwrap();
    ending.join().unwrap();
    let next = opening.join().unwrap();
    assert_eq!(*state.borrow(), State::Off);
    assert_eq!(*next.state().borrow(), State::Starting);
}

#[test]
fn whether_a_sentence_was_played_to_its_end_is_told_of_each() {
    let (sound, conversation) = started();
    let whole = say(&conversation, &[5, 0]);
    plays(&sound);
    assert_eq!(how(&whole), [Ended::Whole; 2]);

    let half = say(&conversation, &[SPEAKER_RATE as usize / 5, 6]);
    sound.played(given(&sound)[0]);
    conversation.stop();
    assert_eq!(how(&half), [Ended::Cut; 2]);

    let taken_up = say(&conversation, &[5]);
    given(&sound);
    assert_eq!(sound.said(Event::Changed, STOPPED).act, Act::Again);
    sound.said(Event::Started, GOING);
    plays(&sound);
    assert_eq!(how(&taken_up), [Ended::Whole]);

    let paused = say(&conversation, &[5]);
    sound.said(Event::Interrupted { unplugged: false }, STOPPED);
    assert_eq!(how(&paused), [Ended::Cut]);
    assert_eq!(how(&say(&conversation, &[5])), [Ended::Cut], "refused");
}

#[test]
fn a_sentence_that_gets_on_is_never_given_up() {
    let (sound, conversation) = started();
    let stretches = 2 * TAKEN_UP as usize;
    let done = say(&conversation, &[stretches * SPEAKER_RATE as usize / 10]);
    for _ in 1..stretches {
        sound.played(given(&sound)[0]);
        stopped(&sound);
    }
    plays(&sound);
    assert_eq!(how(&done), [Ended::Whole]);
}

/// iOS stops the sound just after it was made with echo cancelling.
#[test]
fn making_the_sound_anew_is_one_try_with_echo_cancelling_too() {
    let (sound, conversation) = started();
    let done = say(&conversation, &[5]);
    let other = Facts {
        cancels_echo: false,
        route: Route::Other,
        ..GOING
    };
    let reroutes = |from: Facts, to: Facts| {
        hears(&sound);
        let now = Facts {
            route: to.route,
            ..from
        };
        let rerouted = Event::Rerouted { unplugged: false };
        assert_eq!(sound.said(rerouted, now).act, Act::Start);
        sound.said(Event::Started, to);
    };
    let settles = || {
        assert_eq!(sound.said(Event::Changed, STOPPED).act, Act::Again);
        sound.said(Event::Started, GOING);
    };
    reroutes(GOING, other);
    reroutes(other, GOING);
    settles();
    stopped(&sound);
    assert!(told(&done).is_empty(), "that was three");
    stopped(&sound);
    assert_eq!(how(&done), [Ended::Cut]);
}
