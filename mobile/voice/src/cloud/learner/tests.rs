use desk_voice::decode::decode;
use serde_json::{Value, json};
use tokio::runtime::Handle;
use tokio::time::Instant;

use super::*;
use crate::cloud::{AGAIN_AFTER, RESTS_FOR};
use crate::scripted::{At, Comes, Computer as Desk, voices};

const SECOND: Duration = Duration::from_secs(1);
/// The phone hasn't the model for more than English.
const LACKS: Option<OnlyEnglish> = Some(OnlyEnglish::NotFetched);
const SAID: &str = "Eu não vou.";

/// The voices of a computer where `scout` is heard as is said.
fn heard(more: bool, learning: Value) -> Value {
    let mut voices = voices();
    voices["hears"] = json!(true);
    voices["hearing"] =
        json!([{ "place": "computer", "agent": "scout", "more": more, "learning": learning }]);
    voices
}

fn learns() -> Value {
    heard(true, json!("pt-BR"))
}

/// A computer where a language is learnt with `scout`.
fn teaches() -> Arc<Desk> {
    let desk = Desk::new();
    desk.has(learns());
    desk.hears_as(SAID);
    desk
}

fn begins(desk: &Arc<Desk>) -> Speaking {
    Speaking::begins(
        Arc::new(At(Arc::clone(desk))),
        "computer".into(),
        "scout".into(),
        Handle::current(),
    )
}

struct Test {
    desk: Arc<Desk>,
    speaking: Speaking,
    /// Whether what is said is given to the computer at all.
    has_ears: bool,
}

impl Test {
    async fn with(desk: Arc<Desk>, lacks: Option<OnlyEnglish>) -> Self {
        let speaking = begins(&desk);
        let has_ears = speaking.heard_in().await.begins(lacks).is_some();
        Self {
            desk,
            speaking,
            has_ears,
        }
    }

    /// On a phone without the model for more than English.
    async fn new() -> Self {
        Self::with(teaches(), LACKS).await
    }

    async fn hears(&self) -> Result<String, Unheard> {
        self.hears_for(RATE as usize).await
    }

    async fn hears_for(&self, samples: usize) -> Result<String, Unheard> {
        let samples = vec![0.25; samples];
        self.speaking.cloud.hears_learner(&samples).await
    }

    fn only_english(&self) -> Option<OnlyEnglish> {
        *self.speaking.only_english().borrow()
    }

    fn sent(&self) -> usize {
        self.desk.sounds().len()
    }

    async fn is_changed(&self, voices: Value) {
        self.desk.has(voices);
        self.desk.says("voices_changed").await;
        sleep(SECOND).await;
    }
}

#[tokio::test(start_paused = true)]
async fn a_learner_is_heard_by_the_computer() {
    let test = Test::new().await;
    assert!(test.has_ears);
    assert_eq!(test.hears().await, Ok(SAID.to_owned()));
    let sounds = test.desk.sounds();
    assert_eq!(sounds.len(), 1);
    let sound = decode(sounds[0].clone(), Some("audio/wav")).unwrap();
    assert_eq!((sound.rate, sound.samples.len()), (RATE, RATE as usize));
    assert_eq!(test.only_english(), None);
    test.desk.hears_as("");
    assert_eq!(test.hears().await, Ok(String::new()), "nobody said a word");
}

#[tokio::test(start_paused = true)]
async fn nothing_is_sent_for_an_agent_that_no_language_is_learnt_with() {
    let another = {
        let mut another = learns();
        another["hearing"][0]["agent"] = json!("nova");
        another
    };
    for (voices, only_english) in [
        (voices(), None),
        (another, None),
        (heard(false, json!("pt-BR")), None),
        (heard(true, Value::Null), Some(OnlyEnglish::NotFetched)),
        (heard(true, json!("tlh")), Some(OnlyEnglish::NotFetched)),
    ] {
        let desk = teaches();
        desk.has(voices);
        let test = Test::with(desk, LACKS).await;
        assert!(!test.has_ears);
        assert_eq!(test.hears().await, Err(Unheard::NotAsked));
        assert_eq!((test.only_english(), test.sent()), (only_english, 0));
    }
}

