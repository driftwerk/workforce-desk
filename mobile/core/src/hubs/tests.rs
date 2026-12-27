use std::io::{Read as _, Write};
use std::sync::LazyLock;
use std::sync::atomic::Ordering;

use desk_mobile_link::testing::Computer as Desk;
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::io::AsyncReadExt as _;
use tokio::net::TcpListener;

use super::fake::{CODE, FakeHub};
use super::*;
use crate::asks::Asks;
use crate::vault::testing::Keychain;
use crate::{Computers, Frame, Name, Places, Saved, Sockets, Upload, Why};

const REQUEST: &str = "POST /api/pair/device/request";
const STATUS: &str = "GET /api/pair/device/status/";
const ROTATE: &str = "POST /api/pair/device/rotate";
const REVOKE: &str = "POST /api/pair/device/revoke-self";
const ME: &str = "GET /api/me";

#[derive(Clone, Default)]
struct Log(Arc<Mutex<Vec<u8>>>);

impl Write for Log {
    fn write(&mut self, said: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(said);
        Ok(said.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// What every test here logs.
static LOG: LazyLock<Log> = LazyLock::new(|| {
    let log = Log::default();
    let writer = log.clone();
    tracing_subscriber::fmt()
        .with_max_level(tracing::Level::DEBUG)
        .with_ansi(false)
        .with_writer(move || writer.clone())
        .init();
    log
});

struct Phone {
    folder: TempDir,
    keychain: Keychain,
}

struct App {
    hubs: Arc<Hubs>,
    shown: watch::Receiver<Option<Shown>>,
}

fn after_days(days: u64) -> SystemTime {
    SystemTime::now() + Duration::from_secs(days * 24 * 60 * 60)
}

impl Phone {
    fn new() -> Self {
        LazyLock::force(&LOG);
        Self {
            folder: tempfile::tempdir().unwrap(),
            keychain: Keychain::default(),
        }
    }

    fn start(&self) -> App {
        self.start_at(SystemTime::now)
    }

    fn start_at(&self, clock: fn() -> SystemTime) -> App {
        let vault = Box::new(self.keychain.clone());
        let folder = self.folder.path().join("hubs");
        let hubs = Hubs::reached(vault, &folder, FakeHub::reach(), clock);
        let shown = hubs.shown();
        App { hubs, shown }
    }

    fn lock(&self, is_locked: bool) {
        self.keychain.locked.store(is_locked, Ordering::SeqCst);
    }

    fn record(&self, id: Uuid) -> Value {
        let items = self.keychain.items.lock().unwrap();
        serde_json::from_slice(&items[&format!("hub-{id}")]).unwrap()
    }

    fn token(&self, id: Uuid) -> Value {
        self.record(id)["access"]["token"].clone()
    }

    fn kept(&self) -> String {
        let items = self.keychain.items.lock().unwrap();
        let all = items.iter();
        all.map(|(name, item)| format!("{name}={}\n", String::from_utf8_lossy(item)))
            .collect()
    }

    /// One already connected to `hub`.
    async fn connected(&self, hub: &FakeHub) -> Uuid {
        let app = self.start();
        let id = app.connect(hub).await;
        app.ends().await;
        id
    }
}

impl App {
    /// iOS ends it, with all it was doing.
    async fn ends(self) {
        let hubs = Arc::downgrade(&self.hubs);
        drop(self);
        while hubs.strong_count() > 0 {
            sleep(Duration::from_millis(1)).await;
        }
    }

    async fn until(&self, is: impl Fn(&Shown) -> bool) -> Shown {
        let mut shown = self.shown.clone();
        let found = shown.wait_for(|shown| shown.as_ref().is_some_and(&is));
        let found = timeout(Duration::from_secs(20), found).await;
        let found = found.ok().map(|found| found.unwrap().clone().unwrap());
        found.unwrap_or_else(|| panic!("it stayed {:?}", self.now()))
    }

    async fn until_state(&self, state: HubState) -> Hub {
        let shown = self
            .until(|shown| shown.hubs.len() == 1 && shown.hubs[0].state == state)
            .await;
        shown.hubs[0].clone()
    }

    async fn until_step(&self, is: impl Fn(&Step) -> bool) -> Joining {
        let shown = self
            .until(|shown| shown.joining.as_ref().is_some_and(|j| is(&j.step)))
            .await;
        shown.joining.unwrap()
    }

    async fn until_waiting(&self) -> Joining {
        self.until_step(|step| matches!(step, Step::Waiting { .. }))
            .await
    }

    async fn until_ended(&self) -> End {
        let is_over = |step: &Step| matches!(step, Step::Ended { .. });
        match self.until_step(is_over).await.step {
            Step::Ended { why } => why,
            step => panic!("{step:?}"),
        }
    }

    fn now(&self) -> Shown {
        self.shown.borrow().clone().unwrap()
    }

    fn asks(&self, hub: &FakeHub) {
        self.hubs.connect(hub.address.as_str(), "A phone");
    }

    async fn connect(&self, hub: &FakeHub) -> Uuid {
        hub.inside().standing = "approved";
        self.asks(hub);
        self.until_step(|step| *step == Step::Connected).await;
        self.until_state(HubState::Connected).await.id
    }

    /// Asks the hubs again, and waits until they answered.
    async fn check(&self, hub: &FakeHub) {
        let before = hub.times(ME);
        self.hubs.came_forward();
        hub.until_asked(ME, before + 1).await;
        self.until(|shown| shown.hubs.iter().all(|hub| hub.state != HubState::Checking))
            .await;
        while self
            .hubs
            .kept()
            .entries
            .iter()
            .flatten()
            .any(|e| e.check != Check::Idle)
        {
            sleep(Duration::from_millis(2)).await;
        }
    }
}

#[tokio::test]
async fn a_hub_is_connected_once_it_is_approved() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let app = phone.start();
    app.asks(&hub);
    let waiting = app.until_waiting().await;
    let step = Step::Waiting {
        code: CODE.into(),
        reached: true,
    };
    assert_eq!(waiting.step, step);
    assert_eq!(waiting.name.as_deref(), Some("Example Works"));
    assert_eq!(app.now().hubs, []);
    let page = app.hubs.approval_page().unwrap();
    assert_eq!(page.scheme(), "https");
    assert!(page.path().starts_with("/pair"));

    hub.inside().standing = "approved";
    app.until_step(|step| *step == Step::Connected).await;
    let connected = app.until_state(HubState::Connected).await;
    assert_eq!(connected.person.as_deref(), Some("Ada Example"));
    assert_eq!(connected.name.as_deref(), Some("Example Works"));
    assert_eq!(phone.token(connected.id), "secret-token-1");
    assert_eq!(phone.record(connected.id)["pending"], Value::Null);

    let asked = hub.inside().asked[0].clone();
    assert_eq!(asked.what, REQUEST);
    assert_eq!(asked.token, None);
    assert_eq!(asked.body["device_kind"], "ios_device");
    assert_eq!(asked.body["device_name"], "A phone");
    assert_eq!(
        asked.body["client_id"],
        phone.record(connected.id)["clientId"]
    );
}

#[tokio::test]
async fn one_that_isnt_approved_says_why() {
    for (standing, why) in [
        ("rejected", End::Refused),
        ("gone", End::Expired),
        ("used", End::Used),
    ] {
        let (phone, hub) = (Phone::new(), FakeHub::start().await);
        let app = phone.start();
        app.asks(&hub);
        app.until_waiting().await;
        hub.inside().standing = standing;
        assert_eq!(app.until_ended().await, why);
        let asked = hub.times(STATUS);
        sleep(ASKED_EVERY * 5).await;
        assert_eq!(hub.times(STATUS), asked, "a code that has ended is let be");
        assert_eq!(app.now().hubs, []);
    }
}

#[tokio::test]
async fn one_that_gives_no_code_says_why() {
    const PATH: &str = "/api/pair/device/request";
    for (status, body, why) in [
        (404, "", End::Closed),
        (429, "", End::TooMany),
        (503, "", End::Down),
        (200, "<!doctype html>", End::NotAWorkspace),
        (302, "https://elsewhere.example.com", End::NotAWorkspace),
    ] {
        let (phone, hub) = (Phone::new(), FakeHub::start().await);
        hub.inside().instead.insert(PATH, (status, body.into()));
        let app = phone.start();
        app.asks(&hub);
        assert_eq!(app.until_ended().await, why, "{status}");
    }
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    hub.inside().loses.insert(PATH);
    let app = phone.start();
    app.asks(&hub);
    assert_eq!(app.until_ended().await, End::Unreachable);
    app.hubs.network(false);
    app.asks(&hub);
    app.until_step(|step| *step == Step::Ended { why: End::Offline })
        .await;
}

#[tokio::test]
async fn a_hub_asked_too_often_or_out_of_reach_is_asked_again() {
    const PATH: &str = "/api/pair/device/status/K7Q2XM";
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let app = phone.start();
    app.asks(&hub);
    app.until_waiting().await;
    for status in [429, 502] {
        hub.inside().instead.insert(PATH, (status, String::new()));
        app.until_step(|step| matches!(step, Step::Waiting { reached: false, .. }))
            .await;
        hub.inside().instead.clear();
        app.until_step(|step| matches!(step, Step::Waiting { reached: true, .. }))
            .await;
    }
    hub.inside().standing = "approved";
    app.until_state(HubState::Connected).await;
}

#[tokio::test]
async fn a_code_outlives_the_app() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let app = phone.start();
    app.asks(&hub);
    let before = app.until_waiting().await;
    app.ends().await;

    let app = phone.start();
    assert_eq!(app.now().joining, Some(before));
    assert!(app.hubs.approval_page().is_some());
    hub.inside().standing = "approved";
    app.until_step(|step| *step == Step::Connected).await;
    assert_eq!(hub.times(REQUEST), 1);
}

#[tokio::test]
async fn a_code_is_asked_about_only_in_front_and_at_once_on_return() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let app = phone.start();
    app.asks(&hub);
    app.until_waiting().await;
    hub.until_asked(STATUS, 2).await;
    app.hubs.put_away();
    sleep(ASKED_EVERY * 3).await;
    hub.inside().standing = "approved";
    let asked = hub.times(STATUS);
    sleep(ASKED_EVERY * 5).await;
    assert_eq!(hub.times(STATUS), asked);
    app.hubs.came_forward();
    sleep(ASKED_EVERY * 5).await;
    assert_eq!(hub.times(STATUS), asked, "what follows a return comes late");
    app.hubs.returns();
    app.until_step(|step| *step == Step::Connected).await;
}

