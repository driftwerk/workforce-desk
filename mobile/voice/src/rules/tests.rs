use desk_mobile_sound::{Mode, Route, Why};
use desk_mobile_talk::{OnScreen, Standing, Step};
use desk_voice::voices::Provider;

use super::*;
use crate::cloud::Why as Lack;

fn running() -> State {
    State::Running {
        route: Route::Phone,
        hears_desk: false,
        muted: false,
        music_stays_low: false,
        mode: Mode::Standard,
    }
}

fn muted() -> State {
    let mut now = running();
    if let State::Running { muted, .. } = &mut now {
        *muted = true;
    }
    now
}

fn paused() -> State {
    State::Paused {
        why: Why::PhoneCall,
        needs_tap: false,
        muted: false,
    }
}

const SPOKEN: Spoken = Spoken {
    words: Duration::from_millis(400),
    decided: Duration::from_millis(600),
    judged: None,
    ago: Duration::from_millis(600),
};

const READY: Input = Input::Ready { judges: true };
/// How the person is told from others.
const TOLD: Thresholds = Thresholds::MEASURED;

/// A conversation on a clock of its own.
struct Test {
    rules: Loop,
    now: Instant,
}

impl Test {
    fn new() -> Self {
        let now = Instant::now();
        Self {
            rules: Loop::new(Uuid::new_v4(), "scout", Listening::Open, now),
            now,
        }
    }

    /// One that listens, and has said so.
    fn that(knows_you: bool) -> Self {
        let mut test = Self::new();
        if knows_you {
            test.takes(Input::Knows(Ok(TOLD)));
        }
        test.takes(Input::Sound(running()));
        test.takes(READY);
        test.takes(Input::Voice(Voice::Spoke));
        test.tells(Event::Connected);
        test
    }

    fn takes(&mut self, input: Input) -> Vec<Act> {
        let acts = self.rules.takes(input, self.now);
        let woken = self.rules.takes(Input::Woken, self.now);
        let due = self.rules.due();
        assert!(due.is_none_or(|due| due > self.now), "it is woken for ever");
        [acts, woken].concat()
    }

    fn hears(&mut self, voice: Voice) -> Vec<Act> {
        self.takes(Input::Voice(voice))
    }

    fn tells(&mut self, event: Event) -> Vec<Act> {
        self.takes(Input::Talk(event))
    }

    fn asks(&mut self, person: Person) -> Vec<Act> {
        self.takes(Input::Person(person))
    }

    /// What it does by itself in `time`.
    fn after(&mut self, time: Duration) -> Vec<Act> {
        let until = self.now + time;
        let mut acts = Vec::new();
        while let Some(due) = self.rules.due().filter(|due| *due <= until) {
            self.now = due;
            acts.extend(self.takes(Input::Woken));
        }
        self.now = until;
        acts
    }

    fn says(&mut self, text: &str) -> (Uuid, Vec<Act>) {
        let id = Uuid::new_v4();
        let mut acts = self.hears(Voice::Hears(true));
        acts.extend(self.hears(Voice::Hears(false)));
        acts.extend(self.hears(Voice::Said(id, text.into(), Some(SPOKEN))));
        (id, acts)
    }

    fn sentence(&mut self, id: Uuid, text: &str) -> Vec<Act> {
        self.tells(Event::Sentence {
            id: Some(id),
            text: text.into(),
        })
    }

    /// One whose answer to a message is being said, with more to come.
    fn answering(knows_you: bool) -> (Self, Uuid) {
        let mut test = Self::that(knows_you);
        let (id, _) = test.says("How is the build?");
        for text in ["One of it here.", "Two of it here.", "Three of it here."] {
            test.sentence(id, text);
        }
        test.hears(Voice::Speaks {
            lag: Duration::ZERO,
            made: None,
        });
        (test, id)
    }

    /// The person talks over Desk, which has two sentences to say.
    fn interrupts(&mut self) -> Vec<Act> {
        [
            Voice::Hears(true),
            Voice::Stopped(StopReason::BargeIn),
            Voice::Dropped(2),
            Voice::Hears(false),
        ]
        .map(|voice| self.hears(voice))
        .concat()
    }
}

fn speak(text: &str) -> Act {
    Act::Speak(Say::Words(text.into()), Whose::Desk)
}

fn read(id: Uuid, text: &str) -> Act {
    Act::Speak(Say::Words(text.into()), Whose::Agent(Some(id)))
}

fn said(acts: Vec<Act>) -> Vec<String> {
    let words = acts.into_iter().filter_map(|act| match act {
        Act::Speak(Say::Words(words), _) => Some(words),
        _ => None,
    });
    words.collect()
}

const TONE: Act = Act::Speak(Say::Tone, Whose::Desk);
const SECOND: Duration = Duration::from_secs(1);

#[test]
fn it_says_that_it_listens_once_all_is_there() {
    let mut test = Test::new();
    assert_eq!(test.takes(READY), [Act::Mode(ListenMode::Open)]);
    assert_eq!(test.rules.view().phase, Phase::Starting);
    assert_eq!(test.takes(Input::Sound(running())), [Act::Hear(true), TONE]);
    let view = test.rules.view();
    assert_eq!(view.phase, Phase::Listening);
    assert_eq!(view.microphone, Microphone::On);
    assert_eq!(view.interrupts, Interrupts::ByVoice);
}

#[test]
fn a_message_is_sent_and_its_answer_said_and_timed() {
    let mut test = Test::that(false);
    test.hears(Voice::Early("How is".into()));
    assert_eq!(test.rules.view().heard.unwrap().text, "How is");
    let (id, acts) = test.says("How is the build?");
    assert_eq!(acts, [Act::Say(id, "How is the build?".into())]);
    assert_eq!(test.rules.view().phase, Phase::Thinking);
    test.after(SECOND);
    test.tells(Event::Timed {
        id,
        step: Step::Kept,
        after: Duration::from_millis(300),
    });
    assert_eq!(test.sentence(id, "All green."), [read(id, "All green.")]);
    test.hears(Voice::Speaks {
        lag: Duration::from_millis(100),
        made: Some(Made {
            by: Provider::Kokoro,
            took: Duration::from_millis(200),
            tried: Some((Provider::FishAudio, Duration::from_millis(500))),
        }),
    });
    assert_eq!(test.rules.view().saying.as_deref(), Some("All green."));
    assert_eq!(test.rules.view().phase, Phase::Speaking);
    let ended = Event::Ended {
        id,
        how: Ends::Whole,
    };
    assert_eq!(test.tells(ended), []);
    let times = Times {
        words: 400,
        decided: 600,
        kept: Some(900),
        first_sound: Some(1_700),
        voice: Some(Provider::Kokoro),
        made: Some(200),
        tried: Some(Provider::FishAudio),
        tried_for: Some(500),
        ..Times::default()
    };
    assert_eq!(test.hears(Voice::Spoke), [Act::Time(times)]);
}

#[test]
fn why_the_built_in_voice_reads_is_shown_for_as_long_as_it_does() {
    let (mut test, _) = Test::answering(false);
    let lacks = Some(Lacks {
        why: Lack::Slow,
        provider: Some("Fish Audio"),
    });
    assert_eq!(test.takes(Input::Lacks(lacks)), []);
    test.interrupts();
    test.says("And the tests?");
    assert_eq!(test.rules.view().lacks, lacks);
    test.takes(Input::Lacks(None));
    assert_eq!(test.rules.view().lacks, None);
}