#[tokio::test(start_paused = true)]
async fn a_computer_that_hears_no_learners_is_sent_nothing() {
    let has_no_key = |desk: &Desk| {
        let mut voices = learns();
        voices["hears"] = json!(false);
        desk.has(voices);
    };
    let hears_nobody = |desk: &Desk| desk.hears_nobody();
    for cant in [&has_no_key as &dyn Fn(&Desk), &hears_nobody] {
        let desk = teaches();
        cant(&desk);
        let test = Test::with(desk, LACKS).await;
        assert_eq!(test.hears().await, Err(Unheard::NotAsked));
        assert_eq!(test.only_english(), Some(OnlyEnglish::NotFetched));
        assert_eq!(test.sent(), 0);
    }
}

#[tokio::test(start_paused = true)]
async fn an_older_computer_has_every_agent_heard_in_english() {
    let desk = teaches();
    desk.is_old();
    let test = Test::with(desk, LACKS).await;
    assert!(!test.has_ears);
    assert_eq!((test.only_english(), test.sent()), (None, 0));
}

/// When the computer is asked again after it failed to hear someone.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Again {
    AtOnce,
    AfterAMinute,
    OnceChanged,
    Never,
}

#[tokio::test(start_paused = true)]
async fn each_failure_is_heard_here_in_time_and_the_computer_let_be() {
    use Again::*;
    let cases: [(fn() -> Comes, Unheard, Again); 16] = [
        (|| Comes::Never, Unheard::Lacks(Why::Slow), AfterAMinute),
        (
            || Comes::Lost,
            Unheard::Lacks(Why::ComputerSilent),
            AfterAMinute,
        ),
        // It answers, though not with words alone.
        (
            || Comes::Short,
            Unheard::Lacks(Why::Unavailable),
            AfterAMinute,
        ),
        (
            || Comes::Refused(502, "unavailable"),
            Unheard::Lacks(Why::Unavailable),
            AfterAMinute,
        ),
        (
            || Comes::Refused(503, "phone_unavailable"),
            Unheard::Lacks(Why::ComputerSilent),
            AfterAMinute,
        ),
        (
            || Comes::Refused(408, ""),
            Unheard::Lacks(Why::ComputerSilent),
            AfterAMinute,
        ),
        (
            || Comes::Refused(409, "no_key"),
            Unheard::Lacks(Why::NoKey),
            OnceChanged,
        ),
        (
            || Comes::Refused(409, "no_access"),
            Unheard::Lacks(Why::NoAccess),
            OnceChanged,
        ),
        (
            || Comes::Refused(409, "no_credit"),
            Unheard::Lacks(Why::NoCredit),
            OnceChanged,
        ),
        (
            || Comes::Refused(409, "not_learning"),
            Unheard::NotLearning,
            OnceChanged,
        ),
        (
            || Comes::Refused(429, "daily_limit"),
            Unheard::Lacks(Why::DailyLimit),
            Never,
        ),
        (
            || Comes::Refused(403, "phone_removed"),
            Unheard::Lacks(Why::PhoneRemoved),
            Never,
        ),
        (
            || Comes::Refused(403, "phone_not_allowed"),
            Unheard::Lacks(Why::PhoneNotAllowed),
            Never,
        ),
        (|| Comes::Refused(429, "busy"), Unheard::NotThis, AtOnce),
        (|| Comes::Refused(413, "too_long"), Unheard::NotThis, AtOnce),
        (|| Comes::Refused(413, ""), Unheard::NotThis, AtOnce),
    ];
    for (comes, why, again) in cases {
        for (when, is_by_then) in [
            (AtOnce, again == AtOnce),
            (AfterAMinute, again <= AfterAMinute),
            (OnceChanged, again <= OnceChanged),
        ] {
            let test = Test::new().await;
            test.desk.next_heard(comes());
            let from = Instant::now();
            assert_eq!(test.hears().await, Err(why));
            assert!(from.elapsed() <= SECOND * 6, "{why:?}");
            assert_eq!(test.only_english(), Some(OnlyEnglish::NotFetched));
            match when {
                AfterAMinute => sleep(RESTS_FOR).await,
                OnceChanged => {
                    let mut changed = learns();
                    changed["default"]["voice"] = json!("bf_emma");
                    test.is_changed(changed).await;
                }
                AtOnce | Never => {}
            }
            let (heard, only_english) = match is_by_then {
                true => (Ok(SAID.to_owned()), None),
                false => (Err(Unheard::NotAsked), Some(OnlyEnglish::NotFetched)),
            };
            assert_eq!(test.hears().await, heard, "{why:?} {when:?}");
            assert_eq!(test.only_english(), only_english, "{why:?} {when:?}");
            assert_eq!(test.sent(), 1 + usize::from(is_by_then));
        }
    }
}

