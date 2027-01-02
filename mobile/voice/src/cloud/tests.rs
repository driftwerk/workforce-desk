use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use super::*;
use crate::scripted::Itself;
use crate::scripted::{At, Comes, Computer as Desk, LENGTH, OWN, voices};

const SECOND: Duration = Duration::from_secs(1);

struct Test {
    desk: Arc<Desk>,
    speaking: Speaking,
    said: AtomicUsize,
}

impl Test {
    /// One that heard from `desk` what there is to hear.
    async fn with(desk: Arc<Desk>) -> Self {
        let speaking = Speaking::begins(
            Arc::new(At(Arc::clone(&desk))),
            "computer".into(),
            "scout".into(),
            false,
            Handle::current(),
        );
        sleep(SECOND).await;
        Self {
            desk,
            speaking,
            said: AtomicUsize::new(0),
        }
    }

    async fn new() -> Self {
        Self::with(Desk::new()).await
    }

    async fn makes(&self, reply: Uuid, text: &str) -> Result<Audio, Unmade> {
        let voice = self.speaking.voice().unwrap();
        let cloud = &self.speaking.cloud;
        cloud.makes(Some(reply), &voice, text, &|| true).await
    }

    /// Makes `text`, which nobody waits for after a `time`.
    async fn makes_for(&self, time: Duration, text: &str) -> Option<Unmade> {
        let voice = self.speaking.voice().unwrap();
        let until = Instant::now() + time;
        let is_wanted = || Instant::now() < until;
        let cloud = &self.speaking.cloud;
        let made = cloud.makes(Some(Uuid::new_v4()), &voice, text, &is_wanted);
        checked(made.await.err()).await
    }

    /// Whether it made a new sentence of `reply`, or why not, and how long that took
    /// in tenths of a second.
    async fn says(&self, reply: Uuid) -> (Option<Unmade>, Duration) {
        let from = Instant::now();
        let count = self.said.fetch_add(1, Ordering::SeqCst);
        let made = self.makes(reply, &format!("Number {count} of it.")).await;
        let tenths = from.elapsed().as_millis() / 100;
        (checked(made.err()).await, SECOND / 10 * tenths as u32)
    }

    fn lacks(&self) -> Option<Why> {
        self.speaking.lacks().borrow().map(|lacks| lacks.why)
    }

    fn asked(&self) -> usize {
        self.desk.asked().len()
    }
}

/// Before a voice is called slow, its computer is asked whether it is there.
async fn checked(made: Option<Unmade>) -> Option<Unmade> {
    if matches!(made, Some(Unmade::Lacks(Why::Slow) | Unmade::Unwanted)) {
        sleep(Duration::from_millis(1)).await;
    }
    made
}

fn replies<const N: usize>() -> [Uuid; N] {
    std::array::from_fn(|_| Uuid::new_v4())
}

const MADE: (Option<Unmade>, Duration) = (None, Duration::ZERO);
const BUILT_IN: (Option<Unmade>, Duration) = (Some(Unmade::BuiltIn), Duration::ZERO);

const fn lacks(why: Why, after: Duration) -> (Option<Unmade>, Duration) {
    (Some(Unmade::Lacks(why)), after)
}

/// Forty words, which are heard for four seconds.
fn long() -> String {
    "One of it here ".repeat(10)
}

#[tokio::test(start_paused = true)]
async fn an_outage_is_waited_for_once_and_then_after_a_minute() {
    let test = Test::new().await;
    let [first, second, third] = replies();
    test.desk.next(Comes::Never);
    assert_eq!(test.says(first).await, lacks(Why::Slow, SILENT_FOR));
    assert_eq!(test.lacks(), Some(Why::Slow));
    assert_eq!(test.says(first).await, BUILT_IN);
    assert_eq!(test.says(second).await, BUILT_IN);
    sleep(RESTS_FOR).await;
    // What the built-in voice began, it reads to the end.
    assert_eq!(test.says(second).await, BUILT_IN);
    assert_eq!(test.lacks(), Some(Why::Slow));
    assert_eq!(test.asked(), 1);
    assert_eq!(test.says(third).await, MADE);
    assert_eq!((test.lacks(), test.asked()), (None, 2));
}

#[tokio::test(start_paused = true)]
async fn one_that_goes_on_failing_is_let_be_for_longer_each_time() {
    let test = Test::new().await;
    for _ in 0..2 {
        for minutes in [1, 2, 4, 8, 8] {
            test.desk.next(Comes::Refused(502, "unavailable"));
            let unavailable = lacks(Why::Unavailable, Duration::ZERO);
            assert_eq!(test.says(Uuid::new_v4()).await, unavailable, "{minutes}");
            sleep(RESTS_FOR * minutes - SECOND).await;
            assert_eq!(test.says(Uuid::new_v4()).await, BUILT_IN, "{minutes}");
            sleep(SECOND).await;
        }
        assert_eq!(test.says(Uuid::new_v4()).await, MADE);
    }
}

