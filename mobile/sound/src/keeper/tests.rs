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
    /// Whether iOS keeps a headset in phone-call mode whatever is asked.
    stuck: bool,
    /// Whether the microphone gives anything, and whether it is only silence.
    gives: Option<bool>,
    acts: Vec<Act>,
}

const FAILS: Event = Event::Failed { forbidden: false };
const FORBIDDEN: Event = Event::Failed { forbidden: true };
const INTERRUPTED: Event = Event::Interrupted { unplugged: false };
const REROUTED: Event = Event::Rerouted { unplugged: false };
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
            stuck: true,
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
        self.facts.running = false;
        let came = match act {
            Act::Stop => return,
            Act::Release => Event::Released,
            _ if self.fails.is_empty() => Event::Started,
            _ => self.fails.remove(0),
        };
        self.facts.running = came == Event::Started;
        if act == Act::Start && self.facts.running {
            if self.facts.route == Route::HandsFree && !self.stuck {
                self.facts.route = Route::Bluetooth;
            }
            self.facts.cancels_echo = self.facts.route.cancels_echo();
        }
        self.says(came);
    }

    fn reroutes(&mut self, route: Route) {
        self.facts.route = route;
        self.says(REROUTED);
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
    State::Paused {
        why,
        needs_tap,
        muted: false,
    }
}

fn running(route: Route, hears_desk: bool) -> State {
    State::Running {
        route,
        hears_desk,
        muted: false,
        music_stays_low: false,
        mode: Mode::Without,
    }
}

#[test]
fn it_starts_once_the_microphone_is_allowed_and_ends_when_closed() {
    let mut phone = Phone::new();
    phone.passes(30);
    assert_eq!(phone.keeper.state(), State::Starting);
    phone.says(Event::Allowed);
    assert_eq!(phone.keeper.state(), running(Route::Phone, false));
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
    phone.says(MAY_RESUME);
    phone.interrupted();
    phone.passes(100);
    let tap = paused(Why::Interrupted, true);
    assert_eq!(
        phone.keeper.state(),
        tap,
        "only the person's asking will do"
    );
    phone.says(Event::CarryOn);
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
    assert_eq!(phone.acted(), [Act::Again, Act::Release]);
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
    let acts = [Act::Again, Act::Again, Act::Start, Act::Release];
    assert_eq!(phone.acted(), acts);
    assert_eq!(phone.keeper.state(), paused(Why::NotStarting, true));
}

#[test]
fn echo_cancelling_is_decided_again_as_the_route_changes() {
    let mut phone = Phone::going();
    phone.facts.route = Route::Bluetooth;
    phone.says(REROUTED);
    assert_eq!(phone.acted(), [Act::Start]);
    phone.facts.route = Route::Wired;
    phone.says(REROUTED);
    phone.passes(5);
    assert!(phone.acted().is_empty());
    assert_eq!(phone.keeper.state(), running(Route::Wired, false));
    phone.reroutes(Route::Other);
    phone.facts.route = Route::Phone;
    phone.passes(1);
    assert_eq!(phone.acted(), [Act::Start], "even one iOS never told of");
}

