use serde::Deserialize;
use uuid::Uuid;

use crate::rules::{Listening, Person};

/// Something the page asks for that only counts until it asks again, and the
/// how manieth of all it asked for that is. It says the last of each kind each
/// time, so that one that got lost, or came too late, changes nothing.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Asked {
    at: u64,
    #[serde(flatten)]
    what: What,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(tag = "what", rename_all = "camelCase")]
enum What {
    Mute {
        on: bool,
    },
    /// Letting go sends what was said, unless it `drops` that.
    Hold {
        on: bool,
        #[serde(default)]
        drops: bool,
    },
    Listen {
        how: Listening,
    },
}

impl From<What> for Person {
    fn from(what: What) -> Self {
        match what {
            What::Mute { on } => Self::Mute(on),
            What::Hold {
                on: false,
                drops: true,
            } => Self::LetGo,
            What::Hold { on, .. } => Self::Hold(on),
            What::Listen { how } => Self::Listen(how),
        }
    }
}

/// A page there is, and how much of what it asked for was done.
#[derive(Debug)]
pub struct Page {
    pub id: Uuid,
    done: u64,
}

impl Page {
    pub fn new(id: Uuid) -> Self {
        Self { id, done: 0 }
    }

    /// Does with `does` what of `asks`, which are in order, wasn't done yet.
    pub fn asks<E>(
        &mut self,
        asks: Vec<Asked>,
        does: impl Fn(Person) -> Result<(), E>,
    ) -> Result<(), E> {
        for Asked { at, what } in asks {
            if at > self.done {
                does(what.into())?;
                self.done = at;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use serde_json::{Value, json};

    use super::*;

    /// What is done of what comes, of each `(at, ask)` with all before it.
    fn done(comes: &[Value]) -> Vec<Person> {
        let mut page = Page::new(Uuid::new_v4());
        let done = RefCell::new(Vec::new());
        for asks in comes {
            let asks = serde_json::from_value(asks.clone()).unwrap();
            let does = |person| {
                done.borrow_mut().push(person);
                Ok::<_, ()>(())
            };
            page.asks(asks, does).unwrap();
        }
        done.into_inner()
    }

    #[test]
    fn each_is_done_once_in_order_whichever_comes_first_or_gets_lost() {
        let mute = |at| json!({ "at": at, "what": "mute", "on": false });
        let hold = |at, on| json!({ "at": at, "what": "hold", "on": on });
        let first = json!([mute(1)]);
        let second = json!([mute(1), hold(2, true)]);
        let third = json!([mute(1), hold(3, false)]);
        let (unmutes, holds) = (Person::Mute(false), Person::Hold);
        let (one, two, three) = (first.clone(), second.clone(), third.clone());
        for (comes, does) in [
            (
                vec![one, two, three],
                vec![unmutes.clone(), holds(true), holds(false)],
            ),
            // The press comes before the unmute it follows, or without it.
            (
                vec![second.clone(), first],
                vec![unmutes.clone(), holds(true)],
            ),
            // One let go of already isn't pressed any more.
            (vec![third, second], vec![unmutes, holds(false)]),
        ] {
            assert_eq!(done(&comes), does);
        }
        let drops = json!([{ "at": 1, "what": "hold", "on": false, "drops": true }]);
        assert_eq!(done(&[drops]), [Person::LetGo]);
        let how = json!([{ "at": 1, "what": "listen", "how": "held" }]);
        assert_eq!(done(&[how]), [Person::Listen(Listening::Held)]);
    }

    #[test]
    fn what_couldnt_be_done_is_when_it_comes_again() {
        let mut page = Page::new(Uuid::new_v4());
        let asks = json!([{ "at": 1, "what": "hold", "on": true }]);
        let asks: Vec<Asked> = serde_json::from_value(asks).unwrap();
        assert!(page.asks(asks.clone(), |_| Err(())).is_err());
        let is_done = std::cell::Cell::new(false);
        let does = |_| {
            is_done.set(true);
            Ok::<_, ()>(())
        };
        page.asks(asks, does).unwrap();
        assert!(is_done.get());
    }
}
