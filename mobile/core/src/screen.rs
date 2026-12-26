use std::sync::{Mutex, PoisonError};

/// The screen kept on, until this is dropped.
pub struct Awake<'a>(&'a Screen);

impl Drop for Awake<'_> {
    fn drop(&mut self) {
        self.0.stays_on(false);
    }
}

/// Whether the phone's screen stays on by itself: it does for as long as anyone
/// who said so hasn't taken it back, once each.
pub struct Screen {
    /// Tells the phone, and says whether it was told.
    tell: Box<dyn Fn(bool) -> bool + Send + Sync>,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    /// How many want it on.
    wanted: usize,
    /// What the phone was last told.
    told: bool,
}

impl Screen {
    pub fn new(tell: impl Fn(bool) -> bool + Send + Sync + 'static) -> Self {
        Self {
            tell: Box::new(tell),
            state: Mutex::default(),
        }
    }

    pub fn stays_on(&self, on: bool) {
        self.change(|wanted| {
            if on {
                wanted + 1
            } else {
                wanted.saturating_sub(1)
            }
        });
    }

    /// Keeps it on until what this gives is dropped: the person looks from the
    /// phone to their computer meanwhile, and one that locks loses its
    /// connection.
    pub fn awake(&self) -> Awake<'_> {
        self.stays_on(true);
        Awake(self)
    }

    /// Tells the phone what it couldn't be told before.
    pub fn returns(&self) {
        self.change(|wanted| wanted);
    }

    fn change(&self, wanted: impl FnOnce(usize) -> usize) {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        state.wanted = wanted(state.wanted);
        let on = state.wanted > 0;
        if on != state.told && (self.tell)(on) {
            state.told = on;
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc::{Receiver, channel};

    use super::*;

    fn screen() -> (Screen, Arc<AtomicBool>, Receiver<bool>) {
        let works = Arc::new(AtomicBool::new(true));
        let (told, tells) = channel();
        let does = Arc::clone(&works);
        let screen = Screen::new(move |on| {
            told.send(on).unwrap();
            does.load(Ordering::Relaxed)
        });
        (screen, works, tells)
    }

    #[test]
    fn the_screen_stays_on_until_all_who_wanted_it_have_taken_it_back() {
        let (screen, _, tells) = screen();
        for on in [true, true, false] {
            screen.stays_on(on);
        }
        assert_eq!(tells.try_iter().collect::<Vec<_>>(), [true]);
        screen.stays_on(false);
        screen.stays_on(false);
        screen.stays_on(true);
        assert_eq!(tells.try_iter().collect::<Vec<_>>(), [false, true]);
    }

    #[test]
    fn a_phone_that_could_not_be_told_is_told_again() {
        let (screen, works, tells) = screen();
        screen.stays_on(true);
        works.store(false, Ordering::Relaxed);
        screen.stays_on(false);
        works.store(true, Ordering::Relaxed);
        screen.returns();
        screen.returns();
        assert_eq!(tells.try_iter().collect::<Vec<_>>(), [true, false, false]);
    }
}