#[tokio::test]
async fn a_token_that_cant_be_kept_yet_is_kept_later_and_only_then_told_of() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let app = phone.start();
    app.asks(&hub);
    app.until_waiting().await;
    let locked = Arc::clone(&phone.keychain.locked);
    hub.inside().as_given = Some(Box::new(move || locked.store(true, Ordering::SeqCst)));
    hub.inside().standing = "approved";
    let inside = async {
        while hub.inside().token.is_none() {
            sleep(Duration::from_millis(2)).await;
        }
    };
    inside.await;
    sleep(KEPT_AGAIN * 5).await;
    let now = app.now();
    assert!(matches!(now.joining.unwrap().step, Step::Waiting { .. }));
    assert_eq!(now.hubs, []);
    assert_eq!(hub.times(ME), 0, "a token is used only once it is kept");

    phone.lock(false);
    let id = app.until_state(HubState::Connected).await.id;
    assert_eq!(phone.token(id), "secret-token-1");
}

#[tokio::test]
async fn a_token_isnt_collected_while_it_couldnt_be_kept() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let app = phone.start();
    app.asks(&hub);
    app.until_waiting().await;
    phone.lock(true);
    sleep(ASKED_EVERY * 3).await;
    hub.inside().standing = "approved";
    sleep(ASKED_EVERY * 5).await;
    assert_eq!(hub.inside().token, None);
    phone.lock(false);
    app.until_state(HubState::Connected).await;
}

#[tokio::test]
async fn a_hub_paired_again_keeps_its_place() {
    let (phone, first, second) = (Phone::new(), FakeHub::start().await, FakeHub::start().await);
    let app = phone.start();
    let id = app.connect(&first).await;
    second.inside().standing = "approved";
    app.asks(&second);
    app.until(|shown| shown.hubs.len() == 2).await;
    assert!(app.hubs.rename(id, "Mine").unwrap());
    let before = phone.record(id);

    first.inside().standing = "pending";
    app.asks(&first);
    app.until_waiting().await;
    let door = app.hubs.door(id).unwrap();
    assert!(matches!(door.look().await, Look::Known { .. }));
    first.inside().standing = "approved";
    app.until_step(|step| *step == Step::Connected).await;
    let hubs = app.now().hubs;
    assert_eq!(hubs.len(), 2);
    assert_eq!((hubs[0].id, hubs[0].name.as_deref()), (id, Some("Mine")));
    assert_eq!(phone.record(id)["clientId"], before["clientId"]);
    assert_eq!(phone.token(id), "secret-token-2");
}

#[tokio::test]
async fn a_hub_refused_when_paired_again_stays_connected() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let app = phone.start();
    let id = app.connect(&hub).await;
    hub.inside().standing = "rejected";
    app.asks(&hub);
    assert_eq!(app.until_ended().await, End::Refused);
    app.hubs.stop_connecting();
    assert_eq!(app.until_state(HubState::Connected).await.id, id);
    assert_eq!(phone.token(id), "secret-token-1");
}

#[tokio::test]
async fn one_given_up_leaves_nothing_here_or_there() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let app = phone.start();
    app.asks(&hub);
    app.until_waiting().await;
    assert!(phone.kept().contains(CODE));
    app.hubs.stop_connecting();
    assert_eq!(app.now().joining, None);
    assert_eq!(phone.kept(), "hubs=[]\n");

    app.asks(&hub);
    app.until_waiting().await;
    let locked = Arc::clone(&phone.keychain.locked);
    hub.inside().as_given = Some(Box::new(move || locked.store(true, Ordering::SeqCst)));
    hub.inside().standing = "approved";
    while hub.inside().token.is_none() {
        sleep(Duration::from_millis(2)).await;
    }
    app.hubs.stop_connecting();
    phone.lock(false);
    hub.until_asked(REVOKE, 1).await;
    assert_eq!(app.now().hubs, []);
}

