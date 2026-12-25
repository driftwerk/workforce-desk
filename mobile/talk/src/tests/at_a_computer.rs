use std::time::Duration;

use desk_mobile_core::Why;
use serde_json::{Value, json};
use tokio::time::{Instant, sleep};
use uuid::Uuid;

use super::place::{Meets, Peer, Phone, plain, sentences, settle, typed};
use crate::{Asked, End, Event, Outgoing, Standing, Step};

async fn line(phone: &mut Phone) -> Peer {
    let peer = phone.line().await;
    peer.say(json!({ "type": "hello", "features": [] })).await;
    peer
}

async fn connected() -> (Phone, Peer) {
    let mut phone = Phone::at(false);
    let peer = line(&mut phone).await;
    assert_eq!(phone.told().await, [Event::Connected]);
    (phone, peer)
}

fn answer(id: Uuid, row: &str, text: &str) -> Value {
    json!({ "id": row, "from": "agent", "text": text, "mark": { "in_reply_to": id } })
}

fn kept(id: Uuid) -> Value {
    json!({ "id": format!("q-{id}"), "from": "user", "text": "Hi", "client_id": format!("phone:p:{id}") })
}

/// An answer as a computer keeps it of a phone's own turn.
fn unmarked(row: &str, text: &str) -> Value {
    json!({ "id": row, "from": "agent", "text": text, "mark": null })
}

fn at_work(doing: &str) -> Value {
    json!({ "needs": [], "working": [{
        "who": { "kind": "agent", "id": "scout", "name": "Scout", "engine": null },
        "place": { "kind": "dm" },
        "gist": { "for": "The build", "now": doing },
    }] })
}

fn idle() -> Value {
    json!({ "needs": [], "working": [] })
}

async fn delivered(peer: &Peer) {
    peer.say(json!({ "type": "desk_delivered", "agent_id": "scout", "channel": "desk" }))
        .await;
}

async fn floor_changed(peer: &Peer) {
    peer.say(json!({ "type": "floor_changed" })).await;
}

fn sentence(id: Uuid, text: &str) -> Event {
    Event::Sentence {
        id: Some(id),
        text: text.into(),
    }
}

fn ended(id: Uuid, how: End) -> Event {
    Event::Ended { id, how }
}

#[tokio::test(start_paused = true)]
async fn an_answer_is_read_when_it_is_there_and_said_whole() {
    let (mut phone, peer) = connected().await;
    let id = phone.say("How is the build?");
    let told = phone.told().await;
    assert_eq!(plain(told), [Event::Kept { id }]);
    let asked = phone.place.asked("POST /api/desk/dm/scout/say");
    assert_eq!(asked.len(), 1);
    assert_eq!(
        asked[0].body,
        json!({ "id": id, "text": "How is the build?" })
    );
    phone.place.has_floor(at_work("Looks at the build"));
    floor_changed(&peer).await;
    let doing = "Looks at the build".into();
    assert_eq!(phone.told().await, [Event::Working { doing }]);
    phone.place.keeps(
        json!({ "id": "q", "from": "user", "text": "How?", "client_id": format!("dm:{id}") }),
    );
    phone.place.keeps(answer(
        id,
        "r",
        "It is all green.\n```\nok\n```\nNothing waits.",
    ));
    delivered(&peer).await;
    delivered(&peer).await;
    let told = phone.told().await;
    assert!(told.iter().any(|event| matches!(
        event,
        Event::Timed {
            step: Step::FirstSentence,
            ..
        }
    )));
    assert_eq!(
        plain(told),
        [
            sentence(id, "It is all green."),
            sentence(id, "There's code in the chat."),
            sentence(id, "Nothing waits."),
            ended(id, End::Whole)
        ]
    );
    sleep(Duration::from_secs(60)).await;
    delivered(&peer).await;
    assert_eq!(phone.told().await, []);
}

#[tokio::test(start_paused = true)]
async fn an_answer_no_signal_came_of_is_found_all_the_same() {
    let (mut phone, _peer) = connected().await;
    let id = phone.say("How is it?");
    settle().await;
    phone.place.keeps(answer(id, "r", "It is all green."));
    let told = phone.until(&ended(id, End::Whole)).await;
    assert_eq!(sentences(&told), ["It is all green."]);
}

#[tokio::test(start_paused = true)]
async fn a_turn_that_ends_without_a_word_is_over() {
    let (mut phone, peer) = connected().await;
    let id = phone.say("Get it done");
    settle().await;
    phone.place.has_floor(at_work("Works"));
    floor_changed(&peer).await;
    settle().await;
    phone.place.has_floor(idle());
    floor_changed(&peer).await;
    phone.until(&ended(id, End::Later)).await;
    phone
        .place
        .keeps(json!({ "id": "w", "from": "agent", "text": "It is done by now." }));
    delivered(&peer).await;
    assert_eq!(
        plain(phone.told().await),
        [sentence(id, "It is done by now.")]
    );
}