#[tokio::test(start_paused = true)]
async fn a_voice_that_was_changed_is_asked_for_at_once() {
    let test = Test::new().await;
    let fails = async || {
        test.desk.next(Comes::Refused(502, "unavailable"));
        let unavailable = lacks(Why::Unavailable, Duration::ZERO);
        assert_eq!(test.says(Uuid::new_v4()).await, unavailable);
    };
    for _ in 0..4 {
        sleep(RESTS_FOR * 8).await;
        fails().await;
    }
    assert_eq!(test.says(Uuid::new_v4()).await, BUILT_IN);
    test.desk.says("voices_changed").await;
    sleep(SECOND).await;
    assert_eq!(test.lacks(), None);
    fails().await;
    sleep(RESTS_FOR).await;
    assert_eq!(test.says(Uuid::new_v4()).await, MADE);
}

const SLOW: (Option<Unmade>, Duration) = lacks(Why::Slow, SILENT_FOR);

#[tokio::test(start_paused = true)]
async fn a_connection_that_died_unnoticed_is_made_anew_and_the_voice_had_again() {
    let test = Test::new().await;
    // That the voice failed before has nothing to do with it.
    test.desk.next(Comes::Refused(502, "unavailable"));
    test.says(Uuid::new_v4()).await;
    sleep(RESTS_FOR).await;
    test.desk.answers_after(None);
    assert_eq!(test.says(Uuid::new_v4()).await, SLOW);
    assert_eq!(test.desk.reconnects(), [false]);
    sleep(ANSWERS_WITHIN).await;
    assert_eq!(test.lacks(), Some(Why::NotConnected));
    assert_eq!(test.desk.reconnects(), [false, true]);
    test.desk.answers_after(Some(Duration::ZERO));
    assert_eq!(test.says(Uuid::new_v4()).await, MADE);
    assert_eq!(test.lacks(), None);
}

#[tokio::test(start_paused = true)]
async fn one_that_is_lost_again_and_again_is_waited_for_once_in_a_while() {
    let test = Test::new().await;
    let is_lost = async |then| {
        // What was made before isn't heard any more.
        sleep(SECOND).await;
        test.desk.answers_after(None);
        assert_eq!(test.says(Uuid::new_v4()).await, SLOW);
        sleep(ANSWERS_WITHIN).await;
        assert_eq!(test.lacks(), Some(then));
        test.desk.answers_after(Some(Duration::ZERO));
    };
    is_lost(Why::NotConnected).await;
    assert_eq!(test.says(Uuid::new_v4()).await, MADE);
    is_lost(Why::ComputerSilent).await;
    assert_eq!(test.says(Uuid::new_v4()).await, BUILT_IN);
    sleep(LOST_AGAIN_AFTER).await;
    assert_eq!(test.says(Uuid::new_v4()).await, MADE);
    is_lost(Why::NotConnected).await;
    assert_eq!(test.says(Uuid::new_v4()).await, MADE);
}

#[tokio::test(start_paused = true)]
async fn a_connection_replaced_while_it_is_checked_isnt_made_anew_once_more() {
    let test = Test::new().await;
    test.desk.answers_after(None);
    assert_eq!(test.says(Uuid::new_v4()).await, SLOW);
    test.desk.is_online(false);
    sleep(SECOND).await;
    assert_eq!(test.lacks(), Some(Why::NotConnected));
    test.desk.answers_after(Some(Duration::ZERO));
    test.desk.is_online(true);
    sleep(ANSWERS_WITHIN * 2).await;
    assert_eq!(test.desk.reconnects(), [false]);
    assert_eq!(test.lacks(), None);
    assert_eq!(test.says(Uuid::new_v4()).await, MADE);
}

#[tokio::test(start_paused = true)]
async fn a_connection_over_which_something_comes_is_never_cut() {
    for answers_after in [Some(SECOND * 4), Some(SECOND * 60)] {
        let test = Test::new().await;
        test.desk.answers_after(answers_after);
        test.desk.next(Comes::Never);
        assert_eq!(test.says(Uuid::new_v4()).await, SLOW);
        assert_eq!(test.lacks(), None);
        sleep(SECOND).await;
        test.desk.sends();
        sleep(ANSWERS_WITHIN).await;
        assert_eq!(test.lacks(), Some(Why::Slow));
        assert_eq!(test.desk.reconnects(), [false]);
    }
}