#[tokio::test]
async fn a_token_is_renewed_after_a_week_and_saved_before_it_is_used() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let id = phone.connected(&hub).await;
    let app = phone.start_at(|| after_days(6));
    app.check(&hub).await;
    assert_eq!(hub.times(ROTATE), 0);
    app.ends().await;

    let locked = Arc::clone(&phone.keychain.locked);
    hub.inside().as_given = Some(Box::new(move || locked.store(true, Ordering::SeqCst)));
    let app = phone.start_at(|| after_days(8));
    hub.until_asked(ROTATE, 1).await;
    app.hubs.came_forward();
    sleep(KEPT_AGAIN * 5).await;
    let is_used = |hub: &FakeHub| {
        let inside = hub.inside();
        inside
            .asked
            .iter()
            .any(|asked| asked.token.as_deref() == Some("secret-token-2"))
    };
    assert!(!is_used(&hub), "it was used before it was kept");
    phone.lock(false);
    let used = async {
        while !is_used(&hub) {
            sleep(Duration::from_millis(2)).await;
        }
    };
    let used = timeout(Duration::from_secs(20), used).await;
    used.expect("the new token wasn't used");
    app.until_state(HubState::Connected).await;
    assert_eq!(phone.token(id), "secret-token-2");
    app.check(&hub).await;
    assert_eq!(hub.times(ROTATE), 1);
}

#[tokio::test]
async fn a_token_is_renewed_only_once_the_hub_has_answered() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let id = phone.connected(&hub).await;
    let before = hub.inside().asked.len();
    hub.inside().drops = 1;
    let _app = phone.start_at(|| after_days(8));
    hub.until_asked(ROTATE, 1).await;
    let asked: Vec<String> = hub.inside().asked[before..]
        .iter()
        .map(|asked| asked.what.clone())
        .collect();
    assert_eq!(asked, [ME, ROTATE]);
    while phone.token(id) != "secret-token-2" {
        sleep(Duration::from_millis(2)).await;
    }
}

#[tokio::test]
async fn a_renewal_whose_answer_is_lost_locks_nobody_out() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let id = phone.connected(&hub).await;
    hub.inside().loses.insert("/api/pair/device/rotate");
    let app = phone.start_at(|| after_days(8));
    hub.until_asked(ROTATE, 1).await;
    app.until_state(HubState::Connected).await;
    assert_eq!(hub.inside().token.as_deref(), Some("secret-token-2"));
    assert_eq!(phone.token(id), "secret-token-1");

    hub.inside().loses.clear();
    app.check(&hub).await;
    let asked = hub.times(ROTATE);
    app.check(&hub).await;
    assert_eq!(
        hub.times(ROTATE),
        asked,
        "one that can't be renewed is let be"
    );
    assert_eq!(phone.token(id), "secret-token-1");
    app.until_state(HubState::Connected).await;
}

#[tokio::test]
async fn a_hub_that_cant_renew_now_is_asked_later() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let id = phone.connected(&hub).await;
    let busy = (503, String::new());
    hub.inside().instead.insert("/api/pair/device/rotate", busy);
    let app = phone.start_at(|| after_days(8));
    app.until_state(HubState::Connected).await;
    assert_eq!(phone.token(id), "secret-token-1");
    hub.inside().instead.clear();
    app.check(&hub).await;
    assert_eq!(phone.token(id), "secret-token-2");
}

#[tokio::test]
async fn a_token_is_renewed_once_however_often_the_app_comes_forward() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    phone.connected(&hub).await;
    let busy = (503, String::new());
    hub.inside().instead.insert("/api/pair/device/rotate", busy);
    let app = phone.start_at(|| after_days(8));
    for _ in 0..5 {
        app.hubs.came_forward();
        sleep(Duration::from_millis(5)).await;
    }
    hub.until_asked(ROTATE, 2).await;
    assert_eq!(hub.inside().most_renewing, 1);
}

#[tokio::test]
async fn how_a_hub_answers_says_where_it_stands_and_signs_nobody_out() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let app = phone.start();
    let id = app.connect(&hub).await;
    assert!(app.hubs.rename(id, "Mine").unwrap());
    for (status, body, state) in [
        (401, "", HubState::SignedOut),
        (503, "", HubState::Unwell),
        (200, "<!doctype html>", HubState::Unwell),
    ] {
        hub.inside()
            .instead
            .insert("/api/me", (status, body.into()));
        app.hubs.came_forward();
        let now = app.until_state(state).await;
        assert_eq!((now.id, now.name.as_deref()), (id, Some("Mine")));
        assert_eq!(phone.token(id), "secret-token-1");
        hub.inside().instead.clear();
        app.hubs.came_forward();
        app.until_state(HubState::Connected).await;
    }
    hub.inside().loses.insert("/api/me");
    app.hubs.came_forward();
    app.until_state(HubState::Unreachable).await;
    app.hubs.network(false);
    app.until_state(HubState::Offline).await;
    hub.inside().loses.clear();
    app.hubs.network(true);
    app.until_state(HubState::Connected).await;
}

#[tokio::test]
async fn a_redirect_is_followed_nowhere() {
    let (phone, hub, elsewhere) = (Phone::new(), FakeHub::start().await, FakeHub::start().await);
    let app = phone.start();
    let id = app.connect(&hub).await;
    let to = elsewhere.address.join("/api/me").unwrap();
    hub.inside().instead.insert("/api/me", (302, to.into()));
    app.hubs.came_forward();
    app.until_state(HubState::Unwell).await;
    let door = app.hubs.door(id).unwrap();
    assert_eq!(
        door.request("GET", "/api/me", None).await.unwrap().status,
        302
    );
    assert!(elsewhere.inside().asked.is_empty());
}

#[tokio::test]
async fn a_hub_let_go_is_told_first() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let app = phone.start();
    let id = app.connect(&hub).await;
    app.hubs.disconnect(id).await.unwrap();
    assert_eq!(hub.times(REVOKE), 1);
    let now = app.now();
    assert_eq!((now.hubs, now.joining, now.untold), (vec![], None, vec![]));
    assert_eq!(phone.kept(), "hubs=[]\n");
}

#[tokio::test]
async fn a_hub_that_cant_be_told_is_let_go_and_said_to_list_the_phone_still() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let app = phone.start();
    let id = app.connect(&hub).await;
    hub.inside().loses.insert("/api/pair/device/revoke-self");
    app.hubs.disconnect(id).await.unwrap();
    assert_eq!(app.now().hubs, []);
    let kept = phone.kept();
    assert!(!kept.contains("token"), "{kept}");
    let untold = app.now().untold.remove(0);
    assert_eq!(untold.name.as_deref(), Some("Example Works"));
    app.hubs.untold_seen(&untold.address).unwrap();
    assert_eq!(app.now().untold, []);
}

#[tokio::test]
async fn every_hub_that_couldnt_be_told_is_said_until_it_was_read_of() {
    let phone = Phone::new();
    let hubs = [FakeHub::start().await, FakeHub::start().await];
    let app = phone.start();
    for hub in &hubs {
        let id = app.connect(hub).await;
        hub.inside().loses.insert("/api/pair/device/revoke-self");
        app.hubs.disconnect(id).await.unwrap();
    }
    app.ends().await;

    let app = phone.start();
    let addresses = hubs.map(|hub| shown_address(&hub.address));
    let untold = |app: &App| -> Vec<String> {
        app.now()
            .untold
            .into_iter()
            .map(|one| one.address)
            .collect()
    };
    assert_eq!(untold(&app), addresses);
    app.hubs.untold_seen(&addresses[0]).unwrap();
    app.ends().await;
    assert_eq!(untold(&phone.start()), addresses[1..]);
}

