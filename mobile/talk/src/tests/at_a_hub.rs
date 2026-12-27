use std::time::Duration;

use desk_mobile_core::Why;
use serde_json::{Value, json};
use tokio::time::{Instant, sleep};
use uuid::Uuid;

use crate::place::{LONG_AGO, Peer, Phone, plain, sentences, settle, typed};
use crate::{Asked, End, Event, OnScreen, Outgoing, Standing, Step};

const FEATURES: [&str; 4] = ["desk.place", "desk.stream", "desk.queue", "desk.client_ids"];

/// A connection to the hub, which says that the phone is connected.
async fn line(phone: &mut Phone) -> Peer {
    let peer = phone.line().await;
    connects(&peer).await;
    peer
}

async fn connects(peer: &Peer) {
    peer.say(json!({ "type": "connected", "session_id": "s", "features": FEATURES }))
        .await;
}

async fn connected() -> (Phone, Peer) {
    let mut phone = Phone::at(true);
    let peer = line(&mut phone).await;
    assert_eq!(phone.told().await, [Event::Connected]);
    (phone, peer)
}

/// A frame of the turn `sent` began.
fn of(sent: &Value, kind: &str, more: Value) -> Value {
    let mut frame = json!({ "type": kind, "session_id": "s", "turn_ref": sent["turn_ref"] });
    frame
        .as_object_mut()
        .unwrap()
        .extend(more.as_object().unwrap().clone());
    frame
}

async fn says(peer: &Peer, sent: &Value, frames: &[(&str, Value)]) {
    for (kind, more) in frames {
        peer.say(of(sent, kind, more.clone())).await;
    }
}

fn wrote(text: &str) -> (&'static str, Value) {
    ("stream_delta", json!({ "content": text }))
}

fn does(kind: &'static str) -> (&'static str, Value) {
    (kind, json!({}))
}

fn asked(id: Uuid) -> Value {
    json!({ "id": format!("row-{id}"), "from": "user", "text": "Hi", "client_id": id })
}

fn answer(id: Uuid, row: &str, text: &str) -> Value {
    json!({ "id": row, "from": "agent", "text": text, "mark": { "in_reply_to": id } })
}

fn sentence(id: Uuid, text: &str) -> Event {
    Event::Sentence {
        id: Some(id),
        text: text.into(),
    }
}

fn ended(id: Uuid) -> Event {
    Event::Ended {
        id,
        how: End::Whole,
    }
}

#[tokio::test(start_paused = true)]
async fn a_turn_is_said_sentence_by_sentence_as_it_is_written() {
    let (mut phone, mut peer) = connected().await;
    let id = phone.say("How is the build?");
    let sent = peer.hear().await;
    assert_eq!(sent["content"], "How is the build?");
    assert_eq!(sent["desk"]["message"], json!(id));
    assert_eq!(sent["desk"]["spoken"], true);
    assert_eq!(sent["desk"]["voice"]["reply"], "spoken");
    assert_eq!(sent["mode"], "queue");
    assert_eq!(sent["session_id"], "s");
    says(&peer, &sent, &[does("typing")]).await;
    let told = phone.told().await;
    let at_once = Duration::ZERO;
    let timed = |step, after| Event::Timed { id, step, after };
    assert_eq!(told, [timed(Step::Sent, at_once)]);

    sleep(Duration::from_secs(2)).await;
    says(
        &peer,
        &sent,
        &[does("stream_start"), wrote("It is all green. An")],
    )
    .await;
    let told = phone.told().await;
    let after = |event: &Event| match event {
        Event::Timed { step, after, .. } => Some((*step, after.as_secs())),
        _ => None,
    };
    assert_eq!(
        told.iter().filter_map(after).collect::<Vec<_>>(),
        [
            (Step::Kept, 2),
            (Step::FirstWords, 2),
            (Step::FirstSentence, 2)
        ]
    );
    assert!(told.contains(&Event::Words {
        id,
        text: "It is all green. An".into(),
        is_anew: false,
    }));
    assert_eq!(
        plain(told),
        [Event::Kept { id }, sentence(id, "It is all green.")]
    );
    says(
        &peer,
        &sent,
        &[
            wrote("d nothing waits"),
            does("stream_end"),
            ("turn_end", json!({ "id": "r" })),
        ],
    )
    .await;
    assert_eq!(
        plain(phone.told().await),
        [sentence(id, "And nothing waits."), ended(id)]
    );
    phone.place.keeps(asked(id));
    phone
        .place
        .keeps(answer(id, "r", "It is all green. And nothing waits"));
    peer.say(json!({ "type": "resync", "session_id": "s" }))
        .await;
    sleep(Duration::from_secs(40)).await;
    assert_eq!(phone.told().await, []);
    assert_eq!(phone.talk.close().await[0].state, Standing::Kept);
}

#[tokio::test(start_paused = true)]
async fn a_tool_is_named_once_and_what_was_broken_off_for_it_is_said() {
    let (mut phone, mut peer) = connected().await;
    let id = phone.say("Look");
    let sent = peer.hear().await;
    let tool = |said: &str| ("tool_start", json!({ "content": said }));
    says(
        &peer,
        &sent,
        &[
            does("stream_start"),
            wrote("Let me look"),
            does("stream_end"),
            tool("exec.run: Lists files"),
            tool("exec.run: Lists files · 10s"),
            does("tool_end"),
            does("stream_start"),
            wrote("I found it here. "),
            does("turn_end"),
        ],
    )
    .await;
    let working = Event::Working {
        doing: "exec.run".into(),
    };
    assert_eq!(
        plain(phone.told().await),
        [
            Event::Kept { id },
            sentence(id, "Let me look."),
            working,
            sentence(id, "I found it here."),
            ended(id)
        ]
    );
}

#[tokio::test(start_paused = true)]
async fn an_interruption_stops_the_turn_and_nothing_more_of_it_is_said() {
    let (mut phone, mut peer) = connected().await;
    let first = phone.say("Tell me all");
    let sent = peer.hear().await;
    says(
        &peer,
        &sent,
        &[does("stream_start"), wrote("It is a long story. And")],
    )
    .await;
    phone.told().await;
    phone.talk.stop();
    let second = phone.say("Just the end");
    let cancel = peer.hear().await;
    assert_eq!(
        cancel,
        json!({ "type": "cancel", "session_id": "s", "agent_id": "scout" })
    );
    let next = peer.hear().await;
    assert_eq!(next["desk"]["message"], json!(second));
    says(
        &peer,
        &sent,
        &[wrote(" then it went on. So"), does("turn_end")],
    )
    .await;
    phone.place.keeps(answer(
        first,
        "r1",
        "It is a long story. And then it went on.",
    ));
    says(
        &peer,
        &next,
        &[
            does("stream_start"),
            wrote("It all ended well."),
            does("turn_end"),
        ],
    )
    .await;
    let told = plain(phone.told().await);
    assert_eq!(told[0], Event::Stopped { id: first });
    assert_eq!(sentences(&told), ["It all ended well."]);
}

