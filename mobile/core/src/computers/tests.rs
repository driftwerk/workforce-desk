use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use desk_mobile_link::testing::{Computer as Desk, Next, ready};
use desk_mobile_link::{Reason, Welcome};
use tempfile::TempDir;
use tokio::time::timeout;
use zeroize::Zeroizing;

use super::*;

const DAY: Duration = Duration::from_secs(24 * 60 * 60);

#[derive(Clone, Default)]
struct Keychain {
    items: Arc<Mutex<HashMap<String, Vec<u8>>>>,
    locked: Arc<AtomicBool>,
}

impl Keychain {
    fn unlocked(&self) -> Result<MutexGuard<'_, HashMap<String, Vec<u8>>>, Unreadable> {
        match self.locked.load(Ordering::SeqCst) {
            true => Err(Unreadable("locked".into())),
            false => Ok(self.items.lock().unwrap()),
        }
    }
}

impl Vault for Keychain {
    fn read(&self, name: &str) -> Result<Option<Zeroizing<Vec<u8>>>, Unreadable> {
        Ok(self.unlocked()?.get(name).cloned().map(Zeroizing::new))
    }

    fn write(&self, name: &str, value: &[u8]) -> Result<(), Unreadable> {
        self.unlocked()?.insert(name.into(), value.into());
        Ok(())
    }

    fn delete(&self, name: &str) -> Result<(), Unreadable> {
        self.unlocked()?.remove(name);
        Ok(())
    }
}

struct Phone {
    folder: TempDir,
    keychain: Keychain,
    desk: Arc<Desk>,
}

struct App {
    computers: Arc<Computers>,
    shown: watch::Receiver<Option<Vec<Computer>>>,
}

impl Phone {
    fn new(next: impl IntoIterator<Item = Next>) -> Self {
        Self {
            folder: tempfile::tempdir().unwrap(),
            keychain: Keychain::default(),
            desk: Desk::new(next),
        }
    }

    fn start(&self) -> App {
        self.start_at(SystemTime::now)
    }

    fn start_at(&self, clock: fn() -> SystemTime) -> App {
        let saved = Saved::at(self.folder.path().join("saved"));
        let vault = Box::new(self.keychain.clone());
        let computers = Computers::with_clock(vault, saved, self.desk.dial(), clock);
        let shown = computers.shown();
        App { computers, shown }
    }