#[tokio::test]
async fn a_hub_connected_again_takes_its_old_place_and_nothing_more_is_said_of_it() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let app = phone.start();
    let id = app.connect(&hub).await;
    let known_by = phone.record(id)["clientId"].clone();
    hub.inside().loses.insert("/api/pair/device/revoke-self");
    app.hubs.disconnect(id).await.unwrap();
    app.ends().await;

    let app = phone.start();
    let told = serde_json::to_string(&app.now()).unwrap();
    assert!(!told.contains(known_by.as_str().unwrap()), "{told}");
    let id = app.connect(&hub).await;
    assert_eq!(phone.record(id)["clientId"], known_by);
    assert_eq!(hub.inside().asked.last().unwrap().what, ME);
    assert_eq!(app.now().untold, []);
    hub.inside().loses.clear();
    app.hubs.disconnect(id).await.unwrap();
    app.ends().await;
    assert_eq!(phone.start().now().untold, []);
}

#[tokio::test]
async fn a_hub_told_on_a_later_try_isnt_said_to_list_the_phone() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let app = phone.start();
    let id = app.connect(&hub).await;
    phone.keychain.keeps.store(true, Ordering::SeqCst);
    hub.inside().loses.insert("/api/pair/device/revoke-self");
    assert!(app.hubs.disconnect(id).await.is_err());
    assert_eq!(app.now().hubs.len(), 1);
    phone.keychain.keeps.store(false, Ordering::SeqCst);
    hub.inside().loses.clear();
    app.hubs.disconnect(id).await.unwrap();
    assert_eq!((app.now().hubs, app.now().untold), (vec![], vec![]));
    app.ends().await;
    assert_eq!(phone.start().now().untold, []);
}

#[tokio::test]
async fn a_hub_that_forgot_a_phone_given_up_as_it_was_let_in_isnt_said_to_list_it() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let app = phone.start();
    let id = app.connect(&hub).await;
    hub.inside().loses.insert("/api/pair/device/revoke-self");
    app.hubs.disconnect(id).await.unwrap();
    hub.inside().loses.clear();
    hub.inside().standing = "pending";
    app.asks(&hub);
    app.until_waiting().await;
    let locked = Arc::clone(&phone.keychain.locked);
    hub.inside().as_given = Some(Box::new(move || locked.store(true, Ordering::SeqCst)));
    hub.inside().standing = "approved";
    let collected = async {
        while !phone.keychain.locked.load(Ordering::SeqCst) {
            sleep(Duration::from_millis(2)).await;
        }
    };
    collected.await;
    app.hubs.stop_connecting();
    assert_eq!(app.now().untold.len(), 1);
    phone.lock(false);
    app.until(|shown| shown.untold.is_empty()).await;
}

#[tokio::test]
async fn a_note_of_one_code_given_up_never_drops_another() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let app = phone.start();
    app.connect(&hub).await;
    hub.inside().standing = "pending";
    app.asks(&hub);
    app.until_waiting().await;
    phone.lock(true);
    app.hubs.stop_connecting();
    let note = phone.folder.path().join("hubs/given-up");
    let stale = std::fs::read(&note).unwrap();
    assert!(!String::from_utf8_lossy(&stale).contains(CODE));
    phone.lock(false);
    app.asks(&hub);
    app.until_waiting().await;
    app.ends().await;

    std::fs::write(&note, stale).unwrap();
    let joining = phone.start().now().joining;
    assert!(matches!(joining.unwrap().step, Step::Waiting { .. }));
}

#[tokio::test]
async fn a_note_of_what_was_given_up_is_whole_at_any_moment() {
    let (phone, first, second) = (Phone::new(), FakeHub::start().await, FakeHub::start().await);
    let app = phone.start();
    phone.keychain.keeps.store(true, Ordering::SeqCst);
    let note = phone.folder.path().join("hubs/given-up");
    let gives_up = async |hub: &FakeHub| {
        app.asks(hub);
        app.until_waiting().await;
        app.hubs.stop_connecting();
    };
    gives_up(&first).await;
    let before = std::fs::read(&note).unwrap();
    let mut open = std::fs::File::open(&note).unwrap();
    gives_up(&second).await;
    let mut seen = Vec::new();
    open.read_to_end(&mut seen).unwrap();
    assert_eq!(seen, before);
    assert_ne!(std::fs::read(&note).unwrap(), before);
}

#[tokio::test]
async fn a_code_given_up_while_the_vault_refuses_doesnt_come_back() {
    let (phone, hub, known) = (Phone::new(), FakeHub::start().await, FakeHub::start().await);
    let app = phone.start();
    let id = app.connect(&known).await;
    known.inside().standing = "pending";
    for hub in [&hub, &known] {
        app.asks(hub);
        app.until_waiting().await;
        phone.lock(true);
        app.hubs.stop_connecting();
        phone.lock(false);
        assert!(phone.kept().contains(CODE));
        app.hubs.came_forward();
        assert!(!phone.kept().contains(CODE), "it is tried again on return");

        app.asks(hub);
        app.until_waiting().await;
        phone.lock(true);
        app.hubs.stop_connecting();
        phone.lock(false);
    }
    app.ends().await;

    let app = phone.start();
    let now = app.now();
    assert_eq!((now.joining, now.hubs.len(), now.hubs[0].id), (None, 1, id));
    assert!(!phone.kept().contains(CODE));
    assert!(!phone.folder.path().join("hubs/given-up").exists());
}

#[tokio::test]
async fn a_code_asked_for_after_one_was_given_up_outlives_the_app() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let app = phone.start();
    app.connect(&hub).await;
    hub.inside().standing = "pending";
    app.asks(&hub);
    app.until_waiting().await;
    phone.lock(true);
    app.hubs.stop_connecting();
    app.asks(&hub);
    phone.lock(false);
    app.until_waiting().await;
    app.ends().await;
    let joining = phone.start().now().joining.unwrap();
    assert!(matches!(joining.step, Step::Waiting { .. }));
}

#[tokio::test]
async fn an_app_that_was_deleted_leaves_no_token() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    phone.connected(&hub).await;
    std::fs::remove_dir_all(phone.folder.path().join("hubs")).unwrap();
    let app = phone.start();
    assert_eq!(app.now().hubs, []);
    assert_eq!(phone.kept(), "");
}

/// What is on the disk of hubs, by its path under their folder.
fn on_disk(phone: &Phone) -> Vec<String> {
    fn files(folder: &Path, all: &mut Vec<String>) {
        for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
            match entry.path().is_dir() {
                true => files(&entry.path(), all),
                false => all.push(entry.path().to_string_lossy().into_owned()),
            }
        }
    }
    let mut all = Vec::new();
    files(&phone.folder.path().join("hubs"), &mut all);
    all.retain(|file| !file.ends_with("ran-here"));
    all
}