#[test]
fn a_route_that_changed_in_a_call_is_not_gone_on_with_as_it_was() {
    let mut phone = Phone::going();
    phone.reroutes(Route::Other);
    phone.called();
    phone.acted();
    phone.reroutes(Route::Phone);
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
    phone.says(REROUTED);
    phone.facts.route = Route::Phone;
    phone.says(REROUTED);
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

/// Desk would otherwise read out in a train what was meant for one's ears.
#[test]
fn a_headset_that_goes_away_pauses_until_the_person_asks() {
    let unplugged = paused(Why::Unplugged, true);
    let away = [
        REROUTED,
        Event::Rerouted { unplugged: true },
        Event::Interrupted { unplugged: true },
        Event::Changed,
        Event::Speaks,
        Event::Look,
    ];
    for route in [
        Route::Wired,
        Route::Bluetooth,
        Route::Car,
        Route::HandsFree,
        Route::Plugged,
    ] {
        for event in away {
            let mut phone = Phone::going();
            phone.reroutes(route);
            phone.passes(3);
            phone.acted();
            phone.facts.route = Route::Phone;
            phone.says(event);
            assert_eq!(phone.keeper.state(), unplugged, "{route:?} {event:?}");
            assert_eq!(phone.acted(), [Act::Release]);
            assert!(!phone.keeper.speaks() && !phone.keeper.hears());
            for event in [Event::CameForward, MAY_RESUME, INTERRUPTED, REROUTED] {
                phone.says(event);
            }
            phone.passes(100);
            assert_eq!(phone.keeper.state(), unplugged);
            assert!(phone.acted().is_empty());
            phone.says(Event::CarryOn);
            phone.passes(5);
            assert_eq!(phone.acted(), [Act::Start], "aloud, as they asked");
            assert!(phone.runs());
        }
    }
}

#[test]
fn a_headset_gone_by_the_end_of_a_call_or_of_a_start_pauses_too() {
    let mut phone = Phone::going();
    phone.reroutes(Route::Bluetooth);
    phone.called();
    phone.reroutes(Route::Phone);
    assert_eq!(phone.keeper.state(), paused(Why::PhoneCall, false));
    phone.facts.on_call = false;
    phone.says(MAY_RESUME);
    assert_eq!(phone.keeper.state(), paused(Why::Unplugged, true));
    assert!(!phone.facts.running);

    let mut phone = Phone::new();
    phone.says(Event::Allowed);
    phone.says(Event::Rerouted { unplugged: true });
    assert_eq!(phone.keeper.state(), paused(Why::Unplugged, true));
}

#[test]
fn one_headset_for_another_or_a_television_gone_is_no_reason_to_pause() {
    let mut phone = Phone::going();
    phone.reroutes(Route::Wired);
    phone.facts.running = false;
    phone.facts.route = Route::Bluetooth;
    phone.says(Event::Interrupted { unplugged: true });
    assert!(phone.runs());
    phone.reroutes(Route::Other);
    phone.facts.running = false;
    phone.facts.route = Route::Phone;
    phone.says(Event::Interrupted { unplugged: true });
    assert!(phone.runs());
    phone.reroutes(Route::Wired);
    phone.says(Event::Interrupted { unplugged: true });
    let unplugged = paused(Why::Unplugged, true);
    assert_eq!(
        phone.keeper.state(),
        unplugged,
        "before the route is changed"
    );
}

#[test]
fn phone_call_mode_is_left_or_lived_with() {
    let mut phone = Phone::going();
    phone.stuck = false;
    phone.reroutes(Route::HandsFree);
    phone.passes(30);
    assert_eq!(phone.acted(), [Act::Start]);
    assert_eq!(phone.facts.route, Route::Bluetooth);

    phone.stuck = true;
    phone.reroutes(Route::HandsFree);
    for _ in 0..30 {
        phone.says(REROUTED);
        phone.passes(1);
    }
    assert_eq!(phone.acted(), [Act::Start; 2]);
    let hands_free = running(Route::HandsFree, true);
    assert_eq!(phone.keeper.state(), hands_free);
    phone.reroutes(Route::Bluetooth);
    phone.reroutes(Route::HandsFree);
    assert_eq!(phone.acted(), [Act::Start], "tried again another time");
}

/// iOS may change the route for a call before it interrupts anything.
#[test]
fn a_route_changed_by_a_call_that_rings_stops_the_sound() {
    let mut phone = Phone::going();
    phone.facts.on_call = true;
    phone.reroutes(Route::Bluetooth);
    assert_eq!(phone.keeper.state(), paused(Why::PhoneCall, false));
    assert_eq!(phone.acted(), [Act::Stop]);
    assert!(!phone.keeper.hears());
    phone.says(INTERRUPTED);
    phone.facts.on_call = false;
    phone.says(MAY_RESUME);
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

/// Apple: nothing is to be recorded again until the person has it so.
#[test]
fn a_reset_waits_for_the_person_and_makes_all_of_it_anew() {
    let reset = paused(Why::SoundReset, true);
    for events in [
        &[Event::ServicesLost, Event::ServicesReset][..],
        &[Event::ServicesLost],
        &[Event::ServicesReset],
    ] {
        let mut phone = Phone::going();
        phone.facts.running = false;
        for event in events {
            phone.says(*event);
        }
        for event in [Event::CameForward, MAY_RESUME, INTERRUPTED] {
            phone.says(event);
        }
        phone.passes(100);
        assert_eq!(phone.keeper.state(), reset);
        assert_eq!(phone.acted(), [Act::Release]);
        phone.says(Event::CarryOn);
        assert_eq!(phone.acted(), [Act::Start], "nothing of it is left");
        assert!(phone.runs());
    }
}

#[test]
fn what_was_given_back_is_made_anew() {
    let mut phone = Phone::going();
    phone.keeper.close();
    phone.says(Event::Close);
    phone.keeper.open();
    phone.says(Event::Allowed);
    assert_eq!(phone.acted(), [Act::Release, Act::Start]);
}

#[test]
fn one_held_for_the_person_is_given_back_however_often_ios_refuses() {
    let mut phone = Phone::going();
    assert_eq!(phone.step(Event::ServicesReset), Act::Release);
    let refusals = (0..100)
        .take_while(|_| {
            phone.step(Event::NotReleased);
            phone.step(Event::Look) == Act::Release
        })
        .count();
    assert_eq!(refusals as u32, RELEASES - 1);

    let mut phone = Phone::going();
    phone.step(Event::ServicesReset);
    phone.step(Event::NotReleased);
    assert_eq!(phone.step(Event::Look), Act::Release);
    phone.step(Event::Released);
    assert_eq!(phone.step(Event::Look), Act::Nothing);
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

    phone.reroutes(Route::Bluetooth);
    phone.gives = Some(false);
    phone.acted();
    phone.passes(9);
    assert_eq!(phone.keeper.state(), paused(Why::MicrophoneSilent, false));
    assert_eq!(phone.acted(), [Act::Start]);
}

#[test]
fn a_muted_microphone_is_not_taken_for_a_silent_one() {
    for route in [Route::Phone, Route::Wired] {
        let mut phone = Phone::going();
        phone.reroutes(route);
        phone.passes(1);
        phone.acted();
        phone.keeper.mute(true, phone.now);
        phone.gives = Some(false);
        phone.passes(1_000);
        assert!(phone.runs() && phone.acted().is_empty());
        phone.keeper.mute(false, phone.now);
        phone.passes(3);
        assert!(phone.runs() && phone.acted().is_empty(), "nor just after");
        phone.passes(60);
        let silent = paused(Why::MicrophoneSilent, false);
        assert_eq!(phone.keeper.state(), silent, "but it still may be");
        phone.keeper.mute(true, phone.now);
        phone.passes(1);
        assert!(phone.runs(), "which nobody can tell now");
    }
    let mut phone = Phone::going();
    phone.keeper.mute(true, phone.now);
    phone.gives = None;
    phone.passes(3);
    let dead = |muted| State::Paused {
        why: Why::MicrophoneDead,
        needs_tap: false,
        muted,
    };
    assert_eq!(phone.keeper.state(), dead(true));
    phone.keeper.mute(false, phone.now);
    assert_eq!(phone.keeper.state(), dead(false));
}

/// Whoever listens by it would take Desk's own words for the person's.
#[test]
fn whether_the_microphone_hears_desk_is_never_out_of_date() {
    let mut phone = Phone::going();
    phone.reroutes(Route::Wired);
    phone.passes(1);
    assert_eq!(phone.keeper.state(), running(Route::Wired, false));
    phone.facts.route = Route::Bluetooth;
    phone.says(Event::Speaks);
    assert_eq!(phone.keeper.state(), running(Route::Bluetooth, true));

    let mut phone = Phone::going();
    phone.facts.cancels_echo = false;
    phone.says(Event::Speaks);
    assert_eq!(phone.keeper.state(), running(Route::Phone, true));

    let mut phone = Phone::going();
    phone.heard = Heard::default();
    phone.says(INTERRUPTED);
    phone.says(MAY_RESUME);
    assert_eq!(phone.keeper.state(), running(Route::Phone, false));
    phone.facts.running = false;
    phone.says(Event::Changed);
    phone.reroutes(Route::Other);
    assert_eq!(phone.keeper.state(), running(Route::Other, true));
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
        REROUTED,
        Event::Rerouted { unplugged: true },
        Event::Interrupted { unplugged: true },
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
            phone.facts.route = Route::read(any(8) as u32);
            phone.gives = [None, Some(false), Some(true)][any(3)];
            phone.fails = vec![[FAILS, FORBIDDEN][any(2)]; any(3)];
            let event = events[any(events.len())];
            let asks = matches!(
                phone.keeper.state(),
                State::Paused {
                    needs_tap: true,
                    ..
                }
            );
            phone.says(event);
            if asks && event != Event::CarryOn {
                assert!(!phone.runs() && !phone.facts.running, "{event:?}");
            }
            phone.passes(any(4) as u32);
            let stopped = !phone.facts.running && phone.runs();
            assert!(!stopped || phone.keeper.is_going());
            // Held is stopped, and nobody hears anything.
            let keeps = phone.keeper.is_going();
            assert_eq!(phone.keeper.hears(), keeps);
            assert!(keeps || !phone.facts.running, "{:?}", phone.keeper);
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
        phone.passes(1);
        phone.says(Event::CarryOn);
        phone.passes(12);
        assert!(phone.runs(), "{:?}", phone.keeper);
    }
}