#[tokio::test(start_paused = true)]
async fn a_message_the_computer_holds_is_asked_about_under_its_id() {
    let (mut phone, _peer) = connected().await;
    for _ in 0..10 {
        phone
            .place
            .next_say(Meets::Answer(202, json!({ "kept": false })));
    }
    let id = phone.say("When you can");
    let told = plain(phone.until(&Event::Kept { id }).await);
    assert_eq!(told, [Event::Busy { id }, Event::Kept { id }]);
    assert_eq!(phone.place.said(), [id; 11]);
}

#[tokio::test(start_paused = true)]
async fn a_message_whose_answer_was_lost_goes_again_under_its_id() {
    let (mut phone, _peer) = connected().await;
    phone.place.next_say(Meets::Lost);
    phone.place.next_say(Meets::Answer(503, Value::Null));
    phone.place.next_say(Meets::NeverLeaves);
    let id = phone.say("Do it now");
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
async fn an_answer_that_came_while_the_phone_was_away_is_said_once_it_is_back() {
    let (mut phone, peer) = connected().await;
    let id = phone.say("How is it?");
    settle().await;
    drop(peer);
    phone.place.keeps(answer(id, "r", "It is all green."));
    let _peer = line(&mut phone).await;
    let told = plain(phone.until(&ended(id, End::Whole)).await);
    assert_eq!(
        told,
        [
            Event::Kept { id },
            Event::Lost,
            Event::Connected,
            sentence(id, "It is all green."),
            ended(id, End::Whole)
        ]
    );
}

#[tokio::test(start_paused = true)]
async fn one_of_too_many_waits_and_one_refused_says_why() {
    let (mut phone, _peer) = connected().await;
    phone
        .place
        .next_say(Meets::Answer(429, json!({ "error": "too many" })));
    let id = phone.say("One more");
    let told = plain(phone.until(&Event::Kept { id }).await);
    assert_eq!(told, [Event::Busy { id }, Event::Kept { id }]);
    phone.place.keeps(answer(id, "r", "It is done now."));
    phone.until(&ended(id, End::Whole)).await;
    phone.place.next_say(Meets::Answer(
        403,
        json!({ "error": "Only on your computer." }),
    ));
    let id = phone.say("/new");
    let why = "Only on your computer.".into();
    assert_eq!(plain(phone.told().await), [Event::Refused { id, why }]);
}

#[tokio::test(start_paused = true)]
async fn an_interruption_stops_the_turn_before_anything_else_goes() {
    let (mut phone, peer) = connected().await;
    let first = phone.say("Tell me all");
    settle().await;
    phone.place.next_stop(Meets::Lost);
    phone.talk.stop();
    let second = phone.say("Just the end");
    settle().await;
    assert_eq!(phone.place.said(), [first]);
    phone
        .place
        .keeps(answer(first, "r1", "It is a long story."));
    phone
        .place
        .keeps(json!({ "id": "w", "from": "agent", "text": "Still on it here." }));
    delivered(&peer).await;
    phone.until(&Event::Kept { id: second }).await;
    assert_eq!(phone.place.asked("POST /api/desk/dm/scout/stop").len(), 2);
    phone
        .place
        .keeps(answer(second, "r2", "It all ended well."));
    delivered(&peer).await;
    let told = phone.until(&ended(second, End::Whole)).await;
    assert_eq!(sentences(&told), ["It all ended well."]);
}

#[tokio::test(start_paused = true)]
async fn one_interrupted_on_its_way_is_stopped_once_it_is_there() {
    let (mut phone, _peer) = connected().await;
    phone.place.next_say(Meets::Lost);
    let id = phone.say("Do it now");
    settle().await;
    phone.talk.stop();
    phone.until(&Event::Stopped { id }).await;
    settle().await;
    assert_eq!(phone.place.asked("POST /api/desk/dm/scout/stop").len(), 1);
}

#[tokio::test(start_paused = true)]
async fn one_whose_desk_was_stopped_says_so() {
    let (mut phone, _peer) = connected().await;
    let why = "You stopped it. Resume it in Desk on your computer.";
    phone
        .place
        .next_say(Meets::Answer(200, json!({ "kept": true, "paused": why })));
    let id = phone.say("Go on");
    let why = why.into();
    assert_eq!(
        plain(phone.told().await),
        [Event::Kept { id }, Event::Paused { id, why }]
    );
}

#[tokio::test(start_paused = true)]
async fn an_approval_waiting_there_is_told_of_once_and_only_this_agents() {
    let (mut phone, peer) = connected().await;
    let need = |id: &str, agent: &str, kind: &str| json!({ "id": id, "kind": kind, "ask": format!("{id}?"), "who": { "kind": "agent", "id": agent } });
    phone.place.has_floor(json!({ "working": [], "needs": [
        need("a", "scout", "approval"), need("b", "ada", "approval"), need("c", "scout", "question"),
    ] }));
    floor_changed(&peer).await;
    floor_changed(&peer).await;
    let asks = Event::Asks {
        what: Asked::Approval,
        words: "a?".into(),
    };
    assert_eq!(phone.told().await, [asks]);
}

#[tokio::test(start_paused = true)]
async fn what_is_typed_and_said_goes_in_order_after_what_the_outbox_held() {
    let held = Outgoing {
        state: Standing::Held,
        ..typed("Held")
    };
    let mut phone = Phone::with(false, vec![held.clone()], |place| {
        place.keeps(answer(Uuid::new_v4(), "old", "This was said before."));
    });
    let second = phone.say("Said");
    let third = typed("Typed");
    phone.talk.typed(third.clone());
    let _peer = line(&mut phone).await;
    let ids = [held.id, second, third.id];
    for (at, id) in ids.into_iter().enumerate() {
        phone.until(&Event::Kept { id }).await;
        sleep(Duration::from_secs(5)).await;
        assert_eq!(phone.place.said(), ids[..=at]);
        phone
            .place
            .keeps(answer(id, &format!("r{at}"), "It is done now."));
        let told = phone.until(&ended(id, End::Whole)).await;
        assert_eq!(sentences(&told), ["It is done now."]);
    }
}

#[tokio::test(start_paused = true)]
async fn a_turn_that_failed_says_why() {
    let (mut phone, peer) = connected().await;
    let id = phone.say("Do it now");
    settle().await;
    let mut failure = answer(id, "f", "The model is away.");
    failure["mark"]["failed"] = json!(true);
    phone.place.keeps(failure);
    delivered(&peer).await;
    let why = "The model is away.".into();
    assert_eq!(
        plain(phone.told().await),
        [Event::Kept { id }, Event::Failed { id, why }]
    );
}

#[tokio::test(start_paused = true)]
async fn a_computer_that_removed_the_phone_refuses_it() {
    let mut phone = Phone::with(false, Vec::new(), |place| {
        place.connects(Err(Why::Refused));
    });
    let id = phone.say("Hello there");
    let told = phone.until(&Event::NotSent { id }).await;
    assert_eq!(told, [Event::RefusesPhone, Event::NotSent { id }]);
}

#[tokio::test(start_paused = true)]
async fn an_answer_that_names_nobody_is_the_one_after_the_message() {
    let (mut phone, peer) = connected().await;
    phone.place.keeps(kept(Uuid::new_v4()));
    let id = phone.say("How is it?");
    settle().await;
    phone
        .place
        .keeps(unmarked("theirs", "This is for the desk."));
    phone.place.keeps(kept(id));
    delivered(&peer).await;
    let told = plain(phone.told().await);
    assert!(!told.contains(&ended(id, End::Whole)), "{told:?}");
    phone.place.keeps(unmarked("ours", "It is all green."));
    delivered(&peer).await;
    assert_eq!(
        plain(phone.told().await),
        [sentence(id, "It is all green."), ended(id, End::Whole)]
    );
}

#[tokio::test(start_paused = true)]
async fn an_answer_of_the_turn_a_message_joined_is_said_and_not_what_came_before() {
    let (mut phone, peer) = connected().await;
    let theirs = Uuid::new_v4();
    let id = phone.say("And the tests?");
    settle().await;
    phone
        .place
        .keeps(answer(theirs, "before", "This was for the desk."));
    phone.place.keeps(kept(id));
    phone
        .place
        .keeps(answer(theirs, "joined", "The tests are green too."));
    delivered(&peer).await;
    let told = phone.until(&ended(id, End::Whole)).await;
    assert_eq!(sentences(&told), ["The tests are green too."]);
}

#[tokio::test(start_paused = true)]
async fn an_answer_there_before_the_message_is_known_to_be_kept_is_said_once() {
    let (mut phone, peer) = connected().await;
    phone
        .place
        .next_say(Meets::Answer(202, json!({ "kept": false })));
    let id = phone.say("And the tests?");
    settle().await;
    phone.place.keeps(kept(id));
    phone
        .place
        .keeps(answer(Uuid::new_v4(), "r", "The tests are green too."));
    delivered(&peer).await;
    let told = plain(phone.told().await);
    assert_eq!(
        told,
        [
            Event::Busy { id },
            Event::Kept { id },
            sentence(id, "The tests are green too."),
            ended(id, End::Whole)
        ]
    );
    delivered(&peer).await;
    assert_eq!(phone.told().await, []);
}

#[tokio::test(start_paused = true)]
async fn one_the_computer_never_answers_is_unsure_in_20_seconds_and_not_asked_again() {
    let (mut phone, _peer) = connected().await;
    phone.place.next_say(Meets::Never);
    let began = Instant::now();
    let id = phone.say("Do it now");
    phone.until(&Event::Unsure { id }).await;
    assert_eq!(began.elapsed().as_secs(), 20);
    assert_eq!(phone.place.given_up(), 1);
    let next = phone.say("Are you there?");
    phone.until(&Event::Kept { id: next }).await;
    assert_eq!(phone.place.said(), [id, next]);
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
