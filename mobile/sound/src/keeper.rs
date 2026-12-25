use std::time::{Duration, Instant};

use crate::ear::Heard;
use crate::state::{Route, State, Why};

/// How long the microphone may give nothing before it is taken for dead.
const DEAD: Duration = Duration::from_secs(2);
/// How long what it gives may be nothing at all. Cancelling echo can leave
/// nothing of a quiet room; without it, a microphone always gives some noise.
const SILENT: Duration = Duration::from_secs(3);
const SILENT_CANCELLING: Duration = Duration::from_secs(30);
/// How many tries in a row have come to nothing before the sound is made anew
/// rather than started again, and before the next one waits longer.
const ANEW_AFTER: u32 = 2;
const SLOWER_AFTER: u32 = 3;
const SOON: Duration = Duration::from_secs(1);
const LATER: Duration = Duration::from_secs(5);
/// iOS doesn't always say that an interruption is over. With Desk in front it
/// is tried after this; behind, where iOS would refuse, it is left to the
/// person after a while.
const UNSAID_IN_FRONT: Duration = Duration::from_secs(3);
const UNSAID_BEHIND: Duration = Duration::from_secs(60);
/// How often iOS is asked to let the sound go when it won't.
const RELEASES: u32 = 10;

/// What happened to the phone's sound.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Event {
    /// The person lets Desk use the microphone.
    Allowed,
    Refused,
    /// What was asked for last was done.
    Started,
    Failed {
        /// iOS won't have it started now, rather than couldn't.
        forbidden: bool,
    },
    Interrupted {
        /// Only because a headset or the like went away.
        unplugged: bool,
    },
    InterruptionOver {
        may_resume: bool,
    },
    Rerouted,
    /// iOS changed how the sound is set up, which stops it.
    Changed,
    /// iOS's sound service is gone, and all that was made with it.
    ServicesLost,
    ServicesReset,
    CameForward,
    /// The person asked for the conversation to go on.
    CarryOn,
    /// Something is about to be played.
    Speaks,
    /// It is time to look whether all is well.
    Look,
    Close,
    Released,
    NotReleased,
}

impl Event {
    /// The one the phone says by its number, with what goes with it.
    pub fn read(code: u32, detail: bool) -> Option<Self> {
        Some(match code {
            0 => Self::Allowed,
            1 => Self::Refused,
            2 => Self::Started,
            3 => Self::Failed { forbidden: detail },
            4 => Self::Interrupted { unplugged: detail },
            5 => Self::InterruptionOver { may_resume: detail },
            6 => Self::Rerouted,
            7 => Self::Changed,
            8 => Self::ServicesLost,
            9 => Self::ServicesReset,
            10 => Self::CameForward,
            11 => Self::CarryOn,
            12 => Self::Speaks,
            13 => Self::Look,
            14 => Self::Close,
            15 => Self::Released,
            16 => Self::NotReleased,
            _ => return None,
        })
    }
}

/// How the phone was when something happened.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Facts {
    pub running: bool,
    /// What runs was made to cancel echo.
    pub cancels_echo: bool,
    pub on_call: bool,
    /// Another app is in front, or the phone is locked.
    pub behind: bool,
    pub music_stays_low: bool,
    pub route: Route,
    /// How long sound takes from the microphone to the app.
    pub latency: Duration,
}

impl Facts {
    /// Whether what was made suits what the sound goes out by now.
    fn suits(&self) -> bool {
        self.route == Route::Nowhere || self.route.cancels_echo() == self.cancels_echo
    }
}

/// What the phone is to do next.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Act {
    Nothing,
    /// Make the sound anew and start it, in place of any there is.
    Start,
    /// Start the one there is again.
    Again,
    /// Stop it and give it back to iOS and the other apps.
    Release,
}

