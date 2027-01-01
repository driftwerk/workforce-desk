use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::{ThreadId, current};

use desk_mobile_sound::{Route, State};
use desk_mobile_talk::place::{self, Peer, Place, typed};
use serde_json::{Value, json};
use tokio::time::{sleep, timeout};

use super::*;
use crate::cloud::OnlyEnglish;
use crate::scripted::{
    At, BREAKS, Comes, Computer as Desk, LOUD, OWN, Phone, Reader, SPEAKER, TAKES_LONG, aloud,
    loads, running, voices,
};
use crate::view::{End, Microphone, Reason};

const LONG: Duration = Duration::from_secs(10);
const WORD: Duration = Duration::from_millis(600);

const PAGE: Uuid = Uuid::from_u128(1);
const HELD: Since = Since::Held { dialed: None };
const BEGUN: When = When { page: PAGE, at: 0 };

#[derive(Default)]
struct Files {
    kept: Mutex<HashMap<Uuid, String>>,
    at: Mutex<Option<Arc<Place>>>,
    /// Each thing saved, with how many messages the place had by then.
    saves: Mutex<Vec<(String, usize)>>,
    /// The threads they were saved on.
    threads: Mutex<HashSet<ThreadId>>,
    is_full: AtomicBool,
}

impl Keeps for Files {
    fn read(&self, place: Uuid, _name: Name) -> Result<Option<String>, String> {
        Ok(self.kept.lock().unwrap().get(&place).cloned())
    }

