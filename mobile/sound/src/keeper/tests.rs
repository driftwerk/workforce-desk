use super::*;

const SECOND: Duration = Duration::from_secs(1);

/// A phone the keeper is tried on: it does as it is told, unless it can't.
struct Phone {
    keeper: Keeper,
    facts: Facts,
    heard: Heard,
    /// When Desk last spoke.
    spoke: Option<Instant>,
    now: Instant,
    /// What comes of the next starts, each of which works once these are used.
    fails: Vec<Event>,
    /// Whether the microphone gives anything, and whether it is only silence.
    gives: Option<bool>,
    acts: Vec<Act>,
}

const FAILS: Event = Event::Failed { forbidden: false };
const FORBIDDEN: Event = Event::Failed { forbidden: true };
const INTERRUPTED: Event = Event::Interrupted { unplugged: false };
const MAY_RESUME: Event = Event::InterruptionOver { may_resume: true };
const MAY_NOT: Event = Event::InterruptionOver { may_resume: false };

impl Phone {
    fn new() -> Self {
        let mut keeper = Keeper::new();
        keeper.open();
        Self {
            keeper,
            facts: Facts {
                route: Route::Phone,
                ..Facts::default()
            },
            heard: Heard::default(),
            spoke: None,
            now: Instant::now(),
            fails: Vec::new(),
            gives: Some(true),
            acts: Vec::new(),
        }
    }

    fn going() -> Self {
        let mut phone = Self::new();
        phone.says(Event::Allowed);
        phone.passes(2);
        phone.acts.clear();
        phone
    }

    fn step(&mut self, event: Event) -> Act {
        let seen = Seen {
            facts: self.facts,
            heard: self.heard,
            spoke: self.spoke,
            now: self.now,
        };
        self.keeper.step(event, &seen)
    }

    fn says(&mut self, event: Event) {
        let act = self.step(event);
        if act == Act::Nothing {
            return;
        }
        self.acts.push(act);
        let came = match act {
            Act::Release => Event::Released,
            _ if self.fails.is_empty() => Event::Started,
            _ => self.fails.remove(0),
        };
        self.facts.running = came == Event::Started;
        if act == Act::Start && self.facts.running {
            self.facts.cancels_echo = self.facts.route.cancels_echo();
        }
        assert_eq!(
            self.step(came),
            Act::Nothing,
            "what came of an act asks no more"
        );
    }

    fn passes(&mut self, seconds: u32) {
        for _ in 0..seconds {
            self.now += SECOND;
            if self.facts.running {
                let sound = self.gives;
                self.heard.any = sound.map(|_| self.now).or(self.heard.any);
                self.heard.sound = sound
                    .filter(|sound| *sound)
                    .map(|_| self.now)
                    .or(self.heard.sound);
            }
            self.says(Event::Look);
        }
    }

    fn interrupted(&mut self) {
        self.facts.running = false;
        self.says(INTERRUPTED);
    }

    fn called(&mut self) {
        self.facts.on_call = true;
        self.interrupted();
    }

    fn runs(&self) -> bool {
        matches!(self.keeper.state(), State::Running { .. })
    }

    fn acted(&mut self) -> Vec<Act> {
        std::mem::take(&mut self.acts)
    }
}

fn paused(why: Why, needs_tap: bool) -> State {
    State::Paused { why, needs_tap }
}

#[test]
fn it_starts_once_the_microphone_is_allowed_and_ends_when_closed() {
    let mut phone = Phone::new();
    phone.passes(30);
    assert_eq!(phone.keeper.state(), State::Starting);
    phone.says(Event::Allowed);
    assert_eq!(
        phone.keeper.state(),
        State::Running {
            route: Route::Phone,
            music_stays_low: false
        }
    );
    phone.passes(600);
    assert_eq!(phone.acted(), [Act::Start], "one that goes is left alone");
    phone.keeper.close();
    assert_eq!(phone.keeper.state(), State::Off);
    phone.says(Event::Close);
    phone.says(Event::CameForward);
    phone.passes(30);
    assert_eq!(phone.acted(), [Act::Release]);
    assert!(!phone.keeper.looks());
}

