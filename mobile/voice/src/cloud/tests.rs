use std::sync::atomic::{AtomicBool, Ordering};

use super::*;
use crate::scripted::{At, Comes, Computer as Desk, LENGTH, OWN, voices};

const SECOND: Duration = Duration::from_secs(1);

struct Test {
    desk: Arc<Desk>,
    speaking: Speaking,
}

impl Test {
    /// One that heard from `desk` what there is to hear.
    async fn with(desk: Arc<Desk>) -> Self {
        let speaking = Speaking::begins(
            Arc::new(At(Arc::clone(&desk))),
            "computer".into(),
            "scout".into(),
            Handle::current(),
        );
        sleep(SECOND).await;
        Self { desk, speaking }
    }

    async fn new() -> Self {
        Self::with(Desk::new()).await
    }

    async fn makes(&self, reply: Uuid, text: &str) -> Result<Audio, Unmade> {
        let voice = self.speaking.voice().unwrap();
        let cloud = &self.speaking.cloud;
        cloud.makes(Some(reply), &voice, text, &|| true).await
    }

    /// Whether it made a sentence of `reply`, or why not, and how long that took
    /// in tenths of a second.
    async fn says(&self, reply: Uuid) -> (Option<Unmade>, Duration) {
        let from = Instant::now();
        let made = self.makes(reply, "One of it here.").await;
        let tenths = from.elapsed().as_millis() / 100;
        (made.err(), SECOND / 10 * tenths as u32)
    }

    fn lacks(&self) -> Option<Why> {
        self.speaking.lacks().borrow().map(|lacks| lacks.why)
    }

    fn asked(&self) -> usize {
        self.desk.asked().len()
    }
}

fn replies<const N: usize>() -> [Uuid; N] {
    std::array::from_fn(|_| Uuid::new_v4())
}

const MADE: (Option<Unmade>, Duration) = (None, Duration::ZERO);
const BUILT_IN: (Option<Unmade>, Duration) = (Some(Unmade::BuiltIn), Duration::ZERO);

const fn lacks(why: Why, after: Duration) -> (Option<Unmade>, Duration) {
    (Some(Unmade::Lacks(why)), after)
}

#[tokio::test(start_paused = true)]
async fn an_outage_is_waited_for_once_a_minute() {
    let test = Test::new().await;
    let [first, second, third, fourth] = replies();
    test.desk.next(Comes::Never);
    assert_eq!(test.says(first).await, lacks(Why::Slow, FIRST_WITHIN));
    assert_eq!(test.lacks(), Some(Why::Slow));
    assert_eq!(test.says(first).await, BUILT_IN);
    assert_eq!(test.says(second).await, BUILT_IN);
    sleep(RESTS_FOR).await;
    // What the built-in voice began, it reads to the end.
    assert_eq!(test.says(second).await, BUILT_IN);
    assert_eq!(test.lacks(), Some(Why::Slow));
    assert_eq!(test.asked(), 1);
    test.desk.next(Comes::Refused(502, "unavailable"));
    let unavailable = lacks(Why::Unavailable, Duration::ZERO);
    assert_eq!(test.says(third).await, unavailable);
    sleep(RESTS_FOR).await;
    assert_eq!(test.says(fourth).await, MADE);
    assert_eq!((test.lacks(), test.asked()), (None, 3));
}

#[tokio::test(start_paused = true)]
async fn a_later_sentence_may_take_longer_than_the_first() {
    let test = Test::new().await;
    let [reply, next] = replies();
    for _ in 0..2 {
        test.desk.next(Comes::After(SECOND * 4));
        assert_eq!(test.says(reply).await, (None, SECOND * 4));
    }
    test.desk.next(Comes::After(SECOND * 7));
    assert_eq!(test.says(reply).await, (None, SECOND * 7));
    test.desk.next(Comes::After(SECOND * 9));
    assert_eq!(test.says(reply).await, lacks(Why::Slow, NEXT_WITHIN));
    assert_eq!(test.says(next).await, BUILT_IN);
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
        let is_mended = why != Why::DailyLimit;
        assert_eq!(test.lacks().is_none(), is_mended, "{code}");
        let then = if is_mended { MADE } else { BUILT_IN };
        assert_eq!(test.says(third).await, then, "{code}");
    }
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
async fn a_long_sentence_is_one_sound_in_one_voice_or_none() {
    let test = Test::new().await;
    let [first, second] = replies();
    let long = "Fünf Wörter vor der Pause, ".repeat(60);
    let made = test.makes(first, &long).await.unwrap();
    let asked = test.desk.asked();
    assert_eq!(asked.concat(), long);
    assert!(asked.len() > 1);
    for part in &asked {
        assert!(part.chars().count() <= MOST_AT_ONCE);
    }
    assert!(asked[0].ends_with(','));
    assert_eq!(made.samples, vec![OWN; LENGTH * asked.len()]);

    test.desk.next(Comes::After(Duration::ZERO));
    test.desk.next(Comes::Refused(502, "unavailable"));
    let made = test.makes(second, &long).await;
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