    fn save(&self, place: Uuid, _name: Name, value: &str) -> Result<(), String> {
        if self.is_full.load(Ordering::SeqCst) {
            return Err("full".to_owned());
        }
        self.threads.lock().unwrap().insert(current().id());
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
    /// The computer that makes the agent's voice.
    desk: Option<Arc<Desk>>,
    /// They know that OpenAI hears a learner.
    may_send: bool,
    begun: When,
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
            desk: None,
            may_send: true,
            begun: BEGUN,
            _folder: folder,
        }
    }

    fn starts(&mut self, agent: &str, held: Vec<Outgoing>, says: &[&str]) -> Result<(), Refusal> {
        let start = Start {
            place: self.id,
            agent: agent.to_owned(),
            listens: None,
            held,
            speaker: self.desk.as_ref().map(|desk| {
                let desk: Arc<dyn Computer> = Arc::new(At(Arc::clone(desk)));
                (desk, "computer".to_owned())
            }),
            may_send: self.may_send,
            in_more: false,
            when: self.begun,
        };
        self.phone.is(running());
        let sound: SharedSound = self.phone.clone();
        let (reader, says) = (Arc::clone(&self.reader), says.join("|"));
        let models = Arc::clone(&self.models);
        self.talks.start(
            start,
            place::way(&self.place),
            || Ok(sound),
            move |heard_in, events, opens| {
                let says: Vec<_> = says.split('|').collect();
                let voice = loads(&says, heard_in, &reader, events, opens)?;
                Ok(Loaded::new(voice, models))
            },
        )
    }

    /// One that is connected and listens, and hears `says` in turn.
    async fn talking(says: &[&str]) -> (Self, Peer) {
        Self::new().talks_with(says).await
    }

    /// The same, with an agent whose voice `desk` makes.
    async fn talking_by(desk: &Arc<Desk>, says: &[&str]) -> (Self, Peer) {
        let desk = Some(Arc::clone(desk));
        let talking = Self {
            desk,
            ..Self::new()
        }
        .talks_with(says)
        .await;
        // Known a moment after it is connected to.
        sleep(Duration::from_millis(300)).await;
        talking
    }

    async fn talks_with(self, says: &[&str]) -> (Self, Peer) {
        let mut test = self;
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
            // Looked at first: the last may come at any moment.
            let plays = self.phone.still_plays() > 0;
            let has_last = self.read().len() >= texts.len();
            let is_last = has_last && self.phone.still_plays() == 1;
            if plays && !is_last {
                self.phone.plays_out();
            }
            is_last.then_some(())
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

/// How often the agent's own voice was heard.
fn own(phone: &Phone) -> usize {
    phone.said().iter().filter(|first| **first == OWN).count()
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_speaks_in_its_own_voice_and_desk_in_the_built_in_one() {
    let desk = Desk::new();
    let (test, peer) = Test::talking_by(&desk, &["How is the build?"]).await;
    test.says().await;
    let id = test.sent(1).await;
    peer.say(delta(id, "It is all green. ")).await;
    let phone = &test.phone;
    let hears_own = |times| until("its own voice", move || (own(phone) == times).then_some(()));
    hears_own(1).await;
    test.phone.pauses();
    test.comes_to(Phase::Paused).await;
    test.phone.is(running());
    until("Desk's own words", || {
        test.phone.plays_out();
        (test.read() == ["Where were we."]).then_some(())
    })
    .await;
    hears_own(2).await;
    peer.say(turn_end(id)).await;
    until("its end", || {
        test.phone.plays_out();
        (test.view().phase == Phase::Listening).then_some(())
    })
    .await;
    assert_eq!(desk.asked(), ["It is all green."], "it isn't made again");
    assert_eq!(test.read(), ["Where were we."]);
    let times = until("being timed", || test.talks.times().pop()).await;
    assert_eq!(times.voice.map(|by| by.name()), Some("Fish Audio"));
    assert!(times.made.is_some());
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_speaks_in_the_voice_of_the_phone_chosen_for_it() {
    let desk = Desk::new();
    let mut chosen = voices();
    chosen["agents"][0]["voice"] = json!({ "provider": "kokoro", "voice": "bf_emma" });
    chosen["agents"][0]["speed"] = json!(1.25);
    desk.has(chosen);
    let (test, peer) = Test::talking_by(&desk, &["How is the build?"]).await;
    test.says().await;
    let id = test.sent(1).await;
    peer.say(delta(id, "It is all green. ")).await;
    test.reads(&["It is all green."]).await;
    assert_eq!(test.reader.last(), (Some("bf_emma".into()), Some(1.25)));
    assert!(desk.asked().is_empty());
    assert_eq!(test.view().lacks, None);
}

/// A computer where a language is learnt with `scout`.
fn teaches() -> Arc<Desk> {
    let desk = Desk::new();
    let mut learns = voices();
    learns["hears"] = json!(true);
    learns["hearing"] =
        json!([{ "place": "computer", "agent": "scout", "more": true, "learning": "pt-BR" }]);
    desk.has(learns);
    desk.hears_as("Eu não vou.");
    desk
}

#[tokio::test(flavor = "multi_thread")]
async fn a_learner_is_heard_by_the_computer_or_else_here_and_is_told() {
    let desk = teaches();
    let (test, _peer) = Test::talking_by(&desk, &["You now vo."]).await;
    assert_eq!(test.view().only_english, None);
    let heard = |text: &str| {
        let heard = test.view().heard;
        heard
            .is_some_and(|heard| heard.is_final && heard.text == text)
            .then_some(())
    };
    test.says().await;
    until("what the computer heard", || heard("Eu não vou.")).await;
    desk.next_heard(Comes::Refused(502, "unavailable"));
    test.says().await;
    until("what was heard here", || heard("You now vo.")).await;
    let only_english = Some(OnlyEnglish::NotFetched);
    until("being told", || {
        (test.view().only_english == only_english).then_some(())
    })
    .await;
    assert_eq!(desk.sounds().len(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn what_a_learner_says_again_just_after_a_reply_by_wire_is_sent_once() {
    let sentence = "O trem sai da estação às oito.";
    let desk = teaches();
    desk.hears_as(sentence);
    let (test, peer) = Test::talking_by(&desk, &["Oi, tudo bem?", sentence]).await;
    test.says().await;
    let id = test.sent(1).await;
    // The phone's own voice says it, which a test can tell the end of.
    desk.next(Comes::Refused(409, "no_credit"));
    peer.say(delta(id, &format!("{sentence} "))).await;
    peer.say(turn_end(id)).await;
    test.reads(&[sentence]).await;
    test.phone.plays_out();
    // Sooner than is counted as theirs by the speaker.
    test.phone.hears(0.0, Duration::from_millis(200));
    test.says().await;
    test.sent(2).await;
    assert_eq!(test.view().heard.unwrap().text, sentence);
    sleep(Duration::from_millis(300)).await;
    assert_eq!(test.place.said().len(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn without_the_second_model_a_reply_that_openai_doesnt_hear_is_never_sent() {
    let sentence = "O trem sai da estação às oito.";
    let desk = teaches();
    let (test, peer) = Test::talking_by(&desk, &["Hi.", "Oh trim sigh the stash own."]).await;
    test.says().await;
    let id = test.sent(1).await;
    // The phone's own voice says it, which a test can tell the end of.
    desk.next(Comes::Refused(409, "no_credit"));
    peer.say(delta(id, &format!("{sentence} "))).await;
    peer.say(turn_end(id)).await;
    test.reads(&[sentence]).await;
    desk.next_heard(Comes::Refused(502, "unavailable"));
    // Its last words come back.
    test.phone.hears(LOUD, Duration::from_millis(200));
    test.phone.plays_out();
    test.says().await;
    let isnt_made_out = Some(crate::words::NOT_MADE_OUT.to_owned());
    until("being told", || {
        (test.view().notice == isnt_made_out).then_some(())
    })
    .await;
    sleep(Duration::from_millis(300)).await;
    assert_eq!((test.saved().len(), desk.sounds().len()), (1, 2));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_learner_who_wasnt_told_where_it_goes_is_heard_here() {
    let desk = teaches();
    let test = Test {
        desk: Some(Arc::clone(&desk)),
        may_send: false,
        ..Test::new()
    };
    let (test, _peer) = test.talks_with(&["You now vo."]).await;
    test.says().await;
    test.sent(1).await;
    assert_eq!(test.view().heard.unwrap().text, "You now vo.");
    assert!(desk.sounds().is_empty());
    assert_eq!(test.view().only_english, Some(OnlyEnglish::Next));
}

#[tokio::test(flavor = "multi_thread")]
async fn what_a_learner_says_while_the_computer_hears_them_comes_after_it() {
    let desk = teaches();
    let (test, peer) = Test::talking_by(&desk, &["You now vo."]).await;
    let (says_so, when) = oneshot::channel();
    desk.next_heard(Comes::When(when));
    test.says().await;
    until("being given it", || {
        (desk.sounds().len() == 1).then_some(())
    })
    .await;
    until("being told so", || test.view().is_heard_there.then_some(())).await;
    desk.hears_as("Eu fico.");
    test.says().await;
    sleep(Duration::from_millis(200)).await;
    assert!(test.place.said().is_empty() && desk.sounds().len() == 1);
    says_so.send(()).unwrap();
    let first = test.sent(1).await;
    until("being heard too", || {
        let texts: Vec<_> = test.saved().into_iter().map(|(text, _)| text).collect();
        (texts == ["Eu não vou.", "Eu fico."]).then_some(())
    })
    .await;
    assert_eq!(desk.sounds().len(), 2);
    // It is sent only once the agent is done with the first.
    peer.say(turn_end(first)).await;
    test.sent(2).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_hold_ended_while_the_computer_hears_it_is_left_as_the_phone_heard_it() {
    let desk = teaches();
    let (test, _peer) = Test::talking_by(&desk, &["You now vo."]).await;
    test.talks.asks(Person::Listen(Listening::Held)).unwrap();
    test.talks.asks(Person::Hold(true)).unwrap();
    until("holding", || test.view().is_held.then_some(())).await;
    test.phone.hears(LOUD, WORD);
    desk.next_heard(Comes::Never);
    test.talks.asks(Person::Hold(false)).unwrap();
    until("being given it", || {
        (desk.sounds().len() == 1).then_some(())
    })
    .await;
    test.talks.end(Ending::default());
    test.comes_to(Phase::Ended).await;
    let left = ("You now vo.".to_owned(), Standing::Refused);
    assert_eq!(test.saved(), [left]);
}

/// The computer's time is on top of the phone's own, which here takes most of it.
#[tokio::test(flavor = "multi_thread")]
async fn what_was_said_while_the_computer_heard_them_isnt_lost_at_the_end() {
    let desk = teaches();
    let (test, _peer) = Test::talking_by(&desk, &["You now vo.", TAKES_LONG]).await;
    desk.next_heard(Comes::Never);
    test.says().await;
    until("being given it", || {
        (desk.sounds().len() == 1).then_some(())
    })
    .await;
    test.says().await;
    test.talks.end(Ending::default());
    test.comes_to(Phase::Ended).await;
    let left: Vec<_> = test.saved().into_iter().map(|(text, _)| text).collect();
    let left = left.join(" ");
    assert!(
        left.contains("You now vo.") && left.contains(TAKES_LONG),
        "{left}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn what_its_own_voice_cant_say_the_built_in_one_says_whole_and_once() {
    let desk = Desk::new();
    let (test, peer) = Test::talking_by(&desk, &["How is the build?"]).await;
    desk.next(Comes::After(Duration::ZERO));
    desk.next(Comes::Refused(409, "no_credit"));
    test.says().await;
    let id = test.sent(1).await;
    let answer = "It is all green. Nothing is waiting. The tests passed. ";
    peer.say(delta(id, answer)).await;
    test.reads(&["Nothing is waiting.", "The tests passed."])
        .await;
    assert_eq!(own(&test.phone), 1);
    assert_eq!(desk.asked().len(), 2);
    let lacks = test.view().lacks.unwrap();
    let lacks = serde_json::to_value(lacks).unwrap();
    assert_eq!(
        lacks,
        json!({ "why": "noCredit", "provider": "Fish Audio" })
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn one_interrupted_or_ended_while_its_voice_is_made_waits_for_nothing() {
    let desk = Desk::new();
    let (test, peer) = Test::talking_by(&desk, &["How is the build?", "And the tests?"]).await;
    desk.next(Comes::Never);
    test.says().await;
    let first = test.sent(1).await;
    peer.say(delta(first, "It is all green. ")).await;
    until("being asked", || (desk.asked().len() == 1).then_some(())).await;
    test.talks.asks(Person::Interrupt).unwrap();
    test.says().await;
    let second = test.sent(2).await;
    let from = std::time::Instant::now();
    peer.say(delta(second, "They all passed. ")).await;
    until("the next answer", || {
        test.phone.plays_out();
        (own(&test.phone) == 1).then_some(())
    })
    .await;
    assert!(from.elapsed() < Duration::from_secs(3));
    assert_eq!(test.view().lacks, None);
    assert!(!test.read().contains(&"It is all green.".to_owned()));

    desk.next(Comes::Never);
    peer.say(delta(second, "Nothing is waiting. ")).await;
    until("being asked", || (desk.asked().len() == 3).then_some(())).await;
    let from = std::time::Instant::now();
    test.talks.end(Ending::default());
    test.comes_to(Phase::Ended).await;
    until("its voice being gone", || {
        (Arc::strong_count(&test.models) == 1).then_some(())
    })
    .await;
    assert!(from.elapsed() < Duration::from_secs(3));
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
    let (test, _peer) = Test::talking(&["Fix the tests because"]).await;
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
    let (test, _peer) = Test::talking(&["Fix the tests because"]).await;
    test.phone.hears(LOUD, WORD);
    until("being heard", || test.view().hears.then_some(())).await;
    test.phone.pauses();
    let left = until("being left", || test.view().messages.pop()).await;
    assert_eq!(
        (left.text.as_str(), left.state),
        ("Fix the tests because", Standing::Refused)
    );
    assert_eq!(test.saved(), [(left.text.clone(), Standing::Refused)]);
    assert!(test.place.said().is_empty());
    test.talks.end(Ending::default());
    test.comes_to(Phase::Ended).await;
    assert_eq!(test.saved(), [(left.text, Standing::Refused)]);
}

#[tokio::test(flavor = "multi_thread")]
async fn one_left_to_the_person_is_there_once_when_they_send_it_again() {
    let (test, _peer) = Test::talking(&["Fix the tests because"]).await;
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
        let desk = Desk::new();
        let (mut test, _peer) = Test::talking_by(&desk, &["How is the build?"]).await;
        assert_eq!(test.talks.returns(), Since::WentOn);
        let beats = Arc::clone(&locked(&test.talks.open).as_ref().unwrap().beats);
        locked(&beats).last -= HELD_AFTER * 2;
        if is_in_front_first {
            assert_eq!(test.talks.returns(), HELD);
        }
        test.line().await;
        if is_in_front_first {
            assert_eq!(desk.reconnects(), [false], "whoever asked does it");
        } else {
            assert_eq!(desk.reconnects(), [false, true]);
            let dialed = Some(SPEAKER);
            assert_eq!(test.talks.returns(), Since::Held { dialed });
        }
        assert_eq!(test.talks.returns(), Since::WentOn, "it slept once");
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
    let threads = test.files.threads.lock().unwrap();
    assert!(!threads.contains(&current().id()), "it was waited for");
    let saves = test.files.saves.lock().unwrap();
    let first = saves.iter().find(|(saved, _)| saved.contains("build"));
    assert_eq!(first.unwrap().1, 0, "it was saved first");
}

#[tokio::test(flavor = "multi_thread")]
async fn held_to_talk_only_what_is_held_is_heard() {
    let (test, _peer) = Test::talking(&["How is the build?"]).await;
    test.talks.asks(Person::Listen(Listening::Held)).unwrap();
    until("listening so", || {
        (test.view().listens == Listening::Held).then_some(())
    })
    .await;
    test.says().await;
    sleep(Duration::from_millis(200)).await;
    assert!(test.place.said().is_empty());
    test.talks.asks(Person::Hold(true)).unwrap();
    until("holding", || test.view().is_held.then_some(())).await;
    test.phone.hears(LOUD, WORD);
    test.talks.asks(Person::Hold(false)).unwrap();
    test.sent(1).await;
}

/// Has Desk speak by the phone's own speaker, and be long done with its tone.
async fn speaks_aloud(test: &Test) {
    test.phone.is(aloud(Route::Phone));
    sleep(Duration::from_millis(500)).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn aloud_desk_never_answers_itself_and_who_holds_over_it_is_heard() {
    let (test, peer) = Test::talking(&["How is the build?", "And the tests?"]).await;
    speaks_aloud(&test).await;
    test.says().await;
    let id = test.sent(1).await;
    peer.say(delta(id, "It is all green. ")).await;
    test.reads(&["It is all green."]).await;
    test.says().await;
    sleep(Duration::from_millis(300)).await;
    assert_eq!(test.place.said().len(), 1);
    assert_eq!(test.phone.still_plays(), 1, "nor does it cut itself short");
    test.talks.asks(Person::Hold(true)).unwrap();
    until("its silence", || {
        (test.phone.still_plays() == 0).then_some(())
    })
    .await;
    // Sooner than the whole tail is over.
    sleep(Duration::from_millis(200)).await;
    test.phone.hears(LOUD, WORD);
    test.talks.asks(Person::Hold(false)).unwrap();
    test.sent(2).await;
}

/// One whose agent's whole answer is ready, and waits for the person, who began
/// to talk as it was made.
async fn answer_waits(desk: &Arc<Desk>) -> (Test, Peer) {
    let says = ["How is the build?", "And the tests?"];
    let (test, peer) = Test::talking_by(desk, &says).await;
    speaks_aloud(&test).await;
    test.says().await;
    let id = test.sent(1).await;
    let (is_made, made) = oneshot::channel();
    desk.next(Comes::When(made));
    peer.say(delta(id, "It is all green. ")).await;
    // What they say next is sent only once the agent is done with this.
    peer.say(turn_end(id)).await;
    until("its being made", || (desk.asked().len() == 1).then_some(())).await;
    // Enough to be known to talk, and too little to be known to be a person.
    test.phone.hears(LOUD, Duration::from_millis(300));
    until("being heard", || test.view().hears.then_some(())).await;
    is_made.send(()).unwrap();
    sleep(Duration::from_millis(200)).await;
    assert_eq!(own(&test.phone), 0, "it is ready, and waits");
    (test, peer)
}

#[tokio::test(flavor = "multi_thread")]
async fn who_talks_as_the_answer_is_ready_is_heard_to_their_end() {
    let (test, _peer) = answer_waits(&Desk::new()).await;
    test.says().await;
    test.sent(2).await;
    assert_eq!(own(&test.phone), 0, "and isn't said over them");
}

#[tokio::test(flavor = "multi_thread")]
async fn muted_as_the_answer_waits_what_they_said_is_sent() {
    let (test, _peer) = answer_waits(&Desk::new()).await;
    test.talks.asks(Person::Mute(true)).unwrap();
    test.sent(2).await;
    assert_eq!(own(&test.phone), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_answer_that_waited_as_a_call_came_is_read_out_once_after_it() {
    let desk = Desk::new();
    let (test, _peer) = answer_waits(&desk).await;
    test.phone.pauses();
    until("what they said being known", || {
        test.view()
            .heard
            .filter(|heard| heard.is_final)
            .filter(|heard| heard.text == "And the tests?")
    })
    .await;
    assert_eq!(own(&test.phone), 0, "nothing is said on a call");
    test.phone.is(aloud(Route::Phone));
    until("its voice", || (own(&test.phone) > 0).then_some(())).await;
    until("its end", || {
        test.phone.plays_out();
        (test.view().phase == Phase::Listening).then_some(())
    })
    .await;
    assert_eq!(own(&test.phone), 1);
    assert_eq!(test.read(), ["Where were we."]);
    assert_eq!(test.place.said().len(), 1, "a call leaves it to them");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_end_turns_the_microphone_off_at_once_and_gives_the_messages_back() {
    let (mut test, _peer) = Test::talking(&["How is the build?"]).await;
    let waits = typed("Typed.");
    test.place.next_say(place::Meets::NeverLeaves);
    test.talks.asks(Person::Typed(waits.clone())).unwrap();
    test.talks.end(Ending::default());
    assert_eq!(test.phone.is_now(), State::Off);
    let ended = test.comes_to(Phase::Ended).await;
    assert_eq!(ended.why, Some(Reason::Ended(End::Asked)));
    assert_eq!(test.saved(), [("Typed.".to_owned(), Standing::Waiting)]);
    assert_eq!(test.talks.asks(Person::Typed(waits)), Err(NONE.to_owned()));
    assert_eq!(test.talks.returns(), HELD);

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
    test.talks.end(Ending::default());
    test.talks.asks(Person::Typed(again)).unwrap();
    test.comes_to(Phase::Ended).await;
    assert_eq!(test.saved(), [("Again.".to_owned(), Standing::Waiting)]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_second_start_follows_the_first_or_is_refused() {
    let (mut test, _peer) = Test::talking(&["How is the build?"]).await;
    assert_eq!(test.starts("scout", Vec::new(), &[]), Ok(()));
    let refused = test.starts("ada", Vec::new(), &[]).unwrap_err();
    assert_eq!(refused.code, Refused::Another);
    assert!(test.lines.try_recv().is_err());
    assert_eq!(test.talks.returns(), Since::WentOn);
}

#[tokio::test(flavor = "multi_thread")]
async fn it_ends_where_there_is_no_microphone_or_no_voice() {
    let test = Test::new();
    let start = |agent: &str| Start {
        place: test.id,
        agent: agent.to_owned(),
        listens: None,
        held: vec![typed("Held.")],
        speaker: None,
        may_send: false,
        in_more: false,
        when: BEGUN,
    };
    let is_loaded = Arc::new(AtomicBool::new(false));
    let loads = Arc::clone(&is_loaded);
    let refused = test.talks.start(
        start("scout"),
        place::way(&test.place),
        || Err("no microphone".to_owned()),
        move |_, _, _| {
            loads.store(true, Ordering::SeqCst);
            Err(eyre::eyre!("no voice"))
        },
    );
    let why = Refusal::new(Refused::NoSound, "no microphone");
    assert_eq!(refused, Err(why));
    assert!(test.talks.shown().borrow().is_none());
    assert!(!is_loaded.load(Ordering::SeqCst));

    test.place.connects(Err(desk_mobile_core::Why::NeverLeft));
    let sound: SharedSound = test.phone.clone();
    let way = place::way(&test.place);
    let loads = |_, _, _| Err(eyre::eyre!("no voice"));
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
    assert_eq!(test.talks.returns(), Since::WentOn);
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
    test.talks.end(Ending::default());
    until("letting go", || {
        (Arc::strong_count(&test.models) == 1).then_some(())
    })
    .await;

    until("being over", || test.starts("scout", Vec::new(), &[]).ok()).await;
    test.talks.end(Ending::default());
    until("letting go of what it still loaded", || {
        (Arc::strong_count(&test.models) == 1).then_some(())
    })
    .await;
}

/// Someone is heard to talk, and hasn't finished.
async fn begins_to_talk(test: &Test) {
    test.phone.hears(LOUD, WORD);
    until("being heard", || test.view().hears.then_some(())).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn ended_mid_word_what_was_said_is_left_to_the_person_whole() {
    let text = "Fix the tests because";
    let (test, _peer) = Test::talking(&[text]).await;
    begins_to_talk(&test).await;
    test.talks.end(Ending::default());
    assert_eq!(test.phone.is_now(), State::Off);
    let ended = test.comes_to(Phase::Ended).await;
    assert_eq!(test.saved(), [(text.to_owned(), Standing::Refused)]);
    assert_eq!(ended.messages.len(), 1);
    assert!(test.place.said().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn let_go_and_ended_at_once_what_was_held_is_left_to_the_person() {
    let text = "Fix the tests because";
    let (test, _peer) = Test::talking(&[text]).await;
    test.talks.asks(Person::Listen(Listening::Held)).unwrap();
    test.talks.asks(Person::Hold(true)).unwrap();
    until("holding", || test.view().is_held.then_some(())).await;
    test.phone.hears(LOUD, WORD);
    test.talks.asks(Person::Hold(false)).unwrap();
    test.talks.end(Ending::default());
    test.comes_to(Phase::Ended).await;
    let saved = test.saved();
    let [(said, stands)] = &saved[..] else {
        panic!("{saved:?}");
    };
    assert_eq!(said, text);
    // Its words may be known, and sent, before the end is.
    match test.place.said().is_empty() {
        true => assert_eq!(*stands, Standing::Refused),
        false => assert!(matches!(stands, Standing::Unsure | Standing::Kept)),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn what_was_held_and_not_let_go_of_to_be_sent_is_never_heard_of() {
    let mutes = || json!({ "at": 3, "what": "mute", "on": true });
    let drops = || json!({ "at": 4, "what": "hold", "on": false, "drops": true });
    let asks = |talks: &Talks, page, asks| talks.page_asks(page, asked(asks)).unwrap();
    // What comes first of a drop and an end is chance.
    for _ in 0..10 {
        is_dropped_as(|talks, _| talks.page_goes()).await;
        is_dropped_as(|talks, _| talks.goes_away(true)).await;
        is_dropped_as(|talks, page| asks(talks, page, json!([drops()]))).await;
        is_dropped_as(|talks, page| asks(talks, page, json!([mutes()]))).await;
        is_dropped_as(|talks, page| asks(talks, page, json!([mutes(), drops()]))).await;
        is_dropped_as(|talks, page| {
            asks(talks, page, json!([drops()]));
            talks.end(Ending::default());
        })
        .await;
        is_dropped_as(|talks, page| talks.end(ends(page, 5, json!([drops()])))).await;
    }
}

async fn is_dropped_as(ends: impl FnOnce(&Talks, Uuid)) {
    let (test, _peer) = Test::talking(&["What the room said."]).await;
    let page = Uuid::new_v4();
    test.talks.follows(page);
    let holds = json!([
        { "at": 1, "what": "listen", "how": "held" },
        { "at": 2, "what": "hold", "on": true, "drops": false },
    ]);
    test.talks.page_asks(page, asked(holds)).unwrap();
    until("holding", || test.view().is_held.then_some(())).await;
    test.phone.hears(LOUD, WORD);
    ends(&test.talks, page);
    until("letting go", || (!test.view().is_held).then_some(())).await;
    test.talks.end(Ending::default());
    test.comes_to(Phase::Ended).await;
    assert_eq!(test.saved(), []);
    assert!(test.place.said().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn nobody_presses_while_the_app_is_away() {
    let (test, _peer) = Test::talking(&["Hi"]).await;
    let page = Uuid::new_v4();
    let holds = |at| json!({ "at": at, "what": "hold", "on": true, "drops": false });
    let listens = json!({ "at": 2, "what": "listen", "how": "held" });
    test.talks.follows(page);
    test.talks.goes_away(true);
    test.talks
        .page_asks(page, asked(json!([holds(1), listens])))
        .unwrap();
    until("listening so", || {
        (test.view().listens == Listening::Held).then_some(())
    })
    .await;
    assert!(!test.view().is_held);
    test.talks.goes_away(false);
    test.talks
        .page_asks(page, asked(json!([holds(3)])))
        .unwrap();
    until("holding", || test.view().is_held.then_some(())).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn nothing_said_aloud_goes_out_by_itself_once_it_is_over() {
    // One the computer holds; one that may have arrived; and one behind a typed
    // one that hasn't.
    let holds = || place::Meets::Answer(200, json!({ "kept": false }));
    for (meets, is_typed_first, stands) in [
        (holds(), false, Standing::Unsure),
        (place::Meets::Never, false, Standing::Unsure),
        (place::Meets::Never, true, Standing::Refused),
    ] {
        let (test, _peer) = Test::talking(&["How is the build?"]).await;
        test.place.next_say(meets);
        if is_typed_first {
            test.talks.asks(Person::Typed(typed("Typed."))).unwrap();
            test.sent(1).await;
        }
        test.says().await;
        until("being on its way", || {
            let last = test.view().messages.pop()?;
            let is_it = last.text == "How is the build?" && last.tried != is_typed_first;
            is_it.then_some(())
        })
        .await;
        test.talks.end(Ending::default());
        let ended = test.comes_to(Phase::Ended).await;
        let mut saved = test.saved();
        assert_eq!(saved.pop(), Some(("How is the build?".to_owned(), stands)));
        assert!(saved.iter().all(|(_, state)| !state.is_theirs()));
        assert_eq!(ended.messages.last().unwrap().state, stands);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn what_is_typed_as_it_says_goodbye_is_kept() {
    let (test, _peer) = Test::talking(&["How is the build?"]).await;
    test.place.next_say(place::Meets::NeverLeaves);
    test.talks.is_heated(Heat::Critical);
    until("its goodbye", || {
        (test.view().why == Some(Reason::Ended(End::TooHot))).then_some(())
    })
    .await;
    assert_ne!(test.view().phase, Phase::Ended);
    test.talks.asks(Person::Typed(typed("Typed."))).unwrap();
    test.comes_to(Phase::Ended).await;
    assert_eq!(test.saved(), [("Typed.".to_owned(), Standing::Waiting)]);
}

#[tokio::test(flavor = "multi_thread")]
async fn begun_on_a_phone_too_hot_it_says_so_and_ends() {
    let mut test = Test::new();
    test.talks.is_heated(Heat::Critical);
    test.starts("scout", Vec::new(), &[]).unwrap();
    let ended = test.comes_to(Phase::Ended).await;
    assert_eq!(ended.why, Some(Reason::Ended(End::TooHot)));
}

/// A sound that has the loop panic once it is told to mute.
struct Breaks(Arc<Phone>, Mutex<std::sync::mpsc::Receiver<()>>);

impl crate::Sound for Breaks {
    fn state(&self) -> watch::Receiver<State> {
        self.0.state()
    }
    fn hear(&self, hears: desk_mobile_sound::Hears) {
        self.0.hear(hears);
    }
    fn say(&self, samples: &[f32], rate: u32, done: desk_mobile_sound::Done) {
        self.0.say(samples, rate, done);
    }
    fn stop(&self) {
        self.0.stop();
    }
    fn lag(&self) -> Duration {
        self.0.lag()
    }
    fn mute(&self, _on: bool) {
        let _ = self.1.lock().unwrap().recv();
        panic!("as a test asked");
    }
    fn carry_on(&self) {
        self.0.carry_on();
    }
    fn end(&self) {
        self.0.end();
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_fault_in_the_loop_ends_it_and_gives_all_back() {
    let mut test = Test::new();
    test.place.connects(Err(desk_mobile_core::Why::NeverLeft));
    let start = Start {
        place: test.id,
        agent: "scout".to_owned(),
        listens: None,
        held: vec![typed("Held.")],
        speaker: None,
        may_send: false,
        in_more: false,
        when: BEGUN,
    };
    let (breaks, at) = std::sync::mpsc::channel();
    let sound: SharedSound = Arc::new(Breaks(Arc::clone(&test.phone), Mutex::new(at)));
    let reader = Arc::clone(&test.reader);
    let loads = move |heard_in, events, opens| {
        let voice = loads(&["Hi"], heard_in, &reader, events, opens)?;
        Ok(Loaded::new(voice, ()))
    };
    let way = place::way(&test.place);
    test.talks.start(start, way, || Ok(sound), loads).unwrap();
    test.comes_to(Phase::Listening).await;
    test.talks.asks(Person::Mute(true)).unwrap();
    test.talks.asks(Person::Typed(typed("Typed."))).unwrap();
    breaks.send(()).unwrap();
    let ended = test.comes_to(Phase::Ended).await;
    assert_eq!(test.phone.is_now(), State::Off);
    assert_eq!(ended.why, Some(Reason::Ended(End::Failed)));
    assert_eq!(ended.microphone, Microphone::Off);
    let waits = |text: &str| (text.to_owned(), Standing::Waiting);
    assert_eq!(test.saved(), [waits("Held."), waits("Typed.")]);
    assert_eq!(ended.messages.len(), 2);

    // The page has them back, and may begin anew.
    test.talks.taken_back();
    test.talks.save(test.id, Name::Outbox, "[]").unwrap();
    assert_eq!(test.saved(), []);
    until("starting anew", || {
        test.starts("ada", Vec::new(), &["Hi"]).ok()
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_voice_that_breaks_down_ends_it() {
    let (test, _peer) = Test::talking(&[BREAKS]).await;
    test.says().await;
    let ended = test.comes_to(Phase::Ended).await;
    assert_eq!(ended.why, Some(Reason::Ended(End::Failed)));
    assert_eq!(test.phone.is_now(), State::Off);
}

/// Something of the models that takes until it is told to let go of.
struct Slow(std::sync::mpsc::Receiver<()>);

impl Drop for Slow {
    fn drop(&mut self) {
        let _ = self.0.recv();
    }
}

impl Test {
    /// One that listens, whose models take until they are told to go.
    async fn slow_to_go(&mut self) -> std::sync::mpsc::Sender<()> {
        let (lets_go, slow) = std::sync::mpsc::channel();
        let start = Start {
            place: self.id,
            agent: "scout".to_owned(),
            listens: None,
            held: Vec::new(),
            speaker: None,
            may_send: false,
            in_more: false,
            when: BEGUN,
        };
        let (sound, reader): (SharedSound, _) = (self.phone.clone(), Arc::clone(&self.reader));
        let loads = move |heard_in, events, opens| {
            let voice = loads(&["Hi"], heard_in, &reader, events, opens)?;
            Ok(Loaded::new(voice, Mutex::new(Slow(slow))))
        };
        let way = place::way(&self.place);
        self.talks.start(start, way, || Ok(sound), loads).unwrap();
        self.connects().await;
        self.comes_to(Phase::Listening).await;
        lets_go
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn ended_by_itself_the_microphone_is_off_before_the_page_is_told() {
    let mut test = Test::new();
    let lets_go = test.slow_to_go().await;
    test.talks.removes(test.id);
    test.comes_to(Phase::Ended).await;
    assert_eq!(test.phone.is_now(), State::Off);
    lets_go.send(()).unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn what_never_comes_whole_as_it_ends_is_left_as_far_as_it_was_known() {
    let (test, _peer) = Test::talking(&["Fix the tests because", BREAKS]).await;
    test.phone.hears(LOUD, WORD);
    test.phone.hears(0.0, Duration::from_millis(400));
    until("being known", || test.view().heard).await;
    test.phone.hears(LOUD, WORD);
    test.talks.end(Ending::default());
    test.comes_to(Phase::Ended).await;
    let left = ("Fix the tests because".to_owned(), Standing::Refused);
    assert_eq!(test.saved(), [left]);
}

fn asked(asks: Value) -> Vec<Asked> {
    serde_json::from_value(asks).unwrap()
}

fn ends(page: Uuid, at: u64, asks: Value) -> Ending {
    Ending::from(&json!({ "page": page, "at": at, "asks": asks }))
}

#[tokio::test(flavor = "multi_thread")]
async fn an_end_said_again_never_ends_the_next_one() {
    let mut test = Test::new();
    let (gone, new) = (Uuid::from_u128(2), Uuid::from_u128(3));
    let starts = |test: &mut Test, page, at| {
        test.begun = When { page, at };
        test.starts("scout", Vec::new(), &["Hi"]).unwrap();
    };
    let is_on = |test: &Test| test.phone.is_now() == running();
    let none = || json!([]);
    test.talks.follows(PAGE);
    starts(&mut test, PAGE, 3);
    // From before it began, and again by the page before.
    test.talks.end(ends(PAGE, 3, none()));
    test.talks.end(ends(gone, 9, none()));
    assert!(is_on(&test));
    test.talks.end(ends(PAGE, 4, none()));
    assert!(!is_on(&test));
    test.comes_to(Phase::Ended).await;
    test.talks.end(ends(PAGE, 4, none()));
    test.begun.at = 4;
    until("starting anew", || {
        test.starts("scout", Vec::new(), &["Hi"]).ok()
    })
    .await;
    test.talks.end(ends(PAGE, 4, none()));
    assert!(is_on(&test));
    // Begun again as it goes on, it is one from now on.
    starts(&mut test, PAGE, 6);
    test.talks.end(ends(PAGE, 5, none()));
    assert!(is_on(&test));
    // The page that loaded anew may end it, though it didn't begin it.
    test.talks.page_goes();
    test.talks.follows(new);
    test.talks.end(ends(new, 1, none()));
    assert!(!is_on(&test));
    test.comes_to(Phase::Ended).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn one_ended_before_its_start_came_never_begins_and_the_next_does() {
    for next in [
        When { page: PAGE, at: 4 },
        // The page loaded anew, and counts from the start.
        When {
            page: Uuid::from_u128(2),
            at: 0,
        },
    ] {
        let mut test = Test::new();
        test.begun = When { page: PAGE, at: 3 };
        test.talks.end(ends(PAGE, 4, json!([])));
        // One before it, said again and late, changes nothing.
        test.talks.end(ends(PAGE, 2, json!([])));
        let refused = test.starts("scout", Vec::new(), &["Hi"]).unwrap_err();
        assert_eq!(refused.code, Refused::Ended);
        assert!(test.talks.shown().borrow().is_none());
        test.begun = next;
        test.starts("scout", Vec::new(), &["Hi"]).unwrap();
        test.connects().await;
        test.comes_to(Phase::Listening).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_end_that_cant_be_read_ends_it() {
    for said in [json!(null), json!({ "page": 7, "at": "x", "asks": {} })] {
        let (test, _peer) = Test::talking(&["Hi"]).await;
        test.talks.follows(PAGE);
        test.talks.end(Ending::from(&said));
        assert_eq!(test.phone.is_now(), State::Off);
        test.comes_to(Phase::Ended).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_voice_that_breaks_down_over_what_was_dropped_loses_nothing_else() {
    let drops = json!([{ "at": 1, "what": "hold", "on": false, "drops": true }]);
    // What comes first of a drop and an end is chance.
    for _ in 0..5 {
        let (test, _peer) = Test::talking(&["Fix the tests because", BREAKS]).await;
        test.talks.follows(PAGE);
        test.phone.hears(LOUD, WORD);
        test.phone.hears(0.0, Duration::from_millis(400));
        until("being known", || test.view().heard).await;
        test.talks.asks(Person::Hold(true)).unwrap();
        until("holding", || test.view().is_held.then_some(())).await;
        test.phone.hears(LOUD, WORD);
        test.talks.end(ends(PAGE, 2, drops.clone()));
        test.comes_to(Phase::Ended).await;
        // It may be known, and sent, before the end is.
        let saved = test.saved();
        let texts: Vec<_> = saved.iter().map(|(text, _)| text.as_str()).collect();
        assert_eq!(texts, ["Fix the tests because"]);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_press_right_after_an_unmute_is_heard() {
    for _ in 0..30 {
        let (test, _peer) = Test::talking(&["Hi"]).await;
        test.talks.asks(Person::Listen(Listening::Held)).unwrap();
        test.talks.asks(Person::Mute(true)).unwrap();
        let is_muted = || test.view().microphone == Microphone::Muted;
        until("being muted", || is_muted().then_some(())).await;
        test.talks.asks(Person::Mute(false)).unwrap();
        test.talks.asks(Person::Hold(true)).unwrap();
        until("holding", || test.view().is_held.then_some(())).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn only_the_page_there_is_is_listened_to() {
    let (test, _peer) = Test::talking(&["Hi"]).await;
    let (old, new) = (Uuid::new_v4(), Uuid::new_v4());
    let holds = |at, on| asked(json!([{ "at": at, "what": "hold", "on": on, "drops": false }]));
    let is_held = |held: bool| (test.view().is_held == held).then_some(());
    test.talks.follows(old);
    test.talks.page_asks(old, holds(7, true)).unwrap();
    until("holding", || is_held(true)).await;
    test.talks.page_goes();
    until("letting go", || is_held(false)).await;
    // The old page's comes late, and the new one counts from the start.
    test.talks.page_asks(old, holds(8, true)).unwrap_err();
    test.talks.follows(new);
    test.talks.page_asks(old, holds(9, true)).unwrap_err();
    test.talks.page_asks(new, holds(1, true)).unwrap();
    until("holding again", || is_held(true)).await;
    test.talks.page_asks(new, holds(2, false)).unwrap();
    until("letting go again", || is_held(false)).await;
    // Followed anew by the same page, what was done stays done.
    test.talks.follows(new);
    test.talks.page_asks(new, holds(1, true)).unwrap();
    let listens = json!([{ "at": 3, "what": "listen", "how": "held" }]);
    test.talks.page_asks(new, asked(listens)).unwrap();
    until("listening so", || {
        (test.view().listens == Listening::Held).then_some(())
    })
    .await;
    assert!(!test.view().is_held);
}

#[tokio::test(flavor = "multi_thread")]
async fn begun_again_it_listens_as_was_asked_for_now() {
    let (test, _peer) = Test::talking(&["Hi"]).await;
    let begins = |listens| {
        let start = Start {
            place: test.id,
            agent: "scout".to_owned(),
            listens,
            held: Vec::new(),
            speaker: None,
            may_send: false,
            in_more: false,
            when: BEGUN,
        };
        let never = |_, _, _| -> Result<Loaded> { unreachable!() };
        let way = place::way(&test.place);
        test.talks.start(start, way, || unreachable!(), never)
    };
    begins(Some(Listening::Held)).unwrap();
    let is_held = || test.view().listens == Listening::Held;
    until("being held", || is_held().then_some(())).await;
    begins(None).unwrap();
    test.talks.asks(Person::Mute(true)).unwrap();
    until("being muted", || {
        (test.view().microphone == Microphone::Muted).then_some(())
    })
    .await;
    assert!(is_held());
}

#[tokio::test(flavor = "multi_thread")]
async fn none_begins_until_the_last_is_let_go_of() {
    let mut test = Test::new();
    let lets_go = test.slow_to_go().await;
    test.talks.end(Ending::default());
    test.comes_to(Phase::Ended).await;
    for agent in ["scout", "ada"] {
        let refused = test.starts(agent, Vec::new(), &[]).unwrap_err();
        assert_eq!(refused.code, Refused::NotOver);
    }
    lets_go.send(()).unwrap();
    until("starting anew", || test.starts("ada", Vec::new(), &[]).ok()).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn what_couldnt_be_saved_is_saved_once_it_can_be() {
    let (test, peer) = Test::talking(&["How is the build?"]).await;
    test.files.is_full.store(true, Ordering::SeqCst);
    test.says().await;
    let id = test.sent(1).await;
    until("saying so", || test.view().notice).await;
    let is_kept = |m: &Outgoing| m.state == Standing::Kept;
    until("being kept", || test.view().messages.pop().filter(is_kept)).await;
    assert_eq!(test.saved(), []);
    test.files.is_full.store(false, Ordering::SeqCst);
    peer.say(delta(id, "It is ")).await;
    until("being saved", || (!test.saved().is_empty()).then_some(())).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn neither_the_page_nor_the_file_is_given_all_that_was_ever_kept() {
    let mut test = Test::new();
    let kept = |n: usize| Outgoing {
        state: Standing::Kept,
        tried: true,
        ..typed(&n.to_string())
    };
    test.starts("scout", (0..30).map(kept).collect(), &[])
        .unwrap();
    until("the last few", || {
        (test.view().messages.len() == KEPT_SHOWN).then_some(())
    })
    .await;
    assert_eq!(test.saved().len(), KEPT_SHOWN);
}

#[test]
fn of_what_was_kept_only_the_last_are_told_of() {
    let with = |text: &str, state| Outgoing {
        state,
        ..typed(text)
    };
    let mut all: Vec<_> = (0..30)
        .map(|n| with(&n.to_string(), Standing::Kept))
        .collect();
    all.insert(0, with("theirs", Standing::Refused));
    all.push(with("waits", Standing::Waiting));
    let left: Vec<_> = that_matter(all).into_iter().map(|m| m.text).collect();
    let kept = (20..30).map(|n| n.to_string());
    let expected: Vec<_> = ["theirs".to_owned()]
        .into_iter()
        .chain(kept)
        .chain(["waits".to_owned()])
        .collect();
    assert_eq!(left, expected);
}