#[tokio::test(start_paused = true)]
async fn a_sentence_may_take_longer_while_those_before_it_are_heard() {
    let test = Test::new().await;
    let [reply] = replies();
    test.makes(reply, &long()).await.unwrap();
    test.desk.next(Comes::After(SECOND * 7));
    assert_eq!(test.says(reply).await, (None, SECOND * 7));
    // That one is heard for less than half a second.
    test.desk.next(Comes::After(SECOND * 6));
    let slow = lacks(Why::Slow, SILENT_FOR + SECOND * 4 / 10);
    assert_eq!(test.says(reply).await, slow);
}

#[tokio::test(start_paused = true)]
async fn in_silence_every_sentence_is_waited_for_as_the_first() {
    for is_cut in [true, false] {
        let test = Test::new().await;
        let [reply] = replies();
        test.makes(reply, &long()).await.unwrap();
        match is_cut {
            true => test.speaking.falls_silent(),
            false => sleep(SECOND * 40).await,
        }
        test.desk.next(Comes::After(SECOND * 6));
        assert_eq!(test.says(reply).await, lacks(Why::Slow, SILENT_FOR));
    }
}

#[tokio::test(start_paused = true)]
async fn one_waited_for_until_the_person_broke_in_is_slow() {
    let test = Test::new().await;
    test.makes(Uuid::new_v4(), &long()).await.unwrap();
    test.desk.next(Comes::Never);
    // They heard something for all of that time.
    let made = test.makes_for(SECOND * 3, "One more of it.").await;
    assert_eq!((made, test.lacks()), (Some(Unmade::Unwanted), None));
    sleep(SECOND * 2).await;
    test.desk.next(Comes::Never);
    test.makes_for(SECOND * 3, "One more of it.").await;
    assert_eq!(test.lacks(), Some(Why::Slow));
    assert_eq!(test.says(Uuid::new_v4()).await, BUILT_IN);
}

#[tokio::test(start_paused = true)]
async fn what_was_just_made_is_heard_again_without_being_made_again() {
    let test = Test::new().await;
    let [reply] = replies();
    for text in ["The first.", "The second.", "The first.", "The second."] {
        let made = test.makes(reply, text).await.unwrap();
        assert_eq!(made.samples, vec![OWN; LENGTH * 2]);
    }
    assert_eq!(test.asked(), 2);
    test.makes(reply, "The third.").await.unwrap();
    test.makes(reply, "The first.").await.unwrap();
    assert_eq!(test.asked(), 4);
}

#[tokio::test(start_paused = true)]
async fn a_sound_that_breaks_off_is_none() {
    let test = Test::new().await;
    let [reply] = replies();
    test.desk.next(Comes::Short);
    assert!(
        test.makes(reply, "(excited) (whispering) Yes, it is.")
            .await
            .is_ok()
    );
    test.desk.next(Comes::Short);
    let made = test.makes(reply, "This is the whole of a sentence.").await;
    assert_eq!(made.err(), Some(Unmade::Lacks(Why::Unavailable)));
}

#[tokio::test(start_paused = true)]
async fn a_computer_that_is_connected_and_doesnt_answer_isnt_called_away() {
    for (comes, after) in [
        (Comes::Lost, GONE_WITHIN),
        (Comes::Refused(500, ""), Duration::ZERO),
    ] {
        let test = Test::new().await;
        test.desk.next(comes);
        let silent = lacks(Why::ComputerSilent, after);
        assert_eq!(test.says(Uuid::new_v4()).await, silent);
        assert_eq!(test.says(Uuid::new_v4()).await, BUILT_IN);
    }
}

/// It can't look up just now what the phone may do, and soon can again.
const UNCHECKED: fn() -> Comes = || Comes::Refused(503, "phone_unavailable");

#[tokio::test(start_paused = true)]
async fn a_computer_that_couldnt_check_the_phone_is_asked_once_more_for_the_sentence() {
    let test = Test::new().await;
    test.desk.next(UNCHECKED());
    assert_eq!(test.says(Uuid::new_v4()).await, (None, SECOND * 3 / 10));
    assert_eq!((test.lacks(), test.asked()), (None, 2));
}

