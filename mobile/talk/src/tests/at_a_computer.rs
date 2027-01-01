//! Against a computer that says what its hub does: the frames, and their
//! order, are those of `desk_phones::listen` and of its tests there.

use std::time::Duration;

use desk_mobile_core::Why;
use serde_json::{Value, json};
use tokio::time::{Instant, sleep};
use uuid::Uuid;

use crate::place::{LONG_AGO, Meets, Peer, Phone, plain, sentences, settle, stood, typed};
use crate::{Asked, By, End, Event, OnScreen, Outgoing, Standing, Step};

const STOP: &str = "POST /api/desk/dm/scout/stop";
const LISTEN: &str = "/api/desk/dm/scout/listen";

/// A connection to what a Desk tells a phone, which offers to tell the turns.
async fn signals(phone: &mut Phone) -> Peer {
    let peer = phone.line().await;
    peer.say(json!({ "type": "hello", "features": ["desk.phone", "desk.phone_listen"] }))
        .await;
    peer
}

async fn listens(phone: &mut Phone, messages: Value) -> Peer {
    let peer = phone.line().await;
    let features = json!(["desk.phone_listen"]);
    let rest = json!({ "features": features, "messages": messages });
    peer.say(frame("connected", rest)).await;
    peer
}

async fn opened(phone: &mut Phone, messages: Value) -> Peer {
    signals(phone).await;
    listens(phone, messages).await
}

async fn connected() -> (Phone, Peer) {
    let mut phone = Phone::at(false);
    let peer = opened(&mut phone, json!([])).await;
    assert_eq!(phone.told().await, [Event::Connected]);
    (phone, peer)
}

/// One that was asked `text`, which its agent has.
async fn asked(text: &str) -> (Phone, Peer, Uuid) {
    let (mut phone, peer) = connected().await;
    let id = phone.say(text);
    phone.until(&Event::Kept { id }).await;
    (phone, peer, id)
}

fn with(mut frame: Value, rest: Value) -> Value {
    let rest = rest.as_object().unwrap().clone();
    frame.as_object_mut().unwrap().extend(rest);
    frame
}

/// As every frame is; only what carries the agent's words is `speakable`.
fn frame(kind: &str, rest: Value) -> Value {
    let whole = json!({ "type": kind, "content": "", "session_id": "s", "speakable": false });
    with(whole, rest)
}

/// Of the turn that the message `of` began.
fn turn(kind: &str, of: Uuid, rest: Value) -> Value {
    with(frame(kind, json!({ "turn_ref": of, "id": "r" })), rest)
}

fn delta(of: Uuid, text: &str) -> Value {
    let rest = json!({ "content": text, "speakable": true, "answer": true });
    turn("stream_delta", of, rest)
}

fn snapshot(of: Uuid, answers: &[Uuid], text: &str) -> Value {
    let rest = json!({ "text": text, "status": "writing", "answers": answers });
    turn("turn_snapshot", of, rest)
}

fn turn_end(of: Uuid, answers: &[Uuid]) -> Value {
    turn("turn_end", of, json!({ "answers": answers }))
}

/// What a boss tells the person in answer to `answers`.
fn tells(row: &str, answers: &[Uuid], text: &str) -> Value {
    let rest = json!({ "id": row, "content": text, "speakable": true, "answer": true, "answers": answers });
    frame("message", rest)
}

/// What an agent says beside its answer.
fn aside(row: &str, kind: &str, answers: &[Uuid], text: &str) -> Value {
    let rest =
        json!({ "id": row, "content": text, "speakable": true, "kind": kind, "answers": answers });
    frame("message", rest)
}

fn replied(id: Uuid, state: &str, replies: &[&str]) -> Value {
    with(stood(&id, state, true), json!({ "replies": replies }))
}

fn held(id: Uuid, by: &str, why: &str) -> Value {
    with(stood(&id, "held", true), json!({ "by": by, "why": why }))
}

fn now(stood: Value) -> Value {
    with(frame("message_state", json!({})), stood)
}

fn stopped(stood: Value) -> Meets {
    Meets::Answer(200, json!({ "stopped": true, "message": stood }))
}

fn row(id: &str, text: &str) -> Value {
    json!({ "id": id, "from": "agent", "text": text, "mark": null })
}

async fn says(peer: &Peer, frames: impl IntoIterator<Item = Value>) {
    for frame in frames {
        peer.say(frame).await;
    }
}

fn sentence(id: Uuid, text: &str) -> Event {
    Event::Sentence {
        id: Some(id),
        text: text.into(),
    }
}

fn beside(text: &str) -> Event {
    Event::Sentence {
        id: None,
        text: text.into(),
    }
}

fn ended(id: Uuid, how: End) -> Event {
    Event::Ended { id, how }
}

fn paused(id: Uuid, by: Option<By>, why: &str) -> Event {
    let why = why.into();
    Event::Paused { id, by, why }
}

#[tokio::test(start_paused = true)]
async fn an_answer_is_said_as_it_is_written_and_ends_with_its_turn() {
    let (mut phone, peer) = connected().await;
    let id = phone.say("How is the build?");
    assert_eq!(plain(phone.told().await), [Event::Kept { id }]);
    let said = phone.place.asked("POST /api/desk/dm/scout/say");
    let body = json!({ "id": id, "text": "How is the build?", "spoken": true });
    assert_eq!((said.len(), &said[0].body), (1, &body));
    says(
        &peer,
        [
            frame("user_message", json!({ "content": "How is the build?" })),
            turn("typing", id, json!({})),
            turn("tool_start", id, json!({ "content": "exec.run" })),
            turn("stream_start", id, json!({})),
            delta(id, "It is all green. Nothing"),
        ],
    )
    .await;
    let told = phone.told().await;
    let timed = |event: &Event| matches!(event, Event::Timed { step: Step::FirstSentence, after, .. } if after.as_secs() == 0);
    assert!(told.iter().any(timed), "{told:?}");
    let doing = "exec.run".into();
    assert_eq!(
        plain(told),
        [Event::Working { doing }, sentence(id, "It is all green.")]
    );
    let next = typed("And the tests?");
    phone.talk.typed(next.clone());
    says(
        &peer,
        [
            delta(id, " waits.\n```\nok\n```\n"),
            turn("stream_end", id, json!({})),
        ],
    )
    .await;
    settle().await;
    assert_eq!(phone.place.said(), [id]);
    says(&peer, [turn_end(id, &[id])]).await;
    assert_eq!(
        plain(phone.told().await),
        [
            sentence(id, "Nothing waits."),
            sentence(id, "There's code in the chat."),
            ended(id, End::Whole),
            Event::Kept { id: next.id }
        ]
    );
    let said = phone.place.asked("POST /api/desk/dm/scout/say");
    assert_eq!(
        said[1].body,
        json!({ "id": next.id, "text": "And the tests?" })
    );
    says(&peer, [now(replied(id, "answered", &["r"]))]).await;
    assert_eq!(phone.told().await, []);
    assert!(phone.place.asked("GET /api/desk/conversations").is_empty());
}

#[tokio::test(start_paused = true)]
async fn an_older_desk_is_to_be_updated_and_nothing_goes_to_it() {
    let mut phone = Phone::at(false);
    let peer = phone.line().await;
    let hello = json!({ "type": "hello", "features": ["desk.phone"] });
    says(
        &peer,
        [
            hello.clone(),
            hello.clone(),
            json!({ "type": "floor_changed" }),
        ],
    )
    .await;
    let id = phone.say("Hello there");
    let waits = typed("Hello");
    phone.talk.typed(waits.clone());
    let told = phone.until(&Event::NotSent { id }).await;
    assert_eq!(told, [Event::UpdateDesk, Event::NotSent { id }]);
    drop(peer);
    let peer = phone.line().await;
    says(&peer, [hello]).await;
    assert_eq!(phone.told().await, []);
    assert_eq!(phone.place.dialed(), ["/ws/desk"; 2]);
    assert!(phone.place.said().is_empty());
    drop(peer);
    let _peer = opened(&mut phone, json!([])).await;
    phone.until(&Event::Kept { id: waits.id }).await;
}

#[tokio::test(start_paused = true)]
async fn a_turn_goes_on_where_it_was_once_the_phone_is_back() {
    let (mut phone, peer, id) = asked("Tell me all").await;
    says(
        &peer,
        [
            turn("stream_start", id, json!({})),
            delta(id, "It is long. And it"),
        ],
    )
    .await;
    settle().await;
    drop(peer);
    let peer = listens(&mut phone, json!([replied(id, "answering", &[])])).await;
    let dialed = phone.place.dialed();
    assert_eq!(dialed[2..], [format!("{LISTEN}?messages={id}")]);
    says(
        &peer,
        [
            snapshot(id, &[id], "It is long. And it goes on. For"),
            delta(id, " a while."),
            turn_end(id, &[id]),
        ],
    )
    .await;
    let told = plain(phone.told().await);
    assert_eq!(
        told,
        [
            sentence(id, "It is long."),
            Event::Lost,
            Event::Connected,
            sentence(id, "And it goes on."),
            sentence(id, "For a while."),
            ended(id, End::Whole)
        ]
    );
}

#[tokio::test(start_paused = true)]
async fn what_a_turn_came_to_while_the_phone_was_away_is_said_from_where_it_was() {
    let (mut phone, peer, id) = asked("Tell me all").await;
    says(
        &peer,
        [
            turn("stream_start", id, json!({})),
            delta(id, "It is long. And it"),
        ],
    )
    .await;
    settle().await;
    drop(peer);
    phone.place.keeps(row("before", "This was said before."));
    phone.place.keeps(row("r", "It is long. And it is over."));
    let next = phone.say("And then?");
    let peer = listens(&mut phone, json!([replied(id, "answered", &["r"])])).await;
    let told = phone.until(&Event::Kept { id: next }).await;
    assert_eq!(sentences(&told), ["It is long.", "And it is over."]);
    assert!(told.contains(&ended(id, End::Whole)));
    says(&peer, [now(replied(id, "answered", &["r"]))]).await;
    assert_eq!(plain(phone.told().await), []);
}

#[tokio::test(start_paused = true)]
async fn what_was_answered_before_the_conversation_isnt_said_and_holds_nothing_up() {
    let held = Outgoing {
        state: Standing::Held,
        tried: true,
        ..typed("Held")
    };
    let mut phone = Phone::with(false, vec![held.clone()], |place| {
        place.keeps(row("r", "This was said before."));
        place.keeps(row("page", "This was for the page."));
    });
    let next = phone.say("Now what?");
    let messages = json!([
        replied(held.id, "answered", &["r"]),
        replied(Uuid::new_v4(), "answered", &["page"]),
    ]);
    let _peer = opened(&mut phone, messages).await;
    let told = phone.told().await;
    assert_eq!(sentences(&told), Vec::<&str>::new());
    assert!(told.contains(&Event::Kept { id: held.id }), "{told:?}");
    assert!(told.contains(&Event::Kept { id: next }), "{told:?}");
    assert_eq!(phone.place.said(), [next]);
    let dialed = phone.place.dialed();
    assert_eq!(dialed[1], format!("{LISTEN}?messages={}", held.id));
}

#[tokio::test(start_paused = true)]
async fn what_the_computer_cant_tell_of_the_messages_ends_nothing() {
    let (mut phone, peer, id) = asked("Tell me all").await;
    says(&peer, [turn("stream_start", id, json!({}))]).await;
    settle().await;
    drop(peer);
    let peer = phone.line().await;
    says(&peer, [frame("connected", json!({}))]).await;
    let next = phone.say("And then?");
    settle().await;
    assert_eq!(phone.place.said(), [id]);
    sleep(Duration::from_secs(9)).await;
    let peer = listens(&mut phone, json!([])).await;
    phone.until(&ended(id, End::Partial)).await;
    phone.until(&Event::Kept { id: next }).await;
    drop(peer);
}

#[tokio::test(start_paused = true)]
async fn one_nothing_is_told_of_is_asked_after() {
    let (mut phone, _peer, id) = asked("How is it?").await;
    let began = Instant::now();
    phone.place.keeps(row("r", "It is all green."));
    let _peer = listens(&mut phone, json!([replied(id, "answered", &["r"])])).await;
    let waited = began.elapsed().as_secs();
    assert!((9..=11).contains(&waited), "{waited}");
    let told = phone.until(&ended(id, End::Whole)).await;
    assert_eq!(sentences(&told), ["It is all green."]);
}

#[tokio::test(start_paused = true)]
async fn a_boss_is_heard_by_what_it_tells_and_not_by_its_notes() {
    let (mut phone, peer, id) = asked("Is it out?").await;
    says(
        &peer,
        [
            now(stood(&id, "waiting", true)),
            now(stood(&id, "answering", true)),
            frame("stream_start", json!({})),
            frame("stream_delta", json!({ "content": "I will look. " })),
            frame("turn_alive", json!({ "answers": [id] })),
            frame("tool_start", json!({ "content": "crew.look" })),
            aside("m1", "quick_reply", &[id], "On it now."),
            frame(
                "message",
                json!({ "id": "n", "content": "Looked at it.", "answers": [id], "answer": true }),
            ),
            aside("o", "note", &[id], "Looked at it again."),
        ],
    )
    .await;
    let doing = "crew.look".into();
    assert_eq!(
        plain(phone.told().await),
        [
            Event::Busy { id },
            Event::Working { doing },
            beside("On it now.")
        ]
    );
    let next = phone.say("And the docs?");
    says(&peer, [tells("m2", &[id], "It is out.")]).await;
    assert_eq!(
        plain(phone.told().await),
        [
            sentence(id, "It is out."),
            ended(id, End::Whole),
            Event::Kept { id: next }
        ]
    );
    says(
        &peer,
        [
            now(replied(id, "answering", &["m2"])),
            aside("m3", "update", &[id], "It is tagged too."),
            tells("m4", &[id], "The notes are out as well."),
            tells("m4", &[id], "The notes are out as well."),
            tells("m5", &[next], "The docs are out."),
            frame("turn_end", json!({ "answers": [id, next] })),
            now(replied(id, "answered", &["m2", "m4"])),
        ],
    )
    .await;
    assert_eq!(
        plain(phone.told().await),
        [
            beside("It is tagged too."),
            sentence(id, "The notes are out as well."),
            sentence(next, "The docs are out."),
            ended(next, End::Whole)
        ]
    );
    assert!(phone.place.asked("GET /api/desk/conversations").is_empty());
}