#[tokio::test(start_paused = true)]
async fn a_turn_stopped_while_away_is_stopped_once_it_is_heard_of_again() {
    let (mut phone, mut peer) = connected().await;
    let id = phone.say("Tell me all");
    let sent = peer.hear().await;
    says(&peer, &sent, &[does("stream_start")]).await;
    settle().await;
    drop(peer);
    settle().await;
    phone.talk.stop();
    let mut peer = line(&mut phone).await;
    says(
        &peer,
        &sent,
        &[("turn_snapshot", json!({ "text": "It is long. Very." }))],
    )
    .await;
    assert_eq!(peer.hear().await["type"], "cancel");
    let told = plain(phone.told().await);
    assert!(told.contains(&Event::NotStopped { id }), "{told:?}");
    assert_eq!(sentences(&told), Vec::<&str>::new());
}

#[tokio::test(start_paused = true)]
async fn what_is_said_and_typed_while_a_turn_runs_goes_after_it_in_order() {
    let (phone, mut peer) = connected().await;
    phone.say("One");
    let mut sent = peer.hear().await;
    says(&peer, &sent, &[does("stream_start")]).await;
    phone.say("Two");
    phone.talk.typed(typed("Three"));
    phone.say("Four");
    sleep(Duration::from_secs(60)).await;
    says(&peer, &sent, &[does("turn_alive")]).await;
    peer.hears_nothing().await;
    for (next, is_spoken) in [("Two", true), ("Three", false), ("Four", true)] {
        says(&peer, &sent, &[wrote("That is it."), does("turn_end")]).await;
        sent = peer.hear().await;
        assert_eq!(sent["content"], next);
        assert_eq!(sent["desk"]["spoken"], true);
        assert_eq!(sent["desk"]["voice"].is_object(), is_spoken);
        peer.hears_nothing().await;
    }
}

#[tokio::test(start_paused = true)]
async fn a_message_lost_before_it_was_kept_is_looked_for_and_never_sent_again() {
    let (mut phone, mut peer) = connected().await;
    let id = phone.say("Do it now");
    let sent = peer.hear().await;
    let after = phone.say("And that");
    settle().await;
    drop(peer);
    phone.place.keeps(asked(id));
    let mut peer = line(&mut phone).await;
    let told = plain(phone.until(&Event::Kept { id }).await);
    assert_eq!(told, [Event::Lost, Event::Connected, Event::Kept { id }]);
    says(
        &peer,
        &sent,
        &[("turn_snapshot", json!({ "text": "I am on it. The" }))],
    )
    .await;
    says(&peer, &sent, &[wrote(" rest follows."), does("turn_end")]).await;
    let told = plain(phone.told().await);
    assert_eq!(sentences(&told), ["I am on it.", "The rest follows."]);
    assert_eq!(peer.hear().await["desk"]["message"], json!(after));
}

#[tokio::test(start_paused = true)]
async fn a_message_nobody_can_say_the_fate_of_is_the_persons() {
    let (mut phone, mut peer) = connected().await;
    let id = phone.say("Do it now");
    peer.hear().await;
    drop(peer);
    let mut peer = line(&mut phone).await;
    let next = phone.say("Are you there");
    phone.until(&Event::Unsure { id }).await;
    let sent = peer.hear().await;
    assert_eq!(sent["desk"]["message"], json!(next));
    let outbox = phone.talk.outbox().await;
    assert_eq!(outbox[0].id, id);
    assert_eq!((outbox[0].state, outbox[0].tried), (Standing::Unsure, true));
    says(&peer, &sent, &[does("turn_end")]).await;
    peer.hears_nothing().await;
    phone.talk.say(id, "Do it now");
    assert_eq!(peer.hear().await["desk"]["message"], json!(id));
}

#[tokio::test(start_paused = true)]
async fn a_message_nothing_is_heard_of_has_the_connection_made_anew() {
    let (mut phone, mut peer) = connected().await;
    let began = Instant::now();
    let id = phone.say("Do it now");
    peer.hear().await;
    let _again = line(&mut phone).await;
    assert_eq!(began.elapsed().as_secs(), 20);
    phone.until(&Event::Unsure { id }).await;
}

#[tokio::test(start_paused = true)]
async fn a_message_doubted_without_a_connection_is_unsure_in_time() {
    let (mut phone, mut peer) = connected().await;
    let id = phone.say("Do it now");
    peer.hear().await;
    phone.place.connects(Err(Why::NeverLeft));
    let began = Instant::now();
    drop(peer);
    phone.until(&Event::Unsure { id }).await;
    assert_eq!(began.elapsed().as_secs(), 20);
}

#[tokio::test(start_paused = true)]
async fn an_answer_that_was_whole_before_the_phone_was_back_is_read_and_said() {
    let (mut phone, mut peer) = connected().await;
    let id = phone.say("How is it?");
    let sent = peer.hear().await;
    says(&peer, &sent, &[does("tool_start")]).await;
    settle().await;
    drop(peer);
    phone.place.keeps(asked(id));
    phone
        .place
        .keeps(answer(id, "r", "It is all green. Nothing waits."));
    let _peer = line(&mut phone).await;
    let told = plain(phone.until(&ended(id)).await);
    assert_eq!(sentences(&told), ["It is all green.", "Nothing waits."]);
    sleep(Duration::from_secs(60)).await;
    assert_eq!(sentences(&phone.told().await), Vec::<&str>::new());
}