#[tokio::test(start_paused = true)]
async fn a_voice_is_let_be_for_seconds_only_where_the_phone_cant_be_checked() {
    let test = Test::new().await;
    for time in 1..6 {
        test.desk.next(UNCHECKED());
        test.desk.next(UNCHECKED());
        let (made, after) = test.says(Uuid::new_v4()).await;
        assert!(made.is_some(), "{time}");
        assert_eq!(after, SECOND * 3 / 10, "{time}");
        assert_eq!(test.asked(), time * 2);
        assert_eq!(test.says(Uuid::new_v4()).await, BUILT_IN, "{time}");
        sleep(SECOND * 5).await;
    }
    assert_eq!(test.says(Uuid::new_v4()).await, MADE);
    assert_eq!(test.lacks(), None);
}

#[tokio::test(start_paused = true)]
async fn one_that_is_slow_once_the_phone_couldnt_be_checked_is_let_be_for_seconds_too() {
    let test = Test::new().await;
    test.desk.next(UNCHECKED());
    test.desk.next(Comes::Never);
    let (made, after) = test.says(Uuid::new_v4()).await;
    assert!(made.is_some());
    assert_eq!(after, SILENT_FOR);
    test.desk.next(UNCHECKED());
    test.desk.next(Comes::Never);
    sleep(SECOND * 5).await;
    test.makes_for(SECOND * 3, "One more of it.").await;
    sleep(SECOND * 5).await;
    assert_eq!(test.says(Uuid::new_v4()).await, MADE);
    assert_eq!(test.desk.reconnects(), [false]);
}

#[tokio::test(start_paused = true)]
async fn a_computer_out_of_reach_is_never_waited_for() {
    let test = Test::new().await;
    let [first, second, third] = replies();
    test.desk.is_online(false);
    let away = lacks(Why::NotConnected, Duration::ZERO);
    assert_eq!(test.says(first).await, away);
    assert_eq!(test.says(second).await, away);
    assert_eq!((test.lacks(), test.asked()), (Some(Why::NotConnected), 0));
    test.desk.is_online(true);
    assert_eq!(test.says(second).await, BUILT_IN);
    sleep(AGAIN_AFTER + SECOND).await;
    assert_eq!(test.lacks(), None);
    assert_eq!(test.says(third).await, MADE);
}

#[tokio::test(start_paused = true)]
async fn a_computer_lost_mid_sentence_is_let_go_of_at_once() {
    let test = Test::new().await;
    let [reply] = replies();
    test.desk.next(Comes::Never);
    let goes = async {
        sleep(SECOND).await;
        test.desk.is_online(false);
    };
    let (said, ()) = tokio::join!(test.says(reply), goes);
    assert_eq!(said, lacks(Why::NotConnected, SECOND));
}

#[tokio::test(start_paused = true)]
async fn what_only_the_person_can_mend_is_asked_again_once_they_changed_something() {
    for (status, code, why) in [
        (409, "no_key", Why::NoKey),
        (409, "voice_gone", Why::VoiceGone),
        (409, "no_access", Why::NoAccess),
        (409, "no_credit", Why::NoCredit),
        (409, "not_moved", Why::NotMoved),
        (429, "daily_limit", Why::DailyLimit),
        (403, "phone_removed", Why::PhoneRemoved),
        (403, "phone_not_allowed", Why::PhoneNotAllowed),
    ] {
        let test = Test::new().await;
        test.desk.next(Comes::Refused(status, code));
        let [first, second, third] = replies();
        assert_eq!(test.says(first).await, lacks(why, Duration::ZERO), "{code}");
        sleep(RESTS_FOR * 60).await;
        assert_eq!(test.says(second).await, BUILT_IN, "{code}");
        assert_eq!(test.lacks(), Some(why), "{code}");
        test.desk.says("voices_changed").await;
        sleep(SECOND).await;
        let is_mended = !matches!(
            why,
            Why::DailyLimit | Why::PhoneRemoved | Why::PhoneNotAllowed
        );
        assert_eq!(test.lacks().is_none(), is_mended, "{code}");
        let then = if is_mended { MADE } else { BUILT_IN };
        assert_eq!(test.says(third).await, then, "{code}");
    }
}

#[tokio::test(start_paused = true)]
async fn to_connect_again_mends_nothing_where_the_voices_are_the_same() {
    let test = Test::new().await;
    test.desk.next(Comes::Refused(409, "no_key"));
    let no_key = lacks(Why::NoKey, Duration::ZERO);
    assert_eq!(test.says(Uuid::new_v4()).await, no_key);
    let connects_again = async || {
        test.desk.is_online(false);
        sleep(SECOND).await;
        test.desk.is_online(true);
        sleep(AGAIN_AFTER + SECOND).await;
    };
    connects_again().await;
    assert_eq!(test.lacks(), Some(Why::NoKey));
    assert_eq!(test.says(Uuid::new_v4()).await, BUILT_IN);
    let mut others = voices();
    others["providers"] = json!([{ "id": "fish_audio", "hasKey": true }]);
    test.desk.has(others);
    connects_again().await;
    assert_eq!(test.lacks(), None);
    assert_eq!(test.says(Uuid::new_v4()).await, MADE);
}

