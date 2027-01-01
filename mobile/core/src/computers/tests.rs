use std::sync::atomic::{AtomicU64, Ordering};

use desk_mobile_link::testing::{Computer as Desk, Next, ready};
use desk_mobile_link::{Reason, Welcome};
use tempfile::TempDir;
use tokio::time::timeout;

use super::*;
use crate::fish::testing::{FakeFish, nowhere};
use crate::fish::{Fish, Unspoken, Words};
use crate::speaker::Speaker;
use crate::vault::testing::Keychain;

const DAY: Duration = Duration::from_secs(24 * 60 * 60);

struct Phone {
    folder: TempDir,
    keychain: Keychain,
    /// Where the keys are that it asks for voices with itself.
    voice_keys: Keychain,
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
            voice_keys: Keychain::default(),
            desk: Desk::new(next),
        }
    }

    fn start(&self) -> App {
        self.start_at(SystemTime::now)
    }

    fn start_at(&self, clock: fn() -> SystemTime) -> App {
        self.start_with(clock, nowhere())
    }

    fn start_with(&self, clock: fn() -> SystemTime, fish: Fish) -> App {
        let voice_keys = VoiceKeys::with(Box::new(self.voice_keys.clone()), fish);
        let saved = Saved::at(self.folder.path().join("saved"));
        let vault = Box::new(self.keychain.clone());
        let computers = Computers::with_clock(vault, voice_keys, saved, self.desk.dial(), clock);
        let shown = computers.shown();
        App { computers, shown }
    }

    /// Waits until all that was left to reach a computer is let go.
    async fn until_unreachable(&self, id: Uuid) {
        let reachable = || {
            let items = self.keychain.items.lock().unwrap();
            let record: serde_json::Value =
                serde_json::from_slice(&items[&format!("computer-{id}")]).unwrap();
            !record["known"].is_null()
        };
        while reachable() || !self.desk.erased.load(Ordering::SeqCst) {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    /// What its computer says of the voice key from now on.
    fn says_of_key(&self, status: u16, said: &str) {
        let mut instead = self.desk.instead.lock().unwrap();
        instead.insert(KEY, (status, said.to_owned()));
    }

    fn gives_key(&self, key: &str) {
        let given = serde_json::json!({ "state": "key", "provider": "fish_audio", "key": key });
        self.says_of_key(200, &given.to_string());
    }

    /// All there is in the voice keys' keychain, as text.
    fn kept_keys(&self) -> String {
        let items = self.voice_keys.items.lock().unwrap();
        let items = items.values().map(|item| String::from_utf8_lossy(item));
        items.collect()
    }

    /// Waits until the voice keys are, or aren't, `as_they_should`.
    async fn until_keys(&self, as_they_should: impl Fn(&str) -> bool) {
        let found = async {
            while !as_they_should(&self.kept_keys()) {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        };
        timeout(Duration::from_secs(300), found)
            .await
            .expect("waited too long");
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
        let outbox = r#"[
            {"state":"waiting"},
            {"state":"kept"},
            {"state":"stopped","tried":true},
            {"state":"waiting","tried":true},
            {"state":"held","tried":true,"why":"Busy"}
        ]"#;
        for (name, value) in [
            (Name::Desk, "{}"),
            (Name::Chat, "[]"),
            (Name::Outbox, outbox),
            (Name::Line, outbox),
            (Name::Drafts, "{}"),
            (Name::VoiceChoices, "{}"),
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
    let photo = Uuid::from_u128(1);
    app.computers
        .save(before, Name::Parcels, r#"[{"id":"p"}]"#)
        .unwrap();
    let (saved, key) = app.computers.keeps(before).unwrap();
    saved.write_file(before, photo, &key, vec![1, 2]).unwrap();
    let again = app.pair(&phone).await;
    assert_ne!(before, again);
    let all = app.until(|all| all.len() == 1 && all[0].id == again).await;
    assert_eq!(all[0].name, "Work");
    for name in Name::WRITTEN {
        let outbox = app.computers.read(again, name).unwrap().unwrap();
        let outbox: Vec<Value> = serde_json::from_str(&outbox).unwrap();
        let states = outbox.iter().map(|m| m["state"].as_str().unwrap());
        assert_eq!(
            states.collect::<Vec<_>>(),
            ["waiting", "kept", "stopped", "unsure", "unsure"]
        );
        assert!(outbox.iter().all(|m| m.get("why").is_none()));
        assert!(!app.has(before, name));
    }
    for name in [Name::Drafts, Name::VoiceChoices] {
        assert!(app.has(again, name) && !app.has(before, name));
    }
    assert!(app.has(again, Name::Parcels));
    let moved = app.computers.read_file(again, photo).unwrap();
    assert_eq!(moved, Some(vec![1, 2]));
    assert!(!app.has(again, Name::Chat));
    let introduced = phone.desk.introduced.lock().unwrap().clone();
    assert_eq!(introduced[0], introduced[1]);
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
    assert_eq!((computer.unsent, computer.unsure), (0, 0));
    assert_eq!(computer.name, "Studio");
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
    app.computers.save(id, Name::Parcels, "[{}]").unwrap();
    app.computers.reconnect(id).unwrap();
    let computer = app.until_link(LinkState::Removed).await;
    assert_eq!((computer.unsent, computer.unsure), (3, 4));
    for name in [
        Name::Desk,
        Name::Chat,
        Name::Outbox,
        Name::Line,
        Name::Drafts,
        Name::Parcels,
        Name::VoiceChoices,
    ] {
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
    let dialed = phone.desk.dialed();
    let failed = app.computers.pair(&code, "Phone", |_| {}).await;
    assert_eq!(failed.err(), Some(NotPaired::Failed));
    assert_eq!(phone.desk.dialed(), dialed);
    phone.keychain.locked.store(false, Ordering::SeqCst);
    app.computers.came_forward(None);
    assert_eq!(app.until_link(LinkState::Online).await.id, id);
    assert!(app.has(id, Name::Chat));
}

#[tokio::test(start_paused = true)]
async fn a_phone_that_locks_as_it_is_allowed_keeps_the_computer_once_it_can() {
    let phone = Phone::new([]);
    let app = phone.start();
    let lock = |locked| phone.keychain.locked.store(locked, Ordering::SeqCst);
    let code = phone.desk.code();
    let pairing = app.computers.pair(&code, "Phone", |_| lock(true));
    let unlocking = async {
        tokio::time::sleep(Duration::from_secs(60)).await;
        assert_eq!(app.now(), Some(0));
        lock(false);
    };
    let (paired, ()) = tokio::join!(pairing, unlocking);
    let computer = app.until_link(LinkState::Online).await;
    assert_eq!(computer.id, paired.unwrap());
}

#[tokio::test(start_paused = true)]
async fn a_computer_that_removed_this_phone_knows_it_as_new() {
    let phone = Phone::new([paired(), removed()]);
    let app = phone.start();
    let id = app.pair(&phone).await;
    app.until_link(LinkState::Removed).await;
    phone.until_unreachable(id).await;
    let again = app.pair(&phone).await;
    app.until(|all| {
        all.iter()
            .any(|c| c.id == again && c.link == LinkState::Online)
    })
    .await;
    let introduced = phone.desk.introduced.lock().unwrap();
    assert_ne!(introduced[0], introduced[1]);
}

#[tokio::test(start_paused = true)]
async fn an_erase_that_fails_is_tried_until_it_is_done() {
    let phone = Phone::new([paired(), Next::Welcomed(ready(None)), removed(), removed()]);
    let app = phone.start();
    let id = app.pair(&phone).await;
    app.until_link(LinkState::Online).await;
    app.save_all(id);
    let key = || {
        let items = phone.keychain.items.lock().unwrap();
        let record: Value = serde_json::from_slice(&items[&format!("computer-{id}")]).unwrap();
        record["key"].clone()
    };
    let before = key();
    phone.keychain.locked.store(true, Ordering::SeqCst);
    app.computers.reconnect(id).unwrap();
    app.until_link(LinkState::Removed).await;
    assert!(!phone.desk.erased.load(Ordering::SeqCst));
    phone.keychain.locked.store(false, Ordering::SeqCst);
    phone.until_unreachable(id).await;
    assert!(!app.has(id, Name::Outbox));
    assert_ne!(key(), before);
}

#[tokio::test]
async fn a_list_the_keychain_loses_once_loses_nothing() {
    let phone = Phone::new([]);
    let app = phone.start();
    let id = app.pair(&phone).await;
    app.save_all(id);
    drop(app);
    let list = phone
        .keychain
        .items
        .lock()
        .unwrap()
        .remove("computers")
        .unwrap();
    assert_eq!(phone.start().now(), Some(0));
    phone
        .keychain
        .items
        .lock()
        .unwrap()
        .insert("computers".into(), list);
    let app = phone.start();
    assert_eq!(app.until_link(LinkState::Online).await.id, id);
    assert!(app.has(id, Name::Chat));
}

#[tokio::test(start_paused = true)]
async fn one_covered_for_a_moment_is_still_online_and_one_come_back_to_isnt() {
    let phone = Phone::new([]);
    let app = phone.start();
    app.pair(&phone).await;
    app.until_link(LinkState::Online).await;
    app.computers.put_away();
    app.computers.uncovered();
    app.computers.returns();
    app.until_link(LinkState::Online).await;
    app.computers.put_away();
    app.computers.returns();
    let now = app.shown.borrow().clone().unwrap();
    assert_eq!(now[0].link, LinkState::Connecting);
    app.computers.came_forward(None);
    app.until_link(LinkState::Online).await;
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
    app.computers.came_forward(None);
    NOW.fetch_sub((3_650 * DAY).as_secs(), Ordering::SeqCst);
    app.computers.came_forward(None);
    for _ in 0..12 {
        pass(DAY);
        app.computers.came_forward(None);
    }
    assert!(app.has(id, Name::Chat));
    let key = "a-key".to_owned();
    app.computers.voice_keys().keep(id, key.into()).unwrap();
    pass(DAY);
    app.computers.came_forward(None);
    assert!(!app.has(id, Name::Chat));
    assert_eq!(phone.kept_keys(), "");
    assert!(!app.has(id, Name::Desk));
    assert!(Name::WRITTEN.into_iter().all(|name| app.has(id, name)));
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
    app.computers.came_forward(None);
    let computer = app.until_link(LinkState::Asleep).await;
    assert_eq!(
        computer.seen_at.as_deref(),
        Some("2001-09-09T01:46:40.000Z")
    );
    for days in 0..13 {
        assert!(app.has(id, Name::Chat), "{days}");
        NOW.fetch_add(DAY.as_secs(), Ordering::SeqCst);
        app.computers.came_forward(None);
    }
    assert!(!app.has(id, Name::Chat));
}

#[tokio::test(start_paused = true)]
async fn one_dialed_in_vain_is_dialed_again_as_the_app_comes_forward() {
    let phone = Phone::new([paired()].into_iter().chain(away()));
    let app = phone.start();
    let id = app.pair(&phone).await;
    app.until_link(LinkState::Asleep).await;
    // By now it waits for half a minute and more between two tries.
    sleep(Duration::from_secs(600)).await;
    let before = phone.desk.dialed();
    while phone.desk.dialed() == before {
        sleep(Duration::from_secs(1)).await;
    }
    let dialed = phone.desk.dialed();
    app.computers.came_forward(Some(id));
    sleep(Duration::from_millis(500)).await;
    assert_eq!(phone.desk.dialed(), dialed + 1);
}

#[tokio::test(start_paused = true)]
async fn what_speaks_is_connected_to_again_only_where_it_isnt() {
    let phone = Phone::new([]);
    let app = phone.start();
    let id = app.pair(&phone).await;
    app.until_link(LinkState::Online).await;
    let speaker = Speaker {
        computers: Arc::clone(&app.computers),
        id,
        place: "computer".into(),
    };
    let dialed = phone.desk.dialed();
    speaker.reconnects(false);
    sleep(Duration::from_secs(1)).await;
    assert_eq!(phone.desk.dialed(), dialed);
    let left = speaker.left();
    speaker.reconnects(true);
    left.await;
    sleep(Duration::from_secs(1)).await;
    assert_eq!(phone.desk.dialed(), dialed + 1);
    app.until_link(LinkState::Online).await;
    app.computers.came_forward(Some(id));
    sleep(Duration::from_secs(1)).await;
    assert_eq!(phone.desk.dialed(), dialed + 1);
    app.computers.came_forward(None);
    sleep(Duration::from_secs(1)).await;
    assert_eq!(phone.desk.dialed(), dialed + 2);
    app.until_link(LinkState::Online).await;

    speaker.keep_voices("{}").unwrap();
    assert_eq!(speaker.voices().unwrap().as_deref(), Some("{}"));
    let chosen = speaker.chosen();
    app.computers.save(id, Name::Drafts, "{}").unwrap();
    assert!(!chosen.has_changed().unwrap());
    app.computers.save(id, Name::VoiceChoices, "[]").unwrap();
    assert!(chosen.has_changed().unwrap());
    assert_eq!(speaker.choices().unwrap().as_deref(), Some("[]"));
    app.computers.remove(id).unwrap();
    speaker.left().await;
    assert!(speaker.keep_voices("{}").is_err());
    assert!(speaker.ask("GET", "/", None).await.is_err());
}

fn a_key() -> zeroize::Zeroizing<String> {
    "a-key".to_owned().into()
}

fn says(text: &str) -> Words {
    Words {
        model: None,
        voice: Some("0123".into()),
        speed: None,
        text: text.into(),
    }
}

#[tokio::test]
async fn a_computers_voice_key_comes_by_itself_and_speaks_while_it_is_away() {
    let fake = FakeFish::start().await;
    let phone = Phone::new([]);
    phone.gives_key("a-key");
    let app = phone.start_with(SystemTime::now, fake.fish());
    let id = app.pair(&phone).await;
    let speaker = Speaker {
        computers: Arc::clone(&app.computers),
        id,
        place: "computer".into(),
    };
    phone.until_keys(|kept| kept.contains("a-key")).await;
    assert!(speaker.has_key());
    speaker.says_itself(&says("Hello.")).await.unwrap();
    assert!(
        !phone
            .keychain
            .items
            .lock()
            .unwrap()
            .values()
            .any(|item| { String::from_utf8_lossy(item).contains("a-key") })
    );

    // Another one takes its place, and one it has anyway changes nothing.
    phone.gives_key("another");
    let mut changed = speaker.key_changed();
    speaker.asks_for_key();
    changed.changed().await.unwrap();
    assert!(!phone.kept_keys().contains("a-key"));
    speaker.says_itself(&says("Hello.")).await.unwrap();
    {
        let asked = fake.asked.lock().unwrap();
        let heads = asked.iter().map(|asked| asked.head.to_ascii_lowercase());
        let keys: Vec<bool> = heads.map(|head| head.contains("bearer another")).collect();
        assert_eq!(keys, [false, true]);
    }

    // It is there when the app starts again, whether or not the computer is.
    drop((app, speaker));
    let gone = Phone {
        desk: Desk::new(away()),
        ..phone
    };
    let app = gone.start_with(SystemTime::now, fake.fish());
    app.until_link(LinkState::Asleep).await;
    let speaks = app.computers.voice_keys().says(id, &says("Hello.")).await;
    assert!(speaks.is_ok());
    let words = says("Hello.");
    let nobodys = app.computers.voice_keys().says(Uuid::new_v4(), &words);
    assert_eq!(nobodys.await.err(), Some(Unspoken::NoKey));
}

#[tokio::test(start_paused = true)]
async fn a_voice_key_is_kept_until_the_computer_says_there_is_none() {
    let phone = Phone::new([]);
    phone.gives_key("a-key");
    let app = phone.start();
    let id = app.pair(&phone).await;
    phone.until_keys(|kept| kept.contains("a-key")).await;
    let asked = || {
        let asked = phone.desk.asked.lock().unwrap();
        asked.iter().filter(|path| *path == KEY).count()
    };
    for (status, said, asks) in [
        (403, "no", 1),
        (404, "", 1),
        // One from before there were keys.
        (403, r#"{"code":"phone_not_allowed"}"#, 1),
        (200, r#"{"state":"same"}"#, 1),
        (503, r#"{"code":"key_unread"}"#, 4),
    ] {
        phone.says_of_key(status, said);
        let before = asked();
        app.computers.asks_for_key(id);
        sleep(Duration::from_secs(600)).await;
        assert_eq!(asked() - before, asks, "{said}");
        assert!(phone.kept_keys().contains("a-key"), "{said}");
    }
    phone.says_of_key(200, r#"{"state":"none"}"#);
    app.computers.asks_for_key(id);
    phone.until_keys(str::is_empty).await;

    // One that lets this phone ask nothing any more.
    app.computers.voice_keys().keep(id, a_key()).unwrap();
    let refusal = r#"{"code":"phone_not_allowed"}"#;
    phone.says_of_key(403, refusal);
    {
        let mut instead = phone.desk.instead.lock().unwrap();
        instead.insert(VOICES, (403, refusal.to_owned()));
    }
    app.computers.asks_for_key(id);
    phone.until_keys(str::is_empty).await;
}

#[tokio::test(start_paused = true)]
async fn a_phone_removed_while_it_is_locked_speaks_with_the_key_no_more() {
    let next = std::iter::once(paired()).chain(std::iter::repeat_with(removed).take(1_000));
    let phone = Phone::new(next);
    let app = phone.start();
    let id = app.pair(&phone).await;
    app.computers.voice_keys().keep(id, a_key()).unwrap();
    phone.keychain.locked.store(true, Ordering::SeqCst);
    let speaker = Speaker {
        computers: Arc::clone(&app.computers),
        id,
        place: "computer".into(),
    };
    assert!(speaker.has_key());
    phone.until_keys(str::is_empty).await;

    // Nor with one that couldn't be deleted yet.
    app.computers.voice_keys().keep(id, a_key()).unwrap();
    assert!(!speaker.has_key());
    let said = speaker.says_itself(&says("Hello.")).await;
    assert_eq!(said.err(), Some(Unspoken::NoKey));
    phone.keychain.locked.store(false, Ordering::SeqCst);
    phone.until_unreachable(id).await;
    assert_eq!(phone.kept_keys(), "");
}

#[tokio::test]
async fn a_voice_key_goes_with_its_computer() {
    let phone = Phone::new([]);
    phone.gives_key("a-key");
    let app = phone.start();
    let id = app.pair(&phone).await;
    phone.until_keys(|kept| kept.contains("a-key")).await;
    app.computers.remove(id).unwrap();
    assert_eq!(phone.kept_keys(), "");
    app.computers.asks_for_key(id);
    drop(app);

    // One that removes the phone.
    let phone = Phone::new([paired(), removed()]);
    let app = phone.start();
    let id = app.pair(&phone).await;
    app.computers.voice_keys().keep(id, a_key()).unwrap();
    app.until_link(LinkState::Removed).await;
    phone.until_unreachable(id).await;
    assert_eq!(phone.kept_keys(), "");
    app.computers.voice_keys().keep(id, a_key()).unwrap();
    assert!(phone.kept_keys().contains("a-key"));
    drop(app);

    // An app that was deleted, though the keychain's items weren't.
    let again = Phone {
        folder: tempfile::tempdir().unwrap(),
        ..phone
    };
    let app = again.start();
    assert_eq!(app.now(), Some(0));
    assert_eq!(again.kept_keys(), "");
}