    /// Waits until all that was left to reach a computer is let go.
    async fn until_unreachable(&self, id: Uuid) {
        let reachable = || {
            let items = self.keychain.items.lock().unwrap();
            let record: serde_json::Value = serde_json::from_slice(&items[&item(id)]).unwrap();
            !record["known"].is_null()
        };
        while reachable() || !self.desk.erased.load(Ordering::SeqCst) {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    fn items(&self) -> usize {
        self.keychain.items.lock().unwrap().len()
    }
}

impl App {
    async fn pair(&self, phone: &Phone) -> Uuid {
        self.computers
            .pair(&phone.desk.code(), "Phone", |_| {})
            .await
            .unwrap()
    }

    async fn until(&self, is: impl Fn(&[Computer]) -> bool) -> Vec<Computer> {
        let mut shown = self.shown.clone();
        let found = shown.wait_for(|all| all.as_deref().is_some_and(&is));
        timeout(Duration::from_secs(300), found)
            .await
            .expect("waited too long")
            .unwrap()
            .clone()
            .unwrap()
    }

    fn now(&self) -> Option<usize> {
        self.shown.borrow().as_ref().map(Vec::len)
    }

    async fn until_link(&self, link: LinkState) -> Computer {
        self.until(|all| all.len() == 1 && all[0].link == link)
            .await
            .remove(0)
    }

    fn save_all(&self, id: Uuid) {
        let outbox = r#"[{"state":"waiting"},{"state":"kept"},{"state":"unsure"}]"#;
        for (name, value) in [
            (Name::Desk, "{}"),
            (Name::Chat, "[]"),
            (Name::Outbox, outbox),
        ] {
            self.computers.save(id, name, value).unwrap();
        }
    }

    fn has(&self, id: Uuid, name: Name) -> bool {
        self.computers.read(id, name).unwrap().is_some()
    }
}

fn at(clock: &AtomicU64) -> SystemTime {
    SystemTime::UNIX_EPOCH + Duration::from_secs(clock.load(Ordering::SeqCst))
}

fn away() -> impl Iterator<Item = Next> {
    std::iter::repeat_with(|| Next::Closed(Reason::Away)).take(10_000)
}

fn removed() -> Next {
    Next::Welcomed(Welcome::Removed)
}

fn paired() -> Next {
    Next::Welcomed(ready(Some(desk_mobile_link::testing::paired())))
}

#[tokio::test]
async fn a_paired_computer_is_there_when_the_app_starts_again() {
    let phone = Phone::new([]);
    let app = phone.start();
    let id = app.pair(&phone).await;
    let computer = app.until_link(LinkState::Online).await;
    assert_eq!((computer.id, computer.name.as_str()), (id, "Studio"));
    assert_eq!(computer.may_run, Some(true));
    assert!(computer.seen_at.is_some());
    app.save_all(id);
    drop(app);

    let app = phone.start();
    assert_eq!(app.until_link(LinkState::Online).await.id, id);
    assert!(app.has(id, Name::Chat));
    let answer = app.computers.link_to(id).unwrap();
    let answer = answer.request("GET", "/echo", None).await.unwrap();
    assert_eq!(answer.status, 200);
}

#[tokio::test]
async fn the_persons_own_name_for_it_wins_and_lasts() {
    let phone = Phone::new([]);
    let app = phone.start();
    let id = app.pair(&phone).await;
    assert!(!app.computers.rename(id, " \u{200b} ").unwrap());
    assert!(app.computers.rename(id, " Work \n").unwrap());
    drop(app);
    let app = phone.start();
    assert_eq!(app.until_link(LinkState::Online).await.name, "Work");
}

#[tokio::test]
async fn pairing_it_again_keeps_its_name_and_what_is_to_be_sent() {
    let phone = Phone::new([]);
    let app = phone.start();
    let before = app.pair(&phone).await;
    app.save_all(before);
    app.computers.rename(before, "Work").unwrap();
    let again = app.pair(&phone).await;
    assert_ne!(before, again);
    let all = app.until(|all| all.len() == 1 && all[0].id == again).await;
    assert_eq!(all[0].name, "Work");
    assert!(app.has(again, Name::Outbox));
    assert!(!app.has(again, Name::Chat));
    assert!(!app.has(before, Name::Outbox));
    assert_eq!(phone.items(), 2);
}

#[tokio::test]
async fn one_let_go_leaves_nothing() {
    let phone = Phone::new([]);
    let app = phone.start();
    let id = app.pair(&phone).await;
    app.save_all(id);
    app.computers.remove(id).unwrap();
    app.computers.remove(id).unwrap();
    app.until(<[_]>::is_empty).await;
    assert!(!app.has(id, Name::Chat));
    assert!(app.computers.save(id, Name::Chat, "[]").is_err());
    assert_eq!(app.computers.link_to(id).err(), Some(Unknown));
    assert_eq!(phone.items(), 1);
    drop(app);
    let app = phone.start();
    assert_eq!(app.now(), Some(0));
}

#[tokio::test]
async fn one_that_removes_this_phone_is_erased_but_said_until_let_go() {
    let phone = Phone::new([paired(), removed()]);
    let app = phone.start();
    let id = app.pair(&phone).await;
    let computer = app.until_link(LinkState::Removed).await;
    assert_eq!((computer.unsent, computer.name.as_str()), (0, "Studio"));
    phone.until_unreachable(id).await;
    assert!(app.computers.save(id, Name::Chat, "[]").is_err());
    assert_eq!(app.computers.link_to(id).err(), Some(Unknown));
    let dialed = phone.desk.dialed();
    drop(app);

    let app = phone.start();
    app.until_link(LinkState::Removed).await;
    assert_eq!(phone.desk.dialed(), dialed);
    app.computers.remove(id).unwrap();
    app.until(<[_]>::is_empty).await;
}

#[tokio::test]
async fn what_was_never_sent_is_counted_as_it_is_erased() {
    let phone = Phone::new([paired(), Next::Welcomed(ready(None)), removed()]);
    let app = phone.start();
    let id = app.pair(&phone).await;
    app.until_link(LinkState::Online).await;
    app.save_all(id);
    app.computers.reconnect(id).unwrap();
    assert_eq!(app.until_link(LinkState::Removed).await.unsent, 2);
    for name in [Name::Desk, Name::Chat, Name::Outbox] {
        assert!(!app.has(id, name), "{name:?}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_relays_refusal_erases_nothing() {
    let refused = || Next::Closed(Reason::Refused);
    let next = [paired()]
        .into_iter()
        .chain(std::iter::repeat_with(refused).take(50));
    let phone = Phone::new(next);
    let app = phone.start();
    let id = app.pair(&phone).await;
    app.save_all(id);
    app.until_link(LinkState::Refused).await;
    assert!(app.has(id, Name::Chat));
}

#[tokio::test]
async fn a_phone_with_no_network_is_offline_and_reconnects_over_another() {
    let phone = Phone::new([]);
    let app = phone.start();
    app.computers.network(Some("wifi".into()));
    app.pair(&phone).await;
    app.until_link(LinkState::Online).await;
    let dialed = phone.desk.dialed();
    app.computers.network(None);
    app.until_link(LinkState::Offline).await;
    assert!(app.computers.is_offline());
    app.computers.network(Some("cellular".into()));
    app.until_link(LinkState::Online).await;
    while phone.desk.dialed() == dialed {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    app.until_link(LinkState::Online).await;
}

#[tokio::test]
async fn a_locked_phone_is_never_taken_for_an_empty_one() {
    let phone = Phone::new([]);
    let app = phone.start();
    let id = app.pair(&phone).await;
    app.save_all(id);
    drop(app);

    phone.keychain.locked.store(true, Ordering::SeqCst);
    let app = phone.start();
    assert_eq!(app.now(), None);
    let code = phone.desk.code();
    let failed = app.computers.pair(&code, "Phone", |_| {}).await;
    assert_eq!(failed.err(), Some(desk_mobile_link::NotPaired::Failed));
    phone.keychain.locked.store(false, Ordering::SeqCst);
    app.computers.came_forward();
    assert_eq!(app.until_link(LinkState::Online).await.id, id);
    assert!(app.has(id, Name::Chat));
}

#[tokio::test]
async fn an_app_installed_again_starts_with_nothing() {
    let phone = Phone::new([]);
    let app = phone.start();
    app.pair(&phone).await;
    drop(app);
    let again = Phone {
        folder: tempfile::tempdir().unwrap(),
        ..phone
    };
    let app = again.start();
    assert_eq!(app.now(), Some(0));
    assert_eq!(again.items(), 0);
}

#[tokio::test(start_paused = true)]
async fn what_came_from_one_not_heard_from_goes_in_fourteen_counted_days() {
    static NOW: AtomicU64 = AtomicU64::new(1_000_000_000);
    fn now() -> SystemTime {
        at(&NOW)
    }
    let pass = |time: Duration| NOW.fetch_add(time.as_secs(), Ordering::SeqCst);

    let next = [paired()].into_iter().chain(away());
    let phone = Phone::new(next);
    let app = phone.start_at(now);
    let id = app.pair(&phone).await;
    app.save_all(id);
    app.until_link(LinkState::Asleep).await;

    pass(3_650 * DAY);
    app.computers.came_forward();
    NOW.fetch_sub((3_650 * DAY).as_secs(), Ordering::SeqCst);
    app.computers.came_forward();
    for _ in 0..12 {
        pass(DAY);
        app.computers.came_forward();
    }
    assert!(app.has(id, Name::Chat));
    pass(DAY);
    app.computers.came_forward();
    assert!(!app.has(id, Name::Chat));
    assert!(!app.has(id, Name::Desk));
    assert!(app.has(id, Name::Outbox));
    assert_eq!(app.now(), Some(1));
}

#[tokio::test(start_paused = true)]
async fn one_online_as_the_app_was_put_away_was_last_seen_then() {
    static NOW: AtomicU64 = AtomicU64::new(1_000_000_000);
    fn now() -> SystemTime {
        at(&NOW)
    }
    let next = [paired(), Next::Welcomed(ready(None))];
    let phone = Phone::new(next.into_iter().chain(away()));
    let app = phone.start_at(now);
    let id = app.pair(&phone).await;
    app.save_all(id);
    app.until_link(LinkState::Online).await;
    app.computers.put_away();
    NOW.fetch_add((20 * DAY).as_secs(), Ordering::SeqCst);
    app.computers.came_forward();
    let computer = app.until_link(LinkState::Asleep).await;
    assert_eq!(
        computer.seen_at.as_deref(),
        Some("2001-09-09T01:46:40.000Z")
    );
    for days in 0..13 {
        assert!(app.has(id, Name::Chat), "{days}");
        NOW.fetch_add(DAY.as_secs(), Ordering::SeqCst);
        app.computers.came_forward();
    }
    assert!(!app.has(id, Name::Chat));
}
