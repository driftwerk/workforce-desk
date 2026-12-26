use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};

use desk_mobile_sound::State;
use desk_mobile_talk::place::{self, Peer, Place, typed};
use serde_json::{Value, json};
use tokio::time::{sleep, timeout};

use super::*;
use crate::rules::Listening;
use crate::scripted::{LOUD, Phone, Reader, loads, running};
use crate::view::{End, Microphone, Reason};

const LONG: Duration = Duration::from_secs(10);
const WORD: Duration = Duration::from_millis(600);

#[derive(Default)]
struct Files {
    kept: Mutex<HashMap<Uuid, String>>,
    at: Mutex<Option<Arc<Place>>>,
    /// Each thing saved, with how many messages the place had by then.
    saves: Mutex<Vec<(String, usize)>>,
}

impl Keeps for Files {
    fn read(&self, place: Uuid, _name: Name) -> Result<Option<String>, String> {
        Ok(self.kept.lock().unwrap().get(&place).cloned())
    }

    fn save(&self, place: Uuid, _name: Name, value: &str) -> Result<(), String> {
        let had = self.at.lock().unwrap().as_ref().map(|at| at.said().len());
        let save = (value.to_owned(), had.unwrap_or_default());
        self.saves.lock().unwrap().push(save);
        self.kept.lock().unwrap().insert(place, value.to_owned());
        Ok(())
    }
}

/// A conversation with `scout` on a scripted phone, at a scripted computer.
struct Test {
    talks: Arc<Talks>,
    files: Arc<Files>,
    phone: Arc<Phone>,
    reader: Arc<Reader>,
    place: Arc<Place>,
    lines: mpsc::UnboundedReceiver<Peer>,
    id: Uuid,
    /// What each voice needs while it is there.
    models: Arc<()>,
    _folder: tempfile::TempDir,
}

fn frame(kind: &str, rest: Value) -> Value {
    let mut frame = json!({ "type": kind, "content": "", "session_id": "s", "speakable": false });
    let rest = rest.as_object().unwrap().clone();
    frame.as_object_mut().unwrap().extend(rest);
    frame
}

fn delta(of: Uuid, text: &str) -> Value {
    let rest =
        json!({ "content": text, "speakable": true, "answer": true, "turn_ref": of, "id": "r" });
    frame("stream_delta", rest)
}

fn turn_end(of: Uuid) -> Value {
    frame(
        "turn_end",
        json!({ "answers": [of], "turn_ref": of, "id": "r" }),
    )
}

/// Waits for `is`, which is to come.
async fn until<T>(what: &str, mut is: impl FnMut() -> Option<T>) -> T {
    let found = timeout(LONG, async {
        loop {
            match is() {
                Some(found) => return found,
                None => sleep(Duration::from_millis(5)).await,
            }
        }
    });
    found
        .await
        .unwrap_or_else(|_| panic!("it never came to {what}"))
}

impl Test {
    fn new() -> Self {
        let folder = tempfile::tempdir().unwrap();
        let files = Arc::new(Files::default());
        let (place, lines) = place::place(false);
        *files.at.lock().unwrap() = Some(Arc::clone(&place));
        Self {
            talks: Talks::new(
                files.clone(),
                folder.path().join("times.json"),
                Handle::current(),
            ),
            files,
            phone: Phone::new(),
            reader: Arc::default(),
            place,
            lines,
            id: Uuid::new_v4(),
            models: Arc::default(),
            _folder: folder,
        }
    }

    fn starts(&mut self, agent: &str, held: Vec<Outgoing>, says: &[&str]) -> Result<(), String> {
        let start = Start {
            place: self.id,
            agent: agent.to_owned(),
            held,
        };
        self.phone.is(running());
        let sound: SharedSound = self.phone.clone();
        let (reader, says) = (Arc::clone(&self.reader), says.join("|"));
        let models = Arc::clone(&self.models);
        self.talks.start(
            start,
            place::way(&self.place),
            || Ok(sound),
            move |events, opens| {
                let says: Vec<_> = says.split('|').collect();
                let voice = loads(&says, &reader, events, opens)?;
                Ok(Loaded::new(voice, models))
            },
        )
    }

    /// One that is connected and listens, and hears `says` in turn.
    async fn talking(says: &[&str]) -> (Self, Peer) {
        let mut test = Self::new();
        test.starts("scout", Vec::new(), says).unwrap();
        let peer = test.connects().await;
        test.comes_to(Phase::Listening).await;
        until("its first tone", || test.phone.plays_out().then_some(())).await;
        (test, peer)
    }

    async fn line(&mut self) -> Peer {
        timeout(LONG, self.lines.recv()).await.unwrap().unwrap()
    }