#[test]
fn a_refused_microphone_is_said_and_never_tried() {
    let mut phone = Phone::new();
    phone.says(Event::Refused);
    for event in [Event::CarryOn, Event::CameForward, Event::Look, MAY_RESUME] {
        phone.says(event);
    }
    assert_eq!(phone.keeper.state(), paused(Why::NotAllowed, false));
    assert!(phone.acted().is_empty());
}

#[test]
fn a_call_is_left_alone_until_it_has_ended() {
    let mut phone = Phone::going();
    phone.called();
    phone.says(Event::CarryOn);
    phone.passes(1_000);
    assert_eq!(phone.keeper.state(), paused(Why::PhoneCall, false));
    assert!(phone.acted().is_empty());
    phone.facts.on_call = false;
    phone.passes(1);
    assert!(phone.runs());
}

#[test]
fn it_goes_on_behind_only_when_ios_says_so() {
    let mut phone = Phone::going();
    phone.facts.behind = true;
    phone.called();
    phone.facts.on_call = false;
    phone.passes(20);
    assert!(phone.acted().is_empty());
    phone.says(MAY_RESUME);
    assert!(phone.runs());

    phone.interrupted();
    phone.says(MAY_NOT);
    phone.passes(1_000);
    assert_eq!(phone.keeper.state(), paused(Why::Interrupted, true));
    phone.says(Event::CarryOn);
    assert!(phone.runs());
}

#[test]
fn an_end_said_while_the_call_still_seems_to_go_on_is_kept() {
    let mut phone = Phone::going();
    phone.facts.behind = true;
    phone.called();
    phone.says(MAY_RESUME);
    assert!(phone.acted().is_empty());
    phone.facts.on_call = false;
    phone.passes(1);
    assert!(phone.runs());
}

#[test]
fn an_interruption_never_said_to_be_over_is_no_silence_for_good() {
    let mut phone = Phone::going();
    phone.interrupted();
    phone.passes(2);
    assert_eq!(phone.keeper.state(), paused(Why::Interrupted, false));
    phone.passes(1);
    assert!(phone.runs());

    phone.facts.behind = true;
    phone.interrupted();
    phone.passes(61);
    assert_eq!(phone.keeper.state(), paused(Why::Interrupted, true));
    phone.facts.behind = false;
    phone.says(Event::CameForward);
    assert!(phone.runs());
}

#[test]
fn a_start_ios_forbids_behind_waits_for_the_person() {
    let mut phone = Phone::going();
    phone.facts.behind = true;
    phone.interrupted();
    phone.fails = vec![FORBIDDEN];
    phone.says(MAY_RESUME);
    phone.passes(100);
    assert_eq!(phone.keeper.state(), paused(Why::NotStarting, true));
    assert_eq!(phone.acted(), [Act::Again]);
}

#[test]
fn what_will_not_start_is_made_anew_then_tried_less_often() {
    let mut phone = Phone::going();
    phone.interrupted();
    phone.fails = vec![FAILS; 5];
    phone.says(MAY_RESUME);
    phone.passes(2);
    assert_eq!(phone.acted(), [Act::Again, Act::Again, Act::Start]);
    assert_eq!(phone.keeper.state(), paused(Why::NotStarting, false));
    phone.passes(4);
    assert!(phone.acted().is_empty());
    phone.passes(11);
    assert_eq!(phone.acted(), [Act::Start; 3]);
    assert_eq!(phone.keeper.state(), paused(Why::NotStarting, false));
    phone.passes(1);
    assert!(phone.runs(), "it runs once it is heard");
}

#[test]
fn behind_it_stops_trying_what_never_starts() {
    let mut phone = Phone::going();
    phone.facts.behind = true;
    phone.interrupted();
    phone.fails = vec![FAILS; 9];
    phone.says(MAY_RESUME);
    phone.passes(100);
    assert_eq!(phone.acted().len(), 3);
    assert_eq!(phone.keeper.state(), paused(Why::NotStarting, true));
}