#[tokio::test(start_paused = true)]
async fn what_a_boss_told_while_the_phone_was_away_ends_what_it_works_on_still() {
    let (mut phone, peer, id) = asked("Is it out?").await;
    says(&peer, [frame("turn_alive", json!({ "answers": [id] }))]).await;
    settle().await;
    drop(peer);
    phone.place.keeps(row("m", "It is out."));
    let peer = listens(&mut phone, json!([replied(id, "answering", &["m"])])).await;
    let told = phone.until(&ended(id, End::Whole)).await;
    assert_eq!(sentences(&told), ["It is out."]);
    says(&peer, [tells("m", &[id], "It is out.")]).await;
    assert_eq!(plain(phone.told().await), []);
}

#[tokio::test(start_paused = true)]
async fn an_answer_heard_as_it_is_looked_for_is_said_once() {
    let (mut phone, peer, id) = asked("Is it out?").await;
    says(
        &peer,
        [
            now(replied(id, "answering", &["m"])),
            tells("m", &[id], "It is out."),
        ],
    )
    .await;
    phone.place.keeps(row("m", "It is out."));
    let told = phone.told().await;
    assert_eq!(sentences(&told), ["It is out."]);
    assert_eq!(
        told.iter()
            .filter(|event| matches!(event, Event::Ended { .. }))
            .count(),
        1
    );
}

#[tokio::test(start_paused = true)]
async fn a_message_that_joins_a_turn_is_answered_by_what_comes_after() {
    let (mut phone, peer) = connected().await;
    let theirs = Uuid::new_v4();
    says(
        &peer,
        [
            snapshot(theirs, &[theirs], "This is for the desk."),
            delta(theirs, " And this. "),
        ],
    )
    .await;
    let id = phone.say("And the tests?");
    settle().await;
    says(
        &peer,
        [
            snapshot(theirs, &[theirs, id], "This is for the desk. And this. "),
            delta(theirs, "The tests are green too."),
            turn_end(theirs, &[theirs, id]),
        ],
    )
    .await;
    assert_eq!(
        plain(phone.told().await),
        [
            Event::Kept { id },
            sentence(id, "The tests are green too."),
            ended(id, End::Whole)
        ]
    );
}

#[tokio::test(start_paused = true)]
async fn anothers_turn_is_neither_said_nor_the_end_of_ours() {
    let (mut phone, peer, id) = asked("How is it?").await;
    let theirs = Uuid::new_v4();
    says(
        &peer,
        [
            now(stood(&id, "waiting", true)),
            turn("stream_start", theirs, json!({ "id": "t" })),
            with(delta(theirs, "This is for the desk."), json!({ "id": "t" })),
            tells("u", &[theirs], "This is for the desk too."),
            turn(
                "turn_end",
                theirs,
                json!({ "id": "t", "answers": [theirs] }),
            ),
        ],
    )
    .await;
    assert_eq!(plain(phone.told().await), [Event::Busy { id }]);
    says(
        &peer,
        [
            turn("stream_start", id, json!({})),
            delta(id, "It is green."),
            turn_end(id, &[]),
        ],
    )
    .await;
    assert_eq!(
        plain(phone.told().await),
        [sentence(id, "It is green."), ended(id, End::Whole)]
    );
}

#[tokio::test(start_paused = true)]
async fn an_interruption_stops_the_message_by_its_id_before_anything_else_goes() {
    let (mut phone, peer, first) = asked("Tell me all").await;
    says(
        &peer,
        [
            turn("stream_start", first, json!({})),
            delta(first, "It is long. "),
        ],
    )
    .await;
    settle().await;
    phone.place.next_stop(Meets::Lost);
    phone.talk.stop();
    let second = phone.say("Just the end");
    settle().await;
    assert_eq!(phone.place.said(), [first]);
    says(
        &peer,
        [
            delta(first, "Very long. "),
            tells("w", &[first], "Still on it."),
            turn_end(first, &[first]),
        ],
    )
    .await;
    let told = phone.until(&Event::Kept { id: second }).await;
    assert_eq!(sentences(&told), ["It is long."]);
    assert!(told.contains(&Event::Stopped { id: first }));
    let stops = phone.place.asked(STOP);
    assert_eq!(stops.len(), 2);
    assert_eq!(stops[1].what, format!("{STOP}/{first}"));
    assert_eq!(stops[1].body, Value::Null);
    says(&peer, [now(replied(first, "stopped", &["r", "w"]))]).await;
    let of_second = |frame| with(frame, json!({ "id": "r2" }));
    let end = of_second(turn_end(second, &[second]));
    says(&peer, [of_second(delta(second, "It ended well.")), end]).await;
    let told = phone.until(&ended(second, End::Whole)).await;
    assert_eq!(sentences(&told), ["It ended well."]);
}

#[tokio::test(start_paused = true)]
async fn words_wait_three_seconds_for_a_stop_and_no_longer() {
    let (mut phone, peer, first) = asked("Tell me all").await;
    says(
        &peer,
        [
            turn("stream_start", first, json!({})),
            delta(first, "It is long. "),
        ],
    )
    .await;
    settle().await;
    phone.place.next_stop(Meets::Never);
    phone.talk.stop();
    let began = Instant::now();
    let second = phone.say("Just the end");
    let told = phone.until(&Event::Kept { id: second }).await;
    assert_eq!(began.elapsed().as_secs(), 3);
    assert_eq!(phone.place.given_up(), 0);
    assert!(told.contains(&Event::NotStopped { id: first }));
    says(
        &peer,
        [
            delta(first, "Very long. "),
            snapshot(first, &[first, second], "It is long. Very long. "),
            delta(first, "It ends well."),
            turn_end(first, &[first, second]),
        ],
    )
    .await;
    let told = phone.until(&ended(second, End::Whole)).await;
    assert_eq!(sentences(&told), ["It ends well."]);
}

#[tokio::test(start_paused = true)]
async fn a_stop_is_asked_for_until_it_comes_to_something_and_less_often_once_nothing_waits() {
    let (mut phone, _peer, id) = asked("Do a big thing").await;
    for _ in 0..5 {
        phone.place.next_stop(Meets::Answer(503, Value::Null));
    }
    phone.talk.stop();
    let began = Instant::now();
    let told = plain(phone.until(&Event::Stopped { id }).await);
    assert_eq!(told, [Event::NotStopped { id }, Event::Stopped { id }]);
    assert_eq!(began.elapsed().as_secs(), 3 + 2 * 5);
    assert_eq!(phone.place.asked(STOP).len(), 6);
    sleep(Duration::from_secs(60)).await;
    assert_eq!(phone.place.asked(STOP).len(), 6);
}

#[tokio::test(start_paused = true)]
async fn a_stop_the_computer_wont_take_holds_nothing_up() {
    let (mut phone, _peer, id) = asked("Do a big thing").await;
    phone.place.next_stop(Meets::Answer(400, Value::Null));
    phone.talk.stop();
    let next = phone.say("Another");
    let told = plain(phone.told().await);
    assert_eq!(told, [Event::NotStopped { id }, Event::Kept { id: next }]);
}

#[tokio::test(start_paused = true)]
async fn a_stop_given_while_the_line_is_down_holds_words_three_seconds_once_it_is_back() {
    let (mut phone, peer, id) = asked("Do a big thing").await;
    phone.place.connects(Err(Why::NeverLeft));
    drop(peer);
    settle().await;
    for _ in 0..20 {
        phone.place.next_stop(Meets::NeverLeaves);
    }
    phone.talk.stop();
    sleep(Duration::from_secs(8)).await;
    phone.place.connects(Ok(()));
    let _peer = listens(&mut phone, json!([replied(id, "answering", &[])])).await;
    let began = Instant::now();
    let next = phone.say("Another");
    phone.until(&Event::Kept { id: next }).await;
    assert_eq!(began.elapsed().as_secs(), 3);
}

#[tokio::test(start_paused = true)]
async fn a_boss_that_was_stopped_waits_and_holds_no_new_words_up() {
    let (mut phone, peer, first) = asked("Fix the build").await;
    says(&peer, [frame("turn_alive", json!({ "answers": [first] }))]).await;
    settle().await;
    let why = "You stopped it.";
    phone.place.next_stop(stopped(held(first, "person", why)));
    phone.talk.stop();
    assert_eq!(
        plain(phone.told().await),
        [paused(first, Some(By::Person), why)]
    );
    says(
        &peer,
        [
            now(stood(&first, "answering", true)),
            now(held(first, "person", why)),
            tells("late", &[first], "I was at it."),
        ],
    )
    .await;
    assert_eq!(phone.told().await, []);
    let next = phone.say("Go on, but slowly");
    assert_eq!(plain(phone.told().await), [Event::Kept { id: next }]);
    says(
        &peer,
        [
            now(stood(&first, "answering", true)),
            now(stood(&next, "answering", true)),
            tells("m", &[first, next], "Slowly, then."),
        ],
    )
    .await;
    assert_eq!(
        plain(phone.told().await),
        [sentence(next, "Slowly, then."), ended(next, End::Whole)]
    );
}

#[tokio::test(start_paused = true)]
async fn a_stopped_boss_that_goes_on_later_is_heard_again() {
    let (mut phone, peer, id) = asked("Fix the build").await;
    phone
        .place
        .next_stop(stopped(held(id, "person", "You stopped it.")));
    phone.talk.stop();
    settle().await;
    says(&peer, [tells("early", &[id], "I was at it.")]).await;
    sleep(Duration::from_secs(30)).await;
    phone.told().await;
    phone.place.keeps(row("early", "I was at it."));
    says(
        &peer,
        [
            now(stood(&id, "waiting", true)),
            now(replied(id, "answering", &["early"])),
        ],
    )
    .await;
    let told = plain(phone.told().await);
    assert_eq!(
        told,
        [
            Event::Resumed { id },
            Event::Busy { id },
            sentence(id, "I was at it."),
            ended(id, End::Whole)
        ]
    );
    says(&peer, [tells("m", &[id], "The build is fixed.")]).await;
    assert_eq!(sentences(&phone.told().await), ["The build is fixed."]);
}

#[tokio::test(start_paused = true)]
async fn an_answer_to_a_stopped_boss_that_was_resumed_at_once_is_found_later() {
    let (mut phone, peer, id) = asked("Fix the build").await;
    phone
        .place
        .next_stop(stopped(held(id, "person", "You stopped it.")));
    phone.talk.stop();
    settle().await;
    phone.place.keeps(row("m", "The build is fixed."));
    says(
        &peer,
        [
            now(stood(&id, "answering", true)),
            tells("m", &[id], "The build is fixed."),
            now(replied(id, "answered", &["m"])),
        ],
    )
    .await;
    assert_eq!(sentences(&phone.told().await), ["The build is fixed."]);
}

#[tokio::test(start_paused = true)]
async fn a_stop_that_took_after_words_went_is_told() {
    let (mut phone, _peer, first) = asked("Fix the build").await;
    let why = "You stopped it.";
    let is_held = json!({ "stopped": true, "message": held(first, "person", why) });
    let late = Meets::Late(Duration::from_secs(5), 200, is_held);
    phone.place.next_stop(late);
    phone.talk.stop();
    let next = phone.say("Another");
    phone.until(&Event::Kept { id: next }).await;
    let is_paused = paused(first, Some(By::Person), why);
    let told = plain(phone.until(&is_paused).await);
    assert_eq!(told, [is_paused]);
    assert_eq!(phone.place.asked(STOP).len(), 1);
}

#[tokio::test(start_paused = true)]
async fn one_whose_desk_was_stopped_says_so_and_holds_nothing_up() {
    let (mut phone, peer) = connected().await;
    let why = "You stopped it. Resume it in Desk on your computer.";
    let held_there = Meets::Answer(200, json!({ "kept": true, "paused": why }));
    phone.place.next_say(held_there);
    let id = phone.say("Go on");
    let next = phone.say("Please");
    assert_eq!(
        plain(phone.told().await),
        [
            Event::Kept { id },
            paused(id, None, why),
            Event::Kept { id: next }
        ]
    );
    says(&peer, [now(held(id, "person", why))]).await;
    says(&peer, [now(held(next, "hub", "It is at its limit."))]).await;
    assert_eq!(
        plain(phone.told().await),
        [paused(next, Some(By::Hub), "It is at its limit.")]
    );
    says(&peer, [tells("m", &[id, next], "Here I am.")]).await;
    assert_eq!(sentences(&phone.told().await), ["Here I am."]);
}