/// What a step goes by.
#[derive(Debug, Clone, Copy)]
pub struct Seen {
    pub facts: Facts,
    pub heard: Heard,
    /// When Desk last had something to say: now, if it does.
    pub spoke: Option<Instant>,
    pub now: Instant,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Until {
    /// The interruption is over, begun or last known to go on at `since`.
    /// `allowed` once it may go on as soon as no call is.
    Over {
        since: Instant,
        allowed: bool,
    },
    Then(Instant),
    Asked,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Phase {
    Off,
    /// Being given back to iOS, which has refused this many times.
    Releasing(u32),
    Asking,
    Refused,
    /// The phone is doing what it was last told.
    Trying,
    Going {
        since: Instant,
    },
    Held(Until),
}

/// Keeps the sound going from when it is opened until it is closed, and says
/// why whenever it isn't.
#[derive(Debug)]
pub struct Keeper {
    phase: Phase,
    state: State,
    /// How many tries in a row have come to nothing.
    tries: u32,
    /// Whether the phone has sound that was made and can be started again.
    made: bool,
    /// It has been made anew because all it gave was silence.
    renewed: bool,
}

impl Keeper {
    pub fn new() -> Self {
        Self {
            phase: Phase::Off,
            state: State::Off,
            tries: 0,
            made: false,
            renewed: false,
        }
    }

    pub fn state(&self) -> State {
        self.state
    }

    /// Whether the phone is to go on looking how the sound does.
    pub fn looks(&self) -> bool {
        !matches!(self.phase, Phase::Off | Phase::Refused)
    }

    /// Whether what is to be said now will be, at once or in a moment.
    pub fn speaks(&self) -> bool {
        matches!(
            self.phase,
            Phase::Asking | Phase::Trying | Phase::Going { .. }
        )
    }

    pub fn is_going(&self) -> bool {
        matches!(self.phase, Phase::Going { .. })
    }

    pub fn open(&mut self) {
        self.phase = Phase::Asking;
        self.state = State::Starting;
        self.tries = 0;
        self.renewed = false;
    }

    pub fn close(&mut self) {
        self.phase = Phase::Releasing(0);
        self.state = State::Off;
    }

    pub fn step(&mut self, event: Event, seen: &Seen) -> Act {
        match self.phase {
            Phase::Off | Phase::Refused => Act::Nothing,
            Phase::Releasing(refused) => self.release(event, refused),
            Phase::Asking => match event {
                Event::Allowed => self.attempt(seen),
                Event::Refused => {
                    self.phase = Phase::Refused;
                    self.pause(Why::NotAllowed, false);
                    Act::Nothing
                }
                _ => Act::Nothing,
            },
            Phase::Trying | Phase::Going { .. } | Phase::Held(_) => self.keep(event, seen),
        }
    }

    fn release(&mut self, event: Event, refused: u32) -> Act {
        match event {
            Event::Released => self.phase = Phase::Off,
            Event::NotReleased if refused + 1 >= RELEASES => self.phase = Phase::Off,
            Event::NotReleased => self.phase = Phase::Releasing(refused + 1),
            Event::Close | Event::Look => {
                self.made = false;
                return Act::Release;
            }
            _ => {}
        }
        Act::Nothing
    }

    fn keep(&mut self, event: Event, seen: &Seen) -> Act {
        match event {
            Event::Started => self.started(seen),
            Event::Failed { forbidden } => self.failed(forbidden, seen),
            Event::Interrupted { unplugged: true } => self.attempt(seen),
            Event::Interrupted { unplugged: false } => {
                let why = if seen.facts.on_call {
                    Why::PhoneCall
                } else {
                    Why::Interrupted
                };
                self.interrupted(why, false, seen.now)
            }
            Event::ServicesLost => {
                self.made = false;
                self.hold(Why::SoundReset, Until::Then(seen.now + LATER))
            }
            Event::ServicesReset => {
                self.made = false;
                match self.phase {
                    Phase::Held(Until::Over { .. } | Until::Asked) => Act::Nothing,
                    _ => self.attempt(seen),
                }
            }
            Event::InterruptionOver { .. } | Event::CameForward | Event::CarryOn => {
                self.may_go_on(event, seen)
            }
            Event::Rerouted | Event::Changed | Event::Look => match self.phase {
                Phase::Going { since } => self.look(event, since, seen),
                Phase::Held(until) if event == Event::Look => self.wait(until, seen),
                _ => Act::Nothing,
            },
            Event::Allowed
            | Event::Refused
            | Event::Speaks
            | Event::Close
            | Event::Released
            | Event::NotReleased => Act::Nothing,
        }
    }

    fn started(&mut self, seen: &Seen) -> Act {
        self.phase = Phase::Going { since: seen.now };
        self.made = true;
        // After one that came to nothing it isn't said to run until it is heard.
        if self.tries == 0 {
            self.runs(seen);
        }
        Act::Nothing
    }

    fn failed(&mut self, forbidden: bool, seen: &Seen) -> Act {
        self.tries += 1;
        let why = match seen.facts {
            Facts { on_call: true, .. } => {
                return self.interrupted(Why::PhoneCall, true, seen.now);
            }
            Facts {
                route: Route::Nowhere,
                ..
            } => Why::NoRoute,
            _ => Why::NotStarting,
        };
        if seen.facts.behind && (forbidden || self.tries >= SLOWER_AFTER) {
            return self.hold(why, Until::Asked);
        }
        self.hold(why, Until::Then(seen.now + self.patience()))
    }

    fn may_go_on(&mut self, event: Event, seen: &Seen) -> Act {
        match self.phase {
            Phase::Held(_) if event == (Event::InterruptionOver { may_resume: false }) => {
                let why = self.why().unwrap_or(Why::Interrupted);
                self.hold(why, Until::Asked)
            }
            Phase::Held(_) => {
                self.tries = 0;
                self.attempt(seen)
            }
            Phase::Going { since } => self.look(event, since, seen),
            _ => Act::Nothing,
        }
    }

    /// Has the sound started, by whichever way is the more likely to work.
    fn attempt(&mut self, seen: &Seen) -> Act {
        if seen.facts.on_call {
            return self.interrupted(Why::PhoneCall, true, seen.now);
        }
        self.phase = Phase::Trying;
        if self.made && self.tries < ANEW_AFTER && seen.facts.suits() {
            return Act::Again;
        }
        self.made = false;
        Act::Start
    }

    fn anew(&mut self, seen: &Seen) -> Act {
        self.made = false;
        self.attempt(seen)
    }

    /// Whether the sound that has been going since `since` still does.
    fn look(&mut self, event: Event, since: Instant, seen: &Seen) -> Act {
        let Seen { facts, now, .. } = *seen;
        let after = |heard: Option<Instant>| heard.filter(|at| *at > since);
        let (any, sound) = (after(seen.heard.any), after(seen.heard.sound));
        if any.is_some() {
            self.tries = 0;
        }
        if !facts.suits() {
            return self.anew(seen);
        }
        if !facts.running {
            return self.stopped(any.is_some(), seen);
        }
        if now - any.unwrap_or(since) > DEAD {
            let why = if facts.route == Route::Nowhere {
                Why::NoRoute
            } else {
                Why::MicrophoneDead
            };
            self.tries += 1;
            self.pause(why, false);
            return self.again(why, seen);
        }
        if sound.is_some() {
            self.renewed = false;
        }
        let silent = if facts.cancels_echo {
            SILENT_CANCELLING
        } else {
            SILENT
        };
        // Cancelling can leave nothing of the room while Desk speaks.
        let quiet = now - sound.max(seen.spoke).max(Some(since)).unwrap_or(now);
        if quiet > silent {
            if !self.renewed && event == Event::Look {
                self.renewed = true;
                return self.anew(seen);
            }
            self.pause(Why::MicrophoneSilent, false);
        } else if any.is_some() && (sound.is_some() || !self.is_silent()) {
            self.runs(seen);
        }
        Act::Nothing
    }

    fn is_silent(&self) -> bool {
        self.why() == Some(Why::MicrophoneSilent)
    }

    fn stopped(&mut self, was_heard: bool, seen: &Seen) -> Act {
        if !was_heard {
            self.tries += 1;
        }
        self.again(Why::NotStarting, seen)
    }

    fn again(&mut self, why: Why, seen: &Seen) -> Act {
        if self.tries < SLOWER_AFTER {
            return self.attempt(seen);
        }
        self.hold(why, Until::Then(seen.now + LATER))
    }

    fn wait(&mut self, until: Until, seen: &Seen) -> Act {
        let Seen { facts, now, .. } = *seen;
        match until {
            Until::Then(at) if now >= at => self.attempt(seen),
            Until::Then(_) | Until::Asked => Act::Nothing,
            Until::Over { allowed, .. } if facts.on_call => {
                self.interrupted(Why::PhoneCall, allowed, now)
            }
            Until::Over { allowed: true, .. } => self.attempt(seen),
            Until::Over { since, .. } if !facts.behind && now - since >= UNSAID_IN_FRONT => {
                self.attempt(seen)
            }
            Until::Over { since, .. } if facts.behind && now - since >= UNSAID_BEHIND => {
                let why = self.why().unwrap_or(Why::Interrupted);
                self.hold(why, Until::Asked)
            }
            Until::Over { .. } => Act::Nothing,
        }
    }

    fn patience(&self) -> Duration {
        if self.tries < SLOWER_AFTER {
            SOON
        } else {
            LATER
        }
    }

    fn interrupted(&mut self, why: Why, allowed: bool, since: Instant) -> Act {
        self.hold(why, Until::Over { since, allowed })
    }

    fn hold(&mut self, why: Why, until: Until) -> Act {
        self.phase = Phase::Held(until);
        self.pause(why, until == Until::Asked);
        Act::Nothing
    }

    fn pause(&mut self, why: Why, needs_tap: bool) {
        self.state = State::Paused { why, needs_tap };
    }

    fn why(&self) -> Option<Why> {
        match self.state {
            State::Paused { why, .. } => Some(why),
            _ => None,
        }
    }

    fn runs(&mut self, seen: &Seen) {
        self.state = State::Running {
            route: seen.facts.route,
            music_stays_low: seen.facts.music_stays_low,
        };
    }
}

#[cfg(test)]
mod tests;