#[tokio::test(start_paused = true)]
async fn voices_that_cant_be_read_are_asked_for_less_and_less() {
    let desk = Desk::new();
    desk.has(json!("something else"));
    let test = Test::with(desk).await;
    sleep(SECOND * 3_600).await;
    assert_eq!(test.speaking.voice(), None);
    assert!(test.desk.reads() < 20, "{}", test.desk.reads());
    test.desk.has(voices());
    sleep(AGAIN_AFTER * 65).await;
    assert!(test.speaking.voice().is_some());
}

#[tokio::test(start_paused = true)]
async fn what_isnt_wanted_any_more_is_let_go_of_and_counts_for_nothing() {
    let test = Test::new().await;
    let [first, second] = replies();
    let voice = test.speaking.voice().unwrap();
    let is_wanted = AtomicBool::new(true);
    test.desk.next(Comes::Never);
    let looks = || is_wanted.load(Ordering::SeqCst);
    let cloud = &test.speaking.cloud;
    let made = cloud.makes(Some(first), &voice, "One of it here.", &looks);
    let stops = async {
        sleep(SECOND).await;
        is_wanted.store(false, Ordering::SeqCst);
    };
    let from = Instant::now();
    let (made, ()) = tokio::join!(made, stops);
    assert_eq!(made.err(), Some(Unmade::Unwanted));
    assert!(from.elapsed() <= SECOND + LOOKS_EVERY * 2);
    assert_eq!(test.lacks(), None);
    assert_eq!(test.says(second).await, MADE);
    // Stopped before it was so much as asked for.
    let made = cloud.makes(Some(second), &voice, "Two of it here.", &|| false);
    assert_eq!(made.await.err(), Some(Unmade::Unwanted));
    assert_eq!(test.asked(), 2);
}

#[tokio::test(start_paused = true)]
async fn a_refusal_that_is_no_lack_isnt_told() {
    let test = Test::new().await;
    let [first, second] = replies();
    test.desk.next(Comes::Refused(400, "nothing_to_say"));
    let silence = test.makes(first, "***").await.unwrap();
    assert!(silence.samples.iter().all(|sample| *sample == 0.0));
    test.desk.next(Comes::Refused(400, "invalid"));
    let refused = (Some(Unmade::Refused), Duration::ZERO);
    assert_eq!(test.says(first).await, refused);
    assert_eq!(test.says(first).await, MADE);

    let kokoro = json!({ "movedOver": true, "default": { "provider": "kokoro" } });
    test.desk.has(kokoro);
    test.desk.next(Comes::Refused(409, "on_phone"));
    let on_phone = (Some(Unmade::OnPhone), Duration::ZERO);
    assert_eq!(test.says(second).await, on_phone);
    sleep(SECOND).await;
    let provider = test.speaking.voice().unwrap().provider;
    assert_eq!(provider.name(), "Kokoro");
    assert_eq!(test.lacks(), None);
}

#[tokio::test(start_paused = true)]
async fn a_desk_that_makes_no_voices_for_phones_is_asked_for_nothing() {
    let desk = Desk::new();
    desk.is_old();
    desk.keeps(&voices());
    let test = Test::with(desk).await;
    assert_eq!(test.speaking.voice(), None);
    assert_eq!((test.lacks(), test.asked()), (None, 0));

    let test = Test::new().await;
    test.desk.next(Comes::Refused(404, ""));
    let [reply] = replies();
    let too_old = (Some(Unmade::TooOld), Duration::ZERO);
    assert_eq!(test.says(reply).await, too_old);
    assert_eq!((test.speaking.voice(), test.lacks()), (None, None));
}

#[tokio::test(start_paused = true)]
async fn the_voices_are_had_once_desk_handed_them_over() {
    let desk = Desk::new();
    desk.has(json!({ "movedOver": false, "default": null, "agents": [] }));
    let test = Test::with(desk).await;
    assert_eq!(test.speaking.voice(), None);
    assert_eq!(test.lacks(), Some(Why::NotMoved));
    test.desk.has(voices());
    test.desk.says("voices_changed").await;
    sleep(SECOND).await;
    let [reply] = replies();
    assert_eq!(test.says(reply).await, MADE);
    assert_eq!(test.lacks(), None);
}