#[tokio::test]
async fn what_is_saved_of_a_hub_is_read_after_the_app_was_closed_and_goes_with_it_alone() {
    let (phone, hub, other_hub) = (Phone::new(), FakeHub::start().await, FakeHub::start().await);
    let app = phone.start();
    let id = app.connect(&hub).await;
    app.hubs.save(id, Name::Outbox, "a plain secret").unwrap();
    other_hub.inside().standing = "approved";
    app.asks(&other_hub);
    let is_there =
        |shown: &Shown| shown.hubs.len() == 2 && shown.hubs[1].state == HubState::Connected;
    let other = app.until(is_there).await.hubs[1].id;
    app.hubs.save(other, Name::Outbox, "another").unwrap();
    app.ends().await;
    for file in on_disk(&phone) {
        let bytes = std::fs::read(file).unwrap();
        assert!(!bytes.windows(6).any(|bytes| bytes == b"secret"));
    }

    let app = phone.start();
    let read = |of| app.hubs.read(of, Name::Outbox).unwrap();
    assert_eq!(read(id).as_deref(), Some("a plain secret"));
    assert_eq!(read(other).as_deref(), Some("another"));
    assert_eq!(app.hubs.read(id, Name::Chat).unwrap(), None);

    app.hubs.disconnect(id).await.unwrap();
    assert_eq!(read(id), None);
    assert!(app.hubs.save(id, Name::Outbox, "late").is_err());
    let left = on_disk(&phone);
    assert_eq!(left.len(), 1);
    assert!(left[0].contains(&other.to_string()));
    assert_eq!(read(other).as_deref(), Some("another"));
}

#[tokio::test]
async fn what_is_saved_of_a_hub_stays_as_the_same_person_connects_it_again() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let app = phone.start();
    let id = app.connect(&hub).await;
    app.hubs.save(id, Name::Outbox, "mine").unwrap();
    assert_eq!(app.connect(&hub).await, id);
    let read = app.hubs.read(id, Name::Outbox).unwrap();
    assert_eq!(read.as_deref(), Some("mine"));
}

#[tokio::test]
async fn a_hub_connected_again_as_someone_else_has_nothing_of_the_one_before() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let app = phone.start();
    let id = app.connect(&hub).await;
    assert!(app.hubs.rename(id, "Mine").unwrap());
    app.hubs.save(id, Name::Outbox, "from Ada").unwrap();

    hub.inside().person = "grace";
    hub.inside().loses.insert("/api/me");
    hub.inside().standing = "approved";
    app.asks(&hub);
    app.until_state(HubState::Unreachable).await;
    assert!(
        app.hubs.page_door(id).is_none(),
        "nothing goes to it before it said who that is"
    );

    hub.inside().loses.clear();
    app.hubs.came_forward();
    let now = app.until_state(HubState::Connected).await;
    assert_ne!(now.id, id);
    assert_eq!(now.name.as_deref(), Some("Mine"));
    assert!(app.hubs.page_door(now.id).is_some());
    assert_eq!(app.hubs.read(now.id, Name::Outbox).unwrap(), None);
    assert_eq!(app.hubs.read(id, Name::Outbox).unwrap(), None);
    assert_eq!(on_disk(&phone), Vec::<String>::new());
    assert!(!phone.kept().contains(&format!("hub-{id}")));
    app.ends().await;
    let app = phone.start();
    assert_eq!(app.until_state(HubState::Connected).await.id, now.id);
}

#[tokio::test]
async fn the_record_of_a_hubs_last_person_is_deleted_though_the_app_ended_before() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let app = phone.start();
    let id = app.connect(&hub).await;
    app.hubs.save(id, Name::Outbox, "from Ada").unwrap();
    app.ends().await;
    let mut record = phone.record(id);
    let new = Uuid::new_v4();
    record["id"] = json!(new);
    record["replaces"] = json!(id);
    record["data"] = json!(null);
    let items = [
        (format!("hub-{new}"), record.to_string().into_bytes()),
        ("hubs".into(), json!([id, new]).to_string().into_bytes()),
    ];
    phone.keychain.items.lock().unwrap().extend(items);

    let app = phone.start();
    assert_eq!(app.until_state(HubState::Connected).await.id, new);
    assert_eq!(app.now().hubs.len(), 1);
    assert_eq!(on_disk(&phone), Vec::<String>::new());
    assert!(!phone.kept().contains(&format!("hub-{id}")));
    assert_eq!(phone.record(new)["replaces"], Value::Null);
}

#[tokio::test]
async fn a_hubs_last_person_is_deleted_later_when_that_fails() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let app = phone.start();
    let id = app.connect(&hub).await;
    hub.inside().person = "grace";
    phone.keychain.keeps.store(true, Ordering::SeqCst);
    app.hubs.check(id);
    let new = app
        .until(|shown| shown.hubs[0].id != id && shown.hubs[0].state == HubState::Connected)
        .await
        .hubs[0]
        .id;
    app.ends().await;
    phone.start().ends().await;
    assert_eq!(phone.record(new)["replaces"], json!(id));
    assert!(phone.kept().contains(&format!("hub-{id}=")));
    phone.keychain.keeps.store(false, Ordering::SeqCst);
    phone.start().ends().await;
    assert_eq!(phone.record(new)["replaces"], Value::Null);
    assert!(!phone.kept().contains(&format!("hub-{id}=")));
}

#[tokio::test]
async fn a_hub_that_is_someone_elses_isnt_opened_before_that_could_be_kept() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let app = phone.start();
    let id = app.connect(&hub).await;
    app.hubs.save(id, Name::Outbox, "from Ada").unwrap();
    assert!(app.hubs.page_door(id).is_some());
    hub.inside().person = "grace";
    phone.lock(true);
    app.hubs.check(id);
    app.until_state(HubState::Unwell).await;
    assert!(app.hubs.page_door(id).is_none());
    phone.lock(false);
    app.hubs.check(id);
    let now = app.until_state(HubState::Connected).await.id;
    assert_ne!(now, id);
    assert_eq!(app.hubs.read(now, Name::Outbox).unwrap(), None);
}

#[tokio::test]
async fn nothing_is_saved_of_a_hub_that_hasnt_said_whose_it_is() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let nameless = json!({ "display_name": "Ada Example" }).to_string();
    hub.inside().instead.insert("/api/me", (200, nameless));
    let app = phone.start();
    let id = app.connect(&hub).await;
    assert!(app.hubs.save(id, Name::Outbox, "whose").is_err());
    assert_eq!(on_disk(&phone), Vec::<String>::new());
    hub.inside().instead.clear();
    app.check(&hub).await;
    app.hubs.save(id, Name::Outbox, "Ada's").unwrap();
}

#[tokio::test]
async fn a_record_of_before_anything_was_saved_is_still_read_and_saved_with() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let id = phone.connected(&hub).await;
    let mut record = phone.record(id);
    for new in ["data", "personId"] {
        record.as_object_mut().unwrap().remove(new).unwrap();
    }
    let item = (format!("hub-{id}"), record.to_string().into_bytes());
    phone.keychain.items.lock().unwrap().extend([item]);
    let app = phone.start();
    assert_eq!(app.until_state(HubState::Connected).await.id, id);
    phone.lock(true);
    assert!(app.hubs.save(id, Name::Chat, "hello").is_err());
    phone.lock(false);
    app.hubs.save(id, Name::Chat, "hello").unwrap();
    app.ends().await;
    let read = phone.start().hubs.read(id, Name::Chat).unwrap();
    assert_eq!(read.as_deref(), Some("hello"));
}