    async fn connects(&mut self) -> Peer {
        let hello = json!({ "type": "hello", "features": ["desk.phone", "desk.phone_listen"] });
        self.line().await.say(hello).await;
        self.listens(json!([])).await
    }

    async fn listens(&mut self, messages: Value) -> Peer {
        let peer = self.line().await;
        let rest = json!({ "features": ["desk.phone_listen"], "messages": messages });
        peer.say(frame("connected", rest)).await;
        peer
    }

    fn view(&self) -> View {
        self.talks.shown().borrow().clone().unwrap()
    }

    async fn comes_to(&self, phase: Phase) -> View {
        let what = format!("{phase:?}");
        until(&what, || {
            Some(self.view()).filter(|view| view.phase == phase)
        })
        .await
    }

    /// The person says something, and is heard to have.
    async fn says(&self) {
        self.phone.hears(LOUD, WORD);
        self.phone.hears(0.0, Duration::from_millis(1_300));
    }

    /// The id of the message with which the agent has now been sent `count`.
    async fn sent(&self, count: usize) -> Uuid {
        until("being sent", || self.place.said().get(count - 1).copied()).await
    }

    fn read(&self) -> Vec<String> {
        self.reader.read(&self.phone)
    }

    /// Waits until it has been given `texts` to say, and lets it say all but
    /// the last.
    async fn reads(&self, texts: &[&str]) {
        until(&texts.join(" "), || {
            let read = self.read();
            if read.len() < texts.len() {
                self.phone.plays_out();
            }
            (read.len() >= texts.len()).then_some(())
        })
        .await;
        assert_eq!(self.read(), texts);
    }

    /// Waits until one message is saved, which isn't the person's to settle.
    async fn saves_one_that_goes(&self) {
        until("being saved", || {
            let saved = self.saved();
            (saved.len() == 1 && !saved[0].1.is_theirs()).then_some(())
        })
        .await;
    }