#[tokio::test(start_paused = true)]
async fn the_voices_last_known_are_there_while_the_computer_isnt() {
    let desk = Desk::new();
    desk.is_online(false);
    let test = Test::with(Arc::clone(&desk)).await;
    assert_eq!((test.speaking.voice(), test.lacks()), (None, None));
    drop(test);
    desk.is_online(true);
    drop(Test::with(Arc::clone(&desk)).await);
    sleep(SECOND).await;
    assert_eq!(desk.kept(), Some(voices().to_string()));

    desk.is_online(false);
    let test = Test::with(Arc::clone(&desk)).await;
    let [reply] = replies();
    let away = lacks(Why::NotConnected, Duration::ZERO);
    assert_eq!(test.says(reply).await, away);
    assert_eq!(desk.reconnects(), [false; 3]);
    test.speaking.wakes();
    assert_eq!(desk.reconnects()[3..], [true]);
}

#[tokio::test(start_paused = true)]
async fn a_voice_of_the_phone_is_spoken_in_from_when_it_was_chosen() {
    let desk = Desk::new();
    desk.keeps(&voices());
    desk.is_online(false);
    let emma = |speed| {
        json!({ "agents": { "computer/scout": {
            "place": "computer",
            "agent": "scout",
            "voice": { "provider": "kokoro", "voice": "bf_emma" },
            "speed": speed,
        } } })
    };
    desk.is_to_take(&emma(1.25));
    let test = Test::with(desk).await;
    let speaks = || {
        let voice = test.speaking.voice().unwrap();
        (voice.provider.name(), voice.speed)
    };
    assert_eq!(speaks(), ("Kokoro", Some(1.25)));
    test.desk.is_to_take(&emma(1.5));
    sleep(SECOND).await;
    assert_eq!(speaks(), ("Kokoro", Some(1.5)));
    test.desk.is_online(true);
    sleep(AGAIN_AFTER + SECOND).await;
    assert_eq!(speaks(), ("Kokoro", Some(1.5)));

    // It takes the choice, and says so a little later.
    let mut taken = voices();
    taken["agents"][0]["voice"] = json!({ "provider": "kokoro", "voice": "bf_emma" });
    taken["agents"][0]["speed"] = json!(0.75);
    test.desk.has(taken);
    test.desk.answers_after(Some(SECOND * 2));
    test.desk.is_to_take(&json!({ "agents": {} }));
    sleep(SECOND).await;
    assert_eq!(speaks(), ("Kokoro", Some(1.5)));
    sleep(SECOND * 2).await;
    assert_eq!(speaks(), ("Kokoro", Some(0.75)));

    // And one that it refuses is let go of too.
    test.desk.has(voices());
    test.desk.is_to_take(&emma(1.25));
    sleep(SECOND).await;
    assert_eq!(speaks(), ("Kokoro", Some(1.25)));
    test.desk.is_to_take(&json!({ "agents": {} }));
    sleep(SECOND * 3).await;
    assert_eq!(speaks(), ("Fish Audio", None));
}

#[tokio::test(start_paused = true)]
async fn a_long_sentence_is_one_sound_in_one_voice_or_none() {
    let test = Test::new().await;
    let [first, second] = replies();
    let long = "Fünf Wörter vor der Pause, ".repeat(60);
    let words = |text: &String| text.split(' ').count();
    let made = test.makes(first, &long).await.unwrap();
    let asked = test.desk.asked();
    assert_eq!(asked.concat(), long);
    assert!(asked.len() > 1);
    for part in &asked {
        assert!(part.chars().count() <= MOST_AT_ONCE);
    }
    assert!(asked[0].ends_with(','));
    let words: usize = asked.iter().map(words).sum();
    assert_eq!(made.samples, vec![OWN; LENGTH * words]);

    test.desk.next(Comes::After(Duration::ZERO));
    test.desk.next(Comes::Refused(502, "unavailable"));
    let made = test.makes(second, &format!("{long}noch eine")).await;
    assert_eq!(made.err(), Some(Unmade::Lacks(Why::Unavailable)));
}

#[test]
fn text_with_no_pause_is_parted_between_words_or_anywhere() {
    let words = "word ".repeat(250);
    assert!(parts(&words).all(|part| part.ends_with(' ')));
    let one = "é".repeat(2_500);
    let lengths: Vec<usize> = parts(&one).map(|part| part.chars().count()).collect();
    assert_eq!(lengths, [1_000, 1_000, 500]);
    assert_eq!(parts("Short.").collect::<Vec<_>>(), ["Short."]);
    assert_eq!(parts("").count(), 0);
}