#[tokio::test]
async fn a_hub_asked_quietly_is_never_said_to_be_asked() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let app = phone.start();
    let id = app.connect(&hub).await;
    hub.inside().loses.insert("/api/me");
    app.hubs.check_quietly(id);
    app.until_state(HubState::Unreachable).await;
    let before = hub.times(ME);
    app.hubs.check_quietly(id);
    assert_eq!(app.now().hubs[0].state, HubState::Unreachable);
    hub.until_asked(ME, before + 1).await;
    app.hubs.check(id);
    assert_eq!(app.now().hubs[0].state, HubState::Checking);
}

#[tokio::test]
async fn hubs_are_read_once_the_phone_is_unlocked() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    phone.connected(&hub).await;
    phone.lock(true);
    let app = phone.start();
    assert_eq!(*app.shown.borrow(), None);
    phone.lock(false);
    app.hubs.open();
    app.until_state(HubState::Connected).await;
}

#[tokio::test]
async fn hubs_whose_folder_cant_be_made_are_read_once_it_can() {
    let phone = Phone::new();
    let folder = phone.folder.path().join("hubs");
    std::fs::write(&folder, []).unwrap();
    let app = phone.start();
    assert_eq!(*app.shown.borrow(), None);
    std::fs::remove_file(&folder).unwrap();
    app.hubs.came_forward();
    assert_eq!(app.now().hubs, []);
}

#[test]
fn a_hubs_voices_are_kept_under_what_desk_keeps_them_under() {
    #[derive(serde::Deserialize)]
    struct Case {
        address: String,
        place: Option<String>,
    }
    let cases = include_str!("../../../../src/voice/cases/place_cases.json");
    for Case { address, place } in serde_json::from_str::<Vec<Case>>(cases).unwrap() {
        let at = Url::parse(&address).ok();
        assert_eq!(at.as_ref().and_then(voices_at), place, "{address}");
    }
}

#[tokio::test]
async fn hubs_and_computers_are_kept_apart_and_each_asked_only_its_own() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let app = phone.start();
    let id = app.connect(&hub).await;
    let desk = Desk::new([]);
    let computers = || {
        let saved = Saved::at(phone.folder.path().join("saved"));
        Computers::new(Box::new(phone.keychain.clone()), saved, desk.dial())
    };
    let first = computers();
    let computer = first.pair(&desk.code(), "Phone", |_| {}).await.unwrap();
    assert_eq!(first.shown().borrow().as_ref().map(Vec::len), Some(1));
    assert_eq!(app.now().hubs.len(), 1);

    let places = Places::new(Arc::clone(&first), Arc::clone(&app.hubs));
    let agents = places
        .request(id, "GET", "/api/agents", None)
        .await
        .unwrap();
    assert_eq!(agents.status, 200);
    for (method, target) in [
        ("GET", "/api/me"),
        ("POST", "/api/pair/device/rotate"),
        ("GET", "/api/pair/device/status/K7Q2XM"),
        ("GET", "/api/vault"),
        ("GET", "https://elsewhere.example.com/api/me"),
        ("GET", "/api/desk/conversations/..%2F..%2Fpair"),
        ("POST", "/api/desk/dm/scout/say"),
        ("POST", "/api/desk/dm/scout/stop"),
        ("POST", "/api/desk/dm/scout/stop/1"),
        ("POST", "/api/desk/needs/decide"),
        ("POST", "/api/desk/needs-you/i/answer"),
        ("DELETE", "/api/desk/conversations/scout/messages/1"),
        ("GET", "/ws?agent_id=scout&token=stolen"),
    ] {
        let said = places.request(id, method, target, None).await;
        assert!(said.is_err(), "{method} {target}");
        let gives = Box::new(|_| {});
        let opened = places.open(&Sockets::default(), id, target.into(), gives);
        assert!(opened.is_err(), "{target}");
    }
    assert!(
        places
            .request(computer, "GET", "/api/me", None)
            .await
            .is_err()
    );
    assert_eq!(hub.times("POST /api/pair/device/rotate"), 0);
    while places.pace.lets(Asks::LooksUp) {}
    let looked = places.request(computer, "POST", "/api/desk/voices/lookup", None);
    let looked = looked.await.unwrap();
    assert_eq!(looked.status, 429);
    let refusal: Value = serde_json::from_slice(&looked.body).unwrap();
    assert_eq!(refusal["code"], "too_fast");

    let speaks = |id, chosen| {
        places
            .speaker(id, chosen)
            .map(|speaker| (speaker.id, speaker.place))
    };
    assert_eq!(
        speaks(computer, Some(id)),
        Some((computer, "computer".to_owned()))
    );
    let address = app.now().hubs[0].address.clone();
    for chosen in [None, Some(computer), Some(Uuid::nil())] {
        assert_eq!(speaks(id, chosen), Some((computer, address.clone())));
    }

    app.hubs.disconnect(id).await.unwrap();
    drop(places);
    drop(first);
    let again = computers();
    assert_eq!(again.shown().borrow().as_ref().map(Vec::len), Some(1));
    assert!(phone.kept().contains(&format!("computer-{computer}")));

    let id = app.connect(&hub).await;
    again.remove(computer).unwrap();
    let places = Places::new(again, Arc::clone(&app.hubs));
    assert!(places.speaker(id, Some(computer)).is_none());
    assert_eq!(phone.token(id), hub.inside().token.clone().unwrap());
    assert!(!phone.kept().contains(&format!("computer-{computer}")));
}

