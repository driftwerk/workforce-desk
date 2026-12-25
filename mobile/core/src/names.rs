use desk_mobile_link::shown_name;
use serde::{Deserialize, Serialize};

/// What the person calls something here, and what it calls itself.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Names {
    named: Option<String>,
    called: Option<String>,
}

impl Names {
    /// The person's own name for it wins.
    pub(crate) fn shown(&self) -> Option<&String> {
        self.named.as_ref().or(self.called.as_ref())
    }

    /// Whether `name` can be shown, and is the person's name for it now.
    pub(crate) fn rename(&mut self, name: &str) -> bool {
        let named = shown_name(name).ok();
        let fits = named.is_some();
        self.named = named.or(self.named.take());
        fits
    }

    /// It calls itself `name`, where it says one that can be shown.
    pub(crate) fn hear(&mut self, name: Option<&str>) {
        if let Some(name) = name.and_then(|name| shown_name(name).ok()) {
            self.called = Some(name);
        }
    }

    pub(crate) fn keep_the_persons(&mut self, old: &Self) {
        self.named.clone_from(&old.named);
    }
}