/// One whose computer gave the phone its key.
async fn with_key() -> Test {
    let test = Test::new().await;
    test.desk.gives_key();
    sleep(Duration::from_millis(1)).await;
    test
}

impl Test {
    /// How many sentences the phone asked for itself, and how many its
    /// computer was asked for.
    fn asked_both(&self) -> (usize, usize) {
        (self.desk.said_itself().len(), self.asked())
    }
}

#[tokio::test(start_paused = true)]
async fn the_phone_asks_itself_where_it_has_the_key() {
    let test = with_key().await;
    let [reply] = replies();
    assert!(test.makes(reply, "(laughing) Good morning.").await.is_ok());
    assert_eq!(test.asked_both(), (1, 0));
    assert_eq!(test.speaking.made_itself(), Some(true));
    let said = test.desk.said_itself().remove(0);
    assert_eq!(said.text, "Good morning.", "directions aren't read out");
    assert_eq!((said.voice.as_deref(), said.speed), (Some("0123"), None));
}

#[tokio::test(start_paused = true)]
async fn a_voice_of_another_provider_is_the_computers_to_make() {
    let test = with_key().await;
    let mut others = voices();
    others["agents"][0]["voice"]["provider"] = json!("elevenlabs");
    test.desk.has(others);
    test.desk.says("voices_changed").await;
    sleep(SECOND).await;
    assert_eq!(test.says(Uuid::new_v4()).await, MADE);
    assert_eq!(test.asked_both(), (0, 1));
    // As the conversation began, and as the voices changed.
    assert_eq!(test.desk.asked_for_key(), 2);
}

#[tokio::test(start_paused = true)]
async fn the_phone_speaks_by_itself_with_its_computer_away() {
    // From before the conversation began, and in the middle of it.
    let desk = Desk::new();
    desk.keeps(&voices());
    desk.is_online(false);
    desk.gives_key();
    let test = Test::with(desk).await;
    assert_eq!(test.says(Uuid::new_v4()).await, MADE);

    let test = with_key().await;
    let [reply] = replies();
    assert_eq!(test.says(reply).await, MADE);
    test.desk.is_online(false);
    assert_eq!(test.says(reply).await, MADE);
    assert_eq!((test.lacks(), test.asked()), (None, 0));
}

#[tokio::test(start_paused = true)]
async fn the_computer_makes_what_the_phone_couldnt_itself() {
    for (itself, after) in [
        (Itself::Not(Unspoken::Unavailable), Duration::ZERO),
        // It has to leave the computer some of the time.
        (Itself::Never, SILENT_FOR - LEFT_FOR_COMPUTER),
    ] {
        let test = with_key().await;
        let [reply] = replies();
        test.desk.next_itself(itself);
        assert_eq!(test.says(reply).await, (None, after));
        assert_eq!(test.speaking.made_itself(), Some(false));
        // It is let be for a moment, and the reply goes on all the same.
        assert_eq!(test.says(reply).await, MADE);
        assert_eq!(test.asked_both(), (1, 2));
        sleep(ITSELF_RESTS).await;
        assert_eq!(test.says(reply).await, MADE);
        assert_eq!((test.asked_both(), test.lacks()), ((2, 2), None));
    }
}

#[tokio::test(start_paused = true)]
async fn a_phone_that_goes_on_failing_itself_tries_once_a_minute() {
    let test = with_key().await;
    for seconds in [5, 10, 20, 40, 60, 60] {
        test.desk.next_itself(Itself::Not(Unspoken::Busy));
        let tried = test.desk.said_itself().len();
        assert_eq!(test.says(Uuid::new_v4()).await, MADE);
        sleep(SECOND * seconds - SECOND).await;
        assert_eq!(test.says(Uuid::new_v4()).await, MADE);
        assert_eq!(test.desk.said_itself().len(), tried + 1, "{seconds}");
        sleep(SECOND).await;
    }
}

#[tokio::test(start_paused = true)]
async fn the_phone_goes_on_itself_while_the_computer_is_let_be() {
    let test = with_key().await;
    test.desk.next_itself(Itself::Not(Unspoken::Unavailable));
    test.desk.next(Comes::Refused(502, "unavailable"));
    let [first, second, third] = replies();
    let unavailable = lacks(Why::Unavailable, Duration::ZERO);
    assert_eq!(test.says(first).await, unavailable);
    assert_eq!(
        test.says(first).await,
        BUILT_IN,
        "one voice reads it to the end"
    );
    assert_eq!(test.says(second).await, BUILT_IN);
    sleep(ITSELF_RESTS).await;
    assert_eq!(test.says(third).await, MADE);
    assert_eq!((test.asked_both(), test.lacks()), ((2, 1), None));
}

