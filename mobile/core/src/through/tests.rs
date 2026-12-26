use std::sync::atomic::{AtomicU32, Ordering};

use desk_mobile_link::testing::Computer as Linked;
use tempfile::TempDir;
use tokio::time::timeout;

use super::*;
use crate::Saved;
use crate::hubs::fake::FakeHub;
use crate::hubs::{HubState, Shown};
use crate::vault::testing::Keychain;

const JOIN: &str = "POST /api/pair/device/join";
const COMPUTER: Uuid = Uuid::from_u128(7);

/// Desk on a computer connected to `hubs`, whose person says `state`.
struct Mac {
    hubs: Vec<(&'static str, Arc<FakeHub>)>,
    /// What Desk says of a workspace it doesn't get this phone in to.
    instead: Vec<(&'static str, &'static str)>,
    state: Mutex<&'static str>,
    /// How long it has the phone wait before asking again.
    wait_secs: Option<u64>,
    /// How Desk's hub refuses, whatever it is asked.
    refuses: Option<(u16, &'static str)>,
    /// How long an answer to "how does it stand" is held.
    held: Duration,
    asked: Mutex<Vec<Value>>,
    /// How many of its next answers are lost.
    loses: AtomicU32,
}

fn answer(status: u16, body: &Value) -> Result<Answer, Failed> {
    Ok(Answer {
        status,
        content_type: None,
        body: body.to_string().into(),
    })
}

impl Mac {
    fn new(hubs: impl IntoIterator<Item = (&'static str, Arc<FakeHub>)>) -> Self {
        Self {
            hubs: hubs.into_iter().collect(),
            instead: Vec::new(),
            state: Mutex::new("allowed"),
            wait_secs: None,
            refuses: None,
            held: Duration::ZERO,
            asked: Mutex::default(),
            loses: AtomicU32::new(0),
        }
    }

    fn says(state: &'static str, hub: &Arc<FakeHub>) -> Arc<Self> {
        let mac = Self::new([("acme", Arc::clone(hub))]);
        *mac.state.lock().unwrap() = state;
        Arc::new(mac)
    }

    fn outcome(&self, wanted: &Value, is_allowed: bool) -> &'static str {
        let id = wanted["id"].as_str().unwrap();
        if let Some((_, said)) = self.instead.iter().find(|(of, _)| *of == id) {
            return said;
        }
        if !is_allowed {
            return "waiting";
        }
        let (_, hub) = self.hubs.iter().find(|(of, _)| *of == id).unwrap();
        assert_eq!(wanted["address"], address(hub));
        let hash = wanted["secret_hash"].as_str().unwrap().to_owned();
        hub.inside().invited.insert(hash);
        "invited"
    }

    fn answers(&self, ask: &Value) -> Result<Answer, Failed> {
        let state = *self.state.lock().unwrap();
        if let Some((status, why)) = self.refuses {
            return answer(status, &json!({ "error": why }));
        }
        if ask["do"] == "cancel" {
            let state = if state == "allowed" { state } else { "gone" };
            return answer(200, &json!({ "step": 2, "state": state, "workspaces": [] }));
        }
        if ask["do"] == "list" {
            let theirs = |(id, hub): &(&str, Arc<FakeHub>)| json!({ "id": id, "name": id.to_uppercase(), "address": address(hub) });
            let all: Vec<Value> = self.hubs.iter().map(theirs).collect();
            return answer(200, &json!({ "workspaces": all }));
        }
        let asked = self.asked.lock().unwrap();
        let connect = asked.iter().find(|ask| ask["do"] == "connect").unwrap();
        assert_eq!(ask["id"], connect["id"]);
        let wanted = connect["workspaces"].as_array().unwrap();
        let of =
            |w: &Value| json!({ "id": w["id"], "outcome": self.outcome(w, state == "allowed") });
        let workspaces: Vec<Value> = wanted.iter().map(of).collect();
        answer(
            200,
            &json!({ "step": 1, "state": state, "wait_secs": self.wait_secs, "workspaces": workspaces }),
        )
    }
}

impl Desk for Mac {
    async fn ask(&self, body: Bytes) -> Result<Answer, Failed> {
        let ask: Value = serde_json::from_slice(&body).unwrap();
        self.asked.lock().unwrap().push(ask.clone());
        sleep(Duration::from_millis(2)).await;
        if ask["do"] == "standing" {
            sleep(self.held).await;
        }
        let said = self.answers(&ask);
        let is_lost = |left: u32| left.checked_sub(1);
        match self
            .loses
            .try_update(Ordering::SeqCst, Ordering::SeqCst, is_lost)
        {
            Ok(_) => Err(Failed::Lost),
            Err(_) => said,
        }
    }
}

fn address(hub: &FakeHub) -> String {
    hub.address.origin().ascii_serialization()
}

struct Phone {
    _folder: TempDir,
    keychain: Keychain,
    hubs: Arc<Hubs>,
    through: Arc<Through>,
    /// Whether the screen was told to stay on, each time.
    screen: Arc<Mutex<Vec<bool>>>,
}

impl Phone {
    fn new() -> Self {
        let folder = tempfile::tempdir().unwrap();
        let keychain = Keychain::default();
        let hubs = FakeHub::hubs(Box::new(keychain.clone()), &folder.path().join("hubs"));
        let saved = Saved::at(folder.path().join("computers").join("saved"));
        let computers =
            Computers::new(Box::new(Keychain::default()), saved, Linked::new([]).dial());
        let screen = Arc::new(Mutex::new(Vec::new()));
        let told = Arc::clone(&screen);
        let awake = Screen::new(move |on| {
            told.lock().unwrap().push(on);
            true
        });
        let through = Through::new(computers, Arc::clone(&hubs), Arc::new(awake));
        Self {
            _folder: folder,
            keychain,
            hubs,
            through,
            screen,
        }
    }

    fn begins(&self, mac: &Arc<Mac>) {
        let phone = "Ada's iPhone".to_owned();
        self.through.begin(Arc::clone(mac), COMPUTER, None, phone);
    }

    async fn until(&self, is: impl Fn(Way) -> bool) -> Passage {
        let mut shown = self.through.shown();
        let found = shown.wait_for(|now| now.as_ref().is_some_and(|now| is(now.way)));
        let found = timeout(Duration::from_secs(20), found).await;
        found
            .expect("it never came to that")
            .unwrap()
            .clone()
            .unwrap()
    }

    async fn over(&self) -> Passage {
        self.until(|way| matches!(way, Way::Over | Way::Ended { .. }))
            .await
    }

    async fn goes(&self, mac: &Arc<Mac>) -> Passage {
        self.begins(mac);
        self.over().await
    }

    async fn until_hubs(&self, is: impl Fn(&Shown) -> bool) -> Shown {
        let mut shown = self.hubs.shown();
        let found = shown.wait_for(|now| now.as_ref().is_some_and(&is));
        let found = timeout(Duration::from_secs(20), found).await;
        found
            .expect("the hubs never were so")
            .unwrap()
            .clone()
            .unwrap()
    }

    async fn until_connected(&self, count: usize) -> Shown {
        self.until_hubs(|shown| {
            let hubs = &shown.hubs;
            hubs.len() == count && hubs.iter().all(|hub| hub.state == HubState::Connected)
        })
        .await
    }
}

async fn hub() -> Arc<FakeHub> {
    Arc::new(FakeHub::start().await)
}

fn fates(passage: &Passage) -> Vec<(&str, Fate)> {
    let all = passage.workspaces.iter();
    all.map(|one| (one.id.as_str(), one.fate)).collect()
}

fn bodies(hub: &FakeHub) -> Vec<Value> {
    let inside = hub.inside();
    let joins = inside.asked.iter().filter(|asked| asked.what == JOIN);
    joins.map(|asked| asked.body.clone()).collect()
}

#[tokio::test]
async fn each_workspace_comes_to_its_own_end() {
    let phone = Phone::new();
    let (acme, globex, old) = (hub().await, hub().await, hub().await);
    let one = Arc::new(Mac::new([("acme", Arc::clone(&acme))]));
    assert_eq!(fates(&phone.goes(&one).await), [("acme", Fate::Connected)]);
    phone.until_connected(1).await;

    let mut all = Mac::new([
        ("acme", Arc::clone(&acme)),
        ("globex", Arc::clone(&globex)),
        ("old", Arc::clone(&old)),
    ]);
    all.instead = vec![("old", "too_old_to_name")];
    let all = Arc::new(all);
    let offers = phone.through.offers_of(&*all).await.unwrap();
    let has: Vec<_> = offers.iter().map(|o| (&*o.name, o.connected)).collect();
    assert_eq!(has, [("ACME", true), ("GLOBEX", false), ("OLD", false)]);

    // What it has isn't asked for again.
    let over = phone.goes(&all).await;
    assert_eq!(over.way, Way::Over);
    assert_eq!(
        fates(&over),
        [("globex", Fate::Connected), ("old", Fate::SignInThere)]
    );
    let shown = phone.until_connected(2).await;
    let person = shown.hubs[1].person.as_deref();
    assert_eq!((person, &shown.joining), (Some("Ada Example"), &None));
    assert_eq!((acme.times(JOIN), old.times(JOIN)), (1, 0));

    // Only the workspace is told the secret, and no one the token.
    let joined = &bodies(&globex)[0];
    assert_eq!(joined["device_name"], "Ada's iPhone");
    let secret = joined["secret"].as_str().unwrap();
    let told = format!("{:?}", all.asked.lock().unwrap());
    let page = serde_json::to_string(&(&over, &shown)).unwrap();
    let kept = format!("{:?}", phone.keychain.items.lock().unwrap());
    for heard in [&told, &page, &kept] {
        assert!(!heard.contains(secret));
    }
    for heard in [&told, &page] {
        assert!(!heard.contains("secret-token"));
    }
}

#[tokio::test]
async fn a_lost_answer_is_asked_for_again_as_the_same_phone() {
    let (phone, acme) = (Phone::new(), hub().await);
    let mac = Mac::says("allowed", &acme);
    mac.loses.store(1, Ordering::SeqCst);
    acme.inside().loses.insert("/api/pair/device/join");
    phone.begins(&mac);
    acme.until_asked(JOIN, 1).await;
    acme.inside().loses.clear();
    assert_eq!(fates(&phone.over().await), [("acme", Fate::Connected)]);
    phone.until_connected(1).await;
    let bodies = bodies(&acme);
    assert!(bodies.len() > 1);
    assert!(bodies.iter().all(|body| *body == bodies[0]));
}

#[tokio::test]
async fn a_hub_whose_copies_differ_is_asked_until_one_knows_how() {
    let (phone, acme) = (Phone::new(), hub().await);
    let older = (404, String::new());
    acme.inside().instead.insert("/api/pair/device/join", older);
    phone.begins(&Mac::says("allowed", &acme));
    acme.until_asked(JOIN, 2).await;
    acme.inside().instead.clear();
    assert_eq!(fates(&phone.over().await), [("acme", Fate::Connected)]);
}

#[tokio::test]
async fn what_a_hub_answers_says_what_came_of_joining() {
    let elsewhere = hub().await;
    let place = format!("{}/api/pair/device/join", address(&elsewhere));
    for (status, body, fate) in [
        (307, place, Fate::SignInThere),
        (
            403,
            json!({ "error": "off" }).to_string(),
            Fate::SignInThere,
        ),
        (
            409,
            json!({ "error": "too_many" }).to_string(),
            Fate::TooMany,
        ),
        (
            403,
            json!({ "error": "admins_only" }).to_string(),
            Fate::AdminsOnly,
        ),
        (
            403,
            json!({ "error": "suspended" }).to_string(),
            Fate::Suspended,
        ),
        (
            403,
            json!({ "error": "not_invited" }).to_string(),
            Fate::Late,
        ),
        (200, json!({ "token": "" }).to_string(), Fate::SignInThere),
        (404, String::new(), Fate::SignInThere),
        (429, String::new(), Fate::Limited),
        (503, String::new(), Fate::Unreachable),
    ] {
        let (phone, acme) = (Phone::new(), hub().await);
        let instead = (status, body);
        acme.inside()
            .instead
            .insert("/api/pair/device/join", instead);
        let over = phone.goes(&Mac::says("allowed", &acme)).await;
        assert_eq!(fates(&over), [("acme", fate)], "{status}");
        assert!(phone.until_hubs(|_| true).await.hubs.is_empty());
    }
    assert_eq!(elsewhere.inside().asked.len(), 0);
}

#[tokio::test]
async fn without_a_yes_no_workspace_is_joined() {
    for (state, why) in [
        ("declined", Stopped::Declined),
        ("open", Stopped::Open),
        ("wait", Stopped::Wait),
        ("often", Stopped::Often),
        ("failed", Stopped::Failed),
        ("late", Stopped::Late),
        ("gone", Stopped::Late),
    ] {
        let (phone, acme) = (Phone::new(), hub().await);
        let ended = phone.goes(&Mac::says(state, &acme)).await;
        assert_eq!(ended.way, Way::Ended { why }, "{state}");
        assert_eq!(acme.inside().asked.len(), 0);
    }
}

#[tokio::test]
async fn how_long_to_wait_is_said() {
    let (phone, acme) = (Phone::new(), hub().await);
    let mut mac = Mac::new([("acme", acme)]);
    (mac.state, mac.wait_secs) = (Mutex::new("wait"), Some(20));
    let ended = phone.goes(&Arc::new(mac)).await;
    assert_eq!(ended.wait_secs, Some(20));
}

#[tokio::test]
async fn a_computer_that_cannot_be_asked_says_why() {
    for (status, error, why) in [
        (404, "", Stopped::DeskOld),
        (405, "", Stopped::DeskOld),
        (403, "phone_not_allowed", Stopped::DeskOld),
        (403, "another", Stopped::Failed),
        (409, "desk_old", Stopped::DeskOld),
        (409, "desk_closed", Stopped::DeskClosed),
        (409, "another", Stopped::DeskClosed),
    ] {
        let mut mac = Mac::new([]);
        mac.refuses = Some((status, error));
        let ended = Phone::new().goes(&Arc::new(mac)).await;
        assert_eq!(ended.way, Way::Ended { why }, "{status} {error}");
    }
}

#[tokio::test]
async fn the_screen_stays_on_while_the_computer_is_asked() {
    let (phone, acme) = (Phone::new(), hub().await);
    let mac = Mac::says("asking", &acme);
    phone.begins(&mac);
    phone.until(|way| way == Way::Asking).await;
    assert_eq!(*phone.screen.lock().unwrap(), [true]);
    *mac.state.lock().unwrap() = "allowed";
    phone.over().await;
    while Arc::strong_count(&mac) > 1 {
        sleep(Duration::from_millis(2)).await;
    }
    assert_eq!(*phone.screen.lock().unwrap(), [true, false]);
}

#[tokio::test]
async fn one_left_before_the_yes_is_taken_back_at_once() {
    let (phone, acme) = (Phone::new(), hub().await);
    let mut mac = Mac::new([("acme", Arc::clone(&acme))]);
    (mac.state, mac.held) = (Mutex::new("asking"), Duration::from_secs(60));
    let mac = Arc::new(mac);
    phone.begins(&mac);
    phone.until(|way| way == Way::Asking).await;
    while mac.asked.lock().unwrap().last().unwrap()["do"] != "standing" {
        sleep(Duration::from_millis(2)).await;
    }
    phone.through.leave();
    assert_eq!(*phone.through.shown().borrow(), None);
    let done = async {
        while Arc::strong_count(&mac) > 1 {
            sleep(Duration::from_millis(2)).await;
        }
    };
    let done = timeout(Duration::from_secs(10), done).await;
    done.expect("Desk's answer was waited for");
    {
        let asked = mac.asked.lock().unwrap();
        let connect = asked.iter().find(|ask| ask["do"] == "connect").unwrap();
        let taken_back = json!({ "do": "cancel", "id": connect["id"] });
        assert_eq!(asked.last(), Some(&taken_back));
    }
    *mac.state.lock().unwrap() = "allowed";
    assert_eq!(acme.inside().asked.len(), 0);
}

#[tokio::test]
async fn a_hub_that_let_this_phone_go_takes_its_old_place() {
    let (phone, acme) = (Phone::new(), hub().await);
    let mac = Mac::says("allowed", &acme);
    phone.goes(&mac).await;
    let before = phone.until_connected(1).await.hubs[0].id;
    acme.inside().token = None;
    acme.inside().previous = None;
    phone.hubs.came_forward();
    phone
        .until_hubs(|shown| shown.hubs[0].state == HubState::SignedOut)
        .await;
    mac.asked.lock().unwrap().clear();
    assert_eq!(fates(&phone.goes(&mac).await), [("acme", Fate::Connected)]);
    assert_eq!(phone.until_connected(1).await.hubs[0].id, before);
    let bodies = bodies(&acme);
    assert_eq!(bodies[0]["client_id"], bodies[1]["client_id"]);
    assert_ne!(bodies[0]["secret"], bodies[1]["secret"]);
}

#[tokio::test]
async fn a_token_that_cannot_be_kept_yet_is_not_asked_for() {
    let (phone, acme) = (Phone::new(), hub().await);
    let mac = Mac::says("asking", &acme);
    phone.begins(&mac);
    phone.until(|way| way == Way::Asking).await;
    phone.keychain.locked.store(true, Ordering::SeqCst);
    *mac.state.lock().unwrap() = "allowed";
    phone.until(|way| way == Way::Joining).await;
    sleep(Duration::from_millis(100)).await;
    assert_eq!(acme.times(JOIN), 0);
    phone.keychain.locked.store(false, Ordering::SeqCst);
    assert_eq!(fates(&phone.over().await), [("acme", Fate::Connected)]);
}