#[tokio::test(start_paused = true)]
async fn one_that_goes_on_failing_is_let_be_for_longer_each_time() {
    let test = Test::new().await;
    for minutes in [1, 2, 4, 8, 8] {
        test.desk.next_heard(Comes::Refused(502, "unavailable"));
        assert!(test.hears().await.is_err());
        let sent = test.sent();
        sleep(RESTS_FOR * minutes - SECOND).await;
        assert_eq!(test.hears().await, Err(Unheard::NotAsked), "{minutes}");
        assert_eq!(test.sent(), sent);
        sleep(SECOND).await;
    }
    assert!(test.hears().await.is_ok());
}

/// As long as the computer gives OpenAI for it, and a little to get there.
#[tokio::test(start_paused = true)]
async fn a_long_turn_is_waited_for_longer_than_a_short_one() {
    for (sound, openai_has, waits_for) in [(3, 4, 5), (30, 10, 14), (60, 15, 22)] {
        let samples = sound * RATE as usize;
        let test = Test::new().await;
        let is_heard = test.speaking.hears();
        test.desk.next_heard(Comes::After(SECOND * openai_has));
        let hears = async {
            sleep(SECOND).await;
            *is_heard.borrow()
        };
        let (heard, is_heard_there) = tokio::join!(test.hears_for(samples), hears);
        assert_eq!((heard, is_heard_there), (Ok(SAID.to_owned()), true));
        assert!(!*is_heard.borrow());
        test.desk.next_heard(Comes::Never);
        let from = Instant::now();
        let heard = test.hears_for(samples).await;
        assert_eq!(heard, Err(Unheard::Lacks(Why::Slow)));
        assert_eq!(from.elapsed().as_secs(), waits_for, "{sound} s of sound");
        assert!(!*is_heard.borrow(), "the phone hears it now");
    }
}

#[tokio::test(start_paused = true)]
async fn a_sound_the_computer_doesnt_take_is_heard_here() {
    let test = Test::new().await;
    for samples in [SHORTEST - 1, LONGEST + 1] {
        assert_eq!(test.hears_for(samples).await, Err(Unheard::NotThis));
    }
    assert_eq!(test.sent(), 0);
    for samples in [SHORTEST, LONGEST] {
        assert!(test.hears_for(samples).await.is_ok());
    }
}

#[tokio::test(start_paused = true)]
async fn nobody_waits_for_a_computer_that_goes() {
    let test = Test::new().await;
    test.desk.next_heard(Comes::Never);
    let from = Instant::now();
    let goes = async {
        sleep(SECOND).await;
        test.desk.is_online(false);
    };
    let (heard, ()) = tokio::join!(test.hears(), goes);
    assert_eq!((heard, from.elapsed()), (Err(Unheard::Away), SECOND));
    assert_eq!(test.only_english(), Some(OnlyEnglish::NotFetched));
    sleep(SECOND).await;
    assert_eq!(test.hears().await, Err(Unheard::NotAsked));
    test.desk.is_online(true);
    sleep(AGAIN_AFTER * 2).await;
    assert_eq!(test.only_english(), None);
    assert!(test.hears().await.is_ok());
}