#[test]
fn what_came_of_an_interruption_decides_what_becomes_of_the_answer() {
    // What they say, whether it is known to be them, and what is done, then
    // what is said after a second and after ten.
    let goes_on = &["One of it here.", "Two of it here."][..];
    let nothing = &[][..];
    for (text, knows_you, does, soon, later) in [
        ("um", false, "", goes_on, nothing),
        ("Wait.", false, "", nothing, goes_on),
        ("Be quiet.", false, "", nothing, nothing),
        ("Stop!", false, "stop", nothing, nothing),
        ("Never mind.", false, "stop", nothing, nothing),
        ("And the tests?", false, "say", nothing, nothing),
        ("And the tests?", true, "stop say", nothing, nothing),
    ] {
        let (mut test, first) = Test::answering(knows_you);
        assert_eq!(test.interrupts(), [], "{text}");
        let (id, acts) = test.says(text);
        let expected: Vec<Act> = does
            .split_whitespace()
            .map(|does| match does {
                "stop" => Act::Stop,
                _ => Act::Say(id, text.into()),
            })
            .collect();
        assert_eq!(acts, expected, "{text}");
        assert_eq!(said(test.after(SECOND)), soon, "{text}");
        assert_eq!(
            said(test.after(Duration::from_millis(9_000))),
            later,
            "{text}"
        );
        // Of the message interrupted, nothing more is said once it is dropped.
        if soon.is_empty() && later.is_empty() {
            assert_eq!(said(test.sentence(first, "Four of it here.")), [""; 0]);
        }
    }
}

#[test]
fn a_noise_over_it_has_it_go_on_after_a_second() {
    for voice in [Voice::Nothing, Voice::Unclear] {
        let (mut test, _) = Test::answering(false);
        test.interrupts();
        test.hears(voice);
        assert_eq!(said(test.after(SECOND * 9 / 10)), [""; 0]);
        assert_eq!(said(test.after(SECOND)).len(), 2);
    }
}

#[test]
fn someone_heard_who_never_comes_to_anything_doesnt_silence_it_for_ever() {
    let (mut test, _) = Test::answering(false);
    test.interrupts();
    assert_eq!(said(test.after(SECOND * 10)), [""; 0]);
    assert_eq!(said(test.after(SECOND)).len(), 2);
}

#[test]
fn one_who_cant_be_made_out_is_asked_again_twice_where_they_are_known() {
    let mut test = Test::that(true);
    for asks in [&["Say that again?"][..], &["Say that again?"], &[]] {
        assert_eq!(said(test.hears(Voice::Unclear)), asks);
        test.hears(Voice::Spoke);
    }
    test.says("How is the build?");
    test.after(SECOND);
    assert_eq!(said(test.hears(Voice::Unclear)), ["Say that again?"]);
    let mut test = Test::that(false);
    assert_eq!(said(test.hears(Voice::Unclear)), [""; 0]);
    assert!(test.rules.view().notice.is_some());
}

#[test]
fn a_command_is_one_only_while_there_is_something_to_command() {
    let mut test = Test::that(false);
    let (id, acts) = test.says("Cancel.");
    assert_eq!(acts, [Act::Say(id, "Cancel.".into())]);

    // The agent works in silence.
    let (_, acts) = test.says("Stop.");
    assert_eq!(acts, [Act::Stop]);
    let stopped = test.tells(Event::Stopped { id });
    assert_eq!(said(stopped), ["Stopped."]);
    test.hears(Voice::Spoke);

    // It has answered, and Desk is still saying it.
    for (text, is_sent) in [("Stop.", false), ("Cancel.", true)] {
        let (mut test, id) = Test::answering(false);
        let how = Ends::Whole;
        test.tells(Event::Ended { id, how });
        test.interrupts();
        let (_, acts) = test.says(text);
        assert!(!acts.contains(&Act::Stop), "{text}");
        let sent = acts.iter().any(|act| matches!(act, Act::Say(..)));
        assert_eq!(sent, is_sent, "{text}");
    }
}

#[test]
fn their_words_stop_nothing_while_the_agent_holds_a_message() {
    let (mut test, _) = Test::answering(true);
    let held = Uuid::new_v4();
    test.tells(Event::Busy { id: held });
    test.interrupts();
    let (id, acts) = test.says("And the tests?");
    assert_eq!(acts, [Act::Say(id, "And the tests?".into())]);
}

#[test]
fn a_stop_is_told_of_once_and_not_to_one_who_saw_it_take() {
    let (mut test, id) = Test::answering(false);
    assert_eq!(test.asks(Person::Interrupt), [Act::Hush, Act::Stop]);
    test.hears(Voice::Stopped(StopReason::Asked));
    test.hears(Voice::Dropped(2));
    let stopped = test.tells(Event::Stopped { id });
    assert_eq!(said(stopped), [""; 0]);

    let mut test = Test::that(false);
    let ids = [test.says("One thing.").0, test.says("Another.").0];
    assert_eq!(test.asks(Person::Interrupt), [Act::Stop]);
    let told = ids.map(|id| said(test.tells(Event::Stopped { id })));
    assert_eq!(told, [vec!["Stopped.".to_owned()], vec![]]);
}

#[test]
fn a_wait_is_filled_by_a_tone_and_then_by_what_the_agent_does() {
    let mut test = Test::that(false);
    test.says("How is the build?");
    test.tells(Event::Working {
        doing: "Read".into(),
    });
    assert_eq!(test.after(SECOND * 14 / 10), []);
    assert_eq!(test.after(SECOND / 5), [TONE]);
    test.hears(Voice::Spoke);
    assert_eq!(test.after(SECOND * 4), []);
    assert_eq!(
        test.after(SECOND),
        [speak("Still on it. It's reading files.")]
    );
    test.hears(Voice::Spoke);
    assert_eq!(test.after(SECOND * 100), []);
}

#[test]
fn a_wait_isnt_filled_once_it_is_over_or_said_to_last() {
    let id = |test: &mut Test| test.says("How is the build?").0;
    for (what, how, sentences) in [
        ("its first sentence", 0, 1),
        ("busy", 1, 1),
        ("held", 2, 1),
        ("asks", 3, 2),
        ("over", 4, 1),
    ] {
        let mut test = Test::that(false);
        let id = id(&mut test);
        let acts = match how {
            0 => test.sentence(id, "All green."),
            1 => test.tells(Event::Busy { id }),
            2 => test.tells(Event::Paused {
                id,
                by: Some(By::Hub),
                why: "It is over its budget.".into(),
            }),
            3 => test.tells(asks(Asked::Approval, Some("exec.run"))),
            _ => test.tells(Event::Ended {
                id,
                how: Ends::Command,
            }),
        };
        assert_eq!(said(acts).len(), sentences, "{what}");
        for _ in 0..sentences {
            test.hears(Voice::Spoke);
        }
        assert_eq!(test.after(SECOND * 100), [], "{what}");
    }
}

