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
    posted: Mutex<Vec<Posted>>,
    status: AtomicU16,
    unknown: AtomicBool,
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
        match self.unknown.load(Ordering::SeqCst) {
            true => Err(Failure::Unknown),
            false => Ok((self.status.load(Ordering::SeqCst), json!({}))),
        }
    }

    async fn allow(&self, question: String) -> Result<bool, String> {
        if self.open.fetch_add(1, Ordering::SeqCst) > 0 {
            return Err("Answer the question already open first.".into());
        }
        self.asked.lock().unwrap().push(question);
        self.click.acquire().await.unwrap().forget();
        self.open.store(0, Ordering::SeqCst);
        Ok(self.yes.load(Ordering::SeqCst))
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
        posted: Mutex::default(),
        status: AtomicU16::new(200),
        unknown: AtomicBool::new(false),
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
    while w.asked().is_empty() {
        tokio::task::yield_now().await;
    }
    w.courier
        .connect(phone("Ash"), "r1".into(), vec![wanted("globex")]);
    assert_eq!(w.settled("Ash", "r1").await.state, State::Busy);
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
async fn a_list_that_cannot_be_read_forgets_no_phone() {
    let w = world(true);
    w.ends.click.add_permits(1);
    w.courier
        .connect(phone("Sam"), "r1".into(), vec![wanted("acme")]);
    w.settled("Sam", "r1").await;
    w.ends.unknown.store(true, Ordering::SeqCst);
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