#[test]
fn echo_cancelling_is_decided_again_as_the_route_changes() {
    let mut phone = Phone::going();
    phone.facts.route = Route::Bluetooth;
    phone.says(Event::Rerouted);
    assert_eq!(phone.acted(), [Act::Start]);
    phone.facts.route = Route::Wired;
    phone.says(Event::Rerouted);
    phone.passes(5);
    assert!(phone.acted().is_empty());
    assert_eq!(
        phone.keeper.state(),
        State::Running {
            route: Route::Wired,
            music_stays_low: false
        }
    );
    phone.facts.route = Route::Phone;
    phone.passes(1);
    assert_eq!(phone.acted(), [Act::Start], "even one iOS never told of");
}

#[test]
fn a_route_that_changed_in_a_call_is_not_gone_on_with_as_it_was() {
    let mut phone = Phone::going();
    phone.facts.route = Route::Bluetooth;
    phone.says(Event::Rerouted);
    phone.called();
    phone.acted();
    phone.facts.route = Route::Phone;
    phone.says(Event::Rerouted);
    phone.facts.on_call = false;
    phone.says(MAY_RESUME);
    assert_eq!(phone.acted(), [Act::Start]);
    assert!(phone.runs() && phone.facts.cancels_echo);
}

#[test]
fn a_route_that_changed_during_the_start_is_noticed() {
    let mut phone = Phone::new();
    phone.says(Event::Allowed);
    phone.facts.cancels_echo = false;
    phone.acted();
    phone.passes(5);
    assert_eq!(phone.acted(), [Act::Start]);
}

#[test]
fn a_route_gone_for_a_moment_changes_nothing() {
    let mut phone = Phone::going();
    phone.facts.route = Route::Nowhere;
    phone.says(Event::Rerouted);
    phone.facts.route = Route::Phone;
    phone.says(Event::Rerouted);
    assert!(phone.acted().is_empty());
}

#[test]
fn having_nothing_to_hear_or_speak_by_is_said() {
    let mut phone = Phone::going();
    phone.facts.route = Route::Nowhere;
    phone.facts.running = false;
    phone.fails = vec![FAILS; 2];
    phone.says(Event::Changed);
    assert_eq!(phone.keeper.state(), paused(Why::NoRoute, false));
    phone.facts.route = Route::Phone;
    phone.passes(3);
    assert!(phone.runs());
}

#[test]
fn a_headset_that_goes_away_only_changes_the_route() {
    let mut phone = Phone::going();
    phone.facts.running = false;
    phone.says(Event::Interrupted { unplugged: true });
    assert!(phone.runs());
}

/// iOS stops the sound just after echo cancelling first starts.
#[test]
fn what_ios_stops_as_it_starts_is_started_again_not_made_anew() {
    let mut phone = Phone::new();
    phone.says(Event::Allowed);
    phone.facts.running = false;
    phone.says(Event::Changed);
    assert_eq!(phone.acted(), [Act::Start, Act::Again]);
    assert!(phone.runs());
    phone.says(Event::Changed);
    assert!(phone.acted().is_empty(), "a change that stops nothing");
}

#[test]
fn one_ios_stops_each_time_is_no_endless_loop() {
    let mut phone = Phone::going();
    for _ in 0..50 {
        phone.facts.running = false;
        phone.says(Event::Changed);
    }
    assert!(phone.acted().len() <= 3);
    assert_eq!(phone.keeper.state(), paused(Why::NotStarting, false));
}

#[test]
fn a_reset_makes_all_of_it_anew() {
    let mut phone = Phone::going();
    phone.facts.running = false;
    phone.says(Event::ServicesLost);
    assert_eq!(phone.keeper.state(), paused(Why::SoundReset, false));
    phone.says(Event::ServicesReset);
    assert_eq!(phone.acted(), [Act::Start]);
    assert!(phone.runs());

    phone.called();
    phone.says(Event::ServicesReset);
    assert!(phone.acted().is_empty(), "not in a call");
    phone.facts.on_call = false;
    phone.says(MAY_RESUME);
    assert_eq!(phone.acted(), [Act::Start]);
}

#[test]
fn a_microphone_that_gives_nothing_is_said_and_tried_again() {
    let mut phone = Phone::going();
    phone.gives = None;
    phone.passes(3);
    assert_eq!(phone.keeper.state(), paused(Why::MicrophoneDead, false));
    phone.passes(300);
    assert_eq!(phone.keeper.state(), paused(Why::MicrophoneDead, false));
    let acts = phone.acted();
    assert!(acts.contains(&Act::Start) && acts.len() < 80, "{acts:?}");
    phone.gives = Some(true);
    phone.passes(6);
    assert!(phone.runs());
}