#[test]
fn a_noise_doesnt_shorten_a_wait_that_was_asked_for() {
    let (mut test, _) = Test::answering(false);
    test.interrupts();
    test.says("Wait.");
    test.after(SECOND * 2);
    test.hears(Voice::Hears(true));
    test.hears(Voice::Hears(false));
    test.hears(Voice::Nothing);
    assert_eq!(said(test.after(SECOND * 7)), [""; 0]);
    let goes_on = said(test.after(SECOND));
    assert_eq!(goes_on, ["One of it here.", "Two of it here."]);
}

#[test]
fn their_words_stop_nothing_once_the_agent_is_done() {
    let (mut test, id) = Test::answering(true);
    let how = Ends::Whole;
    test.tells(Event::Ended { id, how });
    test.interrupts();
    let (_, acts) = test.says("And the tests?");
    assert!(!acts.contains(&Act::Stop));
}

#[test]
fn what_was_given_as_they_began_is_hushed_too() {
    let (mut test, _) = Test::answering(false);
    test.hears(Voice::Hears(true));
    test.hears(Voice::Stopped(StopReason::BargeIn));
    assert_eq!(test.hears(Voice::Dropped(1)), [Act::Hush]);
    assert_eq!(test.hears(Voice::Dropped(1)), []);
}

#[test]
fn nothing_is_given_until_what_was_cut_is_back() {
    let mut test = Test::that(false);
    let (id, _) = test.says("How is the build?");
    test.sentence(id, "One of it here.");
    assert_eq!(test.hears(Voice::Cut), [Act::Hush]);
    assert_eq!(test.sentence(id, "Two of it here."), []);
    let again = ["One of it here.", "Two of it here."].map(|text| read(id, text));
    assert_eq!(test.hears(Voice::Dropped(1)), again);
}

#[test]
fn it_ends_at_once_where_nothing_can_be_said() {
    let mut test = Test::that(false);
    test.takes(Input::Sound(paused()));
    assert_eq!(test.tells(Event::RefusesPhone), [Act::End]);
    assert_eq!(test.rules.view().phase, Phase::Ended);
}

#[test]
fn a_pause_counts_for_nothing_once_it_is_over() {
    let mut test = Test::that(false);
    test.takes(Input::Sound(paused()));
    test.after(SECOND * 14 * 60);
    test.takes(Input::Sound(running()));
    assert_eq!(test.after(SECOND * 14 * 60), []);
}

#[test]
fn it_is_their_turn_for_as_long_as_they_hold_the_button() {
    let mut test = Test::that(false);
    let (id, _) = test.says("How is the build?");
    test.asks(Person::Listen(Listening::Held));
    test.asks(Person::Hold(true));
    test.hears(Voice::Hears(true));
    test.hears(Voice::Hears(false));
    test.after(SECOND * 20);
    assert_eq!(test.sentence(id, "All green."), []);
}

#[test]
fn nothing_begins_in_the_persons_turn() {
    let mut test = Test::that(false);
    let (id, _) = test.says("How is the build?");
    test.hears(Voice::Hears(true));
    assert_eq!(test.sentence(id, "All green."), []);
    test.hears(Voice::Hears(false));
    test.hears(Voice::Early("And the".into()));
    assert_eq!(test.after(SECOND), []);
    let (next, acts) = test.says("And the tests?");
    assert_eq!(
        acts,
        [
            Act::Say(next, "And the tests?".into()),
            read(id, "All green.")
        ]
    );
}

fn asks(what: Asked, tool: Option<&str>) -> Event {
    Event::Asks {
        what,
        tool: tool.map(str::to_owned),
        words: OnScreen::new("rm -rf the lot"),
    }
}

#[test]
fn a_sentence_cut_by_a_call_is_said_again_after_it() {
    let (mut test, id) = Test::answering(false);
    let mut acts = test.hears(Voice::Cut);
    assert_eq!(acts, [Act::Hush]);
    acts = test.takes(Input::Sound(paused()));
    assert_eq!(acts, [Act::Hear(false)]);
    assert_eq!(test.hears(Voice::Cut), []);
    test.hears(Voice::Stopped(StopReason::Asked));
    test.hears(Voice::Dropped(2));
    assert_eq!(test.rules.view().phase, Phase::Paused);
    assert_eq!(test.after(SECOND * 100), []);
    assert_eq!(
        test.takes(Input::Sound(running())),
        [
            Act::Hear(true),
            speak("Where were we."),
            read(id, "One of it here.")
        ]
    );
}

#[test]
fn a_long_answer_isnt_read_out_after_a_long_call() {
    let long = "This is one of the many sentences that it has to say of it. ".repeat(10);
    for (minutes, text, begins) in [
        (3, long.as_str(), "There's an answer waiting in the chat."),
        (1, long.as_str(), "Where were we."),
        (3, "All green.", "Where were we."),
    ] {
        let mut test = Test::that(false);
        let (id, _) = test.says("How is the build?");
        test.takes(Input::Sound(paused()));
        assert_eq!(test.sentence(id, text), []);
        test.after(SECOND * 60 * minutes);
        let mut words = said(test.takes(Input::Sound(running())));
        assert_eq!(words.remove(0), begins);
        assert_eq!(words.is_empty(), minutes == 3 && text == long);
    }
}

#[test]
fn a_lost_connection_is_told_of_once_it_lasts() {
    let mut test = Test::that(false);
    test.tells(Event::Lost);
    assert_eq!(test.after(SECOND * 4), []);
    assert_eq!(test.tells(Event::Connected), []);
    test.tells(Event::Lost);
    let words = said(test.after(SECOND * 5));
    assert_eq!(words, ["I've lost the connection.", "I'll keep trying."]);
    test.hears(Voice::Spoke);
    test.hears(Voice::Spoke);
    assert_eq!(said(test.tells(Event::Connected)), ["Back."]);
    test.hears(Voice::Spoke);
    test.tells(Event::Lost);
    assert_eq!(test.after(SECOND * 299), []);
    let ends = test.after(SECOND);
    assert_eq!(said(ends), ["I still can't reach it, so I'll stop here."]);
}

#[test]
fn a_place_never_reached_isnt_said_to_be_lost_nor_back_if_nothing_was_said() {
    let mut test = Test::new();
    test.takes(Input::Sound(running()));
    test.takes(READY);
    test.hears(Voice::Spoke);
    test.hears(Voice::Hears(true));
    test.after(SECOND * 5);
    test.tells(Event::Connected);
    assert_eq!(said(test.hears(Voice::Nothing)), [""; 0]);

    let mut test = Test::new();
    test.takes(Input::Sound(running()));
    test.takes(READY);
    test.hears(Voice::Spoke);
    assert_eq!(said(test.after(SECOND * 5))[0], "I can't reach it yet.");
}

#[test]
fn it_ends_after_15_minutes_with_nobody_speaking() {
    let mut test = Test::that(false);
    test.after(SECOND * 60 * 14);
    test.hears(Voice::Unclear);
    let (id, _) = test.says("How is the build?");
    test.sentence(id, "All green.");
    test.after(SECOND * 60 * 10);
    test.hears(Voice::Spoke);
    assert_eq!(test.after(SECOND * 60 * 14), []);
    let acts = test.after(SECOND * 60);
    assert_eq!(acts[..2], [Act::Hear(false), Act::Mute(true)]);
    assert_eq!(
        said(acts),
        ["Nobody has spoken for a while, so I'll stop listening."]
    );
    assert_eq!(test.hears(Voice::Spoke), [Act::End]);
    assert_eq!(test.rules.view().why, Some(Reason::Ended(End::Idle)));
    assert_eq!(test.rules.due(), None);
}

