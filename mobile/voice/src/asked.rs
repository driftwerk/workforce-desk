use serde::Deserialize;
use serde_json::Value;
use uuid::Uuid;

use crate::rules::{Listening, Person};

/// Something the page asks for, and the how manieth of all it asked for that
/// is. It says again each time what wasn't answered yet, so that nothing gets
/// lost or comes in the wrong order.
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

/// When a page did something: it had asked for `at` things by then.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct When {
    pub page: Uuid,
    pub at: u64,
}

impl When {
    /// Whether the page did this before what it did at `other`.
    pub fn is_before(self, other: Self) -> bool {
        self.page == other.page && self.at < other.at
    }
}

/// That a page ends the conversation, and what it asked for that wasn't
/// answered yet. Whatever of it can't be read is left out, as the conversation
/// must end all the same.
#[derive(Debug, Default)]
pub struct Ending {
    pub when: Option<When>,
    pub asks: Vec<Asked>,
}

impl From<&Value> for Ending {
    fn from(said: &Value) -> Self {
        let asks = said.get("asks").and_then(Value::as_array);
        let asks = asks.into_iter().flatten();
        Self {
            when: When::deserialize(said).ok(),
            asks: asks
                .filter_map(|ask| Asked::deserialize(ask).ok())
                .collect(),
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

    /// What is done of what comes.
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
        let holds = |at, on| json!({ "at": at, "what": "hold", "on": on, "drops": false });
        let unmutes = json!({ "at": 1, "what": "mute", "on": false });
        let drops = json!({ "at": 3, "what": "hold", "on": false, "drops": true });
        let all = [
            unmutes,
            holds(2, true),
            drops,
            holds(4, true),
            holds(5, false),
        ];
        let does = [
            Person::Mute(false),
            Person::Hold(true),
            Person::LetGo,
            Person::Hold(true),
            Person::Hold(false),
        ];
        // Each says all before it that wasn't answered.
        let says = |from: usize, to: usize| Value::from(&all[from..to]);
        for comes in [
            vec![says(0, 1), says(1, 2), says(2, 3), says(3, 4), says(4, 5)],
            vec![says(0, 2), says(0, 1), says(1, 4), says(1, 3), says(1, 5)],
            // What let go of the first press is lost, and the second press.
            vec![says(0, 2), says(2, 5)],
            vec![says(0, 5), says(0, 4), says(0, 3)],
        ] {
            assert_eq!(done(&comes), does);
        }
        let how = json!([{ "at": 1, "what": "listen", "how": "held" }]);
        assert_eq!(done(&[how]), [Person::Listen(Listening::Held)]);
    }

    #[test]
    fn an_end_is_one_whatever_of_it_cant_be_read() {
        let drops = json!({ "at": 3, "what": "hold", "on": false, "drops": true });
        let page = Uuid::new_v4();
        for (said, is_known, asks) in [
            (json!({ "page": page, "at": 4, "asks": [drops] }), true, 1),
            (
                json!({ "page": page, "at": 4, "asks": [{ "at": 2 }, 7, drops] }),
                true,
                1,
            ),
            (json!({ "page": page, "at": 4, "asks": "none" }), true, 0),
            (
                json!({ "page": "here", "at": 4, "asks": [drops] }),
                false,
                1,
            ),
            (json!({ "page": page, "at": -1 }), false, 0),
            (json!({}), false, 0),
            (Value::Null, false, 0),
        ] {
            let ending = Ending::from(&said);
            assert_eq!(ending.when.is_some(), is_known, "{said}");
            assert_eq!(ending.asks.len(), asks, "{said}");
        }
    }

    #[test]
    fn what_couldnt_be_done_is_when_it_comes_again() {
        let mut page = Page::new(Uuid::new_v4());
        let asks = json!([{ "at": 1, "what": "hold", "on": true, "drops": false }]);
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
