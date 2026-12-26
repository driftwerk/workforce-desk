use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::sync::oneshot;
use tokio::time::Instant;

use crate::set::{Name, Set};
use crate::shown::{Network, Step, Stop, Wait};

const LONGEST_WAIT: Duration = Duration::from_secs(30);

/// What the person asked for, kept so that an app opened anew goes on with it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Wish {
    pub set: Name,
    /// Whether it may be over a network that costs them.
    pub costly: bool,
    /// The size they were told, in bytes.
    pub bytes: u64,
}

/// What the disk has of a set.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Here {
    /// Whether each of its parts is whole.
    pub whole: Vec<bool>,
    /// How much of its download is here.
    pub bytes: u64,
}

impl Here {
    pub fn is_whole(&self) -> bool {
        self.whole.iter().all(|w| *w)
    }
}

/// Files to remove: all of a set, or only what isn't whole of it.
pub struct Clear {
    pub set: Name,
    pub all: bool,
    pub done: Option<oneshot::Sender<Result<(), String>>>,
}

enum Trouble {
    /// Asked again at `again`, or at once.
    Lost {
        tries: u32,
        again: Option<Instant>,
    },
    Stopped(Stop),
}

/// What an attempt to fetch a set came to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Came {
    Whole,
    Lost,
    Stopped(Stop),
}

/// What is to be done now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Plan {
    Rest,
    Until(Instant),
    Clear,
    Fetch(Name),
}

pub struct State {
    /// Of each set, in their order.
    pub here: Vec<(Name, Here)>,
    pub on_disk: u64,
    pub wish: Option<Wish>,
    pub network: Network,
    /// To be removed, the first first.
    pub clears: Vec<Clear>,
    /// How many conversations use the models.
    pub held: usize,
    trouble: Option<Trouble>,
    /// Whether what came was wrong once already.
    was_damaged: bool,
    /// Whether all of a model has come, and it is being checked and unpacked.
    settling: bool,
}

impl State {
    pub fn new(here: Vec<(Name, Here)>, on_disk: u64, wish: Option<Wish>) -> Self {
        Self {
            here,
            on_disk,
            wish,
            network: Network::None,
            clears: Vec::new(),
            held: 0,
            trouble: None,
            was_damaged: false,
            settling: false,
        }
    }

    pub fn of(&self, set: Name) -> &Here {
        let of = self.here.iter().find(|(name, _)| *name == set);
        &of.expect("every set is known from the start").1
    }

    /// Whether the person chose to fetch `set` over what costs them.
    pub fn is_costly(&self, set: Name) -> bool {
        self.wish.as_ref().is_some_and(|w| w.set == set && w.costly)
    }

    fn allows(&self, wish: &Wish) -> bool {
        match self.network {
            Network::None => false,
            Network::Free => true,
            Network::Mobile | Network::Limited => wish.costly,
        }
    }

    pub fn plan(&self, now: Instant) -> Plan {
        if !self.clears.is_empty() {
            return Plan::Clear;
        }
        let Some(wish) = &self.wish else {
            return Plan::Rest;
        };
        match self.trouble {
            Some(Trouble::Stopped(_)) => Plan::Rest,
            _ if !self.allows(wish) => Plan::Rest,
            Some(Trouble::Lost {
                again: Some(again), ..
            }) if again > now => Plan::Until(again),
            _ => Plan::Fetch(wish.set),
        }
    }

    pub fn step(&self, set: &Set) -> Step {
        if self.of(set.name).is_whole() {
            return Step::Ready;
        }
        let Some(wish) = self.wish.as_ref().filter(|w| w.set == set.name) else {
            return Step::Missing;
        };
        let waits = |why| Step::Waiting { why };
        match &self.trouble {
            Some(Trouble::Stopped(why)) => Step::Stopped { why: why.clone() },
            _ if self.network == Network::None => waits(Wait::Offline),
            _ if !self.allows(wish) => waits(Wait::Costly),
            Some(Trouble::Lost { .. }) => waits(Wait::Lost),
            None if self.settling => Step::Settling,
            None => Step::Fetching,
        }
    }

    /// The person asked for a set, or for it again.
    pub fn wants(&mut self, wish: Wish) {
        if self.of(wish.set).is_whole() {
            return;
        }
        self.wish = Some(wish);
        self.trouble = None;
        self.was_damaged = false;
    }

    pub fn unwants(&mut self) -> Option<Name> {
        self.trouble = None;
        self.settling = false;
        self.wish.take().map(|w| w.set)
    }

    pub fn network(&mut self, network: Network) {
        if self.network != network {
            self.network = network;
            self.tries_now();
        }
    }

    /// The person is back in the app, perhaps with more room on the phone.
    pub fn returns(&mut self) {
        if matches!(self.trouble, Some(Trouble::Stopped(Stop::Full { .. }))) {
            self.trouble = None;
        }
        self.tries_now();
    }

    fn tries_now(&mut self) {
        if let Some(Trouble::Lost { tries, again }) = &mut self.trouble {
            (*tries, *again) = (0, None);
        }
    }

    /// More of `set` came.
    pub fn gets(&mut self, set: Name, bytes: u64, settling: bool) {
        if let Some((_, here)) = self.here.iter_mut().find(|(name, _)| *name == set) {
            here.bytes = bytes;
        }
        self.settling = settling;
        if matches!(self.trouble, Some(Trouble::Lost { .. })) {
            self.trouble = None;
        }
    }

    pub fn finds(&mut self, here: Vec<(Name, Here)>, on_disk: u64) {
        (self.here, self.on_disk, self.settling) = (here, on_disk, false);
    }

    /// An attempt ended by itself. What came wrong is fetched once more by
    /// itself, and not without end.
    pub fn came(&mut self, came: Came, now: Instant) {
        self.trouble = match came {
            Came::Whole => {
                self.wish = None;
                None
            }
            Came::Lost => {
                let tries = match self.trouble {
                    Some(Trouble::Lost { tries, .. }) => tries + 1,
                    _ => 0,
                };
                let wait = Duration::from_secs(1 << tries.min(5)).min(LONGEST_WAIT);
                Some(Trouble::Lost {
                    tries,
                    again: Some(now + wait),
                })
            }
            Came::Stopped(Stop::Damaged) if !self.was_damaged => {
                self.was_damaged = true;
                None
            }
            Came::Stopped(why) => Some(Trouble::Stopped(why)),
        };
    }
}
