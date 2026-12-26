use std::sync::atomic::{AtomicBool, AtomicU16, AtomicUsize, Ordering};

use tokio::sync::{Semaphore, mpsc};

use super::*;
use crate::hub_io::tests::hub;
use crate::paired::tests::{account, paired};

const CALL: &str = "0f0e0d0c-0b0a-4909-8807-0605040302aa";

/// What was posted: the workspace, its address, the path and the body.
type Posted = (String, String, &'static str, Value);

struct Fake {
    workspaces: Mutex<Result<Vec<Workspace>, String>>,
    /// The person's answer, given once `click` has a permit.
    yes: AtomicBool,
    click: Semaphore,
    asked: Mutex<Vec<String>>,
    told: Mutex<Vec<String>>,
    /// Why the person can't be asked, when they can't.
    cannot: Mutex<Option<NotAsked>>,
    /// What a path answers instead of `status`.
    instead: Mutex<HashMap<&'static str, u16>>,
    posted: Mutex<Vec<Posted>>,
    status: AtomicU16,
    /// Why no post reaches a workspace, when none does.
    fails: Mutex<Option<fn() -> Failure>>,
    /// Held while the workspaces are slow to answer an end.
    slow: tokio::sync::Mutex<()>,
    polls: tokio::sync::Mutex<mpsc::UnboundedReceiver<String>>,
    answers: mpsc::UnboundedSender<(String, Value)>,
    open: AtomicUsize,
}

impl Ends for Arc<Fake> {
    async fn take(&self) -> Result<Answer, Unanswered> {
        match self.polls.lock().await.recv().await {
            Some(body) => Ok(Answer {
                status: 200,
                content_type: None,
                body,
            }),
            None => std::future::pending().await,
        }
    }

    async fn answer(&self, id: &str, body: Vec<u8>) -> Result<Answer, Unanswered> {
        let body = serde_json::from_slice(&body).unwrap();
        self.answers.send((id.to_string(), body)).unwrap();
        Ok(Answer {
            status: 200,
            content_type: None,
            body: String::new(),
        })
    }

    async fn workspaces(&self) -> Result<Vec<Workspace>, String> {
        self.workspaces.lock().unwrap().clone()
    }

    async fn known_by(&self, address: &str) -> Option<String> {
        Some(format!("desk at {address}"))
    }

    async fn tell(&self, said: String) {
        self.told.lock().unwrap().push(said);
    }

    async fn allow(&self, question: String) -> Result<bool, NotAsked> {
        if let Some(why) = self.cannot.lock().unwrap().clone() {
            return Err(why);
        }
        if self.open.fetch_add(1, Ordering::SeqCst) > 0 {
            return Err(NotAsked::Open);
        }
        self.asked.lock().unwrap().push(question);
        self.click.acquire().await.unwrap().forget();
        self.open.store(0, Ordering::SeqCst);
        Ok(self.yes.load(Ordering::SeqCst))
    }
}

impl Posts for Arc<Fake> {
    async fn post(
        &self,
        id: &str,
        address: &str,
        path: &'static str,
        body: Value,
    ) -> Result<(u16, Value), Failure> {
        self.posted
            .lock()
            .unwrap()
            .push((id.into(), address.into(), path, body));
        if path == END {
            drop(self.slow.lock().await);
        }
        if let Some(why) = *self.fails.lock().unwrap() {
            return Err(why());
        }
        let instead = self.instead.lock().unwrap().get(path).copied();
        let status = instead.unwrap_or_else(|| self.status.load(Ordering::SeqCst));
        Ok((status, json!({})))
    }
}

struct World {
    ends: Arc<Fake>,
    courier: Arc<Courier<Arc<Fake>>>,
    polls: mpsc::UnboundedSender<String>,
    answers: mpsc::UnboundedReceiver<(String, Value)>,
    _dir: tempfile::TempDir,
}

fn workspace(id: &str, name: &str) -> Workspace {
    Workspace {
        id: id.into(),
        name: name.into(),
        address: format!("https://{id}.example"),
    }
}

fn world(yes: bool) -> World {
    let dir = tempfile::tempdir().unwrap();
    let (polls, polled) = mpsc::unbounded_channel();
    let (answered, answers) = mpsc::unbounded_channel();
    let ours = vec![workspace("acme", "Acme"), workspace("globex", "Globex")];
    let ends = Arc::new(Fake {
        workspaces: Mutex::new(Ok(ours)),
        yes: AtomicBool::new(yes),
        click: Semaphore::new(0),
        asked: Mutex::default(),
        told: Mutex::default(),
        cannot: Mutex::default(),
        instead: Mutex::default(),
        posted: Mutex::default(),
        status: AtomicU16::new(200),
        fails: Mutex::default(),
        slow: tokio::sync::Mutex::default(),
        polls: tokio::sync::Mutex::new(polled),
        answers: answered,
        open: AtomicUsize::new(0),
    });
    let courier = Arc::new(Courier::new(Arc::clone(&ends), &Paths::at(dir.path())));
    World {
        ends,
        courier,
        polls,
        answers,
        _dir: dir,
    }
}

fn phone(name: &str) -> Phone {
    Phone {
        id: format!("id-{name}"),
        name: format!("{name}'s iPhone"),
        key: format!("key-{name}"),
    }
}

fn wanted(id: &str) -> Wanted {
    Wanted {
        id: id.into(),
        address: format!("https://{id}.example"),
        secret_hash: format!("hash-{id}"),
    }
}

impl World {
    /// How `request` of `of` stands once nothing in it waits.
    async fn settled(&self, of: &str, request: &str) -> Standing {
        let key = (format!("id-{of}"), request.to_string());
        let mut seen = 0;
        loop {
            let standing = self.courier.standing(key.clone(), seen).await;
            seen = standing.step;
            let waits = |o: &Of| o.outcome == Outcome::Waiting;
            let over = match standing.state {
                State::Asking => false,
                State::Allowed => !standing.workspaces.iter().any(waits),
                _ => true,
            };
            if over {
                return standing;
            }
        }
    }

    fn posted(&self) -> Vec<Posted> {
        self.ends.posted.lock().unwrap().clone()
    }

    fn asked(&self) -> Vec<String> {
        self.ends.asked.lock().unwrap().clone()
    }

    fn told(&self) -> Vec<String> {
        self.ends.told.lock().unwrap().clone()
    }

    async fn until_asked(&self, times: usize) {
        while self.asked().len() < times {
            tokio::task::yield_now().await;
        }
    }

    /// `of` let in to `ids`, by the person's yes.
    async fn let_in(&self, of: &str, ids: &[&str]) {
        self.ends.click.add_permits(1);
        let wants = ids.iter().map(|id| wanted(id)).collect();
        self.courier.connect(phone(of), "r1".into(), wants);
        self.settled(of, "r1").await;
    }

    fn posts_to(&self, path: &str) -> Vec<Posted> {
        let mut posted = self.posted();
        posted.retain(|p| p.2 == path);
        posted
    }
}

fn outcomes(standing: &Standing) -> Vec<(&str, Outcome)> {
    standing
        .workspaces
        .iter()
        .map(|w| (w.id.as_str(), w.outcome))
        .collect()
}

#[tokio::test(start_paused = true)]
async fn one_yes_invites_the_phone_to_each_workspace() {
    let w = world(true);
    w.ends.click.add_permits(1);
    let wants = vec![wanted("acme"), wanted("globex")];
    let begun = w.courier.connect(phone("Sam"), "r1".into(), wants.clone());
    assert_eq!(begun.state, State::Asking);
    let done = w.settled("Sam", "r1").await;
    assert_eq!(done.state, State::Allowed);
    assert_eq!(
        outcomes(&done),
        [("acme", Outcome::Invited), ("globex", Outcome::Invited)]
    );
    assert_eq!(
        w.asked(),
        [
            "Let Sam's iPhone connect to Acme (acme.example) and Globex (globex.example)?\n\n\
             Only if you are doing this now. It will be signed in there as you."
        ]
    );
    let mut posted = w.posted();
    posted.sort_by(|a, b| a.0.cmp(&b.0));
    let [acme, globex] = posted.as_slice() else {
        panic!("{posted:?}");
    };
    assert_eq!(
        (acme.0.as_str(), acme.1.as_str(), acme.2),
        ("acme", "https://acme.example", VOUCH)
    );
    assert_eq!(acme.3["secret_hash"], "hash-acme");
    assert_eq!(acme.3["client_id"], "desk at https://acme.example");
    assert_eq!(acme.3["for"].as_str().unwrap().len(), 64);
    assert_ne!(acme.3["for"], globex.3["for"]);
    // Sent again, it is the same request: nobody is asked twice.
    w.courier.connect(phone("Sam"), "r1".into(), wants);
    assert_eq!(w.settled("Sam", "r1").await, done);
    assert_eq!((w.asked().len(), w.posted().len()), (1, 2));
}

#[tokio::test(start_paused = true)]
async fn a_no_tells_no_workspace() {
    let w = world(false);
    w.ends.click.add_permits(1);
    w.courier
        .connect(phone("Sam"), "r1".into(), vec![wanted("acme")]);
    assert_eq!(w.settled("Sam", "r1").await.state, State::Declined);
    assert!(w.posted().is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_late_yes_tells_no_workspace() {
    let w = world(true);
    w.courier
        .connect(phone("Sam"), "r1".into(), vec![wanted("acme")]);
    tokio::time::sleep(STANDS_FOR).await;
    w.ends.click.add_permits(1);
    assert_eq!(w.settled("Sam", "r1").await.state, State::Late);
    assert!(w.posted().is_empty());
    while w.told().is_empty() {
        tokio::task::yield_now().await;
    }
    assert_eq!(
        w.told(),
        [
            "Nothing was connected.\n\nSam's iPhone had stopped asking. \
             To connect it, ask again on the phone."
        ]
    );
}

#[tokio::test(start_paused = true)]
async fn a_yes_to_a_request_given_up_tells_no_workspace() {
    let w = world(true);
    let key = |request: &str| ("id-Sam".to_string(), request.to_string());
    let wants = || vec![wanted("acme")];
    w.courier.connect(phone("Sam"), "r1".into(), wants());
    w.until_asked(1).await;
    assert_eq!(w.courier.cancel(key("r1")).state, State::Gone);
    w.courier.connect(phone("Sam"), "r2".into(), wants());
    assert_eq!(w.settled("Sam", "r2").await.state, State::Open);
    w.ends.click.add_permits(1);
    while w.told().is_empty() {
        tokio::task::yield_now().await;
    }
    // Given up before it came.
    assert_eq!(w.courier.cancel(key("r3")).state, State::Gone);
    let came = w.courier.connect(phone("Sam"), "r3".into(), wants());
    assert_eq!(came.state, State::Gone);
    assert_eq!((w.asked().len(), w.posted().len()), (1, 0));

    // One answered goes on.
    w.ends.click.add_permits(1);
    w.courier.connect(phone("Sam"), "r4".into(), wants());
    w.settled("Sam", "r4").await;
    assert_eq!(w.courier.cancel(key("r4")).state, State::Allowed);
    assert_eq!((w.told().len(), w.posted().len()), (1, 1));
}

#[tokio::test(start_paused = true)]
async fn a_phone_that_went_while_the_person_was_asked_is_not_let_in() {
    let w = world(true);
    w.courier
        .connect(phone("Sam"), "r1".into(), vec![wanted("acme")]);
    w.until_asked(1).await;
    *w.courier.paired.lock().unwrap() = Some(vec!["key-Ash".into()]);
    w.ends.click.add_permits(1);
    assert_eq!(w.settled("Sam", "r1").await.state, State::Gone);
    assert!(w.posted().is_empty());
}

#[tokio::test(start_paused = true)]
async fn why_the_person_was_not_asked() {
    let w = world(true);
    for (why, state, wait) in [
        (NotAsked::Open, State::Open, None),
        (
            NotAsked::Wait(Duration::from_millis(19_200)),
            State::Wait,
            Some(20),
        ),
        (NotAsked::Failed("why".into()), State::Failed, None),
    ] {
        *w.ends.cannot.lock().unwrap() = Some(why);
        let request = format!("{state:?}");
        w.courier
            .connect(phone("Sam"), request.clone(), vec![wanted("acme")]);
        let done = w.settled("Sam", &request).await;
        assert_eq!((done.state, done.wait_secs), (state, wait));
    }
    assert!(w.posted().is_empty() && w.told().is_empty());
}

#[tokio::test(start_paused = true)]
async fn one_phones_requests_leave_room_for_anothers() {
    let w = world(true);
    let ask = |of: &str, n: usize| {
        let wants = vec![wanted("initech")];
        w.courier.connect(phone(of), format!("r{n}"), wants)
    };
    for n in 0..MOST_REQUESTS {
        assert_eq!(ask("Sam", n).state, State::Asking);
    }
    tokio::time::sleep(Duration::from_secs(60)).await;
    let more = ask("Sam", 90);
    assert_eq!((more.state, more.wait_secs), (State::Often, Some(240)));
    assert_eq!(ask("Ash", 0).state, State::Asking);
    tokio::time::sleep(Duration::from_secs(240)).await;
    assert_eq!(ask("Sam", 91).state, State::Asking);
}

#[tokio::test(start_paused = true)]
async fn a_workspace_named_twice_is_one() {
    let w = world(true);
    w.let_in("Sam", &["acme", "acme"]).await;
    let done = w.settled("Sam", "r1").await;
    assert_eq!(outcomes(&done), [("acme", Outcome::Invited)]);
    assert!(w.asked()[0].starts_with("Let Sam's iPhone connect to Acme (acme.example)?"));
    assert_eq!(w.posted().len(), 1);
}

#[test]
fn a_workspaces_name_is_shown_on_one_line() {
    let named = workspace("acme", "Ac\u{202E}me\n\n Only\u{200B}\tthis");
    let asked = question("Sam's iPhone", &[named]);
    assert!(asked.starts_with("Let Sam's iPhone connect to Acme Only this (acme.example)?"));
}

#[tokio::test(start_paused = true)]
async fn only_desks_own_workspaces_at_their_addresses_are_told() {
    let w = world(true);
    w.ends.click.add_permits(1);
    let elsewhere = Wanted {
        address: "https://elsewhere.example".into(),
        ..wanted("acme")
    };
    let wants = vec![elsewhere, wanted("initech"), wanted("globex")];
    w.courier.connect(phone("Sam"), "r1".into(), wants);
    let done = w.settled("Sam", "r1").await;
    assert_eq!(
        outcomes(&done),
        [
            ("acme", Outcome::Changed),
            ("initech", Outcome::Changed),
            ("globex", Outcome::Invited)
        ]
    );
    let told: Vec<_> = w.posted().into_iter().map(|p| p.1).collect();
    assert_eq!(told, ["https://globex.example"]);
    assert!(!w.asked()[0].contains("elsewhere"));

    // With none of them Desk's, nobody is asked.
    w.courier
        .connect(phone("Sam"), "r2".into(), vec![wanted("initech")]);
    let done = w.settled("Sam", "r2").await;
    assert_eq!(outcomes(&done), [("initech", Outcome::Changed)]);
    assert_eq!(w.asked().len(), 1);
}

#[tokio::test(start_paused = true)]
async fn two_phones_at_once_are_not_one_question() {
    let w = world(true);
    w.courier
        .connect(phone("Sam"), "r1".into(), vec![wanted("acme")]);
    w.until_asked(1).await;
    w.courier
        .connect(phone("Ash"), "r1".into(), vec![wanted("globex")]);
    assert_eq!(w.settled("Ash", "r1").await.state, State::Open);
    // Neither can see the other's request.
    let other = ("id-Ash".to_string(), "r2".to_string());
    assert_eq!(w.courier.standing(other, 0).await, Standing::gone());
    w.ends.click.add_permits(1);
    assert_eq!(w.settled("Sam", "r1").await.state, State::Allowed);
    assert_eq!(w.posted().len(), 1);
}

#[test]
fn a_workspaces_answer_has_one_outcome() {
    for (status, error, outcome) in [
        (200, "", Outcome::Invited),
        (401, "", Outcome::SignedOut),
        (404, "", Outcome::Old),
        (405, "", Outcome::Old),
        (429, "", Outcome::Limited),
        (503, "off", Outcome::Unreachable),
        (403, "off", Outcome::Off),
        (403, "admins_only", Outcome::AdminsOnly),
        (403, "suspended", Outcome::Suspended),
        (409, "too_many", Outcome::TooMany),
        (302, "", Outcome::Refused),
        (403, "", Outcome::Refused),
    ] {
        let body = json!({ "error": error });
        assert_eq!(Outcome::of(status, &body), outcome, "{status} {error}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_removed_phone_is_signed_out_of_what_desk_let_it_in_to() {
    let w = world(true);
    w.ends.click.add_permits(1);
    w.courier
        .connect(phone("Sam"), "r1".into(), vec![wanted("acme")]);
    w.settled("Sam", "r1").await;
    let known_as = w.posted()[0].3["for"].clone();
    tokio::time::sleep(INVITED_FOR).await;

    w.courier.end_gone(&["key-Sam".into()]).await;
    assert_eq!(w.posted().len(), 1);

    // Until the workspace has said so, it is tried again, but not at once.
    w.ends.status.store(503, Ordering::SeqCst);
    w.courier.end_gone(&[]).await;
    w.courier.end_gone(&[]).await;
    assert_eq!(w.posted().len(), 2);
    tokio::time::sleep(END_AGAIN).await;
    w.ends.status.store(200, Ordering::SeqCst);
    w.courier.end_gone(&[]).await;
    let ended = w.posted()[2].clone();
    assert_eq!((ended.0.as_str(), ended.2), ("acme", END));
    assert_eq!(ended.3, json!({ "for": known_as }));
    tokio::time::sleep(END_AGAIN).await;
    w.courier.end_gone(&[]).await;
    assert_eq!(w.posted().len(), 3);
}

#[tokio::test(start_paused = true)]
async fn a_phones_end_is_over_once_no_invitation_is_open() {
    let w = world(true);
    w.let_in("Sam", &["acme"]).await;
    for (times, left) in [(1, 1), (2, 0), (2, 0)] {
        w.courier.end_gone(&[]).await;
        assert_eq!(w.posts_to(END).len(), times);
        assert_eq!(w.courier.kept.read().unwrap().len(), left);
        tokio::time::sleep(END_AGAIN).await;
    }
}

#[tokio::test(start_paused = true)]
async fn a_phone_invited_again_while_its_end_is_under_way() {
    let w = world(true);
    w.let_in("Sam", &["acme"]).await;
    tokio::time::sleep(INVITED_FOR).await;
    let invites = async {
        let slow = w.ends.slow.lock().await;
        while w.posts_to(END).is_empty() {
            tokio::task::yield_now().await;
        }
        let acme = workspace("acme", "Acme");
        let outcome = w.courier.invite(&phone("Sam"), &acme, "hash").await;
        assert_eq!(outcome, Outcome::Invited);
        drop(slow);
    };
    tokio::join!(invites, w.courier.end_gone(&[]));
    assert_eq!(w.courier.kept.read().unwrap().len(), 1);
    tokio::time::sleep(END_AGAIN).await;
    w.courier.end_gone(&[]).await;
    assert_eq!(w.posts_to(END).len(), 2);
    assert!(w.courier.kept.read().unwrap().is_empty());
}

#[tokio::test(start_paused = true)]
async fn requests_given_up_are_kept_only_for_so_long() {
    let w = world(true);
    let given_up = |n: usize| w.courier.cancel(("id-Sam".into(), format!("r{n}")));
    for n in 0..MOST_REQUESTS + 3 {
        assert_eq!(given_up(n).state, State::Gone);
    }
    let kept = || w.courier.requests.lock().unwrap().len();
    assert_eq!(kept(), MOST_REQUESTS);
    tokio::time::sleep(STANDS_FOR).await;
    given_up(0);
    assert_eq!(kept(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_workspace_that_cannot_be_told_is_said_once_in_the_end() {
    let w = world(true);
    w.let_in("Sam", &["acme"]).await;
    w.ends.status.store(404, Ordering::SeqCst);
    for _ in 0..MOST_TRIES + 3 {
        w.courier.end_gone(&[]).await;
        tokio::time::sleep(END_AGAIN).await;
    }
    assert_eq!(w.posts_to(END).len(), MOST_TRIES as usize);
    let given_up = w.courier.kept.given_up().unwrap();
    let said: Vec<_> = given_up
        .iter()
        .map(|k| (&*k.workspace_name, &*k.address, &*k.phone_name))
        .collect();
    assert_eq!(said, [("Acme", "https://acme.example", "Sam's iPhone")]);
    assert!(w.courier.kept.given_up().unwrap().is_empty());
}

#[tokio::test(start_paused = true)]
async fn leaving_a_workspace_ends_its_phones_first() {
    for (ends, own, left) in [
        (200, 200, None),
        (401, 200, None),
        (401, 401, Some(vec!["Sam's iPhone".to_string()])),
        (200, 401, None),
        (503, 503, Some(vec!["Sam's iPhone".to_string()])),
        (200, 503, Some(vec![])),
    ] {
        let w = world(true);
        w.let_in("Sam", &["acme", "globex"]).await;
        w.ends.posted.lock().unwrap().clear();
        let instead = HashMap::from([(END, ends), (REVOKE_SELF, own)]);
        *w.ends.instead.lock().unwrap() = instead;
        let at = "https://acme.example";
        let untold = left_with(&w.ends, &w.courier.kept, "acme", at).await;
        assert_eq!(untold, left, "{ends} {own}");
        let asked: Vec<_> = w.posted().into_iter().map(|p| (p.0, p.2)).collect();
        let acme = || "acme".to_string();
        assert_eq!(asked, [(acme(), END), (acme(), REVOKE_SELF)]);
        let kept = w.courier.kept.read().unwrap();
        assert_eq!((kept.len(), &*kept[0].workspace), (1, "globex"));
    }
}

#[tokio::test(start_paused = true)]
async fn leaving_a_workspace_that_cannot_be_reached() {
    let w = world(true);
    for of in ["Sam", "Ash"] {
        w.let_in(of, &["acme"]).await;
    }
    w.ends.posted.lock().unwrap().clear();
    *w.ends.fails.lock().unwrap() = Some(|| Failure::Unreachable("no route".into()));
    let left = left_with(&w.ends, &w.courier.kept, "acme", "https://acme.example").await;
    let phones = ["Sam's iPhone", "Ash's iPhone"].map(String::from);
    assert_eq!(left, Some(phones.to_vec()));
    assert_eq!(w.posted().len(), 1);
    assert!(w.courier.kept.read().unwrap().is_empty());
}

#[tokio::test(start_paused = true)]
async fn leaving_a_workspace_signed_out_of_before() {
    let w = world(true);
    w.ends.status.store(401, Ordering::SeqCst);
    let left = left_with(&w.ends, &w.courier.kept, "acme", "https://acme.example");
    assert_eq!(left.await, None);
}

#[tokio::test(start_paused = true)]
async fn a_list_that_cannot_be_read_forgets_no_phone() {
    let w = world(true);
    w.ends.click.add_permits(1);
    w.courier
        .connect(phone("Sam"), "r1".into(), vec![wanted("acme")]);
    w.settled("Sam", "r1").await;
    *w.ends.fails.lock().unwrap() = Some(|| Failure::Unknown);
    *w.ends.workspaces.lock().unwrap() = Err("locked".into());
    w.courier.end_gone(&[]).await;
    assert_eq!(w.courier.kept.read().unwrap().len(), 1);
    *w.ends.workspaces.lock().unwrap() = Ok(Vec::new());
    tokio::time::sleep(END_AGAIN).await;
    w.courier.end_gone(&[]).await;
    assert!(w.courier.kept.read().unwrap().is_empty());
}

#[tokio::test(start_paused = true)]
async fn an_ask_is_answered_through_this_computers_hub() {
    let mut w = world(true);
    let (stop, stopped) = watch::channel(false);
    let running = tokio::spawn(run(Arc::clone(&w.courier), stopped, Timing::default()));
    let call = json!({
        "id": CALL,
        "leftMs": 20_000,
        "phone": { "id": "p", "name": "Sam's iPhone", "key": "k" },
        "ask": { "do": "list" },
    });
    let poll = json!({ "calls": [{ "id": "unread" }, call] });
    w.polls.send(poll.to_string()).unwrap();
    let (id, answer) = w.answers.recv().await.unwrap();
    assert_eq!(id, CALL);
    assert_eq!(
        answer["workspaces"][0],
        json!({ "id": "acme", "name": "Acme", "address": "https://acme.example" })
    );
    stop.send(true).unwrap();
    running.await.unwrap();
}

#[tokio::test]
async fn a_workspace_is_told_natively_and_only_at_desks_address() {
    let answer = "HTTP/1.1 200 OK\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}";
    let (url, mut seen) = hub(vec![answer.into()]).await;
    let paired = paired(vec![account("acme", &url, false, "tok")]);
    let elsewhere = post_to(&paired, "acme", "https://acme.example", VOUCH, &json!({})).await;
    assert!(matches!(elsewhere, Err(Failure::Refused(_))));
    assert!(seen.try_recv().is_err());
    let told = post_to(&paired, "acme", &url, VOUCH, &json!({ "for": "f" })).await;
    assert!(matches!(told, Ok((200, _))));
    let request = seen.recv().await.unwrap().to_ascii_lowercase();
    assert!(request.starts_with("post /api/pair/device/vouch "));
    assert!(request.contains("x-desk-native: 1"));
}

#[tokio::test]
async fn a_phone_is_offered_only_workspaces_it_can_reach_too() {
    let paired = paired(vec![
        account("local", "http://127.0.0.1:3", true, "l"),
        account("dev", "http://127.0.0.1:4", false, "d"),
        crate::hubs::HubAccount {
            moved_from: Some("https://was.example".into()),
            ..account("moved", "https://moved.example", false, "m")
        },
        account("acme", "https://acme.example", false, "a"),
    ]);
    let offered = workspaces_of(&paired).await.unwrap();
    assert_eq!(offered.len(), 1);
    assert_eq!(offered[0].id, "acme");
}