#[tokio::test(start_paused = true)]
async fn a_reply_cut_off_goes_on_where_it_was() {
    for is_over in [false, true] {
        let (mut phone, mut peer) = connected().await;
        let id = phone.say("How is it?");
        let sent = peer.hear().await;
        let start = [does("stream_start"), wrote("One is here. Two is")];
        says(&peer, &sent, &start).await;
        assert_eq!(sentences(&phone.told().await), ["One is here."]);
        drop(peer);
        phone.place.keeps(asked(id));
        if is_over {
            phone
                .place
                .keeps(answer(id, "r", "One is here. Two is there. Three."));
        }
        let peer = line(&mut phone).await;
        if !is_over {
            let snapshot = json!({ "text": "One is here. Two is there. Th" });
            says(&peer, &sent, &[("turn_snapshot", snapshot.clone())]).await;
            says(&peer, &sent, &[("turn_snapshot", snapshot), wrote("ree.")]).await;
            says(&peer, &sent, &[does("turn_end"), does("turn_end")]).await;
        }
        let told = plain(phone.until(&ended(id)).await);
        assert_eq!(sentences(&told), ["Two is there.", "Three."], "{is_over}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_reply_nothing_more_can_be_had_of_ends_as_it_is() {
    let (mut phone, mut peer) = connected().await;
    let id = phone.say("How is it?");
    let sent = peer.hear().await;
    says(
        &peer,
        &sent,
        &[does("stream_start"), wrote("One is here. Two is")],
    )
    .await;
    settle().await;
    drop(peer);
    let _peer = line(&mut phone).await;
    let last = Event::Ended {
        id,
        how: End::Partial,
    };
    let told = plain(phone.until(&last).await);
    assert_eq!(sentences(&told), ["One is here.", "Two is."]);
}

#[tokio::test(start_paused = true)]
async fn a_resync_midway_neither_repeats_nor_drops() {
    let (mut phone, mut peer) = connected().await;
    let id = phone.say("How is it?");
    let sent = peer.hear().await;
    says(
        &peer,
        &sent,
        &[does("stream_start"), wrote("One is here. Tw")],
    )
    .await;
    peer.say(json!({ "type": "resync", "session_id": "s" }))
        .await;
    let snapshot = json!({ "text": "One is here. Two is there. Three" });
    says(
        &peer,
        &sent,
        &[
            ("turn_snapshot", snapshot),
            wrote(" is gone. "),
            does("turn_end"),
        ],
    )
    .await;
    let told = plain(phone.until(&ended(id)).await);
    assert_eq!(
        sentences(&told),
        ["One is here.", "Two is there.", "Three is gone."]
    );
}

#[tokio::test(start_paused = true)]
async fn a_message_not_taken_as_the_agent_is_busy_waits_and_goes_again() {
    let (mut phone, mut peer) = connected().await;
    let id = phone.say("How is it?");
    for _ in 0..12 {
        let sent = peer.hear().await;
        assert_eq!(sent["desk"]["message"], json!(id));
        says(
            &peer,
            &sent,
            &[("error", json!({ "content": "busy" })), does("turn_end")],
        )
        .await;
    }
    let sent = peer.hear().await;
    says(
        &peer,
        &sent,
        &[
            does("stream_start"),
            wrote("It is all well."),
            does("turn_end"),
        ],
    )
    .await;
    let told = plain(phone.told().await);
    assert_eq!(
        told,
        [
            Event::Busy { id },
            Event::Kept { id },
            sentence(id, "It is all well."),
            ended(id)
        ]
    );
}

#[tokio::test(start_paused = true)]
async fn a_message_refused_is_told_from_a_turn_that_failed() {
    let (mut phone, mut peer) = connected().await;
    let why = || "no such model".to_owned();
    let fails = || [("error", json!({ "content": why() })), does("turn_end")];
    let first = phone.say("One");
    let sent = peer.hear().await;
    says(&peer, &sent, &fails()).await;
    let second = phone.say("Two");
    let sent = peer.hear().await;
    says(&peer, &sent, &[does("stream_start")]).await;
    says(&peer, &sent, &fails()).await;
    let mut failure = answer(second, "f", &why());
    failure["mark"]["failed"] = json!(true);
    phone.place.keeps(failure);
    let told = plain(phone.told().await);
    assert_eq!(
        told,
        [
            Event::Refused {
                id: first,
                why: why()
            },
            Event::Kept { id: second },
            Event::Failed {
                id: second,
                why: why()
            }
        ]
    );
    let outbox = phone.talk.outbox().await;
    assert_eq!(outbox[0].state, Standing::Refused);
    assert_eq!(outbox[1].state, Standing::Kept);
    phone.talk.say(first, "One");
    assert_eq!(peer.hear().await["desk"]["message"], json!(first));
}

#[tokio::test(start_paused = true)]
async fn a_conversation_goes_on_in_its_next_session() {
    let (mut phone, mut peer) = connected().await;
    let id = phone.say("One");
    let sent = peer.hear().await;
    says(&peer, &sent, &[does("typing")]).await;
    peer.say(json!({ "type": "session_rollover", "session_id": "s2" }))
        .await;
    for (kind, more) in [
        does("stream_start"),
        wrote("It is all well."),
        does("turn_end"),
    ] {
        let mut frame = of(&sent, kind, more);
        frame["session_id"] = json!("s2");
        peer.say(frame).await;
    }
    let told = plain(phone.told().await);
    assert_eq!(told.last(), Some(&ended(id)));
    phone.say("Two");
    assert_eq!(peer.hear().await["session_id"], "s2");
    phone.talk.stop();
    assert_eq!(peer.hear().await["session_id"], "s2");
}

#[tokio::test(start_paused = true)]
async fn what_was_said_and_not_sent_in_20_seconds_isnt_sent_later() {
    let mut phone = Phone::with(true, Vec::new(), |place| {
        place.connects(Err(Why::NeverLeft));
    });
    let began = Instant::now();
    let id = phone.say("Now or never");
    let kept = typed("Whenever");
    phone.talk.typed(kept.clone());
    let told = phone.until(&Event::NotSent { id }).await;
    assert_eq!(told, [Event::NotSent { id }]);
    assert_eq!(began.elapsed().as_secs(), 20);
    phone.place.connects(Ok(()));
    let mut peer = line(&mut phone).await;
    assert_eq!(peer.hear().await["desk"]["message"], json!(kept.id));
    let outbox = phone.talk.close().await;
    assert_eq!((outbox[0].id, outbox[0].state), (id, Standing::Refused));
    assert!(!outbox[0].tried);
}

#[tokio::test(start_paused = true)]
async fn words_that_wait_for_a_turn_expire_only_from_when_the_connection_went() {
    let (mut phone, mut peer) = connected().await;
    phone.say("One");
    let sent = peer.hear().await;
    says(&peer, &sent, &[does("stream_start")]).await;
    let id = phone.say("Two");
    for _ in 0..3 {
        sleep(Duration::from_secs(30)).await;
        says(&peer, &sent, &[does("turn_alive")]).await;
    }
    phone.place.connects(Err(Why::NeverLeft));
    drop(peer);
    let began = Instant::now();
    phone.until(&Event::NotSent { id }).await;
    assert_eq!(began.elapsed().as_secs(), 20);
}

#[tokio::test(start_paused = true)]
async fn a_workspace_that_refuses_the_phone_is_said_to_once() {
    let mut phone = Phone::with(true, Vec::new(), |place| {
        place.connects(Err(Why::Refused));
    });
    sleep(Duration::from_secs(60)).await;
    assert_eq!(phone.told().await, [Event::RefusesPhone]);
    assert!(phone.place.dialed().len() > 2);
    phone.place.connects(Ok(()));
    let _peer = line(&mut phone).await;
    phone.until(&Event::Connected).await;
}

#[tokio::test(start_paused = true)]
async fn nothing_is_sent_to_a_workspace_that_cant_say_whether_it_came() {
    let mut phone = Phone::at(true);
    let mut peer = phone.line().await;
    peer.say(json!({ "type": "connected", "session_id": "s", "features": ["desk.place"] }))
        .await;
    let id = phone.say("Hello there");
    assert_eq!(phone.until(&Event::NotSent { id }).await[0], Event::TooOld);
    peer.hears_nothing().await;
}

#[tokio::test(start_paused = true)]
async fn a_connection_that_says_nothing_is_made_anew() {
    let (mut phone, _silent) = connected().await;
    phone.place.falls_silent();
    let began = Instant::now();
    let _peer = line(&mut phone).await;
    assert!(began.elapsed() <= Duration::from_secs(46));
    let told = phone.until(&Event::Connected).await;
    assert_eq!(told, [Event::Lost, Event::Connected]);
}

#[tokio::test(start_paused = true)]
async fn an_approval_and_a_sign_in_are_asked_for_once() {
    let (mut phone, mut peer) = connected().await;
    let id = phone.say("Send it");
    let sent = peer.hear().await;
    let prompt = json!({ "request_id": "p1", "content": "Send the email to Ada?" });
    says(
        &peer,
        &sent,
        &[
            ("permission_prompt", prompt.clone()),
            ("permission_prompt", prompt),
        ],
    )
    .await;
    says(
        &peer,
        &sent,
        &[("connect_prompt", json!({ "content": "Connect your mail" }))],
    )
    .await;
    let asks = |what, words: &str| Event::Asks {
        what,
        tool: None,
        words: OnScreen::new(words),
    };
    assert_eq!(
        plain(phone.told().await),
        [
            Event::Kept { id },
            asks(Asked::Approval, "Send the email to Ada?"),
            asks(Asked::SignIn, "Connect your mail")
        ]
    );
}

#[tokio::test(start_paused = true)]
async fn what_a_boss_tells_is_said_and_its_working_notes_arent() {
    let (mut phone, mut peer) = connected().await;
    let id = phone.say("Get it done");
    let sent = peer.hear().await;
    says(&peer, &sent, &[does("turn_end")]).await;
    let later = Event::Ended {
        id,
        how: End::Later,
    };
    assert_eq!(plain(phone.told().await), [Event::Kept { id }, later]);
    let own =
        |kind: &str, content: &str| json!({ "type": kind, "session_id": "s", "content": content });
    peer.say(own("stream_start", "")).await;
    peer.say(own("stream_delta", "I should ask the team first. Then"))
        .await;
    phone.place.keeps(
        json!({ "id": "n", "from": "agent", "text": "I should ask.", "mark": { "note": true } }),
    );
    phone.place.keeps(json!({ "id": "w", "from": "agent", "text": "It is under way now. Two are on it.", "mark": null }));
    peer.say(own("message", "It is under way now. Two are on it."))
        .await;
    let next = phone.say("Good");
    assert_eq!(peer.hear().await["desk"]["message"], json!(next));
    let told = phone.told().await;
    assert_eq!(
        plain(told.clone()),
        [
            sentence(id, "It is under way now."),
            sentence(id, "Two are on it.")
        ]
    );
    assert!(told.iter().any(|event| matches!(
        event,
        Event::Timed {
            step: Step::FirstSentence,
            ..
        }
    )));
}

#[tokio::test(start_paused = true)]
async fn what_was_there_before_and_what_others_asked_isnt_said() {
    let mut phone = Phone::with(true, Vec::new(), |place| {
        place.keeps(answer(Uuid::new_v4(), "old", "This was said before."));
    });
    let peer = line(&mut phone).await;
    settle().await;
    let elsewhere = json!({ "turn_ref": "other" });
    phone
        .place
        .keeps(answer(Uuid::new_v4(), "new", "This is for another screen."));
    says(
        &peer,
        &elsewhere,
        &[
            does("stream_start"),
            wrote("This is for another screen. "),
            does("turn_end"),
        ],
    )
    .await;
    assert_eq!(phone.told().await, [Event::Connected]);
}

#[tokio::test(start_paused = true)]
async fn nothing_goes_while_a_turn_begun_elsewhere_runs() {
    let (phone, mut peer) = connected().await;
    let elsewhere = json!({ "turn_ref": "other" });
    says(&peer, &elsewhere, &[does("stream_start")]).await;
    settle().await;
    phone.say("Mine");
    peer.hears_nothing().await;
    says(&peer, &elsewhere, &[does("turn_end")]).await;
    assert_eq!(peer.hear().await["content"], "Mine");
}

#[tokio::test(start_paused = true)]
async fn what_the_outbox_holds_goes_first_and_what_left_before_is_only_looked_for() {
    let gone = Outgoing {
        at: LONG_AGO.into(),
        ..typed("Gone")
    };
    let (there, waits) = (typed("There"), typed("Waits"));
    let left = |message: &Outgoing, state| Outgoing {
        state,
        tried: true,
        ..message.clone()
    };
    let held = vec![
        left(&there, Standing::Waiting),
        left(&gone, Standing::Sending),
        waits.clone(),
    ];
    let mut phone = Phone::with(true, held, |place| place.keeps(asked(there.id)));
    let id = phone.say("Said");
    let mut peer = line(&mut phone).await;
    let sent = peer.hear().await;
    assert_eq!(sent["desk"]["message"], json!(waits.id));
    let told = plain(phone.told().await);
    assert_eq!(
        told,
        [
            Event::Connected,
            Event::Kept { id: there.id },
            Event::Unsure { id: gone.id }
        ]
    );
    says(&peer, &sent, &[does("turn_end")]).await;
    assert_eq!(peer.hear().await["desk"]["message"], json!(id));
}

#[tokio::test(start_paused = true)]
async fn what_is_the_persons_to_settle_stays_theirs_as_words_go_past_it() {
    for state in [Standing::Refused, Standing::Unsure] {
        let theirs = Outgoing {
            state,
            tried: state == Standing::Unsure,
            why: Some("Why it is".into()),
            ..typed("Which?")
        };
        let of_another = Outgoing {
            agent: "ada".into(),
            ..typed("Not ours")
        };
        let (before, behind) = (typed("One"), typed("Two"));
        let held = vec![before.clone(), of_another, theirs.clone(), behind.clone()];
        let mut phone = Phone::with(true, held, |place| {
            place.keeps(answer(Uuid::new_v4(), "last", "This was said before."));
            place.keeps(
                json!({ "id": "n", "from": "agent", "text": "Hm.", "mark": { "note": true } }),
            );
        });
        let said = phone.say("Three");
        let mut peer = line(&mut phone).await;
        for id in [before.id, said] {
            let sent = peer.hear().await;
            assert_eq!(sent["desk"]["message"], json!(id));
            says(&peer, &sent, &[wrote("Done. "), does("turn_end")]).await;
            phone.told().await;
        }
        peer.hears_nothing().await;
        let left = phone.talk.close().await;
        assert!(left.contains(&theirs) && left.contains(&behind));
        let left: Vec<Uuid> = left.iter().map(|out| out.id).collect();
        assert_eq!(left, [before.id, theirs.id, behind.id, said]);
    }
}

#[tokio::test(start_paused = true)]
async fn what_waits_goes_back_in_the_order_it_was_handed_over() {
    let theirs = Outgoing {
        state: Standing::Refused,
        ..typed("Which?")
    };
    let held = vec![typed("One"), theirs, typed("Two")];
    let phone = Phone::with(true, held.clone(), |_| {});
    assert_eq!(phone.talk.close().await, held);
}

#[tokio::test(start_paused = true)]
async fn what_waited_behind_a_message_goes_once_that_is_settled() {
    for is_found in [true, false] {
        let theirs = Outgoing {
            state: Standing::Unsure,
            tried: true,
            ..typed("Which?")
        };
        let old = Outgoing {
            at: LONG_AGO.into(),
            ..typed("Written long ago")
        };
        let behind = typed("Two");
        let held = vec![theirs.clone(), old.clone(), behind.clone()];
        let mut phone = Phone::with(true, held, |place| {
            if is_found {
                place.keeps(asked(theirs.id));
                place.keeps(answer(theirs.id, "r", "This one."));
            }
        });
        let said = phone.say("Three");
        if !is_found {
            phone.talk.typed(theirs.clone());
        }
        let mut peer = line(&mut phone).await;
        let again = (!is_found).then_some(theirs.id);
        for id in again.into_iter().chain([behind.id, said]) {
            let sent = peer.hear().await;
            assert_eq!(sent["desk"]["message"], json!(id));
            says(&peer, &sent, &[wrote("Done. "), does("turn_end")]).await;
            phone.told().await;
        }
        peer.hears_nothing().await;
        assert!(phone.talk.close().await.contains(&old));
    }
}

#[tokio::test(start_paused = true)]
async fn what_became_of_a_message_before_the_conversation_isnt_told_again() {
    for (state, has_failed) in [
        (Standing::Unsure, false),
        (Standing::Refused, false),
        (Standing::Unsure, true),
    ] {
        let theirs = Outgoing {
            state,
            ..typed("Which?")
        };
        let id = theirs.id;
        let mut phone = Phone::with(true, vec![theirs], |place| {
            place.keeps(asked(id));
            let mut old = answer(id, "r", "Yesterday\u{2019}s answer.");
            old["mark"]["failed"] = json!(has_failed);
            place.keeps(old);
        });
        let mut peer = line(&mut phone).await;
        assert_eq!(
            plain(phone.told().await),
            [Event::Connected, Event::Kept { id }]
        );
        let next = phone.say("And now?");
        assert_eq!(peer.hear().await["desk"]["message"], json!(next));
    }
}

#[tokio::test(start_paused = true)]
async fn what_is_said_and_not_sent_is_placed_after_what_the_page_showed_last() {
    let mut phone = Phone::with(true, Vec::new(), |place| {
        place.keeps(answer(Uuid::new_v4(), "last", "This was said before."));
        place.keeps(json!({ "id": "n", "from": "agent", "text": "Hm.", "mark": { "note": true } }));
    });
    let peer = line(&mut phone).await;
    phone.told().await;
    phone.place.connects(Err(desk_mobile_core::Why::NeverLeft));
    drop(peer);
    settle().await;
    let id = phone.say("One");
    phone.until(&Event::NotSent { id }).await;
    assert_eq!(phone.talk.outbox().await[0].rest["after"], "last");
}

#[tokio::test(start_paused = true)]
async fn two_conversations_at_once_never_mix() {
    let (mut one, mut to_one) = connected().await;
    let (mut other, mut to_other) = connected().await;
    let (first, second) = (one.say("One"), other.say("Other"));
    let (sent, also) = (to_one.hear().await, to_other.hear().await);
    says(
        &to_one,
        &sent,
        &[does("stream_start"), wrote("This is for one. ")],
    )
    .await;
    says(
        &to_other,
        &also,
        &[does("stream_start"), wrote("That is for other. ")],
    )
    .await;
    settle().await;
    one.talk.stop();
    says(&to_other, &also, &[does("turn_end")]).await;
    let (told, also_told) = (plain(one.told().await), plain(other.told().await));
    assert_eq!(sentences(&told), ["This is for one."]);
    assert_eq!(told.last(), Some(&Event::Stopped { id: first }));
    assert_eq!(sentences(&also_told), ["That is for other."]);
    assert_eq!(also_told.last(), Some(&ended(second)));
}

#[tokio::test(start_paused = true)]
async fn a_conversation_that_cant_be_read_for_now_is_read_again_before_anything_goes() {
    let mut phone = Phone::with(true, Vec::new(), |place| place.is_unread(Some(502)));
    let mut peer = line(&mut phone).await;
    phone.say("Hello there");
    peer.hears_nothing().await;
    phone.place.is_unread(None);
    assert_eq!(peer.hear().await["content"], "Hello there");
}

#[tokio::test(start_paused = true)]
async fn one_handed_over_just_after_it_left_has_the_time_to_arrive() {
    let left = Outgoing {
        state: Standing::Sending,
        tried: true,
        ..typed("Just now")
    };
    let id = left.id;
    let mut phone = Phone::with(true, vec![left], |_| {});
    let began = Instant::now();
    let mut peer = line(&mut phone).await;
    let next = phone.say("Said");
    assert_eq!(phone.told().await, [Event::Connected]);
    phone.place.keeps(asked(id));
    phone.until(&Event::Kept { id }).await;
    assert_eq!(began.elapsed().as_secs(), 5);
    assert_eq!(peer.hear().await["desk"]["message"], json!(next));
}

#[tokio::test(start_paused = true)]
async fn one_that_failed_before_a_word_and_is_in_the_conversation_isnt_refused() {
    let (mut phone, mut peer) = connected().await;
    let id = phone.say("One");
    let sent = peer.hear().await;
    phone.place.keeps(asked(id));
    let why = "the model is away";
    says(
        &peer,
        &sent,
        &[
            does("typing"),
            ("error", json!({ "content": why })),
            does("turn_end"),
        ],
    )
    .await;
    let why = why.into();
    assert_eq!(
        plain(phone.told().await),
        [Event::Kept { id }, Event::Failed { id, why }]
    );
    let outbox = phone.talk.close().await;
    assert_eq!((outbox[0].state, outbox[0].tried), (Standing::Kept, true));
}

#[tokio::test(start_paused = true)]
async fn one_on_its_way_as_it_closes_goes_back_with_what_it_is_looked_for_by() {
    for is_spoken in [true, false] {
        let mut phone = Phone::with(true, Vec::new(), |place| {
            place.keeps(answer(Uuid::new_v4(), "last", "This was said before."));
        });
        let mut peer = line(&mut phone).await;
        match is_spoken {
            true => {
                phone.say("One");
            }
            false => phone.talk.typed(typed("One")),
        }
        peer.hear().await;
        let outbox = phone.talk.close().await;
        let state = match is_spoken {
            true => Standing::Unsure,
            false => Standing::Waiting,
        };
        assert_eq!((outbox[0].state, outbox[0].tried), (state, true));
        assert_eq!(outbox[0].rest["after"], "last");
        assert!(outbox[0].rest["triedAt"].is_string());
    }
}

#[tokio::test(start_paused = true)]
async fn an_unsure_one_the_conversation_shows_later_is_kept_and_its_answer_said() {
    let (mut phone, mut peer) = connected().await;
    let id = phone.say("How is the build?");
    peer.hear().await;
    phone.place.connects(Err(Why::NeverLeft));
    drop(peer);
    phone.until(&Event::Unsure { id }).await;
    phone.place.keeps(asked(id));
    phone.place.keeps(answer(id, "r", "It is all green."));
    phone.place.connects(Ok(()));
    let mut peer = line(&mut phone).await;
    let told = plain(phone.told().await);
    assert_eq!(
        told,
        [
            Event::Connected,
            Event::Kept { id },
            sentence(id, "It is all green."),
            ended(id)
        ]
    );
    phone.talk.say(id, "How is the build?");
    peer.hears_nothing().await;
}

#[tokio::test(start_paused = true)]
async fn a_late_snapshot_of_a_turn_that_is_over_stops_nothing() {
    let (phone, mut peer) = connected().await;
    let id = phone.say("One");
    let sent = peer.hear().await;
    says(
        &peer,
        &sent,
        &[does("stream_start"), wrote("One is here. ")],
    )
    .await;
    settle().await;
    phone.place.keeps(asked(id));
    phone.place.keeps(answer(id, "r", "One is here."));
    phone.say("Two");
    peer.say(json!({ "type": "resync", "session_id": "s" }))
        .await;
    assert_eq!(peer.hear().await["content"], "Two");
    let snapshot = json!({ "text": "One is here." });
    says(
        &peer,
        &sent,
        &[("turn_snapshot", snapshot), does("turn_end")],
    )
    .await;
    peer.hears_nothing().await;
}

#[tokio::test(start_paused = true)]
async fn one_stopped_before_it_was_known_to_be_kept_isnt_said_to_be() {
    let (mut phone, mut peer) = connected().await;
    let id = phone.say("Send the mail");
    let sent = peer.hear().await;
    phone.talk.stop();
    assert_eq!(plain(phone.told().await), [Event::Stopped { id }]);
    assert_eq!(phone.talk.outbox().await[0].state, Standing::Unsure);
    phone.place.keeps(asked(id));
    phone.place.keeps(answer(id, "r", "It was on its way."));
    says(&peer, &sent, &[does("turn_end")]).await;
    assert_eq!(phone.told().await, [Event::Kept { id }]);
    assert_eq!(phone.talk.outbox().await[0].state, Standing::Kept);
}

#[tokio::test(start_paused = true)]
async fn a_stopped_one_goes_back_as_the_persons_to_settle() {
    let (phone, mut peer) = connected().await;
    phone.talk.typed(typed("Send the mail"));
    peer.hear().await;
    phone.place.connects(Err(Why::NeverLeft));
    drop(peer);
    settle().await;
    phone.talk.stop();
    let outbox = phone.talk.close().await;
    assert_eq!((outbox[0].state, outbox[0].tried), (Standing::Unsure, true));
}

#[tokio::test(start_paused = true)]
async fn words_that_waited_behind_a_turn_arent_sent_long_after_the_line_went_quiet() {
    let (mut phone, mut peer) = connected().await;
    let one = phone.say("One");
    let sent = peer.hear().await;
    says(&peer, &sent, &[does("stream_start")]).await;
    settle().await;
    let two = phone.say("Two");
    settle().await;
    tokio::time::advance(Duration::from_secs(600)).await;
    phone.place.keeps(asked(one));
    phone.place.keeps(answer(one, "r", "One is all done."));
    drop(peer);
    let mut peer = line(&mut phone).await;
    phone.until(&Event::NotSent { id: two }).await;
    peer.hears_nothing().await;
}

#[tokio::test(start_paused = true)]
async fn what_came_too_late_to_be_sent_isnt_though_the_line_answers_at_last() {
    let (mut phone, mut peer) = connected().await;
    phone.say("One");
    let sent = peer.hear().await;
    says(&peer, &sent, &[does("stream_start")]).await;
    settle().await;
    let two = phone.say("Two");
    settle().await;
    says(&peer, &sent, &[does("turn_end")]).await;
    tokio::time::advance(Duration::from_secs(600)).await;
    phone.until(&Event::NotSent { id: two }).await;
}

fn again(first: &str) -> Outgoing {
    let mut message = serde_json::to_value(typed("How is the build?")).unwrap();
    message["again"] = json!(first);
    serde_json::from_value(message).unwrap()
}

#[tokio::test(start_paused = true)]
async fn one_sent_again_for_another_goes_only_while_nothing_answers_that() {
    let first = Uuid::new_v4();
    let row = format!("row-{first}");
    for is_answered in [false, true] {
        let anew = again(&row);
        let mut phone = Phone::with(true, vec![anew.clone()], |place| {
            place.keeps(asked(first));
            if is_answered {
                place.keeps(answer(first, "r", "All green."));
            }
        });
        let mut peer = line(&mut phone).await;
        let next = phone.say("And now?");
        let sent = peer.hear().await;
        let expected = if is_answered { next } else { anew.id };
        assert_eq!(sent["desk"]["message"], json!(expected));
        let outbox = phone.talk.outbox().await;
        assert_eq!(outbox.iter().any(|m| m.id == anew.id), !is_answered);
    }
}

const TEN_MINUTES: Duration = Duration::from_secs(600);

#[tokio::test(start_paused = true)]
async fn what_was_said_before_the_phone_slept_isnt_sent_after() {
    let mut phone = Phone::with(true, Vec::new(), |place| {
        place.connects(Err(Why::NeverLeft));
    });
    let id = phone.say("Now or never");
    settle().await;
    phone.place.sleeps(TEN_MINUTES);
    phone.place.connects(Ok(()));
    let mut peer = line(&mut phone).await;
    phone.until(&Event::NotSent { id }).await;
    peer.hears_nothing().await;
}

#[tokio::test(start_paused = true)]
async fn what_a_line_still_says_after_the_phone_slept_sends_nothing_old() {
    let (mut phone, mut peer) = connected().await;
    phone.say("One");
    let sent = peer.hear().await;
    says(&peer, &sent, &[does("stream_start")]).await;
    settle().await;
    let id = phone.say("Two");
    settle().await;
    phone.place.sleeps(TEN_MINUTES);
    says(&peer, &sent, &[does("turn_end")]).await;
    settle().await;
    peer.hears_nothing().await;
    phone.until(&Event::NotSent { id }).await;
    let mut peer = line(&mut phone).await;
    peer.hears_nothing().await;
}

#[tokio::test(start_paused = true)]
async fn a_phone_that_wakes_connects_anew_at_once() {
    for is_hub in [true, false] {
        let mut phone = Phone::at(is_hub);
        let _old = phone.line().await;
        phone.place.connects(Err(Why::NeverLeft));
        phone.talk.wake();
        settle().await;
        phone.place.sleeps(TEN_MINUTES);
        phone.place.connects(Ok(()));
        let began = Instant::now();
        phone.talk.wake();
        let _peer = phone.line().await;
        assert_eq!(began.elapsed(), Duration::ZERO);
    }
}

#[tokio::test(start_paused = true)]
async fn what_it_writes_is_told_piece_by_piece() {
    let (mut phone, mut peer) = connected().await;
    let id = phone.say("How is it?");
    let sent = peer.hear().await;
    says(
        &peer,
        &sent,
        &[does("stream_start"), wrote("It is "), wrote("all")],
    )
    .await;
    says(&peer, &sent, &[does("stream_discard"), wrote("Not yet")]).await;
    let snapshot = json!({ "text": "Not yet done" });
    says(&peer, &sent, &[("turn_snapshot", snapshot)]).await;
    let words = |event: Event| match event {
        Event::Words { text, is_anew, .. } => Some((text, is_anew)),
        _ => None,
    };
    let told: Vec<_> = phone.told().await.into_iter().filter_map(words).collect();
    let told: Vec<_> = told
        .iter()
        .map(|(text, is_anew)| (text.as_str(), *is_anew))
        .collect();
    let expected = [
        ("It is ", false),
        ("all", false),
        ("", true),
        ("Not yet", false),
        (" done", false),
    ];
    assert_eq!(told, expected, "{id}");
}

#[tokio::test(start_paused = true)]
async fn a_reminder_is_said_beside_the_turn_it_comes_in() {
    let (mut phone, mut peer) = connected().await;
    let id = phone.say("Get it done");
    let sent = peer.hear().await;
    says(&peer, &sent, &[does("turn_end")]).await;
    let told = plain(phone.told().await);
    assert_eq!(told[0], Event::Kept { id });
    phone.place.keeps(json!({ "id": "m", "from": "agent", "text": "Your call is soon.", "mark": { "delivery": "reminder" } }));
    phone
        .place
        .keeps(json!({ "id": "w", "from": "agent", "text": "It is under way now." }));
    peer.say(json!({ "type": "message", "session_id": "s", "content": "Your call is soon." }))
        .await;
    let aside = Event::Sentence {
        id: None,
        text: "Your call is soon.".into(),
    };
    assert_eq!(
        plain(phone.told().await),
        [aside, sentence(id, "It is under way now.")]
    );
}

#[tokio::test(start_paused = true)]
async fn one_sent_again_for_another_that_left_before_is_looked_for_first() {
    let first = Uuid::new_v4();
    let left = Outgoing {
        tried: true,
        ..again(&format!("row-{first}"))
    };
    let mut phone = Phone::with(true, vec![left.clone()], |place| place.keeps(asked(first)));
    let mut peer = line(&mut phone).await;
    assert_eq!(peer.hear().await["desk"]["message"], json!(left.id));
}

#[tokio::test(start_paused = true)]
async fn one_sent_again_where_nobody_can_say_what_was_answered_holds_nothing_up() {
    let anew = again("row");
    let mut phone = Phone::with(true, vec![anew.clone()], |place| place.is_unread(Some(403)));
    let mut peer = line(&mut phone).await;
    let id = phone.say("Go on");
    let told = phone.told().await;
    assert!(
        told.iter()
            .any(|event| matches!(event, Event::Refused { id, .. } if *id == anew.id))
    );
    assert_eq!(peer.hear().await["desk"]["message"], json!(id));
}

#[tokio::test(start_paused = true)]
async fn one_sent_again_for_another_waits_until_every_turn_that_runs_has_said_so() {
    let first = Uuid::new_v4();
    let anew = again(&format!("row-{first}"));
    let mut phone = Phone::with(true, vec![anew.clone()], |place| place.keeps(asked(first)));
    let mut peer = line(&mut phone).await;
    let began = Instant::now();
    assert_eq!(peer.hear().await["desk"]["message"], json!(anew.id));
    assert!(began.elapsed() >= Duration::from_secs(14));
}

#[tokio::test(start_paused = true)]
async fn a_stop_reaches_a_workspace_though_the_conversation_closes_at_once() {
    let (phone, mut peer) = connected().await;
    phone.say("Do a big thing");
    let sent = peer.hear().await;
    says(&peer, &sent, &[does("stream_start")]).await;
    settle().await;
    phone.talk.stop();
    phone.talk.close().await;
    assert_eq!(peer.hear().await["type"], "cancel");
}

#[tokio::test(start_paused = true)]
async fn what_waited_through_a_short_sleep_isnt_sent_as_the_line_is_ready() {
    let (mut phone, peer) = connected().await;
    drop(peer);
    let mut peer = phone.line().await;
    let id = phone.say("Now or never");
    settle().await;
    phone.place.sleeps(Duration::from_secs(30));
    connects(&peer).await;
    phone.until(&Event::NotSent { id }).await;
    peer.hears_nothing().await;
}

#[tokio::test(start_paused = true)]
async fn an_unsure_one_found_after_an_interruption_is_kept_and_not_said() {
    let (mut phone, mut peer) = connected().await;
    let first = phone.say("How is the build?");
    peer.hear().await;
    phone.place.connects(Err(Why::NeverLeft));
    drop(peer);
    phone.until(&Event::Unsure { id: first }).await;
    phone.place.connects(Ok(()));
    let mut peer = line(&mut phone).await;
    let next = phone.say("Do a big thing");
    let sent = peer.hear().await;
    says(&peer, &sent, &[does("stream_start")]).await;
    phone.told().await;
    phone.place.keeps(asked(first));
    phone.place.keeps(answer(first, "r", "It is all green."));
    phone.talk.stop();
    let told = plain(phone.told().await);
    assert_eq!(
        told,
        [Event::Stopped { id: next }, Event::Kept { id: first }]
    );
}

#[tokio::test(start_paused = true)]
async fn one_said_again_after_an_interruption_is_answered_aloud() {
    let (mut phone, mut peer) = connected().await;
    let id = phone.say("How is the build?");
    for is_first in [true, false] {
        peer.hear().await;
        phone.place.connects(Err(Why::NeverLeft));
        drop(peer);
        phone.until(&Event::Unsure { id }).await;
        if !is_first {
            phone.place.keeps(asked(id));
            phone.place.keeps(answer(id, "r", "It is all green."));
        }
        phone.place.connects(Ok(()));
        peer = line(&mut phone).await;
        if is_first {
            phone.talk.stop();
            phone.talk.say(id, "How is the build?");
        }
    }
    assert_eq!(sentences(&phone.told().await), ["It is all green."]);
}

#[tokio::test(start_paused = true)]
async fn a_short_loss_costs_no_words_that_wait_behind_a_quiet_turn() {
    let (mut phone, mut peer) = connected().await;
    phone.say("One");
    let sent = peer.hear().await;
    says(&peer, &sent, &[does("stream_start")]).await;
    settle().await;
    let next = phone.say("Two");
    sleep(Duration::from_secs(28)).await;
    drop(peer);
    let peer = line(&mut phone).await;
    says(&peer, &sent, &[("turn_snapshot", json!({ "text": "" }))]).await;
    assert!(!phone.told().await.contains(&Event::NotSent { id: next }));
}

#[tokio::test(start_paused = true)]
async fn a_turn_that_couldnt_be_asked_to_stop_isnt_said_to_have() {
    let (mut phone, mut peer) = connected().await;
    let id = phone.say("Do a big thing");
    let sent = peer.hear().await;
    says(&peer, &sent, &[does("stream_start")]).await;
    settle().await;
    phone.place.connects(Err(Why::NeverLeft));
    drop(peer);
    phone.told().await;
    phone.talk.stop();
    assert_eq!(plain(phone.told().await), [Event::NotStopped { id }]);
    phone.place.connects(Ok(()));
    let mut peer = line(&mut phone).await;
    let next = phone.say("Something else");
    peer.hears_nothing().await;
    says(
        &peer,
        &sent,
        &[("turn_snapshot", json!({ "text": "Still" }))],
    )
    .await;
    let began = Instant::now();
    assert_eq!(peer.hear().await["type"], "cancel");
    assert_eq!(peer.hear().await["desk"]["message"], json!(next));
    assert!(began.elapsed() < Duration::from_millis(100));
}

#[tokio::test(start_paused = true)]
async fn words_wait_three_seconds_for_a_turn_that_couldnt_be_asked_to_stop() {
    let (mut phone, mut peer) = connected().await;
    phone.say("Do a big thing");
    let sent = peer.hear().await;
    says(&peer, &sent, &[does("stream_start")]).await;
    settle().await;
    phone.place.connects(Err(Why::NeverLeft));
    drop(peer);
    settle().await;
    phone.talk.stop();
    phone.place.connects(Ok(()));
    let mut peer = line(&mut phone).await;
    let began = Instant::now();
    let next = phone.say("Something else");
    assert_eq!(peer.hear().await["desk"]["message"], json!(next));
    assert_eq!(began.elapsed().as_secs(), 3);
}

#[tokio::test(start_paused = true)]
async fn a_read_begun_before_the_phone_slept_holds_nothing_up() {
    let mut phone = Phone::with(true, Vec::new(), |place| place.hangs(true));
    let _old = line(&mut phone).await;
    settle().await;
    phone.place.hangs(false);
    phone.talk.wake();
    let mut peer = line(&mut phone).await;
    let id = phone.say("Now or never");
    assert_eq!(peer.hear().await["desk"]["message"], json!(id));
}

#[tokio::test(start_paused = true)]
async fn a_line_lost_again_before_a_stop_settled_has_words_wait_again() {
    let (mut phone, mut peer) = connected().await;
    phone.say("Do a big thing");
    let sent = peer.hear().await;
    says(&peer, &sent, &[does("stream_start")]).await;
    settle().await;
    phone.place.connects(Err(Why::NeverLeft));
    drop(peer);
    settle().await;
    phone.talk.stop();
    phone.place.connects(Ok(()));
    let peer = line(&mut phone).await;
    sleep(Duration::from_secs(2)).await;
    drop(peer);
    let mut peer = line(&mut phone).await;
    let began = Instant::now();
    phone.say("Something else");
    peer.hear().await;
    assert_eq!(began.elapsed().as_secs(), 3);
}

#[tokio::test(start_paused = true)]
async fn a_stop_after_a_sleep_isnt_taken_to_arrive_over_the_old_line() {
    let (mut phone, mut peer) = connected().await;
    let id = phone.say("Do a big thing");
    let sent = peer.hear().await;
    says(&peer, &sent, &[does("stream_start")]).await;
    phone.told().await;
    phone.place.sleeps(TEN_MINUTES);
    phone.talk.stop();
    let told = plain(phone.told().await);
    assert!(told.contains(&Event::NotStopped { id }), "{told:?}");
}

#[tokio::test(start_paused = true)]
async fn files_go_with_what_was_typed_and_need_no_words() {
    let (phone, mut peer) = connected().await;
    let photo: Outgoing = {
        let mut photo = serde_json::to_value(typed("")).unwrap();
        photo["files"] =
            json!([{ "artifact_id": "f1", "media_type": "image/jpeg", "filename": "Dog.jpeg" }]);
        serde_json::from_value(photo).unwrap()
    };
    phone.talk.typed(photo.clone());
    let sent = peer.hear().await;
    assert_eq!(sent["content"], "");
    assert_eq!(sent["desk"]["message"], json!(photo.id));
    assert_eq!(sent["attachments"][0]["artifact_id"], "f1");
}