#[test]
fn silence_is_said_after_one_new_start_and_until_there_is_sound() {
    let mut phone = Phone::going();
    phone.gives = Some(false);
    phone.passes(29);
    assert!(
        phone.runs(),
        "echo cancelling leaves nothing of a quiet room"
    );
    assert!(phone.acted().is_empty());
    phone.passes(300);
    assert_eq!(phone.keeper.state(), paused(Why::MicrophoneSilent, false));
    assert_eq!(phone.acted(), [Act::Start]);
    assert!(phone.keeper.speaks(), "Desk can still be heard");
    phone.gives = Some(true);
    phone.passes(1);
    assert!(phone.runs());

    phone.facts.route = Route::Bluetooth;
    phone.says(Event::Rerouted);
    phone.gives = Some(false);
    phone.acted();
    phone.passes(9);
    assert_eq!(phone.keeper.state(), paused(Why::MicrophoneSilent, false));
    assert_eq!(phone.acted(), [Act::Start]);
}

#[test]
fn silence_while_desk_speaks_is_no_trouble() {
    let mut phone = Phone::going();
    phone.gives = Some(false);
    for _ in 0..100 {
        phone.spoke = Some(phone.now + SECOND);
        phone.passes(1);
    }
    phone.passes(29);
    assert!(phone.runs() && phone.acted().is_empty(), "nor just after");
    phone.passes(2);
    assert_eq!(phone.acted(), [Act::Start]);
}

#[test]
fn the_sound_is_given_back_however_often_ios_refuses_at_first() {
    let mut phone = Phone::going();
    phone.keeper.close();
    let mut asked = 0;
    let mut event = Event::Close;
    while phone.keeper.looks() {
        assert_eq!(phone.step(event), Act::Release);
        phone.step(Event::NotReleased);
        (asked, event) = (asked + 1, Event::Look);
    }
    assert_eq!(asked, RELEASES);
}

#[test]
fn one_opened_as_the_last_is_closed_keeps_its_sound() {
    let mut phone = Phone::going();
    phone.keeper.close();
    phone.keeper.open();
    phone.says(Event::Close);
    phone.says(Event::Allowed);
    assert_eq!(phone.acted(), [Act::Again]);
    assert!(phone.runs());
}

/// Whatever happens, in whatever order: it is never silent without a reason,
/// and leaves it once nothing is in its way.
#[test]
fn it_always_comes_back() {
    let events = [
        INTERRUPTED,
        MAY_RESUME,
        MAY_NOT,
        Event::Rerouted,
        Event::Changed,
        Event::ServicesLost,
        Event::ServicesReset,
        Event::CameForward,
        Event::CarryOn,
        Event::Speaks,
        Event::Look,
    ];
    let mut seed = 7u64;
    let mut any = |of: usize| {
        seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
        (seed >> 33) as usize % of
    };
    for _ in 0..500 {
        let mut phone = Phone::going();
        for _ in 0..40 {
            phone.facts.on_call = any(4) == 0;
            phone.facts.behind = any(2) == 0;
            phone.facts.running &= any(3) != 0;
            phone.facts.route = Route::read(any(6) as u32);
            phone.gives = [None, Some(false), Some(true)][any(3)];
            phone.fails = vec![[FAILS, FORBIDDEN][any(2)]; any(3)];
            phone.says(events[any(events.len())]);
            phone.passes(any(4) as u32);
            let stopped = !phone.facts.running && phone.runs();
            assert!(!stopped || phone.keeper.is_going());
            assert!(!matches!(
                phone.keeper.state(),
                State::Off | State::Starting
            ));
        }
        phone.facts = Facts {
            route: Route::Phone,
            running: phone.facts.running,
            cancels_echo: phone.facts.cancels_echo,
            ..Facts::default()
        };
        (phone.gives, phone.fails) = (Some(true), Vec::new());
        phone.says(Event::CameForward);
        phone.passes(12);
        assert!(phone.runs(), "{:?}", phone.keeper);
    }
}