#[tokio::test(start_paused = true)]
async fn the_built_in_voice_reads_where_neither_can() {
    let test = with_key().await;
    test.desk.is_online(false);
    let why = Unspoken::NoCredit;
    test.desk.next_itself(Itself::Not(why));
    let [reply, next] = replies();
    let lacked = test.says(reply).await;
    assert_eq!(lacked.1, Duration::ZERO);
    assert!(lacked.0.is_some());
    assert_eq!(
        test.lacks(),
        Some(Why::NoCredit),
        "what can be done about it"
    );
    // Without the computer the phone may take all the time there is.
    let test_of = async |itself| {
        let test = with_key().await;
        test.desk.is_online(false);
        test.desk.next_itself(itself);
        let said = test.says(next).await;
        (said.0.is_some(), said.1, test.lacks())
    };
    let never = test_of(Itself::Never).await;
    assert_eq!(never, (true, SILENT_FOR, Some(Why::Slow)));
    let offline = test_of(Itself::Not(Unspoken::Unreachable)).await;
    assert_eq!(offline, (true, Duration::ZERO, Some(Why::NotConnected)));
}

#[tokio::test(start_paused = true)]
async fn a_computer_given_little_time_is_let_be_for_little() {
    let test = with_key().await;
    test.desk.next_itself(Itself::Never);
    test.desk.next(Comes::Never);
    assert_eq!(
        test.says(Uuid::new_v4()).await,
        lacks(Why::Slow, SILENT_FOR)
    );
    sleep(UNCHECKED_RESTS).await;
    test.desk.next_itself(Itself::Not(Unspoken::Busy));
    assert_eq!(test.says(Uuid::new_v4()).await, MADE);
    assert_eq!(test.asked_both(), (2, 2));
}

#[tokio::test(start_paused = true)]
async fn one_that_had_the_time_and_took_it_is_let_be_as_ever() {
    let test = with_key().await;
    test.desk.next_itself(Itself::Not(Unspoken::Busy));
    test.desk.next(Comes::Never);
    assert_eq!(
        test.says(Uuid::new_v4()).await,
        lacks(Why::Slow, SILENT_FOR)
    );
    sleep(UNCHECKED_RESTS).await;
    test.desk.next_itself(Itself::Not(Unspoken::Unreachable));
    let unavailable = lacks(Why::Unavailable, Duration::ZERO);
    assert_eq!(test.says(Uuid::new_v4()).await, unavailable);
    assert_eq!(test.lacks(), Some(Why::Unavailable));
    assert_eq!(test.asked_both(), (2, 1));
}

#[tokio::test(start_paused = true)]
async fn a_key_that_isnt_taken_is_asked_for_again_and_tried_once_it_is_another() {
    let test = with_key().await;
    test.desk.next_itself(Itself::Not(Unspoken::NoAccess));
    assert_eq!(test.desk.asked_for_key(), 1);
    assert_eq!(test.says(Uuid::new_v4()).await, MADE);
    assert_eq!(test.desk.asked_for_key(), 2);
    sleep(RESTS_FOR * 8).await;
    assert_eq!(test.says(Uuid::new_v4()).await, MADE);
    assert_eq!(test.asked_both(), (1, 2), "the same one is no use");
    test.desk.gives_key();
    sleep(SECOND).await;
    assert_eq!(test.says(Uuid::new_v4()).await, MADE);
    assert_eq!(test.asked_both(), (2, 2));
}

#[tokio::test(start_paused = true)]
async fn a_phone_that_isnt_let_in_asks_for_nothing_itself() {
    let test = with_key().await;
    test.desk.next_itself(Itself::Not(Unspoken::Busy));
    test.desk.next(Comes::Refused(403, "phone_removed"));
    let removed = lacks(Why::PhoneRemoved, Duration::ZERO);
    assert_eq!(test.says(Uuid::new_v4()).await, removed);
    test.desk.gives_key();
    sleep(RESTS_FOR).await;
    assert_eq!(test.says(Uuid::new_v4()).await, BUILT_IN);
    assert_eq!(test.asked_both(), (1, 1));
}

#[tokio::test(start_paused = true)]
async fn what_the_phone_asks_itself_ends_as_the_person_breaks_in() {
    let test = with_key().await;
    test.desk.next_itself(Itself::Never);
    let unwanted = test.makes_for(SECOND, "Good morning.").await;
    assert_eq!(unwanted, Some(Unmade::Unwanted));
    assert_eq!(test.says(Uuid::new_v4()).await, MADE);
    assert_eq!(test.asked_both(), (2, 0), "it isn't slow for that");
}