#[tokio::test(start_paused = true)]
async fn one_stopped_before_the_agent_had_it_is_no_more() {
    let (mut phone, _peer) = connected().await;
    phone.place.next_say(Meets::Never);
    let id = phone.say("Do it now");
    settle().await;
    phone.place.next_stop(stopped(stood(&id, "stopped", false)));
    phone.talk.stop();
    assert_eq!(phone.told().await, [Event::Stopped { id }]);
    assert_eq!(phone.place.given_up(), 1);

    let told = Meets::Answer(200, json!({ "kept": false, "stopped": true }));
    phone.place.next_say(told);
    let id = phone.say("And this");
    phone.until(&Event::Stopped { id }).await;
    sleep(Duration::from_secs(60)).await;
    assert_eq!(phone.place.said().len(), 2);
    assert_eq!(phone.talk.close().await, []);
}

#[tokio::test(start_paused = true)]
async fn one_stopped_on_its_way_that_arrived_is_kept() {
    let (mut phone, _peer) = connected().await;
    phone.place.next_say(Meets::Lost);
    let id = phone.say("Do it now");
    settle().await;
    phone.talk.stop();
    assert_eq!(
        phone.told().await,
        [Event::Kept { id }, Event::Stopped { id }]
    );
    assert_eq!(phone.talk.close().await[0].state, Standing::Kept);
}