#[test]
fn what_is_said_at_the_end_has_five_seconds_and_nothing_else_is_said() {
    let (mut test, id) = Test::answering(false);
    test.hears(Voice::Early("And what of the".into()));
    let acts = test.takes(Input::Heat(Heat::Critical));
    assert_eq!(acts, [Act::Hear(false), Act::Hush, Act::Mute(true)]);
    let acts = test.hears(Voice::Dropped(2));
    assert_eq!(said(acts), ["The phone is too hot.", "I'll stop here."]);
    assert_eq!(test.sentence(id, "More of it here."), []);
    let late = "And what of the tests?".to_owned();
    let said = Voice::Said(Uuid::new_v4(), late.clone(), Some(SPOKEN));
    assert_eq!(test.hears(said), [Act::Leave(late)]);
    assert_eq!(test.after(SECOND * 5), [Act::End]);
    assert_eq!(test.takes(Input::Gone), []);
}

#[test]
fn what_cant_go_on_ends_with_why() {
    for (event, why, says) in [
        (Event::RefusesPhone, End::RefusesPhone, words::REFUSES_PHONE),
        (Event::MayNotHear, End::MayNotHear, words::MAY_NOT_HEAR),
        (Event::UpdateDesk, End::UpdateDesk, words::UPDATE_DESK),
        (Event::TooOld, End::TooOld, words::TOO_OLD),
    ] {
        let mut test = Test::that(false);
        assert_eq!(said(test.tells(event.clone())).join(" "), says);
        assert_eq!(test.rules.view().why, Some(Reason::Ended(why)));
        let mut test = Test::new();
        test.takes(Input::Sound(paused()));
        assert_eq!(test.tells(event), [Act::End], "it can't be said");
    }
    for (input, why) in [
        (Input::Removed, End::Removed),
        (Input::NoVoice, End::NoVoice),
        (Input::Gone, End::Failed),
        (Input::Person(Person::End), End::Asked),
        (Input::Sound(State::Off), End::Asked),
    ] {
        let mut test = Test::that(false);
        test.hears(Voice::Early("And what of the".into()));
        assert_eq!(test.takes(input), [Act::Hear(false), Act::End]);
        assert_eq!(test.rules.view().why, Some(Reason::Ended(why)));
        assert_eq!(test.tells(Event::Connected), []);
        let left = Act::Leave("And what of the".into());
        assert_eq!(test.takes(Input::Gone), [left], "the rest never came");
    }
}

#[test]
fn what_they_were_saying_is_sent_as_they_mute_and_left_as_a_call_comes() {
    for (state, is_sent) in [(muted(), true), (paused(), false)] {
        let mut test = Test::that(false);
        test.hears(Voice::Hears(true));
        assert_eq!(test.takes(Input::Sound(state)), [Act::Hear(false)]);
        test.hears(Voice::Hears(false));
        let id = Uuid::new_v4();
        let text = "How is the build?".to_owned();
        let acts = test.hears(Voice::Said(id, text.clone(), Some(SPOKEN)));
        let expected = match is_sent {
            true => Act::Say(id, text),
            false => Act::Leave(text),
        };
        assert_eq!(acts, [expected]);
        assert_eq!(test.takes(Input::Sound(running())), [Act::Hear(true)]);
    }
}

#[test]
fn holding_to_talk_hears_only_what_is_held() {
    let mut test = Test::that(false);
    assert_eq!(
        test.asks(Person::Listen(Listening::Held)),
        [Act::Hear(false), Act::Mode(ListenMode::Held)]
    );
    assert_eq!(test.rules.view().interrupts, Interrupts::ByTap);
    assert_eq!(
        test.asks(Person::Hold(true)),
        [Act::Hold(true), Act::Hear(true)]
    );
    assert!(test.rules.view().is_held);
    assert_eq!(test.after(SECOND * 59), [], "they may think");
    assert_eq!(
        test.asks(Person::Hold(false)),
        [Act::Hold(false), Act::Hear(false)]
    );
    assert_eq!(test.asks(Person::Hold(false)), []);
    assert_eq!(test.hears(Voice::Nothing), []);
    test.asks(Person::Hold(true));
    let acts = test.takes(Input::Sound(muted()));
    assert_eq!(acts, [Act::LetGo, Act::Hear(false)]);
    assert_eq!(test.asks(Person::Hold(true)), []);
    test.takes(Input::Sound(running()));
    assert_eq!(
        test.asks(Person::Listen(Listening::Open)),
        [Act::Mode(ListenMode::Open), Act::Hear(true)]
    );
}

#[test]
fn what_is_said_with_the_button_held_is_the_persons_own() {
    let (mut test, _) = Test::answering(false);
    test.asks(Person::Hold(true));
    test.hears(Voice::Stopped(StopReason::PushToTalk));
    test.hears(Voice::Dropped(2));
    test.asks(Person::Hold(false));
    let id = Uuid::new_v4();
    let acts = test.hears(Voice::Said(id, "And the tests?".into(), None));
    assert_eq!(acts, [Act::Stop, Act::Say(id, "And the tests?".into())]);
}

#[test]
fn each_event_is_told_of_in_its_words_and_no_others() {
    let id = Uuid::new_v4();
    let why = || "a secret".to_owned();
    for (event, says) in [
        (Event::Kept { id }, ""),
        (Event::Busy { id }, words::BUSY),
        (Event::Refused { id, why: why() }, words::NOT_THERE),
        (Event::NotSent { id }, words::NOT_THERE),
        (Event::Unsure { id }, words::UNSURE),
        (Event::NotStopped { id }, words::NOT_STOPPED),
        (Event::GoneOn { id }, ""),
        (
            Event::Ended {
                id,
                how: Ends::Whole,
            },
            words::NOTHING_TO_READ,
        ),
        (
            Event::Ended {
                id,
                how: Ends::Partial,
            },
            words::MORE,
        ),
        (
            Event::Ended {
                id,
                how: Ends::Later,
            },
            words::LATER,
        ),
        (
            Event::Ended {
                id,
                how: Ends::Command,
            },
            words::DONE,
        ),
    ] {
        let mut test = Test::that(false);
        let mut lines = said(test.tells(event.clone()));
        while !lines.is_empty() && lines.join(" ") != says {
            let more = said(test.hears(Voice::Spoke));
            assert!(!more.is_empty(), "{event:?} says {lines:?}");
            lines.extend(more);
        }
        assert_eq!(lines.join(" "), says, "{event:?}");
    }
    for (by, says) in [
        (None, words::ON_HOLD),
        (Some(By::Hub), words::ON_HOLD),
        (Some(By::Person), ""),
    ] {
        let mut test = Test::that(false);
        let acts = test.tells(Event::Paused { id, by, why: why() });
        assert_eq!(said(acts).join(" "), says);
        assert_eq!(test.rules.view().notice, Some(why()));
    }
    let mut test = Test::that(false);
    let failed = test.tells(Event::Failed { id, why: why() });
    assert_eq!(said(failed), [words::FAILED]);
}