    fn saved(&self) -> Vec<(String, Standing)> {
        let saved = self.files.kept.lock().unwrap().get(&self.id).cloned();
        let all: Vec<Outgoing> = serde_json::from_str(&saved.unwrap()).unwrap();
        all.into_iter().map(|m| (m.text, m.state)).collect()
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn what_is_said_is_sent_and_its_answer_read_out() {
    let (test, peer) = Test::talking(&["How is the build?"]).await;
    test.says().await;
    let id = test.sent(1).await;
    peer.say(delta(id, "It is all green. Nothing is waiting. "))
        .await;
    peer.say(turn_end(id)).await;
    test.reads(&["It is all green.", "Nothing is waiting."])
        .await;
    assert_eq!(test.comes_to(Phase::Speaking).await.why, None);
    until("its end", || {
        test.phone.plays_out();
        (test.view().phase == Phase::Listening).then_some(())
    })
    .await;
    let times = until("being timed", || test.talks.times().pop()).await;
    assert!(times.decided >= times.words && times.first_sound >= times.sent);
    assert!(times.kept.is_some() && !times.is_interrupted);
}

#[tokio::test(flavor = "multi_thread")]
async fn what_a_call_cuts_is_read_out_again_after_it_and_nothing_twice() {
    let (test, peer) = Test::talking(&["How is the build?"]).await;
    test.says().await;
    let id = test.sent(1).await;
    peer.say(delta(id, "It is all green. Nothing is waiting. "))
        .await;
    test.reads(&["It is all green.", "Nothing is waiting."])
        .await;
    assert!(test.phone.plays_out());
    until("the second", || {
        (test.view().saying.as_deref() == Some("Nothing is waiting.")).then_some(())
    })
    .await;
    test.phone.pauses();
    test.comes_to(Phase::Paused).await;
    peer.say(delta(id, "The tests passed. ")).await;
    peer.say(turn_end(id)).await;
    sleep(Duration::from_millis(200)).await;
    assert_eq!(test.read().len(), 2, "nothing is said on a call");
    test.phone.is(running());
    test.reads(&[
        "It is all green.",
        "Nothing is waiting.",
        "Where were we.",
        "Nothing is waiting.",
        "The tests passed.",
    ])
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn muted_mid_word_what_was_said_is_sent() {
    let (test, _peer) = Test::talking(&["How is the build?"]).await;
    test.phone.hears(LOUD, WORD);
    until("being heard", || test.view().hears.then_some(())).await;
    test.talks.asks(Person::Mute(true)).unwrap();
    test.sent(1).await;
    assert_eq!(test.view().microphone, Microphone::Muted);
    test.phone.hears(LOUD, WORD);
    test.phone.hears(0.0, LONG);
    sleep(Duration::from_millis(200)).await;
    assert_eq!(test.place.said().len(), 1, "nothing is heard while muted");
}

#[tokio::test(flavor = "multi_thread")]
async fn cut_by_a_call_mid_word_it_is_left_to_the_person() {
    let (test, _peer) = Test::talking(&["How is the build?"]).await;
    test.phone.hears(LOUD, WORD);
    until("being heard", || test.view().hears.then_some(())).await;
    test.phone.pauses();
    let left = until("being left", || test.view().messages.pop()).await;
    assert_eq!(
        (left.text.as_str(), left.state),
        ("How is the build?", Standing::Refused)
    );
    assert_eq!(test.saved(), [(left.text.clone(), Standing::Refused)]);
    assert!(test.place.said().is_empty());
    test.talks.end();
    test.comes_to(Phase::Ended).await;
    assert_eq!(test.saved(), [(left.text, Standing::Refused)]);
}

#[tokio::test(flavor = "multi_thread")]
async fn one_left_to_the_person_is_there_once_when_they_send_it_again() {
    let (test, _peer) = Test::talking(&["How is the build?"]).await;
    test.phone.hears(LOUD, WORD);
    until("being heard", || test.view().hears.then_some(())).await;
    test.phone.pauses();
    let left = until("being left", || test.view().messages.pop()).await;
    test.place.next_say(place::Meets::Never);
    test.talks
        .asks(Person::Typed(Outgoing {
            state: Standing::Waiting,
            ..left
        }))
        .unwrap();
    test.saves_one_that_goes().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn one_said_aloud_and_sent_again_by_hand_is_kept_as_typed() {
    let (test, _peer) = Test::talking(&["How is the build?"]).await;
    let refusal = json!({ "error": "No.", "code": "phone_not_allowed" });
    test.place.next_say(place::Meets::Answer(403, refusal));
    test.says().await;
    let refused = until("being refused", || {
        let refused = |m: &Outgoing| m.state == Standing::Refused;
        test.view().messages.pop().filter(refused)
    })
    .await;
    test.place.next_say(place::Meets::Never);
    test.talks
        .asks(Person::Typed(Outgoing {
            state: Standing::Waiting,
            ..refused
        }))
        .unwrap();
    test.saves_one_that_goes().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_phone_that_slept_connects_anew_and_once() {
    for is_in_front_first in [true, false] {
        let (mut test, _peer) = Test::talking(&["How is the build?"]).await;
        assert!(test.talks.went_on());
        let beats = Arc::clone(&locked(&test.talks.open).as_ref().unwrap().beats);
        locked(&beats).last -= HELD_AFTER * 2;
        if is_in_front_first {
            assert!(!test.talks.went_on());
        }
        test.line().await;
        if !is_in_front_first {
            assert!(!test.talks.went_on());
        }
        assert!(test.talks.went_on(), "it slept once");
    }
}

#[tokio::test]
async fn what_was_said_is_saved_as_unsure_before_it_leaves() {
    let (test, _peer) = Test::talking(&["How is the build?"]).await;
    test.place.next_say(place::Meets::Never);
    test.says().await;
    test.sent(1).await;
    assert_eq!(
        test.saved(),
        [("How is the build?".to_owned(), Standing::Unsure)]
    );
    let shown = until("being shown", || test.view().messages.pop()).await;
    assert!(!shown.state.is_theirs(), "it is on its way");
    let saves = test.files.saves.lock().unwrap();
    let first = saves.iter().find(|(saved, _)| saved.contains("build"));
    assert_eq!(first.unwrap().1, 0, "it was saved first");
}

#[tokio::test(flavor = "multi_thread")]
async fn held_to_talk_only_what_is_held_is_heard() {
    let (test, _peer) = Test::talking(&["How is the build?"]).await;
    test.talks.asks(Person::Listen(Listening::Held)).unwrap();
    sleep(Duration::from_millis(50)).await;
    test.says().await;
    sleep(Duration::from_millis(200)).await;
    assert!(test.place.said().is_empty());
    test.talks.asks(Person::Hold(true)).unwrap();
    sleep(Duration::from_millis(50)).await;
    test.phone.hears(LOUD, WORD);
    test.talks.asks(Person::Hold(false)).unwrap();
    test.sent(1).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_end_turns_the_microphone_off_at_once_and_gives_the_messages_back() {
    let (mut test, _peer) = Test::talking(&["How is the build?"]).await;
    let waits = typed("Typed.");
    test.place.next_say(place::Meets::NeverLeaves);
    test.talks.asks(Person::Typed(waits.clone())).unwrap();
    test.talks.end();
    assert_eq!(test.phone.is_now(), State::Off);
    let ended = test.comes_to(Phase::Ended).await;
    assert_eq!(ended.why, Some(Reason::Ended(End::Asked)));
    assert_eq!(test.saved(), [("Typed.".to_owned(), Standing::Waiting)]);
    assert_eq!(test.talks.asks(Person::Typed(waits)), Err(NONE.to_owned()));
    assert!(!test.talks.went_on());

    // The page was suspended, and writes what it had.
    test.talks.save(test.id, Name::Outbox, "[]").unwrap();
    assert_eq!(test.saved().len(), 1);
    test.talks.taken_back();
    test.talks.save(test.id, Name::Outbox, "[]").unwrap();
    assert_eq!(test.saved(), []);

    until("starting anew", || {
        test.starts("ada", Vec::new(), &["Hi"]).ok()
    })
    .await;
    assert_eq!(test.view().agent, "ada");
}

#[tokio::test]
async fn one_sent_again_as_it_ends_is_given_back_once() {
    let mut test = Test::new();
    let again = typed("Again.");
    test.starts("scout", vec![again.clone().not_sent()], &[])
        .unwrap();
    test.talks.end();
    test.talks.asks(Person::Typed(again)).unwrap();
    test.comes_to(Phase::Ended).await;
    assert_eq!(test.saved(), [("Again.".to_owned(), Standing::Waiting)]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_second_start_follows_the_first_or_is_refused() {
    let (mut test, _peer) = Test::talking(&["How is the build?"]).await;
    assert_eq!(test.starts("scout", Vec::new(), &[]), Ok(()));
    assert_eq!(test.starts("ada", Vec::new(), &[]), Err(ANOTHER.to_owned()));
    assert!(test.lines.try_recv().is_err());
    assert!(test.talks.went_on());
}

#[tokio::test(flavor = "multi_thread")]
async fn it_ends_where_there_is_no_microphone_or_no_voice() {
    let test = Test::new();
    let start = |agent: &str| Start {
        place: test.id,
        agent: agent.to_owned(),
        held: vec![typed("Held.")],
    };
    let is_loaded = Arc::new(AtomicBool::new(false));
    let loads = Arc::clone(&is_loaded);
    let refused = test.talks.start(
        start("scout"),
        place::way(&test.place),
        || Err("no microphone".to_owned()),
        move |_, _| {
            loads.store(true, Ordering::SeqCst);
            Err(eyre::eyre!("no voice"))
        },
    );
    assert_eq!(refused, Err("no microphone".to_owned()));
    assert!(test.talks.shown().borrow().is_none());
    assert!(!is_loaded.load(Ordering::SeqCst));

    test.place.connects(Err(desk_mobile_core::Why::NeverLeft));
    let sound: SharedSound = test.phone.clone();
    let way = place::way(&test.place);
    let loads = |_, _| Err(eyre::eyre!("no voice"));
    test.talks
        .start(start("scout"), way, || Ok(sound), loads)
        .unwrap();
    let ended = test.comes_to(Phase::Ended).await;
    assert_eq!(ended.why, Some(Reason::Ended(End::NoVoice)));
    assert_eq!(test.phone.is_now(), State::Off);
    assert_eq!(test.saved(), [("Held.".to_owned(), Standing::Waiting)]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_place_let_go_ends_its_conversation_and_nothing_of_it_is_written() {
    let (test, _peer) = Test::talking(&["How is the build?"]).await;
    test.files.kept.lock().unwrap().clear();
    test.talks.removes(Uuid::new_v4());
    assert!(test.talks.went_on());
    test.talks.removes(test.id);
    let ended = test.comes_to(Phase::Ended).await;
    assert_eq!(ended.why, Some(Reason::Ended(End::Removed)));
    assert!(test.files.kept.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn lost_mid_answer_the_rest_is_read_out_once_it_is_back() {
    let (mut test, peer) = Test::talking(&["How is the build?"]).await;
    test.says().await;
    let id = test.sent(1).await;
    peer.say(delta(id, "It is all green. Nothing")).await;
    test.reads(&["It is all green."]).await;
    drop(peer);
    let stands = json!([place::stood(&id, "answering", true)]);
    let peer = test.listens(stands).await;
    let whole = json!({
        "text": "It is all green. Nothing is waiting. ", "status": "writing",
        "answers": [id], "turn_ref": id, "id": "r",
    });
    peer.say(frame("turn_snapshot", whole)).await;
    test.reads(&["It is all green.", "Nothing is waiting."])
        .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn its_models_are_kept_until_its_voice_is_gone() {
    let (mut test, _peer) = Test::talking(&["How is the build?"]).await;
    assert_eq!(Arc::strong_count(&test.models), 2);
    test.talks.end();
    until("letting go", || {
        (Arc::strong_count(&test.models) == 1).then_some(())
    })
    .await;

    until("being over", || test.starts("scout", Vec::new(), &[]).ok()).await;
    test.talks.end();
    until("letting go of what it still loaded", || {
        (Arc::strong_count(&test.models) == 1).then_some(())
    })
    .await;
}
