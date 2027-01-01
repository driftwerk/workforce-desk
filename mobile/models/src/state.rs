use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::sync::oneshot;
use tokio::time::Instant;

use crate::set::{Name, Set};
use crate::shown::{Network, Over, Step, Stop, Wait};

const LONGEST_WAIT: Duration = Duration::from_secs(30);

/// What the person asked for, kept so that an app opened anew goes on with it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Wish {
    pub set: Name,
    pub over: Over,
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
    /// The model for more languages couldn't be loaded.
    pub cant_load: bool,
    trouble: Option<Trouble>,
    /// How often the connection was lost since more was here than ever before,
    /// and how much that was.
    tries: u32,
    most: u64,
    /// Whether what came was wrong once already.
    was_damaged: bool,
    /// Whether all of a model has come, and it is being checked and unpacked.
    settling: bool,
}

impl State {
    pub fn new(here: Vec<(Name, Here)>, on_disk: u64, wish: Option<Wish>) -> Self {
        let of = |w: &Wish| here.iter().find(|(name, _)| *name == w.set);
        let most = wish.as_ref().and_then(of).map_or(0, |(_, h)| h.bytes);
        Self {
            here,
            on_disk,
            wish,
            network: Network::None,
            clears: Vec::new(),
            held: 0,
            cant_load: false,
            trouble: None,
            tries: 0,
            most,
            was_damaged: false,
            settling: false,
        }
    }

    pub fn of(&self, set: Name) -> &Here {
        let of = self.here.iter().find(|(name, _)| *name == set);
        &of.expect("every set is known from the start").1
    }

    /// What the person chose to have `set` fetched over.
    pub fn over(&self, set: Name) -> Over {
        let wish = self.wish.as_ref().filter(|w| w.set == set);
        wish.map_or(Over::Free, |w| w.over)
    }

    fn allows(&self, wish: &Wish) -> bool {
        self.network.takes().is_some_and(|takes| wish.over >= takes)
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
            Some(Trouble::Lost { again: Some(again) }) if again > now => Plan::Until(again),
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
        self.most = self.of(wish.set).bytes;
        self.wish = Some(wish);
        self.trouble = None;
        self.tries = 0;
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
            if matches!(self.trouble, Some(Trouble::Stopped(Stop::Untrusted))) {
                self.trouble = None;
            }
            self.tries_now();
        }
    }

    /// The person is back in the app, perhaps with more room on the phone, or
    /// signed in to the network.
    pub fn returns(&mut self) {
        if matches!(
            self.trouble,
            Some(Trouble::Stopped(Stop::Full { .. } | Stop::Untrusted))
        ) {
            self.trouble = None;
        }
        self.tries_now();
    }

    fn tries_now(&mut self) {
        self.tries = 0;
        if let Some(Trouble::Lost { again }) = &mut self.trouble {
            *again = None;
        }
    }

    /// More of `set` came.
    pub fn gets(&mut self, set: Name, bytes: u64, settling: bool) {
        if let Some((_, here)) = self.here.iter_mut().find(|(name, _)| *name == set) {
            self.on_disk = (self.on_disk + bytes).saturating_sub(here.bytes);
            here.bytes = bytes;
        }
        self.settling = settling;
        if bytes > self.most {
            (self.most, self.tries) = (bytes, 0);
        }
        if matches!(self.trouble, Some(Trouble::Lost { .. })) {
            self.trouble = None;
        }
    }

    pub fn finds(&mut self, here: Vec<(Name, Here)>, on_disk: u64) {
        (self.here, self.on_disk, self.settling) = (here, on_disk, false);
    }

    /// An attempt to fetch `set` ended by itself. What came wrong is fetched
    /// once more by itself, and not without end.
    pub fn came(&mut self, set: Name, came: Came, now: Instant) {
        if self.wish.as_ref().is_none_or(|w| w.set != set) {
            return;
        }
        self.trouble = match came {
            Came::Whole => {
                self.wish = None;
                None
            }
            Came::Lost => {
                let wait = Duration::from_secs(1 << self.tries.min(5)).min(LONGEST_WAIT);
                self.tries += 1;
                Some(Trouble::Lost {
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