#[test]
fn what_an_ask_is_for_is_shown_and_never_said() {
    let mut test = Test::that(false);
    let (id, _) = test.says("Clean up.");
    let mut words = said(test.tells(asks(Asked::Approval, Some("Bash"))));
    test.hears(Voice::Spoke);
    words.extend(said(test.tells(asks(Asked::SignIn, None))));
    test.hears(Voice::Spoke);
    words.extend(said(test.hears(Voice::Spoke)));
    let words = words.join(" ");
    assert!(words.starts_with("It wants to run a command, and needs your approval."));
    assert!(words.contains("It needs you to sign in."));
    assert!(!words.contains("rm"), "{words}");
    let shown: Vec<Asked> = test.rules.view().asks.iter().map(|a| a.what).collect();
    assert_eq!(shown, [Asked::Approval, Asked::SignIn]);
    test.tells(Event::Ended {
        id,
        how: Ends::Whole,
    });
    assert_eq!(test.rules.view().asks, []);
}

#[test]
fn how_to_listen_has_the_names_the_page_knows() {
    let read: [Listening; 2] = serde_json::from_str(r#"["open", "held"]"#).unwrap();
    assert_eq!(read, [Listening::Open, Listening::Held]);
}

#[test]
fn one_sent_again_is_waited_for_once() {
    let mut test = Test::that(false);
    let (id, _) = test.says("How is the build?");
    let why = "It has too many.".into();
    for _ in said(test.tells(Event::Refused { id, why })) {
        test.hears(Voice::Spoke);
    }
    let again = Outgoing::said(id, "scout", "How is the build?");
    test.asks(Person::Typed(again));
    assert_eq!(test.rules.view().phase, Phase::Thinking);
    assert_eq!(said(test.sentence(id, "All green.")), ["All green."]);
    let how = Ends::Whole;
    test.tells(Event::Ended { id, how });
    test.hears(Voice::Spoke);
    assert_eq!(test.rules.view().phase, Phase::Listening);
    assert_eq!(test.after(SECOND * 100), []);
}

#[test]
fn what_is_typed_goes_and_messages_are_shown_as_they_stand() {
    let mut test = Test::that(false);
    let typed = Outgoing::said(Uuid::new_v4(), "scout", "Typed.");
    let acts = test.asks(Person::Typed(typed.clone()));
    assert_eq!(acts, [Act::Type(typed.clone())]);
    let messages = vec![typed.unsure()];
    test.takes(Input::Messages(messages.clone(), false));
    let view = test.rules.view();
    assert_eq!(view.messages, messages);
    assert_eq!(view.messages[0].state, Standing::Unsure);
    assert_eq!(view.notice.as_deref(), Some(words::NOT_KEPT));
}

#[test]
fn it_listens_as_was_asked_for_before_the_voice_was_there() {
    for is_asked_later in [false, true] {
        let mut test = Test::new();
        match is_asked_later {
            true => {
                test.asks(Person::Listen(Listening::Held));
            }
            false => {
                let (place, now) = (Uuid::new_v4(), test.now);
                test.rules = Loop::new(place, "scout", Listening::Held, now);
            }
        }
        test.takes(Input::Sound(running()));
        let acts = test.takes(READY);
        assert_eq!(acts, [Act::Mode(ListenMode::Held), TONE]);
        assert_eq!(test.rules.view().listens, Listening::Held);
        assert_eq!(
            test.asks(Person::Hold(true)),
            [Act::Hold(true), Act::Hear(true)]
        );
    }
}

#[test]
fn after_a_minute_a_hold_is_over_and_its_words_are_left() {
    let mut test = Test::that(false);
    test.asks(Person::Listen(Listening::Held));
    test.asks(Person::Hold(true));
    let acts = test.after(SECOND * 60);
    assert_eq!(acts, [Act::Hold(false), Act::Hear(false)]);
    assert!(!test.rules.view().is_held);
    let id = Uuid::new_v4();
    let acts = test.hears(Voice::Said(id, "All that they said.".into(), None));
    assert_eq!(acts[0], Act::Leave("All that they said.".into()));
    let mut words = said(acts);
    words.extend(said(test.hears(Voice::Spoke)));
    words.extend(said(test.hears(Voice::Spoke)));
    assert_eq!(
        words,
        [
            "That was a minute, so I stopped listening.",
            "What you said is in the chat.",
            "It isn't sent."
        ]
    );
    test.asks(Person::Hold(true));
    test.asks(Person::Hold(false));
    let acts = test.hears(Voice::Said(id, "And the tests?".into(), None));
    assert_eq!(acts, [Act::Say(id, "And the tests?".into())]);
}

#[test]
fn what_was_held_as_the_page_went_is_dropped() {
    let (mut test, _) = Test::answering(false);
    assert_eq!(test.asks(Person::LetGo), [], "nothing was held");
    test.asks(Person::Listen(Listening::Held));
    test.asks(Person::Hold(true));
    test.hears(Voice::Stopped(StopReason::PushToTalk));
    test.hears(Voice::Dropped(2));
    assert_eq!(
        test.asks(Person::LetGo),
        [Act::LetGo, Act::Hear(false)],
        "and nothing is said yet"
    );
    assert!(!test.rules.view().is_held);
    assert_eq!(test.hears(Voice::Nothing), []);
    assert_eq!(said(test.after(SECOND)).len(), 2, "Desk goes on");
}

#[test]
fn desk_waits_while_they_hold_whatever_comes_of_what_they_said_before() {
    let mut test = Test::that(false);
    let (id, _) = test.says("How is the build?");
    test.asks(Person::Hold(true));
    test.hears(Voice::Nothing);
    assert_eq!(test.sentence(id, "All green."), []);
    test.asks(Person::Hold(false));
    assert_eq!(said(test.hears(Voice::Nothing)), ["All green."]);
}

#[test]
fn what_never_came_whole_is_left_as_far_as_it_was_known_and_once() {
    let mut test = Test::that(false);
    test.hears(Voice::Hears(true));
    test.hears(Voice::Early("Fix the tests".into()));
    test.hears(Voice::Hears(false));
    assert_eq!(test.after(SECOND * 9), []);
    let acts = test.after(SECOND);
    assert_eq!(acts[0], Act::Leave("Fix the tests".into()));
    let says = ["What you said is in the chat.", "It isn't sent."];
    assert_eq!(said(acts), says);
    says.iter().for_each(|_| drop(test.hears(Voice::Spoke)));
    test.hears(Voice::Early("Fix the tests because".into()));
    let late = "Fix the tests because they fail.".to_owned();
    let late = Voice::Said(Uuid::new_v4(), late, Some(SPOKEN));
    assert_eq!(test.hears(late), []);
    let (id, acts) = test.says("How is the build?");
    assert_eq!(acts, [Act::Say(id, "How is the build?".into())]);
}

#[test]
fn what_a_call_cut_is_left_though_it_is_known_only_after_the_call() {
    let mut test = Test::that(false);
    test.hears(Voice::Hears(true));
    test.takes(Input::Sound(paused()));
    test.takes(Input::Sound(running()));
    let text = "Fix the tests because".to_owned();
    let acts = test.hears(Voice::Said(Uuid::new_v4(), text.clone(), Some(SPOKEN)));
    assert_eq!(acts[0], Act::Leave(text));
    assert!(!acts.iter().any(|act| matches!(act, Act::Say(..))));
}

#[test]
fn muted_mid_word_with_nothing_heard_of_it_they_arent_waited_for_for_ever() {
    let mut test = Test::that(false);
    let (id, _) = test.says("How is the build?");
    test.hears(Voice::Hears(true));
    test.takes(Input::Sound(muted()));
    assert_eq!(test.sentence(id, "All green."), []);
    assert_eq!(said(test.after(SECOND * 10)), ["All green."]);
}

#[test]
fn an_interruption_that_a_call_left_is_over() {
    let (mut test, _) = Test::answering(false);
    test.interrupts();
    test.takes(Input::Sound(paused()));
    let (_, acts) = test.says("And the");
    assert_eq!(acts, [Act::Leave("And the".into())]);
    let goes_on = said(test.takes(Input::Sound(running())));
    assert_eq!(goes_on, ["Where were we.", "One of it here."]);
    let (_, acts) = test.says("And the tests?");
    assert!(!acts.contains(&Act::Hush), "it cut nothing short");
}

#[test]
fn quiet_is_kept_between_two_sentences_too_and_through_the_wait() {
    let mut test = Test::that(false);
    let (id, _) = test.says("How is the build?");
    test.sentence(id, "One of it here.");
    test.hears(Voice::Spoke);
    let (second, _) = test.says("And the tests?");
    test.says("Be quiet.");
    assert_eq!(test.sentence(id, "Two of it here."), []);
    assert_eq!(test.after(SECOND * 100), []);
    assert_eq!(test.sentence(second, "They pass."), []);
    let (third, _) = test.says("And the docs?");
    assert_eq!(said(test.sentence(third, "Done too.")), ["Done too."]);
}

#[test]
fn messages_in_a_row_are_waited_for_as_one() {
    for is_resumed in [false, true] {
        let mut test = Test::that(false);
        let (first, _) = test.says("One thing.");
        test.after(SECOND);
        match is_resumed {
            true => {
                test.asks(Person::Typed(Outgoing::said(first, "scout", "Another.")));
                test.tells(Event::Resumed { id: Uuid::new_v4() });
            }
            false => {
                test.says("Another.");
            }
        }
        let mut acts = Vec::new();
        for _ in 0..12 {
            acts.extend(test.after(SECOND));
            acts.extend(test.hears(Voice::Spoke));
        }
        assert_eq!(acts, [TONE, speak("Still on it.")]);
    }
}

#[test]
fn nothing_typed_or_asked_for_at_the_end_is_lost() {
    let typed = Outgoing::said(Uuid::new_v4(), "scout", "Typed.");
    let as_it_ends: [fn(&mut Test); 2] = [
        |test| {
            test.takes(Input::Heat(Heat::Critical));
        },
        |test| {
            test.asks(Person::End);
        },
    ];
    for ends in as_it_ends {
        let mut test = Test::that(false);
        ends(&mut test);
        let acts = test.asks(Person::Typed(typed.clone()));
        assert_eq!(acts, [Act::Type(typed.clone())]);
        assert_eq!(test.asks(Person::Interrupt), [Act::Stop]);
        let text = "Fix the tests because".to_owned();
        let last = Voice::Said(Uuid::new_v4(), text.clone(), Some(SPOKEN));
        assert_eq!(test.hears(last), [Act::Leave(text)]);
        let command = Voice::Said(Uuid::new_v4(), "Stop.".into(), Some(SPOKEN));
        assert_eq!(test.hears(command), []);
    }
}

#[test]
fn held_as_it_ends_what_was_said_is_made_out() {
    let mut test = Test::that(false);
    test.asks(Person::Hold(true));
    let acts = test.asks(Person::End);
    assert_eq!(acts, [Act::Hold(false), Act::Hear(false), Act::End]);
}

#[derive(Debug, PartialEq)]
enum Becomes {
    Sent,
    /// Left to them, as not sent.
    Left,
    Dropped,
    /// Nothing yet: they still hold.
    Held,
}

#[test]
fn only_their_own_letting_go_sends_what_they_held() {
    use Becomes::{Dropped, Held, Left, Sent};
    let pauses = |why| {
        Input::Sound(State::Paused {
            why,
            needs_tap: false,
            muted: false,
        })
    };
    let speaks = Event::Sentence {
        id: None,
        text: "All green.".into(),
    };
    let goes = |person| Input::Person(person);
    let ends = || goes(Person::End);
    for (inputs, becomes) in [
        (vec![goes(Person::Hold(false))], Sent),
        (vec![goes(Person::LetGo)], Dropped),
        (vec![Input::Sound(muted())], Dropped),
        (vec![pauses(Why::PhoneCall)], Dropped),
        (vec![pauses(Why::Unplugged)], Dropped),
        (vec![Input::Sound(State::Starting)], Dropped),
        (vec![ends()], Left),
        (vec![Input::Sound(State::Off)], Left),
        (vec![Input::Heat(Heat::Critical)], Left),
        (vec![Input::Removed], Left),
        (vec![ends(), goes(Person::LetGo)], Dropped),
        (
            vec![Input::Heat(Heat::Critical), goes(Person::LetGo)],
            Dropped,
        ),
        // They had let go themselves, and only then it ended.
        (
            vec![goes(Person::Hold(false)), ends(), goes(Person::LetGo)],
            Left,
        ),
        (vec![Input::Talk(speaks)], Held),
        (vec![goes(Person::Interrupt)], Held),
        (vec![goes(Person::Listen(Listening::Open))], Held),
    ] {
        let mut test = Test::that(false);
        test.asks(Person::Listen(Listening::Held));
        test.asks(Person::Hold(true));
        let why = format!("{inputs:?}");
        let acts: Vec<_> = inputs
            .into_iter()
            .flat_map(|input| test.takes(input))
            .collect();
        let said = Voice::Said(Uuid::new_v4(), "Fix the tests.".into(), None);
        let came = match test.rules.view().is_held {
            true => Held,
            false if acts.contains(&Act::LetGo) => Dropped,
            false => match &test.hears(said)[..] {
                [Act::Say(..), ..] => Sent,
                [Act::Leave(_), ..] => Left,
                acts => {
                    assert_eq!(acts, [], "{why}");
                    Dropped
                }
            },
        };
        assert_eq!(came, becomes, "{why}");
    }
}

#[test]
fn what_is_dropped_as_it_ends_is_the_last_that_was_held() {
    let said = |text: &str| Voice::Said(Uuid::new_v4(), text.into(), None);
    let left = |text: &str| Act::Leave(text.into());
    let (sends, drops) = (Person::Hold(false), Person::LetGo);
    let room = || said("What the room said.");
    for (goes, heard, becomes) in [
        (
            vec![drops.clone()],
            vec![said("Fix the tests."), room()],
            vec![left("Fix the tests.")],
        ),
        (vec![drops.clone()], vec![Voice::Nothing, room()], vec![]),
        (vec![drops.clone()], vec![Voice::Unclear, room()], vec![]),
        (vec![drops.clone()], vec![said("Stop."), room()], vec![]),
        // Letting go of the last one too said nothing.
        (
            vec![drops.clone()],
            vec![said("Fix the tests."), Voice::Nothing],
            vec![left("Fix the tests.")],
        ),
        (
            vec![drops.clone()],
            vec![said("Fix the tests."), Voice::Unclear],
            vec![left("Fix the tests.")],
        ),
        // What was said before the holds is made out too.
        (
            vec![drops.clone()],
            vec![said("Deploy it."), said("Fix the tests."), room()],
            vec![left("Deploy it."), left("Fix the tests.")],
        ),
        // The press that is dropped came too late to be one.
        (
            vec![sends, Person::Hold(true), drops],
            vec![said("Fix the tests."), said("Deploy it.")],
            vec![left("Fix the tests."), left("Deploy it.")],
        ),
    ] {
        let mut test = Test::that(false);
        test.asks(Person::Listen(Listening::Held));
        test.asks(Person::Hold(true));
        test.asks(Person::Hold(false));
        test.asks(Person::Hold(true));
        test.asks(Person::End);
        let why = format!("{goes:?} {heard:?}");
        for person in goes {
            assert_eq!(test.asks(person), [], "{why}");
        }
        let mut acts: Vec<_> = heard.into_iter().flat_map(|v| test.hears(v)).collect();
        acts.extend(test.takes(Input::HeardOut));
        assert_eq!(acts, becomes, "{why}");
    }
}

#[test]
fn where_what_was_dropped_is_never_made_out_the_message_before_it_is_left() {
    for (last, is_left) in [(Input::HeardOut, false), (Input::Gone, true)] {
        let mut test = Test::that(false);
        test.asks(Person::Hold(true));
        test.asks(Person::Hold(false));
        test.asks(Person::Hold(true));
        test.asks(Person::End);
        test.asks(Person::LetGo);
        let text = "Fix the tests.".to_owned();
        let said = Voice::Said(Uuid::new_v4(), text.clone(), None);
        assert_eq!(test.hears(said), []);
        let left = is_left.then_some(Act::Leave(text));
        assert_eq!(test.takes(last), Vec::from_iter(left));
    }
}

#[test]
fn a_connection_is_lost_once_there_was_one_or_it_was_said_not_to_be() {
    let mut test = Test::that(false);
    assert_eq!(test.rules.view().connection, Connection::There);
    test.tells(Event::Lost);
    assert_eq!(test.rules.view().connection, Connection::Lost);
    test.tells(Event::Connected);
    assert_eq!(test.rules.view().connection, Connection::There);

    let mut test = Test::new();
    test.takes(Input::Sound(running()));
    test.takes(READY);
    assert_eq!(test.rules.view().connection, Connection::There);
    test.after(SECOND * 5);
    assert_eq!(test.rules.view().connection, Connection::Lost);
}

#[test]
fn one_held_is_thought_about_once_it_is_kept() {
    let mut test = Test::that(false);
    let (id, _) = test.says("How is the build?");
    test.tells(Event::Kept { id });
    assert_eq!(test.rules.view().phase, Phase::Thinking);
    test.tells(Event::Busy { id });
    test.hears(Voice::Spoke);
    test.hears(Voice::Spoke);
    test.tells(Event::Kept { id });
    assert_eq!(test.rules.view().phase, Phase::Thinking, "it is taken up");
}

#[test]
fn a_message_that_was_interrupted_is_timed_as_one() {
    let (mut test, id) = Test::answering(false);
    test.interrupts();
    test.says("Be quiet.");
    let acts = test.tells(Event::Ended {
        id,
        how: Ends::Whole,
    });
    let times = acts.into_iter().find_map(|act| match act {
        Act::Time(times) => Some(times),
        _ => None,
    });
    assert!(times.unwrap().is_interrupted);
}

#[test]
fn that_it_answers_later_is_said_once() {
    let mut test = Test::that(false);
    let mut words = Vec::new();
    for text in ["One thing.", "Another."] {
        let (id, _) = test.says(text);
        let how = Ends::Later;
        words.extend(said(test.tells(Event::Ended { id, how })));
        test.hears(Voice::Spoke);
        assert_eq!(test.rules.view().notice.as_deref(), Some(words::LATER));
    }
    assert_eq!(words, [words::LATER]);
}

#[test]
fn of_one_that_couldnt_be_stopped_nothing_more_is_said() {
    let mut test = Test::that(false);
    let (id, _) = test.says("How is the build?");
    assert_eq!(
        said(test.tells(Event::NotStopped { id })),
        [words::NOT_STOPPED]
    );
    test.hears(Voice::Spoke);
    assert_eq!(test.sentence(id, "All green."), []);
}

#[test]
fn a_wait_isnt_filled_on_a_call() {
    let mut test = Test::that(false);
    test.says("How is the build?");
    test.takes(Input::Sound(paused()));
    assert_eq!(test.after(SECOND * 60), []);
    assert_eq!(
        test.takes(Input::Sound(running())),
        [Act::Hear(true), speak("Still on it.")]
    );
}

#[test]
fn what_an_agent_asked_for_is_over_once_it_works_on() {
    let mut test = Test::that(false);
    test.says("Clean up.");
    test.tells(asks(Asked::Approval, None));
    assert_eq!(test.rules.view().asks.len(), 1);
    let doing = "Read".into();
    test.tells(Event::Working { doing });
    assert_eq!(test.rules.view().asks, []);
}

#[test]
fn only_so_many_messages_are_remembered() {
    let mut test = Test::that(false);
    for _ in 0..REMEMBERED * 2 {
        let (id, _) = test.says("How is the build?");
        let how = Ends::Command;
        test.tells(Event::Ended { id, how });
        test.hears(Voice::Spoke);
    }
    assert_eq!(test.rules.turns.len(), REMEMBERED);
}

#[test]
fn words_that_come_too_late_are_left_though_nothing_was_known_of_them() {
    let as_they_came: [fn(&mut Test); 3] = [
        |test| {
            test.hears(Voice::Hears(true));
            test.takes(Input::Sound(paused()));
            test.after(SECOND * 11);
            test.takes(Input::Sound(running()));
        },
        // The pause is known before the voice's first word of it.
        |test| {
            test.takes(Input::Sound(paused()));
            test.hears(Voice::Hears(true));
            test.hears(Voice::Hears(false));
            test.takes(Input::Sound(running()));
        },
        |test| {
            test.asks(Person::Hold(true));
            test.after(SECOND * 71);
        },
    ];
    for comes in as_they_came {
        let mut test = Test::that(false);
        comes(&mut test);
        let text = "Fix the tests because".to_owned();
        test.hears(Voice::Early(text.clone()));
        let acts = test.hears(Voice::Said(Uuid::new_v4(), text.clone(), Some(SPOKEN)));
        assert!(acts.contains(&Act::Leave(text)), "{acts:?}");
        assert!(!acts.iter().any(|act| matches!(act, Act::Say(..))));
        let (id, acts) = test.says("How is the build?");
        assert_eq!(acts[0], Act::Say(id, "How is the build?".into()));
    }
}

/// What is done of whom is listened to, and of how.
fn listening(acts: Vec<Act>) -> Vec<Act> {
    let is_of_it = |act: &Act| matches!(act, Act::Judge(_) | Act::Mode(_) | Act::Hear(_));
    acts.into_iter().filter(is_of_it).collect()
}

fn says_it_cant_tell(acts: &[Act], why: Everyone) -> bool {
    // It says a sentence at a time.
    let starts = |said: &String| words::cant_tell(why).starts_with(said);
    said(acts.to_vec()).first().is_some_and(starts)
}

const PUT_OFF: [Act; 3] = [
    Act::Hear(false),
    Act::Mode(ListenMode::Held),
    Act::Judge(None),
];
const OPEN_AGAIN: [Act; 3] = [
    Act::Judge(Some(TOLD)),
    Act::Mode(ListenMode::Open),
    Act::Hear(true),
];

#[test]
fn everyone_is_heard_and_the_page_knows_why_where_the_person_cant_be_told() {
    let mut test = Test::new();
    assert_eq!(test.rules.view().everyone, Some(Everyone::Off));
    test.takes(Input::Knows(Err(Everyone::NotTested)));
    test.takes(Input::Sound(running()));
    let acts = test.takes(READY);
    assert_eq!(
        listening(acts),
        [Act::Mode(ListenMode::Open), Act::Hear(true)]
    );
    let view = test.rules.view();
    assert_eq!(
        (view.everyone, view.listens),
        (Some(Everyone::NotTested), Listening::Open)
    );
}

#[test]
fn a_setup_that_isnt_tested_ends_open_listening_until_the_phone_is_back_in_one_that_is() {
    let mut test = Test::that(true);
    assert_eq!(test.rules.view().everyone, None);
    let untested = Input::Knows(Err(Everyone::NotTested));
    let acts = test.takes(untested.clone());
    assert!(says_it_cant_tell(&acts, Everyone::NotTested));
    assert_eq!(listening(acts), PUT_OFF);
    let view = test.rules.view();
    assert_eq!(
        (view.everyone, view.listens),
        (Some(Everyone::NotTested), Listening::Held)
    );
    assert_eq!(test.takes(untested), []);
    let acts = test.takes(Input::Knows(Ok(TOLD)));
    assert_eq!(listening(acts), OPEN_AGAIN);
    assert_eq!(test.rules.view().everyone, None);
}

#[test]
fn a_hot_phone_stops_telling_voices_apart_and_one_that_cools_does_again() {
    let mut test = Test::that(true);
    let acts = test.takes(Input::Heat(Heat::Serious));
    assert!(says_it_cant_tell(&acts, Everyone::TooHot));
    assert_eq!(listening(acts), PUT_OFF);
    let acts = test.takes(Input::Heat(Heat::Fine));
    assert_eq!(listening(acts), OPEN_AGAIN);
}

#[test]
fn a_phone_that_is_hot_before_it_listens_says_so_and_waits_for_them_to_hold() {
    let mut test = Test::new();
    test.takes(Input::Knows(Ok(TOLD)));
    test.takes(Input::Heat(Heat::Serious));
    test.takes(Input::Sound(running()));
    let acts = test.takes(READY);
    assert!(says_it_cant_tell(&acts, Everyone::TooHot));
    assert!(!listening(acts).contains(&Act::Hear(true)));
    assert_eq!(test.rules.view().listens, Listening::Held);
    test.takes(Input::Voice(Voice::Spoke));
    let acts = test.takes(Input::Heat(Heat::Fine));
    assert_eq!(listening(acts), OPEN_AGAIN);
}

#[test]
fn a_phone_that_fell_behind_isnt_trusted_again_in_the_same_conversation() {
    let mut test = Test::that(true);
    test.hears(Voice::Hears(true));
    let acts = test.hears(Voice::Lost);
    assert!(says_it_cant_tell(&acts, Everyone::Behind));
    assert!(said(acts.clone())[0].starts_with("I missed what you just said"));
    assert_eq!(listening(acts), PUT_OFF);
    for input in [
        Input::Voice(Voice::Lost),
        Input::Heat(Heat::Fine),
        Input::Knows(Err(Everyone::NotTested)),
        Input::Knows(Ok(TOLD)),
    ] {
        assert_eq!(listening(test.takes(input)), []);
    }
    assert_eq!(test.rules.view().everyone, Some(Everyone::Behind));
}

#[test]
fn who_would_rather_have_everyone_heard_says_so() {
    let mut test = Test::that(true);
    test.takes(Input::Heat(Heat::Serious));
    let acts = test.asks(Person::Listen(Listening::Open));
    assert_eq!(
        listening(acts),
        [Act::Mode(ListenMode::Open), Act::Hear(true)]
    );
    let view = test.rules.view();
    assert_eq!(
        (view.everyone, view.listens),
        (Some(Everyone::TooHot), Listening::Open)
    );
    let acts = test.takes(Input::Heat(Heat::Fine));
    assert_eq!(listening(acts), [Act::Judge(Some(TOLD))]);
}

#[test]
fn who_would_rather_hold_goes_on_to_when_their_voice_can_be_told_again() {
    let mut test = Test::that(true);
    test.asks(Person::Listen(Listening::Held));
    let acts = test.takes(Input::Heat(Heat::Serious));
    assert_eq!(listening(acts), [Act::Judge(None)]);
    let acts = test.takes(Input::Heat(Heat::Fine));
    assert_eq!(listening(acts), [Act::Judge(Some(TOLD))]);
    assert_eq!(test.rules.view().listens, Listening::Held);
}

#[test]
fn who_chooses_to_hold_while_it_is_put_off_isnt_listened_to_all_the_while_after() {
    let mut test = Test::that(true);
    test.takes(Input::Heat(Heat::Serious));
    test.asks(Person::Listen(Listening::Held));
    let acts = test.takes(Input::Heat(Heat::Fine));
    assert_eq!(listening(acts), [Act::Judge(Some(TOLD))]);
    assert_eq!(test.rules.view().listens, Listening::Held);
}

#[test]
fn a_phone_that_cools_while_they_hold_opens_only_once_they_let_go() {
    let mut test = Test::that(true);
    test.takes(Input::Heat(Heat::Serious));
    test.asks(Person::Hold(true));
    let acts = test.takes(Input::Heat(Heat::Fine));
    assert_eq!(listening(acts), [Act::Judge(Some(TOLD))]);
    let view = test.rules.view();
    assert_eq!((view.listens, view.is_held), (Listening::Held, true));
    let acts = test.asks(Person::Hold(false));
    assert!(acts.contains(&Act::Hold(false)) && !acts.contains(&Act::LetGo));
    let again = [Act::Mode(ListenMode::Open), Act::Hear(true)];
    assert!(listening(acts).ends_with(&again));
    assert_eq!(test.rules.view().listens, Listening::Open);
}

#[test]
fn a_voice_that_cant_tell_them_never_passes_for_one_that_does() {
    let mut test = Test::new();
    test.takes(Input::Knows(Ok(TOLD)));
    test.takes(Input::Sound(running()));
    let acts = test.takes(Input::Ready { judges: false });
    assert_eq!(
        listening(acts.clone()).last(),
        Some(&Act::Mode(ListenMode::Held))
    );
    assert!(acts.contains(&Act::Judge(None)) && !acts.contains(&Act::Hear(true)));
    let view = test.rules.view();
    assert_eq!(
        (view.everyone, view.listens),
        (Some(Everyone::NotStarted), Listening::Held)
    );
}