#[tokio::test(start_paused = true)]
async fn what_is_said_last_is_not_waited_for_long() {
    let test = Test::new().await;
    test.desk.next_heard(Comes::Never);
    let from = Instant::now();
    let ends = async {
        sleep(SECOND).await;
        test.speaking.ends();
    };
    let (heard, ()) = tokio::join!(test.hears(), ends);
    assert_eq!(heard, Err(Unheard::Lacks(Why::Slow)));
    assert_eq!(from.elapsed(), SECOND + LAST_FOR);
}

#[tokio::test(start_paused = true)]
async fn what_was_last_known_counts_while_the_computer_is_away_or_silent() {
    let away = |desk: &Desk| desk.is_online(false);
    let silent = |desk: &Desk| desk.answers_after(None);
    for cant in [&away as &dyn Fn(&Desk), &silent] {
        let desk = Desk::new();
        desk.keeps(&learns());
        cant(&desk);
        let from = Instant::now();
        let heard_in = begins(&desk).heard_in().await;
        assert!(heard_in.hearing.learning().is_some());
        assert!(from.elapsed() <= KNOWN_WITHIN);
    }
    let desk = Desk::new();
    desk.keeps(&learns());
    let heard_in = begins(&desk).heard_in().await;
    assert!(heard_in.hearing.is_english(), "as the computer says now");
}

#[tokio::test(start_paused = true)]
async fn with_the_model_more_than_english_is_understood_whatever_the_computer_does() {
    let desk = teaches();
    let test = Test::with(Arc::clone(&desk), None).await;
    desk.next_heard(Comes::Refused(502, "unavailable"));
    assert!(test.hears().await.is_err());
    assert_eq!(test.only_english(), None);
    desk.is_online(false);
    sleep(SECOND).await;
    assert_eq!(test.only_english(), None);
}

#[tokio::test(start_paused = true)]
async fn what_is_turned_off_is_sent_no_more_and_what_is_turned_on_counts_next_time() {
    let test = Test::new().await;
    test.is_changed(heard(false, Value::Null)).await;
    assert_eq!(test.hears().await, Err(Unheard::NotAsked));
    assert_eq!((test.only_english(), test.sent()), (None, 0));

    let desk = teaches();
    desk.has(heard(false, Value::Null));
    let test = Test::with(desk, LACKS).await;
    test.is_changed(learns()).await;
    assert_eq!(test.only_english(), Some(OnlyEnglish::Next));
    assert_eq!(test.hears().await, Err(Unheard::NotAsked));
    assert_eq!(test.sent(), 0);
}

#[tokio::test(start_paused = true)]
async fn a_language_that_no_model_of_the_phone_knows_is_told() {
    for (code, unheard) in [("es", None), ("ja", Some(OnlyEnglish::NotFetched))] {
        let desk = teaches();
        desk.has(heard(true, json!(code)));
        let test = Test::with(desk, None).await;
        assert_eq!(test.only_english(), None, "the computer hears it: {code}");
        test.desk.next_heard(Comes::Refused(502, "unavailable"));
        assert!(test.hears().await.is_err());
        assert_eq!(test.only_english(), unheard, "{code}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_model_that_cant_be_loaded_is_told_while_the_computer_doesnt_hear_them() {
    let lacks = Some(OnlyEnglish::CantLoad);
    let desk = teaches();
    desk.has(heard(true, Value::Null));
    assert_eq!(Test::with(desk, lacks).await.only_english(), lacks);
    let test = Test::with(teaches(), lacks).await;
    assert_eq!(test.only_english(), None);
    test.desk.next_heard(Comes::Refused(502, "unavailable"));
    assert!(test.hears().await.is_err());
    assert_eq!(test.only_english(), lacks);
}