#[tokio::test(start_paused = true)]
async fn one_that_hadnt_left_is_said_after_an_interruption() {
    let (mut phone, _peer) = connected().await;
    phone.place.next_say(Meets::NeverLeaves);
    let id = phone.say("Do it now");
    settle().await;
    phone.talk.stop();
    phone.until(&Event::Kept { id }).await;
    assert!(phone.place.asked(STOP).is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_turn_that_failed_says_why_once() {
    let why = "The agent couldn't finish its answer.";
    let (mut phone, peer, id) = asked("Do it now").await;
    let failed = with(stood(&id, "failed", true), json!({ "by": "hub" }));
    says(
        &peer,
        [
            turn("error", id, json!({ "content": why })),
            turn_end(id, &[id]),
            now(failed.clone()),
        ],
    )
    .await;
    let failure = |id, why: &str| Event::Failed {
        id,
        why: why.into(),
    };
    assert_eq!(plain(phone.told().await), [failure(id, why)]);

    let id = phone.say("And this");
    phone.told().await;
    let another = Uuid::new_v4();
    let failed = with(failed, json!({ "id": id }));
    let error = |of| turn("error", of, json!({ "content": why }));
    says(&peer, [error(id), now(failed.clone())]).await;
    assert_eq!(plain(phone.told().await), [failure(id, why)]);

    let id = phone.say("Again");
    phone.told().await;
    let failed = with(failed, json!({ "id": id }));
    says(&peer, [error(another)]).await;
    says(
        &peer,
        [
            turn("stream_start", id, json!({})),
            delta(id, "I am on it."),
            turn_end(id, &[id]),
            now(failed.clone()),
            now(failed),
        ],
    )
    .await;
    assert_eq!(
        plain(phone.told().await),
        [
            sentence(id, "I am on it."),
            ended(id, End::Whole),
            failure(id, "The agent couldn’t finish its answer.")
        ]
    );
}

#[tokio::test(start_paused = true)]
async fn a_turn_that_says_nothing_is_over() {
    let (mut phone, peer, id) = asked("Get it done").await;
    let next = phone.say("Thanks");
    says(&peer, [turn_end(id, &[id])]).await;
    let told = phone.until(&Event::Kept { id: next }).await;
    assert!(told.contains(&ended(id, End::Later)), "{told:?}");
    says(&peer, [now(stood(&next, "unanswered", true))]).await;
    assert_eq!(plain(phone.told().await), [ended(next, End::Later)]);
}

#[tokio::test(start_paused = true)]
async fn an_answer_of_a_turn_that_wasnt_heard_is_read() {
    let (mut phone, peer, id) = asked("How is it?").await;
    phone.place.keeps(row("r", "It is all green."));
    says(&peer, [turn_end(id, &[id])]).await;
    let told = phone.until(&ended(id, End::Whole)).await;
    assert_eq!(sentences(&told), ["It is all green."]);
}

#[tokio::test(start_paused = true)]
async fn after_some_was_missed_a_turn_is_heard_again_from_where_it_was() {
    let (mut phone, peer, id) = asked("Tell me all").await;
    let missed = frame(
        "resync",
        json!({ "messages": [replied(id, "answering", &[])] }),
    );
    says(
        &peer,
        [
            turn("stream_start", id, json!({})),
            delta(id, "One is done. Two"),
            missed.clone(),
            delta(id, " four is done."),
            snapshot(id, &[id], "One is done. Two is done. Three is done. "),
            missed,
            delta(id, " six is done."),
        ],
    )
    .await;
    assert_eq!(
        sentences(&phone.told().await),
        ["One is done.", "Two is done.", "Three is done."]
    );
    phone.place.keeps(row(
        "r",
        "One is done. Two is done. Three is done. That is all.",
    ));
    says(&peer, [turn_end(id, &[id])]).await;
    let told = phone.until(&ended(id, End::Whole)).await;
    assert_eq!(sentences(&told), ["That is all."]);
}

#[tokio::test(start_paused = true)]
async fn an_answer_that_cant_be_had_holds_nothing_up() {
    for unread in [Some(403), Some(503), None] {
        let (mut phone, peer, id) = asked("How is it?").await;
        phone.place.is_unread(unread);
        let is_told = unread != Some(503);
        let began = Instant::now();
        let next = phone.say("And then?");
        says(&peer, [now(replied(id, "answered", &["gone"]))]).await;
        let told = phone.until(&Event::Kept { id: next }).await;
        assert!(told.contains(&ended(id, End::Partial)), "{told:?}");
        let within = Duration::from_secs(if is_told { 1 } else { 21 });
        assert!(began.elapsed() <= within);
    }
}

#[tokio::test(start_paused = true)]
async fn an_interruption_leaves_what_was_missed_unsaid() {
    let (mut phone, peer, id) = asked("How is it?").await;
    phone.place.is_unread(Some(503));
    says(&peer, [now(replied(id, "answered", &["r"]))]).await;
    settle().await;
    let answered = replied(id, "answered", &["r"]);
    let nothing = json!({ "stopped": false, "message": answered });
    phone.place.next_stop(Meets::Answer(200, nothing));
    phone.talk.stop();
    phone.place.is_unread(None);
    phone.place.keeps(row("r", "It is all green."));
    let next = phone.say("Another");
    let told = phone.until(&Event::Kept { id: next }).await;
    assert!(told.contains(&Event::Stopped { id }));
    sleep(Duration::from_secs(10)).await;
    assert_eq!(sentences(&phone.told().await), Vec::<&str>::new());
}

#[tokio::test(start_paused = true)]
async fn an_agent_the_phone_may_not_hear_is_tried_again_by_itself_and_soon_once_something_changed()
{
    let (mut phone, peer) = connected().await;
    peer.closes(1008);
    let signalled = signals(&mut phone).await;
    assert_eq!(phone.told().await, [Event::Lost, Event::MayNotHear]);
    sleep(Duration::from_secs(50)).await;
    assert_eq!(phone.place.dialed().len(), 3);
    phone.place.connects(Err(Why::Refused));
    sleep(Duration::from_secs(10)).await;
    assert_eq!(phone.place.dialed()[3..], [LISTEN]);
    drop(signalled);
    phone.place.connects(Ok(()));
    let signalled = signals(&mut phone).await;
    assert_eq!(phone.told().await, []);

    let changed = || json!({ "type": "floor_changed" });
    for _ in 0..20 {
        says(&signalled, [changed()]).await;
        sleep(Duration::from_millis(500)).await;
    }
    assert_eq!(phone.place.dialed().len(), 5);
    let began = Instant::now();
    let peer = listens(&mut phone, json!([])).await;
    assert!(began.elapsed() <= Duration::from_secs(5));
    assert_eq!(phone.told().await, [Event::Connected]);

    peer.closes(1013);
    let peer = listens(&mut phone, json!([])).await;
    assert_eq!(phone.place.dialed()[6..], [LISTEN]);
    phone.told().await;

    peer.closes(1008);
    let signalled = signals(&mut phone).await;
    assert_eq!(phone.told().await, [Event::Lost, Event::MayNotHear]);
    let began = Instant::now();
    drop(signalled);
    let _signalled = signals(&mut phone).await;
    let peer = listens(&mut phone, json!([])).await;
    assert!(began.elapsed() <= Duration::from_secs(16));
    assert_eq!(phone.told().await, [Event::Connected]);

    peer.closes(1008);
    let _signalled = signals(&mut phone).await;
    phone.told().await;
    sleep(Duration::from_secs(20)).await;
    let before = phone.place.dialed().len();
    phone.talk.wake();
    settle().await;
    assert_eq!(phone.place.dialed()[before..], [LISTEN]);
}

#[tokio::test(start_paused = true)]
async fn a_computer_that_removed_the_phone_refuses_it() {
    let (mut phone, peer) = connected().await;
    phone.place.connects(Err(Why::Refused));
    peer.closes(1008);
    settle().await;
    let id = phone.say("Hello there");
    let told = phone.until(&Event::NotSent { id }).await;
    assert_eq!(
        told,
        [Event::Lost, Event::RefusesPhone, Event::NotSent { id }]
    );
}

#[tokio::test(start_paused = true)]
async fn what_waits_for_the_person_is_told_of_once() {
    let (mut phone, peer) = connected().await;
    let allows = frame(
        "permission_prompt",
        json!({ "request_id": "a", "tool_name": "exec.run" }),
    );
    let connect = json!({ "kind": "chatgpt", "agent_id": "scout", "reason": "Scout runs on your account.", "resumes": true });
    let signs = frame("connect_prompt", json!({ "connect_prompt": connect }));
    says(&peer, [allows.clone(), allows, signs.clone(), signs]).await;
    let asks = |what, tool: Option<&str>, words: &str| Event::Asks {
        what,
        tool: tool.map(str::to_owned),
        words: OnScreen::new(words),
    };
    assert_eq!(
        phone.told().await,
        [
            asks(Asked::Approval, Some("exec.run"), "exec.run"),
            asks(Asked::SignIn, None, "Scout runs on your account.")
        ]
    );
}

#[tokio::test(start_paused = true)]
async fn a_message_the_computer_holds_is_asked_about_under_its_id() {
    let (mut phone, peer) = connected().await;
    phone.place.next_say(Meets::Late(
        Duration::from_secs(10),
        202,
        json!({ "kept": false }),
    ));
    for _ in 0..10 {
        let holds = Meets::Answer(202, json!({ "kept": false }));
        phone.place.next_say(holds);
    }
    let id = phone.say("When you can");
    says(&peer, [now(stood(&id, "waiting", false))]).await;
    assert_eq!(phone.told().await, [Event::Busy { id }]);
    let told = plain(phone.until(&Event::Kept { id }).await);
    assert_eq!(told, [Event::Kept { id }]);
    assert_eq!(phone.place.said(), [id; 12]);
}

#[tokio::test(start_paused = true)]
async fn one_known_to_be_kept_or_answered_is_asked_about_no_more() {
    let (mut phone, peer) = connected().await;
    phone.place.next_say(Meets::Never);
    let id = phone.say("Do it now");
    settle().await;
    says(&peer, [now(stood(&id, "answering", true))]).await;
    assert_eq!(plain(phone.told().await), [Event::Kept { id }]);
    assert_eq!(phone.place.given_up(), 1);
    says(&peer, [tells("m", &[id], "It is done.")]).await;
    phone.until(&ended(id, End::Whole)).await;

    phone.place.next_say(Meets::Never);
    let id = phone.say("And this");
    settle().await;
    says(
        &peer,
        [
            turn("stream_start", id, json!({})),
            delta(id, "This is done too. "),
        ],
    )
    .await;
    assert_eq!(sentences(&phone.told().await), ["This is done too."]);
    says(&peer, [turn_end(id, &[id])]).await;
    assert_eq!(
        plain(phone.told().await),
        [Event::Kept { id }, ended(id, End::Whole)]
    );
    assert_eq!(phone.place.given_up(), 2);
}

#[tokio::test(start_paused = true)]
async fn a_message_whose_answer_was_lost_goes_again_under_its_id() {
    let (mut phone, peer) = connected().await;
    phone.place.next_say(Meets::Lost);
    phone.place.next_say(Meets::Answer(503, Value::Null));
    phone.place.next_say(Meets::NeverLeaves);
    let id = phone.say("Do it now");
    settle().await;
    says(&peer, [now(stood(&id, "failed", false))]).await;
    let told = plain(phone.until(&Event::Kept { id }).await);
    assert_eq!(told, [Event::Kept { id }]);
    assert_eq!(phone.place.said(), [id; 4]);
}

#[tokio::test(start_paused = true)]
async fn a_message_that_doesnt_get_there_in_20_seconds_is_the_persons() {
    for (is_lost, was) in [(false, Standing::Refused), (true, Standing::Unsure)] {
        let (mut phone, _peer) = connected().await;
        for _ in 0..9 {
            phone.place.next_say(match is_lost {
                true => Meets::Lost,
                false => Meets::NeverLeaves,
            });
        }
        let began = Instant::now();
        let id = phone.say("Now or never");
        let last = match is_lost {
            true => Event::Unsure { id },
            false => Event::NotSent { id },
        };
        phone.until(&last).await;
        assert_eq!(began.elapsed().as_secs(), 20);
        let times = phone.place.said().len();
        sleep(Duration::from_secs(60)).await;
        assert_eq!(phone.place.said().len(), times);
        let outbox = phone.talk.close().await;
        assert_eq!((outbox[0].state, outbox[0].tried), (was, is_lost));
    }
}

#[tokio::test(start_paused = true)]
async fn one_that_may_be_there_when_the_connection_goes_is_unsure() {
    let (mut phone, peer) = connected().await;
    phone.place.next_say(Meets::Never);
    let id = phone.say("Do it now");
    settle().await;
    phone.place.connects(Err(Why::NeverLeft));
    drop(peer);
    let told = plain(phone.until(&Event::Unsure { id }).await);
    assert_eq!(told, [Event::Lost, Event::Unsure { id }]);
}

#[tokio::test(start_paused = true)]
async fn an_unsure_one_found_later_is_kept_and_its_answer_told() {
    let (mut phone, peer) = connected().await;
    phone.place.next_say(Meets::Never);
    let id = phone.say("Do it now");
    phone.until(&Event::Unsure { id }).await;
    assert_eq!(phone.place.given_up(), 1);
    drop(peer);
    phone.place.keeps(row("r", "It is all done now."));
    let _peer = listens(&mut phone, json!([replied(id, "answered", &["r"])])).await;
    let dialed = phone.place.dialed();
    assert_eq!(dialed[2], format!("{LISTEN}?messages={id}"));
    let told = plain(phone.told().await);
    assert_eq!(
        told[2..],
        [Event::Kept { id }, sentence(id, "It is all done now.")]
    );
    assert_eq!(phone.talk.close().await[0].state, Standing::Kept);
}

#[tokio::test(start_paused = true)]
async fn an_unsure_one_found_after_an_interruption_is_kept_and_not_said() {
    let (mut phone, peer) = connected().await;
    phone.place.next_say(Meets::Never);
    let first = phone.say("How is the build?");
    phone.until(&Event::Unsure { id: first }).await;
    phone.talk.stop();
    phone.place.keeps(row("r", "It is all green."));
    says(&peer, [now(replied(first, "answered", &["r"]))]).await;
    assert_eq!(plain(phone.told().await), [Event::Kept { id: first }]);
}

#[tokio::test(start_paused = true)]
async fn one_said_again_after_an_interruption_is_answered_aloud() {
    let (mut phone, peer) = connected().await;
    phone.place.next_say(Meets::Never);
    let id = phone.say("How is the build?");
    phone.until(&Event::Unsure { id }).await;
    phone.talk.stop();
    phone.talk.say(id, "How is the build?");
    phone.until(&Event::Kept { id }).await;
    says(&peer, [tells("m", &[id], "It is all green.")]).await;
    assert_eq!(sentences(&phone.told().await), ["It is all green."]);
}

#[tokio::test(start_paused = true)]
async fn one_of_too_many_waits_and_one_refused_says_why() {
    let (mut phone, peer) = connected().await;
    let too_many = Meets::Answer(429, json!({ "error": "too many" }));
    phone.place.next_say(too_many);
    let id = phone.say("One more");
    let told = plain(phone.until(&Event::Kept { id }).await);
    assert_eq!(told, [Event::Busy { id }, Event::Kept { id }]);
    says(&peer, [tells("m", &[id], "It is done.")]).await;
    phone.until(&ended(id, End::Whole)).await;
    let refusal = json!({ "error": "Only on your computer." });
    phone.place.next_say(Meets::Answer(403, refusal));
    let id = phone.say("/new");
    let why = "Only on your computer.".into();
    assert_eq!(plain(phone.told().await), [Event::Refused { id, why }]);
}

#[tokio::test(start_paused = true)]
async fn what_is_typed_and_said_goes_in_order_after_what_the_outbox_held() {
    let held = Outgoing {
        state: Standing::Held,
        ..typed("Held")
    };
    let mut phone = Phone::with(false, vec![held.clone()], |_| {});
    let second = phone.say("Said");
    let third = typed("Typed");
    phone.talk.typed(third.clone());
    let peer = opened(&mut phone, json!([stood(&held.id, "unknown", false)])).await;
    let ids = [held.id, second, third.id];
    for (at, id) in ids.into_iter().enumerate() {
        phone.until(&Event::Kept { id }).await;
        sleep(Duration::from_secs(5)).await;
        assert_eq!(phone.place.said(), ids[..=at]);
        says(&peer, [tells(&format!("r{at}"), &[id], "It is done now.")]).await;
        let told = phone.until(&ended(id, End::Whole)).await;
        assert_eq!(sentences(&told), ["It is done now."]);
    }
}

#[tokio::test(start_paused = true)]
async fn no_more_messages_are_named_than_a_computer_takes() {
    let held: Vec<Outgoing> = (0..60)
        .map(|at| Outgoing {
            tried: true,
            ..typed(&format!("{at}"))
        })
        .collect();
    let mut phone = Phone::with(false, held.clone(), |_| {});
    signals(&mut phone).await;
    let _peer = phone.line().await;
    let dialed = phone.place.dialed();
    let named = dialed[1].split_once("?messages=").unwrap().1;
    let first: Vec<String> = held[..50].iter().map(|out| out.id.to_string()).collect();
    assert_eq!(named, first.join(","));
}

#[tokio::test(start_paused = true)]
async fn nothing_is_sent_once_its_messages_are_handed_back() {
    let (phone, _peer) = connected().await;
    phone.place.next_say(Meets::Never);
    let first = phone.say("One");
    settle().await;
    let second = typed("Two");
    phone.talk.typed(second.clone());
    let place = std::sync::Arc::clone(&phone.place);
    let outbox = phone.talk.close().await;
    let stands: Vec<_> = outbox.iter().map(|m| (m.id, m.state, m.tried)).collect();
    let waits = Standing::Waiting;
    assert_eq!(stands, [(first, waits, true), (second.id, waits, false)]);
    assert_eq!(place.given_up(), 1);
    sleep(Duration::from_secs(60)).await;
    assert_eq!(place.said(), [first]);
}

#[tokio::test(start_paused = true)]
async fn what_was_said_and_cant_be_sent_as_it_closes_is_the_persons() {
    let phone = Phone::with(false, Vec::new(), |place| {
        place.connects(Err(Why::NeverLeft));
    });
    let said = phone.say("Now or never");
    let kept = typed("Whenever");
    phone.talk.typed(kept.clone());
    let outbox = phone.talk.close().await;
    assert_eq!((outbox[0].id, outbox[0].state), (said, Standing::Refused));
    assert_eq!(outbox[1..], [kept]);
}

#[tokio::test(start_paused = true)]
async fn a_stop_on_its_way_arrives_though_it_closes() {
    for is_answered in [true, false] {
        let (phone, _peer, _) = asked("Do a big thing").await;
        if !is_answered {
            phone.place.next_stop(Meets::Never);
        }
        phone.talk.stop();
        let place = std::sync::Arc::clone(&phone.place);
        let began = Instant::now();
        phone.talk.close().await;
        assert_eq!(place.asked(STOP).len(), 1);
        assert_eq!(place.answered_stops(), usize::from(is_answered));
        assert!(began.elapsed() <= Duration::from_secs(2));
    }
}

#[tokio::test(start_paused = true)]
async fn a_stop_that_didnt_arrive_is_asked_once_more_as_it_closes() {
    let (phone, _peer, _) = asked("Do a big thing").await;
    phone.place.next_stop(Meets::Lost);
    phone.talk.stop();
    settle().await;
    let place = std::sync::Arc::clone(&phone.place);
    phone.talk.close().await;
    assert_eq!(place.asked(STOP).len(), 2);
    assert_eq!(place.answered_stops(), 1);
}

#[tokio::test(start_paused = true)]
async fn one_stopped_on_its_way_is_the_persons_to_settle_as_it_closes() {
    let (phone, _peer) = connected().await;
    phone.place.next_say(Meets::Never);
    phone.say("Do a big thing");
    settle().await;
    phone.talk.stop();
    let place = std::sync::Arc::clone(&phone.place);
    let outbox = phone.talk.close().await;
    assert_eq!((outbox[0].state, outbox[0].tried), (Standing::Unsure, true));
    assert_eq!(place.answered_stops(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_place_that_takes_the_phone_and_hangs_up_is_tried_less_and_less() {
    let mut phone = Phone::at(false);
    for _ in 0..4 {
        let peer = phone.line().await;
        settle().await;
        drop(peer);
    }
    let began = Instant::now();
    let _peer = phone.line().await;
    assert!(began.elapsed() >= Duration::from_secs(4));
}

#[tokio::test(start_paused = true)]
async fn what_waited_through_a_short_sleep_isnt_sent_as_the_line_is_ready() {
    let (mut phone, peer) = connected().await;
    drop(peer);
    let peer = phone.line().await;
    let id = phone.say("Now or never");
    settle().await;
    phone.place.sleeps(Duration::from_secs(30));
    says(&peer, [frame("connected", json!({ "messages": [] }))]).await;
    phone.until(&Event::NotSent { id }).await;
    assert!(phone.place.said().is_empty());
}

#[tokio::test(start_paused = true)]
async fn one_of_too_many_isnt_sent_again_after_a_short_sleep() {
    let (mut phone, peer) = connected().await;
    phone.place.next_say(Meets::Answer(429, Value::Null));
    let id = phone.say("Now or never");
    settle().await;
    drop(peer);
    let peer = phone.line().await;
    phone.place.sleeps(Duration::from_secs(30));
    says(&peer, [frame("connected", json!({ "messages": [] }))]).await;
    phone.until(&Event::NotSent { id }).await;
    assert_eq!(phone.place.said(), [id]);
}

#[tokio::test(start_paused = true)]
async fn a_short_loss_costs_no_words_that_wait_behind_a_quiet_turn() {
    let (mut phone, peer, id) = asked("One").await;
    says(&peer, [now(stood(&id, "answering", true))]).await;
    let next = phone.say("Two");
    sleep(Duration::from_secs(28)).await;
    drop(peer);
    let _peer = listens(&mut phone, json!([replied(id, "answering", &[])])).await;
    assert!(!phone.told().await.contains(&Event::NotSent { id: next }));
}

#[tokio::test(start_paused = true)]
async fn a_read_begun_before_the_phone_slept_holds_nothing_up() {
    let (mut phone, peer, id) = asked("How is it?").await;
    phone.place.hangs(true);
    says(&peer, [now(replied(id, "answered", &["r"]))]).await;
    settle().await;
    phone.place.hangs(false);
    phone.place.keeps(row("r", "It is all green."));
    phone.talk.wake();
    let _peer = listens(&mut phone, json!([replied(id, "answered", &["r"])])).await;
    let told = phone.told().await;
    assert!(told.contains(&ended(id, End::Whole)), "{told:?}");
    assert_eq!(sentences(&told), ["It is all green."]);
}

#[tokio::test(start_paused = true)]
async fn an_old_stops_answer_doesnt_settle_the_next() {
    let (mut phone, _peer, first) = asked("One").await;
    let stands = stood(&first, "stopped", true);
    let late = json!({ "stopped": true, "message": stands });
    let late = Meets::Late(Duration::from_secs(4), 200, late);
    phone.place.next_stop(late);
    phone.place.next_stop(Meets::Never);
    phone.talk.stop();
    let next = phone.say("Two");
    phone.until(&Event::Kept { id: next }).await;
    phone.talk.stop();
    let told = plain(phone.until(&Event::NotStopped { id: next }).await);
    assert_eq!(
        told,
        [Event::Stopped { id: first }, Event::NotStopped { id: next }]
    );
}

#[tokio::test(start_paused = true)]
async fn what_was_answered_since_the_messages_couldnt_be_told_is_said() {
    let mut phone = Phone::at(false);
    signals(&mut phone).await;
    let peer = phone.line().await;
    says(&peer, [frame("connected", json!({}))]).await;
    let id = phone.say("How is it?");
    phone.until(&Event::Kept { id }).await;
    drop(peer);
    phone.place.keeps(row("r", "It is all green."));
    let _peer = listens(&mut phone, json!([replied(id, "answered", &["r"])])).await;
    let told = phone.until(&ended(id, End::Whole)).await;
    assert_eq!(sentences(&told), ["It is all green."]);
}

#[tokio::test(start_paused = true)]
async fn one_on_its_way_that_a_computer_doesnt_know_of_yet_goes_on() {
    let (mut phone, peer) = connected().await;
    phone.place.next_say(Meets::Late(
        Duration::from_secs(5),
        200,
        json!({ "kept": true }),
    ));
    let id = phone.say("Do it now");
    settle().await;
    drop(peer);
    let peer = listens(&mut phone, json!([stood(&id, "unknown", false)])).await;
    drop(peer);
    let _peer = listens(&mut phone, json!([])).await;
    let told = plain(phone.until(&Event::Kept { id }).await);
    assert!(
        !told
            .iter()
            .any(|event| matches!(event, Event::Ended { .. }))
    );
}

#[tokio::test(start_paused = true)]
async fn one_stopped_elsewhere_is_over() {
    let (mut phone, peer) = connected().await;
    phone.place.next_say(Meets::Never);
    let id = phone.say("Do it now");
    settle().await;
    says(&peer, [now(stood(&id, "stopped", false))]).await;
    assert_eq!(phone.told().await, [Event::Stopped { id }]);
    let id = phone.say("And this");
    phone.until(&Event::Kept { id }).await;
    says(&peer, [now(stood(&id, "stopped", true))]).await;
    phone.until(&Event::Stopped { id }).await;
    let next = phone.say("Another");
    phone.until(&Event::Kept { id: next }).await;
}

#[tokio::test(start_paused = true)]
async fn one_a_boss_answered_before_and_works_on_holds_nothing_up() {
    let held = Outgoing {
        tried: true,
        ..typed("Held")
    };
    let mut phone = Phone::with(false, vec![held.clone()], |_| {});
    let next = phone.say("Now what?");
    let _peer = opened(&mut phone, json!([replied(held.id, "answering", &["m"])])).await;
    let told = plain(phone.told().await);
    assert_eq!(
        told,
        [
            Event::Connected,
            Event::Kept { id: held.id },
            ended(held.id, End::Whole),
            Event::Kept { id: next }
        ]
    );
}

#[tokio::test(start_paused = true)]
async fn what_was_heard_of_an_answer_that_is_gone_is_said_to_its_end() {
    let (mut phone, peer, id) = asked("Tell me all").await;
    let missed = frame(
        "resync",
        json!({ "messages": [replied(id, "answering", &[])] }),
    );
    says(
        &peer,
        [
            turn("stream_start", id, json!({})),
            delta(id, "One is done. And two"),
            missed,
            turn_end(id, &[id]),
        ],
    )
    .await;
    assert_eq!(
        plain(phone.told().await),
        [
            sentence(id, "One is done."),
            sentence(id, "And two."),
            ended(id, End::Partial)
        ]
    );
    let id = phone.say("Again");
    phone.told().await;
    let answered = now(replied(id, "answered", &["r2"]));
    let end = with(turn_end(id, &[id]), json!({ "id": "r2" }));
    says(&peer, [end, answered.clone(), answered]).await;
    assert_eq!(plain(phone.told().await), [ended(id, End::Partial)]);
}

#[tokio::test(start_paused = true)]
async fn what_a_boss_told_as_it_was_stopped_isnt_said_when_it_goes_on() {
    let (mut phone, peer, id) = asked("Fix the build").await;
    let is_held = json!({ "stopped": true, "message": held(id, "person", "You stopped it.") });
    phone
        .place
        .next_stop(Meets::Late(Duration::from_secs(1), 200, is_held));
    phone.talk.stop();
    says(&peer, [tells("early", &[id], "I am at it.")]).await;
    sleep(Duration::from_secs(30)).await;
    phone.place.keeps(row("early", "I am at it."));
    phone.told().await;
    says(&peer, [now(replied(id, "answering", &["early"]))]).await;
    assert_eq!(plain(phone.told().await), [Event::Resumed { id }]);
    says(&peer, [now(replied(id, "answered", &["early"]))]).await;
    assert_eq!(plain(phone.told().await), [ended(id, End::Whole)]);
    assert!(phone.place.asked("GET /api/desk/conversations").is_empty());
}

#[tokio::test(start_paused = true)]
async fn what_an_agent_says_of_itself_is_said() {
    let (mut phone, peer) = connected().await;
    says(
        &peer,
        [
            tells("a", &[], "The build is out."),
            aside("b", "reminder", &[], "Call them back."),
        ],
    )
    .await;
    assert_eq!(
        phone.told().await,
        [beside("The build is out."), beside("Call them back.")]
    );
}

#[tokio::test(start_paused = true)]
async fn a_turn_that_failed_before_its_message_was_kept_is_the_requests_to_tell() {
    let (mut phone, peer) = connected().await;
    let refused = json!({ "error": "The model is away." });
    let late = Meets::Late(Duration::from_secs(1), 400, refused);
    phone.place.next_say(late);
    let id = phone.say("Do it now");
    settle().await;
    let error = turn("error", id, json!({ "content": "It failed." }));
    says(&peer, [error, turn_end(id, &[id])]).await;
    let why = "The model is away.".into();
    let told = phone.until(&Event::Refused { id, why }).await;
    assert_eq!(told.len(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_held_ones_answer_is_said_once_however_it_comes() {
    let (mut phone, peer) = connected().await;
    let held_there = || {
        Meets::Answer(
            200,
            json!({ "kept": true, "paused": "It is at its limit." }),
        )
    };
    phone.place.next_say(held_there());
    phone.place.next_say(held_there());
    let (heard, missed) = (phone.say("One"), phone.say("Two"));
    phone.told().await;
    phone.place.keeps(row("r", "One is done."));
    phone.place.keeps(row("s", "Two is done."));
    let of_two = |frame| with(frame, json!({ "id": "s" }));
    says(
        &peer,
        [
            delta(heard, "One is done."),
            turn_end(heard, &[heard]),
            now(replied(heard, "answered", &["r"])),
            of_two(delta(missed, "Two")),
            frame(
                "resync",
                json!({ "messages": [held(missed, "hub", "It is at its limit.")] }),
            ),
            of_two(turn_end(missed, &[missed])),
            now(replied(missed, "answered", &["s"])),
        ],
    )
    .await;
    assert_eq!(
        plain(phone.told().await),
        [
            sentence(heard, "One is done."),
            ended(heard, End::Whole),
            sentence(missed, "Two is done."),
            ended(missed, End::Whole)
        ]
    );
}

#[tokio::test(start_paused = true)]
async fn a_command_ends_as_one() {
    let (mut phone, peer, id) = asked("/status").await;
    says(&peer, [turn("turn_end", id, json!({ "command": true }))]).await;
    phone.until(&ended(id, End::Command)).await;
}

#[tokio::test(start_paused = true)]
async fn an_interruption_leaves_more_that_was_missed_of_one_that_is_over_unsaid() {
    let (mut phone, peer, id) = asked("Is it out?").await;
    says(&peer, [tells("m", &[id], "It is out.")]).await;
    phone.place.is_unread(Some(503));
    let more = now(replied(id, "answering", &["m", "n"]));
    says(&peer, [more]).await;
    phone.told().await;
    phone.talk.stop();
    phone.place.is_unread(None);
    phone.place.keeps(row("n", "The docs too."));
    says(&peer, [now(replied(id, "answered", &["m", "n"]))]).await;
    sleep(Duration::from_secs(10)).await;
    assert_eq!(phone.told().await, []);
}

#[tokio::test(start_paused = true)]
async fn only_a_certain_answer_settles_a_stop() {
    let (mut phone, peer) = connected().await;
    phone.place.next_say(Meets::Never);
    let id = phone.say("Do it now");
    settle().await;
    for odd in [
        json!({}),
        json!({ "stopped": true }),
        json!({ "message": stood(&id, "stopped", true) }),
    ] {
        phone.place.next_stop(Meets::Answer(200, odd));
    }
    phone.talk.stop();
    says(&peer, [now(stood(&id, "failed", false))]).await;
    assert_eq!(phone.told().await, []);
    phone.until(&Event::Stopped { id }).await;
    assert_eq!(phone.place.asked(STOP).len(), 4);
}

#[tokio::test(start_paused = true)]
async fn what_comes_as_another_is_looked_for_is_looked_for_too() {
    let (mut phone, peer, id) = asked("Is it out?").await;
    phone.place.keeps(row("m", "It is out."));
    says(&peer, [now(replied(id, "answering", &["m"]))]).await;
    for _ in 0..50 {
        tokio::task::yield_now().await;
    }
    tokio::time::advance(Duration::from_micros(500)).await;
    assert_eq!(phone.place.asked("GET /api/desk/conversations").len(), 1);
    phone.place.keeps(row("n", "The docs too."));
    says(&peer, [now(replied(id, "answering", &["m", "n"]))]).await;
    assert_eq!(
        sentences(&phone.told().await),
        ["It is out.", "The docs too."]
    );
}

#[tokio::test(start_paused = true)]
async fn nothing_it_reads_is_waited_for_as_it_closes() {
    let (phone, peer, id) = asked("How is it?").await;
    phone.place.hangs(true);
    says(&peer, [now(replied(id, "answered", &["r"]))]).await;
    settle().await;
    let began = Instant::now();
    phone.talk.close().await;
    assert!(began.elapsed() < Duration::from_millis(100));
}

#[tokio::test(start_paused = true)]
async fn anothers_failed_turn_isnt_told_of_ours() {
    let (mut phone, peer, id) = asked("Is it out?").await;
    says(
        &peer,
        [
            now(stood(&id, "waiting", true)),
            frame("error", json!({ "content": "It failed." })),
            frame("turn_end", json!({ "answers": [] })),
            frame("turn_alive", json!({ "answers": [id] })),
            tells("m", &[id], "It is out."),
        ],
    )
    .await;
    let told = plain(phone.until(&ended(id, End::Whole)).await);
    assert_eq!(sentences(&told), ["It is out."]);
    let id = phone.say("And the docs?");
    phone.until(&Event::Kept { id }).await;
    says(
        &peer,
        [
            frame("error", json!({ "content": "It failed." })),
            frame("turn_end", json!({ "answers": [] })),
            delta(id, "They are."),
            turn_end(id, &[id]),
        ],
    )
    .await;
    assert_eq!(
        plain(phone.told().await),
        [sentence(id, "They are."), ended(id, End::Whole)]
    );
}

#[tokio::test(start_paused = true)]
async fn an_answer_that_couldnt_be_read_is_said_from_where_it_was_once_it_can_be() {
    for (heard, how) in [("", End::Later), ("It is out. And", End::Partial)] {
        let (mut phone, peer, id) = asked("Is it out?").await;
        phone.place.is_unread(Some(503));
        let missed = frame(
            "resync",
            json!({ "messages": [replied(id, "answering", &[])] }),
        );
        says(&peer, [delta(id, heard), missed, turn_end(id, &[id])]).await;
        let first = phone.until(&ended(id, how)).await;
        phone.place.is_unread(None);
        phone
            .place
            .keeps(row("r", "It is out. And so are the docs."));
        drop(peer);
        let _peer = listens(&mut phone, json!([replied(id, "answered", &["r"])])).await;
        sleep(Duration::from_secs(5)).await;
        let then = phone.told().await;
        let all = [sentences(&first), sentences(&then)].concat().join(" ");
        assert_eq!(all.matches("It is out.").count(), 1, "{all}");
        assert_eq!(all.matches("so are the docs.").count(), 1, "{all}");
        assert!(
            !then
                .iter()
                .any(|event| matches!(event, Event::Ended { .. }))
        );
    }
}

#[tokio::test(start_paused = true)]
async fn an_answer_that_couldnt_be_read_isnt_said_after_an_interruption() {
    let (mut phone, peer, id) = asked("Is it out?").await;
    phone.place.is_unread(Some(503));
    says(&peer, [now(replied(id, "answered", &["r"]))]).await;
    phone.until(&ended(id, End::Partial)).await;
    phone.talk.stop();
    phone.told().await;
    phone.place.is_unread(None);
    phone.place.keeps(row("r", "It is out."));
    drop(peer);
    let _peer = listens(&mut phone, json!([replied(id, "answered", &["r"])])).await;
    sleep(Duration::from_secs(5)).await;
    assert_eq!(sentences(&phone.told().await), Vec::<String>::new());
}

#[tokio::test(start_paused = true)]
async fn one_held_as_it_is_stopped_is_settled_by_the_stops_own_answer() {
    for by in ["hub", "person"] {
        let (mut phone, peer, id) = asked("Fix the build").await;
        let gone = json!({ "stopped": true, "message": stood(&id, "stopped", true) });
        let late = Meets::Late(Duration::from_secs(1), 200, gone);
        phone.place.next_stop(late);
        phone.talk.stop();
        let next = phone.say("Another");
        settle().await;
        says(&peer, [now(held(id, by, "Not yet."))]).await;
        assert_eq!(plain(phone.told().await), []);
        assert_eq!(phone.place.said(), [id]);
        phone.until(&Event::Kept { id: next }).await;
        sleep(Duration::from_secs(5)).await;
        says(
            &peer,
            [
                now(stood(&id, "answering", true)),
                tells("m", &[id], "It is fixed."),
            ],
        )
        .await;
        assert_eq!(sentences(&phone.told().await), Vec::<&str>::new());
        assert_eq!(phone.place.asked(STOP).len(), 1);
    }
}

#[tokio::test(start_paused = true)]
async fn only_the_persons_stop_takes_back_what_is_held() {
    let (mut phone, peer, id) = asked("Fix the build").await;
    says(&peer, [now(held(id, "hub", "It is at its limit."))]).await;
    phone.told().await;
    let next = phone.say("Another");
    phone.until(&Event::Kept { id: next }).await;
    assert!(phone.place.asked(STOP).is_empty());
    says(&peer, [turn_end(next, &[next])]).await;
    says(&peer, [now(stood(&next, "unanswered", true))]).await;
    phone.told().await;

    phone.talk.stop();
    phone.until(&Event::Stopped { id }).await;
    assert_eq!(phone.place.asked(STOP).len(), 1);
    says(&peer, [tells("m", &[id], "It is fixed.")]).await;
    assert_eq!(plain(phone.told().await), []);
}

#[tokio::test(start_paused = true)]
async fn one_a_stop_left_held_is_taken_back_by_the_next() {
    let (mut phone, _peer, id) = asked("Fix the build").await;
    phone
        .place
        .next_stop(stopped(held(id, "person", "You stopped it.")));
    phone.talk.stop();
    phone.told().await;
    phone.talk.stop();
    phone.talk.stop();
    assert_eq!(plain(phone.told().await), [Event::Stopped { id }]);
    assert_eq!(phone.place.asked(STOP).len(), 2);
}

#[tokio::test(start_paused = true)]
async fn what_lifts_a_hold_at_once_counts_three_seconds_later() {
    let (mut phone, peer, id) = asked("Fix the build").await;
    says(&peer, [now(held(id, "hub", "It is at its limit."))]).await;
    phone.told().await;
    let began = Instant::now();
    says(&peer, [now(stood(&id, "waiting", true))]).await;
    assert_eq!(plain(phone.told().await), []);
    let told = phone.until(&Event::Busy { id }).await;
    assert_eq!(told, [Event::Resumed { id }, Event::Busy { id }]);
    assert_eq!(began.elapsed().as_millis() / 100, 29);

    says(&peer, [now(held(id, "hub", "It is at its limit."))]).await;
    says(&peer, [now(stood(&id, "answering", true))]).await;
    says(&peer, [now(held(id, "hub", "It is at its limit."))]).await;
    phone.told().await;
    sleep(Duration::from_secs(10)).await;
    assert_eq!(plain(phone.told().await), [], "it is held still");
}

#[tokio::test(start_paused = true)]
async fn a_turn_newer_words_joined_isnt_stopped_and_is_asked_once() {
    let (mut phone, peer, id) = asked("Tell me all").await;
    let runs = json!({ "stopped": false, "message": stood(&id, "answering", true) });
    phone.place.next_stop(Meets::Answer(200, runs));
    phone.talk.stop();
    let began = Instant::now();
    let next = phone.say("Just the end");
    let told = plain(phone.until(&Event::Kept { id: next }).await);
    assert_eq!(told[0], Event::NotStopped { id });
    assert!(began.elapsed() < Duration::from_secs(1));
    sleep(Duration::from_secs(8)).await;
    assert_eq!(phone.place.asked(STOP).len(), 1);
    phone.told().await;
    says(&peer, [tells("m", &[id, next], "It ends well.")]).await;
    assert_eq!(
        plain(phone.told().await),
        [sentence(next, "It ends well."), ended(next, End::Whole)]
    );
}

#[tokio::test(start_paused = true)]
async fn what_a_newer_desk_says_of_a_message_holds_nothing_up() {
    let (mut phone, peer, id) = asked("Fix the build").await;
    says(&peer, [now(held(id, "policy", "Not today."))]).await;
    assert_eq!(plain(phone.told().await), [paused(id, None, "Not today.")]);
    let next = phone.say("Another");
    phone.until(&Event::Kept { id: next }).await;
    phone.told().await;
    drop(peer);
    let last = held(next, "policy", "Not today.");
    let peer = listens(&mut phone, json!([last])).await;
    assert_eq!(
        plain(phone.told().await),
        [
            Event::Lost,
            Event::Connected,
            paused(next, None, "Not today.")
        ]
    );
    let id = phone.say("And this");
    phone.until(&Event::Kept { id }).await;
    says(&peer, [now(stood(&id, "pondering", true))]).await;
    phone.until(&ended(id, End::Later)).await;
    let next = phone.say("Go on");
    phone.until(&Event::Kept { id: next }).await;
    says(&peer, [tells("m", &[id], "I thought of it.")]).await;
    assert_eq!(sentences(&phone.told().await), ["I thought of it."]);
}

#[tokio::test(start_paused = true)]
async fn an_answer_that_joined_anothers_turn_is_read_when_that_is_told_first() {
    for is_over in [true, false] {
        let (mut phone, peer, id) = asked("Is it out?").await;
        let other = Uuid::new_v4();
        let whole = "The docs are done. It is out.";
        phone.place.keeps(row("r", whole));
        says(&peer, [delta(other, "The docs are done. It is")]).await;
        if is_over {
            says(&peer, [delta(other, " out."), turn_end(other, &[])]).await;
        }
        assert_eq!(plain(phone.told().await), []);
        says(&peer, [now(replied(id, "answered", &["r"]))]).await;
        assert_eq!(
            plain(phone.told().await),
            [
                sentence(id, "The docs are done."),
                sentence(id, "It is out."),
                ended(id, End::Whole)
            ]
        );
        says(&peer, [snapshot(other, &[id], whole)]).await;
        says(&peer, [turn_end(other, &[id])]).await;
        assert_eq!(plain(phone.told().await), []);
    }
}

#[tokio::test(start_paused = true)]
async fn anothers_answer_isnt_said_as_it_is_kept() {
    let (mut phone, peer) = connected().await;
    let other = Uuid::new_v4();
    says(
        &peer,
        [
            delta(other, "It is theirs."),
            turn_end(other, &[]),
            aside("r", "update", &[], "It is theirs."),
        ],
    )
    .await;
    assert_eq!(plain(phone.told().await), []);
}

#[tokio::test(start_paused = true)]
async fn one_told_to_answer_another_is_read_once_it_answers_ours() {
    let (mut phone, peer, id) = asked("Is it out?").await;
    phone.place.keeps(row("m", "It is out."));
    says(&peer, [tells("m", &[Uuid::new_v4()], "It is out.")]).await;
    assert_eq!(plain(phone.told().await), []);
    says(&peer, [now(replied(id, "answered", &["m"]))]).await;
    assert_eq!(sentences(&phone.told().await), ["It is out."]);
}

#[tokio::test(start_paused = true)]
async fn what_was_told_before_an_interruption_and_never_heard_stays_unsaid() {
    let (mut phone, peer, id) = asked("Fix the build").await;
    phone.place.keeps(row("early", "I am at it."));
    let is_held = with(
        held(id, "person", "You stopped it."),
        json!({ "replies": ["early"] }),
    );
    phone.place.next_stop(stopped(is_held));
    phone.talk.stop();
    phone.told().await;
    sleep(Duration::from_secs(5)).await;
    phone.place.keeps(row("m", "It is fixed."));
    says(&peer, [now(replied(id, "answered", &["early", "m"]))]).await;
    assert_eq!(sentences(&phone.told().await), ["It is fixed."]);
}

#[tokio::test(start_paused = true)]
async fn what_an_agent_says_beside_someone_elses_message_isnt_said() {
    let (mut phone, peer, id) = asked("Is it out?").await;
    let answers = |answers: Value| {
        let rest = json!({ "id": "x", "content": "Odd.", "speakable": true, "answer": true, "answers": answers });
        frame("message", rest)
    };
    says(
        &peer,
        [
            aside("a", "update", &[Uuid::new_v4()], "It is theirs."),
            answers(json!(["someone-else"])),
            aside("b", "update", &[id], "It is nearly out."),
        ],
    )
    .await;
    assert_eq!(plain(phone.told().await), [beside("It is nearly out.")]);
}

#[tokio::test(start_paused = true)]
async fn one_kept_as_the_messages_were_looked_at_isnt_over() {
    let (mut phone, peer, id) = asked("Is it out?").await;
    says(&peer, [frame("resync", json!({ "messages": [] }))]).await;
    drop(peer);
    let peer = listens(&mut phone, json!([stood(&id, "unknown", false)])).await;
    assert_eq!(plain(phone.told().await), [Event::Lost, Event::Connected]);
    says(&peer, [tells("m", &[id], "It is out.")]).await;
    phone.until(&ended(id, End::Whole)).await;
}

#[tokio::test(start_paused = true)]
async fn a_kept_one_that_is_gone_from_the_computer_is_over() {
    for is_named in [true, false] {
        let (mut phone, peer, id) = asked("Is it out?").await;
        says(&peer, [turn("typing", id, json!({}))]).await;
        sleep(Duration::from_secs(12)).await;
        drop(peer);
        let gone = match is_named {
            true => json!([stood(&id, "unknown", false)]),
            false => json!([]),
        };
        let _peer = listens(&mut phone, gone).await;
        let told = plain(phone.told().await);
        assert_eq!(
            told,
            [Event::Lost, Event::Connected, ended(id, End::Partial)]
        );
        let next = phone.say("Another");
        phone.until(&Event::Kept { id: next }).await;
    }
}

#[tokio::test(start_paused = true)]
async fn one_whose_stop_isnt_certain_stays_the_persons_as_words_go() {
    let (mut phone, _peer) = connected().await;
    phone.place.next_say(Meets::Never);
    let id = phone.say("Do it now");
    settle().await;
    phone.place.next_stop(Meets::Never);
    phone.talk.stop();
    let next = phone.say("Another");
    phone.until(&Event::Kept { id: next }).await;
    let left = |outbox: Vec<Outgoing>| -> Vec<(Uuid, Standing)> {
        let mut left: Vec<_> = outbox.iter().map(|out| (out.id, out.state)).collect();
        left.sort_by_key(|(of, _)| *of != id);
        left
    };
    let both = [(id, Standing::Unsure), (next, Standing::Kept)];
    assert_eq!(left(phone.talk.outbox().await), both);
    assert_eq!(left(phone.talk.close().await), both);
}

#[tokio::test(start_paused = true)]
async fn one_whose_stop_was_refused_is_the_persons() {
    let (mut phone, _peer) = connected().await;
    phone.place.next_say(Meets::Never);
    let id = phone.say("Do it now");
    settle().await;
    phone.place.next_stop(Meets::Answer(400, Value::Null));
    phone.talk.stop();
    phone.until(&Event::NotStopped { id }).await;
    let left = phone.talk.outbox().await;
    assert_eq!((left[0].id, left[0].state), (id, Standing::Unsure));
}

#[tokio::test(start_paused = true)]
async fn a_turn_that_is_heard_isnt_asked_after() {
    let (phone, peer, id) = asked("Do a big thing").await;
    says(
        &peer,
        [turn("tool_start", id, json!({ "content": "exec.run" }))],
    )
    .await;
    sleep(Duration::from_secs(29)).await;
    assert_eq!(phone.place.dialed().len(), 2);
}

#[tokio::test(start_paused = true)]
async fn one_whose_turn_ended_before_it_was_known_to_be_kept_is_kept() {
    let (mut phone, peer) = connected().await;
    phone.place.next_say(Meets::Never);
    let id = phone.say("Is it out?");
    settle().await;
    phone.place.keeps(row("r", "It is out."));
    says(&peer, [turn_end(id, &[id])]).await;
    assert_eq!(
        plain(phone.told().await),
        [
            Event::Kept { id },
            sentence(id, "It is out."),
            ended(id, End::Whole)
        ]
    );
    assert_eq!(phone.talk.outbox().await[0].state, Standing::Kept);
}

#[tokio::test(start_paused = true)]
async fn what_may_pass_is_asked_again() {
    for status in [401, 408] {
        let (mut phone, _peer) = connected().await;
        phone.place.next_say(Meets::Answer(status, Value::Null));
        let id = phone.say("Do it now");
        phone.until(&Event::Kept { id }).await;
        assert_eq!(phone.place.said(), [id, id]);
        phone.place.next_stop(Meets::Answer(status, Value::Null));
        phone.talk.stop();
        assert_eq!(plain(phone.until(&Event::Stopped { id }).await).len(), 1);
        assert_eq!(phone.place.asked(STOP).len(), 2);
    }
}

#[tokio::test(start_paused = true)]
async fn several_are_answered_as_the_latest_that_waits() {
    let (mut phone, peer, first) = asked("One").await;
    says(&peer, [tells("m", &[first], "One it is.")]).await;
    let second = phone.say("Two");
    phone.until(&Event::Kept { id: second }).await;
    phone.told().await;
    says(&peer, [tells("n", &[second, first], "Both now.")]).await;
    assert_eq!(
        plain(phone.told().await),
        [sentence(second, "Both now."), ended(second, End::Whole)]
    );
    says(&peer, [tells("o", &[first, second], "And more.")]).await;
    assert_eq!(plain(phone.told().await), [sentence(second, "And more.")]);
}

#[tokio::test(start_paused = true)]
async fn one_written_long_ago_still_goes_to_a_computer() {
    let old = Outgoing {
        at: LONG_AGO.into(),
        ..typed("Written long ago")
    };
    let mut phone = Phone::with(false, vec![old.clone()], |_| {});
    let _peer = opened(&mut phone, json!([])).await;
    phone.until(&Event::Kept { id: old.id }).await;
    assert_eq!(phone.place.said(), [old.id]);
}

#[tokio::test(start_paused = true)]
async fn one_the_page_knows_was_stopped_is_neither_sent_nor_in_the_way() {
    let gone = Outgoing {
        state: Standing::Stopped,
        tried: true,
        ..typed("Stopped")
    };
    let next = typed("Another");
    let mut phone = Phone::with(false, vec![gone.clone(), next.clone()], |_| {});
    let _peer = opened(&mut phone, json!([])).await;
    phone.until(&Event::Kept { id: next.id }).await;
    assert_eq!(phone.place.said(), [next.id]);
    assert_eq!(phone.talk.close().await[0], gone);
}

#[tokio::test(start_paused = true)]
async fn a_stop_forgets_what_lifted_the_hold_before_it() {
    let (mut phone, peer, id) = asked("Fix the build").await;
    says(&peer, [now(held(id, "hub", "It is at its limit."))]).await;
    says(&peer, [now(stood(&id, "answering", true))]).await;
    phone.told().await;
    phone
        .place
        .next_stop(stopped(held(id, "person", "You stopped it.")));
    phone.talk.stop();
    sleep(Duration::from_secs(10)).await;
    assert_eq!(
        phone.told().await,
        [paused(id, Some(By::Person), "You stopped it.")]
    );
}

#[tokio::test(start_paused = true)]
async fn one_stopped_on_its_way_that_runs_on_is_kept() {
    let (mut phone, _peer) = connected().await;
    phone.place.next_say(Meets::Never);
    let id = phone.say("Do it now");
    settle().await;
    let runs = json!({ "stopped": false, "message": stood(&id, "answering", true) });
    phone.place.next_stop(Meets::Answer(200, runs));
    phone.talk.stop();
    assert_eq!(
        phone.told().await,
        [Event::Kept { id }, Event::NotStopped { id }]
    );
    assert_eq!(phone.talk.outbox().await[0].state, Standing::Kept);
}

#[tokio::test(start_paused = true)]
async fn what_was_heard_of_anothers_answer_isnt_said_for_one_that_is_gone() {
    let (mut phone, peer, id) = asked("Is it out?").await;
    phone.place.is_unread(Some(503));
    says(
        &peer,
        [
            delta(Uuid::new_v4(), "It is theirs, and"),
            now(replied(id, "answered", &["r"])),
        ],
    )
    .await;
    let told = phone.until(&ended(id, End::Partial)).await;
    assert_eq!(sentences(&told), Vec::<&str>::new());
}

#[tokio::test(start_paused = true)]
async fn what_an_agent_says_beside_an_earlier_message_of_the_phones_is_said() {
    let mut phone = Phone::at(false);
    let earlier = Uuid::new_v4();
    let peer = opened(&mut phone, json!([replied(earlier, "answered", &["a"])])).await;
    phone.told().await;
    let update = aside("b", "update", &[earlier], "It is out now.");
    says(&peer, [update]).await;
    assert_eq!(phone.told().await, [beside("It is out now.")]);
}

#[tokio::test(start_paused = true)]
async fn one_a_look_missed_is_asked_after_though_its_turn_was_heard() {
    let (phone, peer, id) = asked("Is it out?").await;
    let missed = frame("resync", json!({ "messages": [] }));
    says(&peer, [turn("typing", id, json!({})), missed]).await;
    sleep(Duration::from_secs(12)).await;
    assert_eq!(phone.place.dialed().len(), 3);
}

#[tokio::test(start_paused = true)]
async fn what_was_said_before_an_interruption_isnt_said_again_for_newer_words() {
    for is_over in [false, true] {
        let (mut phone, peer, first) = asked("One, two, three?").await;
        says(
            &peer,
            [delta(first, "The first is done. The second is too. ")],
        )
        .await;
        assert_eq!(
            sentences(&phone.told().await),
            ["The first is done.", "The second is too."]
        );
        let runs = json!({ "stopped": false, "message": stood(&first, "answering", true) });
        phone.place.next_stop(Meets::Answer(200, runs));
        phone.talk.stop();
        settle().await;
        says(&peer, [delta(first, "The third is late. ")]).await;
        let second = phone.say("And mine?");
        phone.until(&Event::Kept { id: second }).await;
        if is_over {
            says(&peer, [turn_end(first, &[])]).await;
        }
        phone.place.keeps(row(
            "r",
            "The first is done. The second is too. The third is late. Yours is done.",
        ));
        drop(peer);
        let last = replied(second, "answered", &["r"]);
        let _peer = listens(&mut phone, json!([last])).await;
        let told = phone.until(&ended(second, End::Whole)).await;
        assert_eq!(sentences(&told), ["Yours is done."]);
    }
}

/// Two messages of one boss, both in its turn, as the person interrupts.
async fn both_stopped(first: u64, second: u64) -> (Phone, Peer, Uuid, Uuid) {
    let (mut phone, peer, one) = asked("Fix the build").await;
    phone
        .place
        .next_stop(stopped(held(one, "person", "You stopped it.")));
    phone.talk.stop();
    sleep(Duration::from_secs(5)).await;
    let two = phone.say("Go on, but slowly");
    phone.until(&Event::Kept { id: two }).await;
    let both = [one, two].map(|id| now(stood(&id, "answering", true)));
    says(&peer, both).await;
    phone.told().await;
    let runs = json!({ "stopped": false, "message": stood(&one, "answering", true) });
    let halts = json!({ "stopped": true, "message": held(two, "person", "You stopped it.") });
    let after = |ms, said| Meets::Late(Duration::from_millis(ms), 200, said);
    phone.place.next_stop(after(first, runs));
    phone.place.next_stop(after(second, halts));
    phone.talk.stop();
    (phone, peer, one, two)
}

#[tokio::test(start_paused = true)]
async fn an_older_message_is_stopped_with_the_newest_of_its_turn() {
    for (first, second) in [(10, 500), (500, 10)] {
        let (mut phone, _peer, one, two) = both_stopped(first, second).await;
        let began = Instant::now();
        let told = phone.until(&Event::Stopped { id: one }).await;
        assert!(began.elapsed() < Duration::from_millis(600));
        assert_eq!(told.len(), 2, "{told:?}");
        assert_eq!(told[0], paused(two, Some(By::Person), "You stopped it."));
        let next = phone.say("Another");
        phone.until(&Event::Kept { id: next }).await;
        assert!(began.elapsed() < Duration::from_millis(700));
    }
}

#[tokio::test(start_paused = true)]
async fn an_older_message_runs_on_when_the_newest_of_its_turn_isnt_stopped() {
    let (mut phone, _peer, one) = asked("Fix the build").await;
    let why = "You stopped it.";
    phone.place.next_stop(stopped(held(one, "person", why)));
    phone.talk.stop();
    let two = phone.say("Go on, but slowly");
    phone.until(&Event::Kept { id: two }).await;
    phone.told().await;
    let runs = json!({ "stopped": false, "message": stood(&one, "answering", true) });
    phone.place.next_stop(Meets::Answer(200, runs.clone()));
    phone.place.next_stop(Meets::Answer(400, Value::Null));
    phone.place.next_stop(Meets::Answer(200, runs));
    phone.talk.stop();
    let last = Event::NotStopped { id: one };
    let told = phone.until(&last).await;
    assert_eq!(told, [Event::NotStopped { id: two }, last]);
    sleep(Duration::from_secs(8)).await;
    assert_eq!(phone.place.asked(STOP).len(), 4);
}

#[tokio::test(start_paused = true)]
async fn the_newest_that_runs_on_says_so_whatever_becomes_of_an_older_one() {
    let (mut phone, _peer, one) = asked("Fix the build").await;
    phone.place.next_stop(Meets::Never);
    phone.talk.stop();
    let two = phone.say("Go on, but slowly");
    phone.until(&Event::Kept { id: two }).await;
    phone.told().await;
    let runs = json!({ "stopped": false, "message": stood(&two, "answering", true) });
    phone.place.next_stop(Meets::Answer(200, runs));
    phone.talk.stop();
    assert_eq!(phone.told().await, [Event::NotStopped { id: two }]);
    assert_eq!(phone.place.asked(STOP).len(), 2);
    assert_eq!(phone.place.asked(STOP)[0].what, format!("{STOP}/{one}"));
}

#[tokio::test(start_paused = true)]
async fn an_answer_shared_with_an_interrupted_message_is_said_for_the_newer_one() {
    for (state, is_turned) in [("answered", false), ("answered", true), ("stopped", false)] {
        let (mut phone, peer, first) = asked("Is it out?").await;
        for _ in 0..8 {
            phone.place.next_stop(Meets::Lost);
        }
        phone.talk.stop();
        let second = phone.say("And the docs?");
        phone.until(&Event::Kept { id: second }).await;
        phone.told().await;
        let whole = "It is out. The docs are too.";
        phone.place.keeps(row("r", whole));
        drop(peer);
        let mut stand = [
            replied(first, state, &["r"]),
            replied(second, "answered", &["r"]),
        ];
        if is_turned {
            stand.reverse();
        }
        let _peer = listens(&mut phone, json!(stand)).await;
        let told = phone.until(&ended(second, End::Whole)).await;
        assert_eq!(sentences(&told), ["It is out.", "The docs are too."]);
    }
}

#[tokio::test(start_paused = true)]
async fn an_answer_shared_with_a_held_message_is_said_for_the_newer_one_alone() {
    let (mut phone, peer, first) = asked("Is it out?").await;
    let is_held = with(
        held(first, "person", "You stopped it."),
        json!({ "replies": ["r"] }),
    );
    phone.place.next_stop(stopped(is_held.clone()));
    phone.talk.stop();
    let second = phone.say("And the docs?");
    phone.until(&Event::Kept { id: second }).await;
    phone.told().await;
    phone.place.keeps(row("r", "Both are out."));
    says(
        &peer,
        [now(is_held), now(replied(second, "answered", &["r"]))],
    )
    .await;
    assert_eq!(
        plain(phone.told().await),
        [sentence(second, "Both are out."), ended(second, End::Whole)]
    );
    sleep(Duration::from_secs(5)).await;
    let reads = phone.place.asked("GET /api/desk/conversations").len();
    says(&peer, [now(replied(first, "answered", &["r"]))]).await;
    assert_eq!(sentences(&phone.told().await), Vec::<&str>::new());
    assert_eq!(
        phone.place.asked("GET /api/desk/conversations").len(),
        reads
    );
}

#[tokio::test(start_paused = true)]
async fn what_was_told_before_an_interruption_isnt_said_in_any_way_once_it_goes_on() {
    let (mut phone, peer, id) = asked("Is it out?").await;
    let is_held = with(
        held(id, "person", "You stopped it."),
        json!({ "replies": ["r", "s", "t"] }),
    );
    phone.place.next_stop(stopped(is_held));
    phone.talk.stop();
    phone.told().await;
    sleep(Duration::from_secs(5)).await;
    phone.place.keeps(row("t", "It is out there."));
    says(
        &peer,
        [
            now(stood(&id, "answering", true)),
            with(turn_end(id, &[id]), json!({ "id": "t" })),
            tells("s", &[id], "It is nearly out."),
            delta(id, "It is out. There is more"),
        ],
    )
    .await;
    assert_eq!(sentences(&phone.told().await), Vec::<&str>::new());
}

#[tokio::test(start_paused = true)]
async fn a_desk_that_grew_too_old_is_asked_to_stop_nothing() {
    for is_kept in [true, false] {
        let (mut phone, peer) = connected().await;
        if !is_kept {
            phone.place.next_say(Meets::Never);
        }
        let id = phone.say("Do a big thing");
        phone.told().await;
        let hello = json!({ "type": "hello", "features": ["desk.phone"] });
        for _ in 0..3 {
            phone.place.next_stop(Meets::Never);
        }
        phone.talk.stop();
        settle().await;
        phone.place.connects(Err(Why::NeverLeft));
        drop(peer);
        settle().await;
        phone.place.connects(Ok(()));
        let peer = phone.line().await;
        peer.closes(1008);
        let peer = phone.line().await;
        says(&peer, [hello]).await;
        let told = plain(phone.told().await);
        assert!(told.contains(&Event::UpdateDesk), "{told:?}");
        assert!(told.contains(&Event::NotStopped { id }), "{told:?}");
        assert_eq!(phone.place.given_up(), if is_kept { 1 } else { 2 });
        phone.talk.stop();
        sleep(Duration::from_secs(8)).await;
        assert_eq!(phone.place.asked(STOP).len(), 1);
        let left = phone.talk.outbox().await[0].state;
        assert_eq!(
            left,
            if is_kept {
                Standing::Kept
            } else {
                Standing::Unsure
            }
        );
        let place = std::sync::Arc::clone(&phone.place);
        phone.talk.close().await;
        assert_eq!(place.asked(STOP).len(), 1);
    }
}

#[tokio::test(start_paused = true)]
async fn a_desk_known_to_be_too_old_is_never_asked_to_stop() {
    let (mut phone, peer, id) = asked("Do a big thing").await;
    peer.closes(1008);
    let peer = phone.line().await;
    says(&peer, [json!({ "type": "hello", "features": [] })]).await;
    phone.told().await;
    phone.talk.stop();
    assert_eq!(plain(phone.told().await), [Event::NotStopped { id }]);
    assert!(phone.place.asked(STOP).is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_held_one_goes_on_before_its_answer_is_heard() {
    for is_told_whole in [true, false] {
        let (mut phone, peer, id) = asked("Fix the build").await;
        says(&peer, [now(held(id, "hub", "It is at its limit."))]).await;
        says(&peer, [now(stood(&id, "answering", true))]).await;
        phone.told().await;
        match is_told_whole {
            true => says(&peer, [tells("m", &[id], "It is fixed.")]).await,
            false => says(&peer, [delta(id, "It is fixed."), turn_end(id, &[id])]).await,
        }
        assert_eq!(
            plain(phone.told().await),
            [
                Event::Resumed { id },
                sentence(id, "It is fixed."),
                ended(id, End::Whole)
            ]
        );
        sleep(Duration::from_secs(5)).await;
        assert_eq!(plain(phone.told().await), []);
    }
}

#[tokio::test(start_paused = true)]
async fn how_a_held_ones_turn_ended_lifts_nothing() {
    let (mut phone, peer, id) = asked("Fix the build").await;
    let is_held = || now(held(id, "hub", "It is at its limit."));
    says(&peer, [is_held()]).await;
    phone.told().await;
    says(
        &peer,
        [
            now(stood(&id, "answering", true)),
            turn_end(id, &[id]),
            is_held(),
        ],
    )
    .await;
    sleep(Duration::from_secs(5)).await;
    assert_eq!(plain(phone.told().await), []);
}

#[tokio::test(start_paused = true)]
async fn what_a_newer_desk_says_of_one_that_was_stopped_leaves_it_held() {
    let (mut phone, peer, id) = asked("Fix the build").await;
    phone
        .place
        .next_stop(stopped(held(id, "person", "You stopped it.")));
    phone.talk.stop();
    phone.told().await;
    sleep(Duration::from_secs(5)).await;
    says(&peer, [now(stood(&id, "pondering", true))]).await;
    assert_eq!(plain(phone.told().await), []);
    says(&peer, [now(stood(&id, "answering", true))]).await;
    assert_eq!(plain(phone.told().await), [Event::Resumed { id }]);
}

#[tokio::test(start_paused = true)]
async fn a_stop_that_is_settled_otherwise_is_waited_for_no_more() {
    let (mut phone, peer, id) = asked("Fix the build").await;
    phone.place.next_stop(Meets::Never);
    phone.talk.stop();
    settle().await;
    says(&peer, [now(stood(&id, "stopped", true))]).await;
    assert_eq!(plain(phone.told().await), [Event::Stopped { id }]);
    assert_eq!(phone.place.given_up(), 1);
}

#[tokio::test(start_paused = true)]
async fn what_was_told_to_answer_another_isnt_said_beside_it() {
    let (mut phone, peer) = connected().await;
    let theirs = tells("m", &[Uuid::new_v4()], "It is theirs.");
    says(&peer, [theirs, aside("m", "update", &[], "It is theirs.")]).await;
    assert_eq!(plain(phone.told().await), []);
}

#[tokio::test(start_paused = true)]
async fn an_agent_is_named_so_that_it_leads_nowhere_else() {
    let mut phone = Phone::to("a b/ö+", false, Vec::new(), |_| {});
    let _peer = opened(&mut phone, json!([])).await;
    let id = phone.say("Do a big thing");
    phone.until(&Event::Kept { id }).await;
    phone.talk.stop();
    phone.until(&Event::Stopped { id }).await;
    let stop = format!("POST /api/desk/dm/a%20b%2F%C3%B6%2B/stop/{id}");
    assert_eq!(phone.place.asked(&stop).len(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_stop_a_copy_of_the_hub_doesnt_know_yet_is_asked_again() {
    let (mut phone, _peer, id) = asked("Do a big thing").await;
    let code = json!({ "code": "phone_not_allowed" });
    phone.place.next_stop(Meets::Answer(403, code));
    phone.place.next_stop(Meets::Answer(404, Value::Null));
    phone.talk.stop();
    assert_eq!(
        plain(phone.until(&Event::Stopped { id }).await),
        [Event::Stopped { id }]
    );
    let stop = format!("{STOP}/{id}");
    let asked = phone.place.asked(STOP);
    assert_eq!(asked.len(), 3);
    assert!(asked.iter().all(|asked| asked.what == stop));
}

#[tokio::test(start_paused = true)]
async fn a_stop_that_is_refused_for_good_is_asked_again_less_and_less() {
    let (mut phone, _peer, id) = asked("Do a big thing").await;
    for _ in 0..20 {
        phone.place.next_stop(Meets::Answer(404, Value::Null));
    }
    phone.talk.stop();
    phone.until(&Event::NotStopped { id }).await;
    let asked = || phone.place.asked(STOP).len();
    sleep(Duration::from_secs(1)).await;
    let before = asked();
    sleep(Duration::from_secs(13)).await;
    assert_eq!(asked(), before);
    sleep(Duration::from_secs(3)).await;
    assert_eq!(asked(), before + 1);
    sleep(Duration::from_secs(57)).await;
    assert_eq!(asked(), before + 1);
    sleep(Duration::from_secs(5)).await;
    assert_eq!(asked(), before + 2);
    sleep(Duration::from_secs(60)).await;
    assert_eq!(asked(), before + 3);
}

#[tokio::test(start_paused = true)]
async fn one_that_goes_on_after_a_stop_isnt_over_by_its_old_answer() {
    for state in ["waiting", "answering"] {
        let (mut phone, peer, id) = asked("Fix the build").await;
        let why = "You stopped it.";
        let held = with(held(id, "person", why), json!({ "replies": ["old"] }));
        phone.place.next_stop(stopped(held));
        phone.talk.stop();
        phone.told().await;
        sleep(Duration::from_secs(5)).await;
        says(&peer, [now(replied(id, state, &["old"]))]).await;
        let mut resumed = vec![Event::Resumed { id }];
        resumed.extend((state == "waiting").then_some(Event::Busy { id }));
        assert_eq!(plain(phone.told().await), resumed);
        says(&peer, [tells("new", &[id], "The build is fixed.")]).await;
        assert_eq!(
            plain(phone.told().await),
            [sentence(id, "The build is fixed."), ended(id, End::Whole)]
        );
    }
}

#[tokio::test(start_paused = true)]
async fn what_lifted_a_hold_counts_whole_as_its_answer_is_heard() {
    let (mut phone, peer, id) = asked("Fix the build").await;
    phone.place.keeps(row("first", "I looked at it."));
    says(&peer, [now(held(id, "hub", "It is at its limit."))]).await;
    says(&peer, [now(replied(id, "answering", &["first"]))]).await;
    phone.told().await;
    says(&peer, [delta(id, "It is fixed. ")]).await;
    assert_eq!(
        sentences(&phone.told().await),
        ["It is fixed.", "I looked at it."]
    );
}

#[tokio::test(start_paused = true)]
async fn a_held_ones_turn_that_ends_as_it_is_said_goes_on_before_its_end() {
    let (mut phone, peer, id) = asked("Fix the build").await;
    says(&peer, [delta(id, "It is fixed. ")]).await;
    phone.told().await;
    says(&peer, [now(held(id, "hub", "It is at its limit."))]).await;
    says(&peer, [now(stood(&id, "answering", true))]).await;
    phone.told().await;
    says(&peer, [turn_end(id, &[id])]).await;
    assert_eq!(
        plain(phone.told().await),
        [Event::Resumed { id }, ended(id, End::Whole)]
    );
}

fn asks(words: &str) -> Event {
    Event::Asks {
        what: Asked::Approval,
        tool: None,
        words: OnScreen::new(words),
    }
}

fn need(who: (&str, &str), at: Value, ask: &str) -> Value {
    let (kind, id) = who;
    let answer = json!({ "kind": "decide", "at": at });
    json!({ "who": { "kind": kind, "id": id }, "ask": ask, "answer": answer })
}

#[tokio::test(start_paused = true)]
async fn what_was_asked_while_the_phone_was_away_is_told_once() {
    let (mut phone, peer) = connected().await;
    let prompt = json!({ "request_id": "a", "tool_name": "exec.run" });
    says(&peer, [frame("permission_prompt", prompt)]).await;
    phone.told().await;
    let prompt = |id| json!({ "kind": "prompt", "requestId": id });
    let batch = json!({ "kind": "batch", "requestIds": ["c", "d"] });
    let scout = ("agent", "scout");
    phone.place.waits(vec![
        need(scout, prompt("a"), "Run ls"),
        need(scout, prompt("b"), "Read a file"),
        need(("agent", "ada"), prompt("e"), "Not ours"),
        need(("session", "scout"), prompt("f"), "Not the agent\u{2019}s"),
        need(scout, json!({ "kind": "config", "hash": "h" }), "A change"),
        json!({ "who": "something odd" }),
        need(scout, batch, "Send two letters"),
    ]);
    drop(peer);
    let peer = listens(&mut phone, json!([])).await;
    assert_eq!(
        plain(phone.told().await),
        [
            Event::Lost,
            Event::Connected,
            asks("Read a file"),
            asks("Send two letters")
        ]
    );
    says(&peer, [frame("resync", json!({ "messages": [] }))]).await;
    assert_eq!(plain(phone.told().await), []);
    says(
        &peer,
        [frame("permission_prompt", json!({ "request_id": "d" }))],
    )
    .await;
    assert_eq!(plain(phone.told().await), [], "it was told with its batch");
    let read = phone.place.asked("GET /api/desk/floor?day=");
    assert_eq!(read.len(), 3);
    let day = read[0].what.rsplit('=').next().unwrap();
    let day = humantime::parse_rfc3339(day).unwrap();
    let ago = std::time::SystemTime::now().duration_since(day).unwrap();
    assert!(
        ago > Duration::from_secs(60 * 60),
        "a phone's clock may be fast"
    );
}

#[tokio::test(start_paused = true)]
async fn a_batch_is_told_again_only_with_one_in_it_that_wasnt() {
    let mut phone = Phone::at(false);
    let waits = |phone: &Phone, which: &[&str]| {
        let batch = json!({ "kind": "batch", "requestIds": which });
        phone
            .place
            .waits(vec![need(("agent", "scout"), batch, "Send some letters")]);
    };
    waits(&phone, &["a", "b"]);
    let mut peer = opened(&mut phone, json!([])).await;
    let told = plain(phone.told().await);
    assert_eq!(told, [Event::Connected, asks("Send some letters")]);
    for (which, is_told) in [
        (&["a", "b"][..], false),
        (&["b"], false),
        (&["b", "c"], true),
        (&["c", "b", "a"], false),
    ] {
        waits(&phone, which);
        drop(peer);
        peer = listens(&mut phone, json!([])).await;
        let mut events = vec![Event::Lost, Event::Connected];
        events.extend(is_told.then(|| asks("Send some letters")));
        assert_eq!(plain(phone.told().await), events, "{which:?}");
    }
}

/// `seconds` go by in which the computer is heard.
async fn passes(peer: &Peer, seconds: u64) {
    for _ in 0..seconds {
        peer.say(frame("pong", json!({}))).await;
        sleep(Duration::from_secs(1)).await;
    }
    settle().await;
}

#[tokio::test(start_paused = true)]
async fn what_waits_is_asked_for_afresh_in_each_connection_and_in_none_between() {
    let (mut phone, peer) = connected().await;
    let asked = |phone: &Phone| phone.place.asked("GET /api/desk/floor").len();
    settle().await;
    drop(peer);
    let peer = listens(&mut phone, json!([])).await;
    for (after, times) in [(13, 2), (4, 3)] {
        passes(&peer, after).await;
        assert_eq!(asked(&phone), times, "{after} s later");
    }
    drop(peer);
    let peer = listens(&mut phone, json!([])).await;
    passes(&peer, 5).await;
    assert_eq!(asked(&phone), 4);
    drop(peer);
    sleep(Duration::from_secs(30)).await;
    assert_eq!(asked(&phone), 4);
}

#[tokio::test(start_paused = true)]
async fn what_waits_is_asked_for_again_in_one_connection_when_it_cant_be_read() {
    let (mut phone, peer) = connected().await;
    let asked = |phone: &Phone| phone.place.asked("GET /api/desk/floor").len();
    assert_eq!(asked(&phone), 1);
    for (after, times) in [(13, 1), (4, 2), (56, 2), (6, 3), (54, 3)] {
        passes(&peer, after).await;
        assert_eq!(asked(&phone), times, "{after} s later");
    }
    let one = json!({ "kind": "prompt", "requestId": "a" });
    phone
        .place
        .waits(vec![need(("agent", "scout"), one, "Run ls")]);
    passes(&peer, 10).await;
    assert_eq!(plain(phone.told().await), [asks("Run ls")]);
    passes(&peer, 200).await;
    assert_eq!(asked(&phone), 4);
}

#[tokio::test(start_paused = true)]
async fn what_became_of_a_message_before_the_conversation_isnt_told_again() {
    for (state, stand, replies) in [
        (Standing::Unsure, "answered", &["r"][..]),
        (Standing::Refused, "answered", &["r"]),
        (Standing::Unsure, "failed", &["r"]),
    ] {
        let theirs = Outgoing {
            state,
            ..typed("Which?")
        };
        let id = theirs.id;
        let mut phone = Phone::with(false, vec![theirs], |place| {
            place.keeps(row("r", "Yesterday\u{2019}s answer."));
        });
        let mut stands = stood(&id, stand, true);
        stands["replies"] = json!(replies);
        let _peer = opened(&mut phone, json!([stands])).await;
        assert_eq!(
            plain(phone.told().await),
            [Event::Connected, Event::Kept { id }]
        );
        let outbox = phone.talk.outbox().await;
        assert_eq!(outbox[0].state, Standing::Kept);
    }
}

#[tokio::test(start_paused = true)]
async fn words_go_past_a_message_that_is_the_persons_to_settle() {
    let theirs = Outgoing {
        state: Standing::Unsure,
        tried: true,
        ..typed("Which?")
    };
    let mut phone = Phone::with(false, vec![theirs.clone()], |_| {});
    let id = phone.say("Go on");
    let stands = json!([stood(&theirs.id, "unknown", false)]);
    let _peer = opened(&mut phone, stands).await;
    assert_eq!(
        plain(phone.told().await),
        [Event::Connected, Event::Kept { id }]
    );
    assert_eq!(phone.place.said(), [id]);
    assert_eq!(phone.talk.close().await[0], theirs);
}

#[tokio::test(start_paused = true)]
async fn what_is_typed_goes_with_its_files_by_what_this_phone_called_them() {
    let file = Uuid::new_v4();
    let carried = json!({ "id": file, "artifact_id": "a", "media_type": "image/jpeg", "filename": "Dog.jpeg" });
    let look = Outgoing {
        files: vec![serde_json::from_value(carried).unwrap()],
        ..typed("")
    };
    let (mut phone, _peer) = connected().await;
    phone.talk.typed(look.clone());
    phone.until(&Event::Kept { id: look.id }).await;
    let said = phone.place.asked("POST /api/desk/dm/scout/say");
    let body = json!({ "id": look.id, "text": "", "files": [file] });
    assert_eq!((said.len(), &said[0].body), (1, &body));
}