#[tokio::test]
async fn a_hubs_socket_is_opened_with_the_token_beside_its_address() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let app = phone.start();
    let id = app.connect(&hub).await;
    let saved = Saved::at(phone.folder.path().join("saved"));
    let desk = Desk::new([]);
    let computers = Computers::new(Box::new(phone.keychain.clone()), saved, desk.dial());
    let places = Places::new(computers, Arc::clone(&app.hubs));
    let sockets = Sockets::default();
    let (gives, mut given) = tokio::sync::mpsc::unbounded_channel();
    let gives = Box::new(move |frame| gives.send(frame).unwrap());
    let socket = places
        .open(&sockets, id, "/ws/desk?rich=tables".into(), gives)
        .unwrap();
    let open = given.recv().await.unwrap();
    assert_eq!(open, Frame::Text(json!({ "type": "open" }).to_string()));
    sockets.send(socket, Frame::Binary(vec![1, 2])).await;
    assert_eq!(given.recv().await, Some(Frame::Binary(vec![1, 2])));
    let asked = hub.inside().asked.last().unwrap().clone();
    assert_eq!(asked.what, "GET /ws/desk?rich=tables");
    assert_eq!(asked.token.as_deref(), Some("secret-token-1"));

    let other_hub = FakeHub::start().await;
    other_hub.inside().standing = "approved";
    app.asks(&other_hub);
    let is_in = |hub: &Hub| hub.state == HubState::Connected;
    let both = app
        .until(|shown| shown.hubs.len() == 2 && shown.hubs.iter().all(is_in))
        .await;
    let (gives, mut others) = tokio::sync::mpsc::unbounded_channel();
    let gives = Box::new(move |frame| gives.send(frame).unwrap());
    let other = places
        .open(&sockets, both.hubs[1].id, "/ws/desk".into(), gives)
        .unwrap();
    assert_eq!(others.recv().await, Some(open));

    app.hubs.disconnect(id).await.unwrap();
    let closes = timeout(Duration::from_secs(5), given.recv()).await;
    let Frame::Text(closes) = closes.expect("it stayed open").unwrap() else {
        panic!("it wasn't closed");
    };
    assert!(closes.contains(r#""type":"close""#), "{closes}");
    sockets.send(other, Frame::Binary(vec![3])).await;
    assert_eq!(others.recv().await, Some(Frame::Binary(vec![3])));
}

#[tokio::test]
async fn a_place_is_reached_without_a_page_and_says_why_it_isnt() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let app = phone.start();
    let id = app.connect(&hub).await;
    let saved = Saved::at(phone.folder.path().join("saved"));
    let desk = Desk::new([]);
    let computers = Computers::new(Box::new(phone.keychain.clone()), saved, desk.dial());
    let computer = computers.pair(&desk.code(), "Phone", |_| {}).await.unwrap();
    let places = Places::new(Arc::clone(&computers), Arc::clone(&app.hubs));
    assert!(places.is_hub(id) && !places.is_hub(computer));
    let why = async |id, target: &str| places.connect(id, target).await.err().map(|e| e.why);

    let mut wire = places.connect(id, "/ws?agent_id=a").await.unwrap();
    wire.says.send("hello".into()).await.unwrap();
    assert_eq!(wire.hears.recv().await.as_deref(), Some("hello"));
    let asked = hub.inside().asked.last().unwrap().clone();
    assert_eq!(asked.token.as_deref(), Some("secret-token-1"));

    assert_eq!(why(id, "/ws?token=stolen").await, Some(Why::Unsendable));
    assert_eq!(why(Uuid::new_v4(), "/ws/desk").await, Some(Why::Refused));
    assert_eq!(why(computer, "/ws/desk").await, Some(Why::Refused));
    let answers = |status| {
        let said = (status, String::new());
        hub.inside().instead.insert("/ws", said);
    };
    for status in [429, 503] {
        answers(status);
        assert_eq!(why(id, "/ws").await, Some(Why::Unknown));
    }
    let looked = hub.times(ME);
    answers(401);
    assert_eq!(why(id, "/ws").await, Some(Why::Refused));
    hub.until_asked(ME, looked + 1).await;

    app.hubs.disconnect(id).await.unwrap();
    assert_eq!(wire.hears.recv().await, None);
}

#[tokio::test]
async fn no_token_is_in_an_address_a_log_or_what_the_page_is_told() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let app = phone.start();
    let mut shown = app.shown.clone();
    let told = tokio::spawn(async move {
        let mut told = String::new();
        while shown.changed().await.is_ok() {
            told += &serde_json::to_string(&*shown.borrow_and_update()).unwrap();
        }
        told
    });
    let id = app.connect(&hub).await;
    hub.inside().loses.insert("/api/me");
    app.hubs.came_forward();
    app.until_state(HubState::Unreachable).await;
    let door = app.hubs.door(id).unwrap();
    let failed = door.request("GET", "/api/me", None).await.err().unwrap();
    app.hubs.disconnect(id).await.unwrap();
    hub.inside().standing = "rejected";
    app.asks(&hub);
    app.until_ended().await;
    drop((app, door));

    let told = timeout(Duration::from_secs(20), told)
        .await
        .unwrap()
        .unwrap();
    assert!(told.contains("Example Works"));
    let logged = String::from_utf8(LOG.0.lock().unwrap().clone()).unwrap();
    assert!(logged.contains("wasn't connected"));
    let ours = logged.lines().filter(|line| line.contains("desk_"));
    let ours: String = ours.collect();
    for said in [&told, &logged, &failed.to_string()] {
        assert!(!said.contains("secret-token"), "{said}");
    }
    assert!(
        !ours.contains("127.0.0.1") && !ours.contains(CODE),
        "{ours}"
    );
    let inside = hub.inside();
    assert!(
        inside
            .asked
            .iter()
            .all(|asked| !asked.what.contains("secret-token"))
    );
}

#[tokio::test]
async fn a_hub_is_reached_over_tls_alone() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let reach = Reach::over_https();
    let token = Token::new("secret-token-1".into()).unwrap();
    let hub = |scheme: &str| Url::parse(&format!("{scheme}://127.0.0.1:{port}")).unwrap();
    let first_byte = async || {
        let (mut stream, _) = listener.accept().await.unwrap();
        stream.read_u8().await.unwrap()
    };
    const HANDSHAKE: u8 = 0x16;

    let door = reach.door(&hub("https"), &token);
    let (asked, first) = tokio::join!(door.request("GET", "/api/me", None), first_byte());
    assert_eq!(
        (asked.err(), first),
        (Some(door::Failed::Unreachable), HANDSHAKE)
    );
    let (opened, first) = tokio::join!(door.socket("/ws"), first_byte());
    assert_eq!(
        (opened.err(), first),
        (Some(door::Failed::Unreachable), HANDSHAKE)
    );

    let plain = reach.door(&hub("http"), &token);
    let refused = timeout(Duration::from_millis(500), async {
        tokio::select! {
            asked = plain.request("GET", "/api/me", None) => asked.err(),
            _ = listener.accept() => None,
        }
    });
    assert_eq!(refused.await.unwrap(), Some(door::Failed::Unreachable));
    let phone = Phone::new();
    let vault = Box::new(phone.keychain.clone());
    let hubs = Hubs::new(vault, &phone.folder.path().join("hubs"));
    hubs.connect(hub("http").as_str(), "A phone");
    let step = hubs.shown().borrow().clone().unwrap().joining.unwrap().step;
    assert_eq!(
        step,
        Step::Ended {
            why: End::NotSecure
        }
    );
}

fn places(phone: &Phone, app: &App) -> Places {
    let saved = Saved::at(phone.folder.path().join("saved"));
    let computers = Computers::new(
        Box::new(phone.keychain.clone()),
        saved,
        Desk::new([]).dial(),
    );
    Places::new(computers, Arc::clone(&app.hubs))
}

const FILES: &str = "/api/agents/a%2Fb/attachments";
const GOES: &str = "/api/agents/a%2Fb/attachments?channel=desk&filename=My+dog.json";

#[tokio::test]
async fn an_attached_file_is_kept_until_its_hub_has_it() {
    let (phone, hub) = (Phone::new(), FakeHub::start().await);
    let app = phone.start();
    let id = app.connect(&hub).await;
    let places = places(&phone, &app);
    let file = Uuid::from_u128(1);
    let goes = || places.upload(id, "a/b", file, ("My dog.json", "application/json"));
    assert_eq!(goes().await.unwrap(), Upload::Gone);
    places
        .keep_file(id, file, br#"{"is":"a dog"}"#.to_vec())
        .unwrap();
    for file in on_disk(&phone) {
        let bytes = std::fs::read(file).unwrap();
        assert!(!bytes.windows(5).any(|bytes| bytes == b"a dog"));
    }

    let later = |answered| Upload::Later {
        answered,
        moved: false,
        words: None,
    };
    let full = Upload::Later {
        answered: true,
        moved: false,
        words: Some("Too many files wait here.".into()),
    };
    let refused = |status, words: Option<&str>| Upload::Refused {
        status,
        words: words.map(str::to_owned),
    };
    for (status, body, what) in [
        (
            413,
            r#"{"error":"a file may be at most 5 MB"}"#,
            refused(413, Some("a file may be at most 5 MB")),
        ),
        (403, "<html>", refused(403, None)),
        (
            404,
            r#"{"error":"no such agent"}"#,
            refused(404, Some("no such agent")),
        ),
        (404, "", Upload::TooOld),
        (405, "", Upload::TooOld),
        (200, "<!doctype html>", Upload::TooOld),
        (401, "{}", later(false)),
        (429, "{}", later(true)),
        (429, r#"{"error":"Too many files wait here."}"#, full),
        (503, r#"{"error":"no artifact store"}"#, later(true)),
        (503, "<html>", later(true)),
        (502, "<html>", later(false)),
        (504, "<html>", later(false)),
        (307, "http://127.0.0.1:1/away", later(false)),
    ] {
        hub.inside().instead.insert(GOES, (status, body.into()));
        assert_eq!(goes().await.unwrap(), what, "{status}");
    }
    let kept = json!({ "artifact_id": "f1", "size": 14 });
    hub.inside().instead.insert(GOES, (201, kept.to_string()));
    hub.inside().loses.insert(GOES);
    assert_eq!(goes().await.unwrap(), later(false));
    hub.inside().loses.clear();
    assert_eq!(goes().await.unwrap(), Upload::Done { file: kept });
    let asked = hub.inside().asked.last().unwrap().clone();
    assert_eq!(asked.what, format!("POST {GOES}"));
    assert_eq!(asked.body, json!({ "is": "a dog" }));
    assert!(asked.token.is_some());

    places.drop_files(id, &[file]).unwrap();
    assert_eq!(places.read_file(id, file).unwrap(), None);
    let nowhere = Uuid::from_u128(9);
    assert!(places.keep_file(nowhere, file, vec![1]).is_err());
}

#[tokio::test]
async fn a_file_kept_elsewhere_is_asked_for_there_once_and_without_the_token() {
    let (phone, hub, store) = (Phone::new(), FakeHub::start().await, FakeHub::start().await);
    let app = phone.start();
    let id = app.connect(&hub).await;
    let places = places(&phone, &app);
    let get = |most| places.file(id, "a/b", "f1", most);
    let at_hub: &str = Box::leak(format!("{FILES}/f1").into_boxed_str());
    hub.inside().instead.insert(at_hub, (200, "a dog".into()));
    let answer = get(5).await.unwrap();
    assert_eq!((answer.status, &answer.body[..]), (200, &b"a dog"[..]));
    assert!(get(4).await.is_err());

    let elsewhere = store.address.join("/kept?signed=1").unwrap();
    hub.inside().instead.insert(at_hub, (307, elsewhere.into()));
    store
        .inside()
        .instead
        .insert("/kept?signed=1", (200, "a dog".into()));
    assert_eq!(&get(5).await.unwrap().body[..], b"a dog");
    let asked = store.inside().asked.last().unwrap().clone();
    assert_eq!(
        (asked.what.as_str(), asked.token),
        ("GET /kept?signed=1", None)
    );

    let again = (307, "/kept?signed=1".to_owned());
    store.inside().instead.insert("/kept?signed=1", again);
    assert_eq!(get(99).await.unwrap().status, 307);
    assert_eq!(store.times("GET /kept"), 2);
    hub.inside()
        .instead
        .insert(at_hub, (307, "ftp://127.0.0.1/kept".into()));
    assert!(get(5).await.is_err());
}

/// The places of `phone`, and a computer it was just paired with.
async fn with_a_computer(phone: &Phone, app: &App) -> (Places, Arc<Desk>, Uuid) {
    let saved = Saved::at(phone.folder.path().join("saved"));
    let desk = Desk::new([]);
    let computers = Computers::new(Box::new(phone.keychain.clone()), saved, desk.dial());
    let paired = computers.pair(&desk.code(), "Phone", |_| {}).await;
    let places = Places::new(computers, Arc::clone(&app.hubs));
    (places, desk, paired.unwrap())
}

#[tokio::test]
async fn a_computer_is_given_a_file_in_pieces_from_where_it_has_it_to_and_gives_it_back() {
    let phone = Phone::new();
    let app = phone.start();
    let (places, desk, id) = with_a_computer(&phone, &app).await;
    let file = Uuid::from_u128(1);
    let bytes: Vec<u8> = (0..700_000).map(|at: u32| at.to_le_bytes()[0]).collect();
    places.keep_file(id, file, bytes.clone()).unwrap();

    let path = format!("/api/desk/dm/a%2Fb/files/{}", segment_of(file));
    let begun = bytes[..300_000].to_vec();
    desk.files.lock().unwrap().insert(path.clone(), begun);
    let goes = || places.upload(id, "a/b", file, ("My dog.png", "image/png"));
    let done = Upload::Done {
        file: json!({ "artifact_id": "f1" }),
    };
    assert_eq!(goes().await.unwrap(), done);
    assert_eq!(
        desk.asked.lock().unwrap().len(),
        4,
        "asked, and three pieces"
    );
    assert!(desk.files.lock().unwrap()[&path] == bytes);
    let hash = ring::digest::digest(&ring::digest::SHA256, &bytes);
    let hash: String = hash.as_ref().iter().map(|b| format!("{b:02x}")).collect();
    assert!(desk.asked.lock().unwrap()[0].contains(&format!("sha256={hash}")));
    assert_eq!(goes().await.unwrap(), done, "again");
    assert_eq!(desk.asked.lock().unwrap().len(), 5);

    let read = async |most| places.file(id, "a/b", &file.to_string(), most).await;
    let answer = read(bytes.len()).await.unwrap();
    assert!(answer.status == 200 && answer.body == bytes);
    assert!(read(bytes.len() - 1).await.is_err());

    places.take_back(id, "a/b", &[file]).await.unwrap();
    assert!(desk.files.lock().unwrap().is_empty());
    assert_eq!(read(9).await.unwrap().status, 404);
}

#[tokio::test]
async fn a_computer_is_given_the_rest_of_a_file_after_the_connection_was_lost() {
    const PIECE: usize = 192 * 1024;
    let phone = Phone::new();
    let app = phone.start();
    let (places, desk, id) = with_a_computer(&phone, &app).await;
    let file = Uuid::from_u128(1);
    let bytes: Vec<u8> = (0..700_000).map(|at: u32| at.to_le_bytes()[0]).collect();
    places.keep_file(id, file, bytes.clone()).unwrap();
    let path = format!("/api/desk/dm/a%2Fb/files/{}", segment_of(file));
    let goes = || places.upload(id, "a/b", file, ("My dog.png", "image/png"));

    *desk.drops_at.lock().unwrap() = Some(2 * PIECE);
    let lost = Upload::Later {
        answered: false,
        moved: true,
        words: None,
    };
    assert_eq!(goes().await.unwrap(), lost);
    assert!(desk.files.lock().unwrap()[&path] == bytes[..2 * PIECE]);

    let done = Upload::Done {
        file: json!({ "artifact_id": "f1" }),
    };
    assert_eq!(goes().await.unwrap(), done);
    assert!(desk.files.lock().unwrap()[&path] == bytes);
    let asked = desk.asked.lock().unwrap();
    let from: Vec<usize> = asked
        .iter()
        .map(|what| what.rsplit_once("&at=").unwrap().1.parse().unwrap())
        .collect();
    assert_eq!(from, [0, 0, PIECE, 0, 2 * PIECE, 3 * PIECE]);
}

fn segment_of(file: Uuid) -> String {
    file.to_string().replace('-', "%2D")
}
