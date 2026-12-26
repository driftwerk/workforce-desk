use std::collections::VecDeque;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicI32, AtomicU64};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::Duration;

use desk_voice::models::{ASR, Files, Model, Source, VAD};
use sha2::{Digest, Sha256};
use tempfile::TempDir;
use tokio::time::timeout;

use super::*;

/// What the server does with one request; with all others, what it should.
enum Act {
    /// So many bytes come, and then the connection ends.
    Cut(usize),
    /// So many bytes come, and the connection ends once this is dropped.
    Hold(usize, Receiver<()>),
    /// So many bytes come, and the rest once this is dropped.
    Slow(usize, Receiver<()>),
    Wrong,
    Status(&'static str),
}

type Script = Arc<Mutex<VecDeque<Act>>>;

/// Serves `body` at every address, from the byte it is asked for.
struct Server {
    at: &'static str,
    script: Script,
    /// The byte each request asked for.
    asked: Receiver<usize>,
}

impl Server {
    fn new(body: Vec<u8>) -> Self {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let at = format!("http://{}/", server.local_addr().unwrap()).leak();
        let (tell, asked) = channel();
        let script = Script::default();
        let acts = Arc::clone(&script);
        std::thread::spawn(move || {
            for caller in server.incoming() {
                let act = acts.lock().unwrap().pop_front();
                answer(caller.unwrap(), &body, act, &tell);
            }
        });
        Self { at, script, asked }
    }

    fn will(&self, acts: impl IntoIterator<Item = Act>) {
        self.script.lock().unwrap().extend(acts);
    }

    fn asked(&self) -> Vec<usize> {
        self.asked.try_iter().collect()
    }

    /// What the next request asks for, once it comes.
    async fn next(&self) -> usize {
        loop {
            if let Ok(from) = self.asked.try_recv() {
                return from;
            }
            std::thread::sleep(Duration::from_millis(1));
            tokio::task::yield_now().await;
        }
    }
}

fn answer(mut caller: TcpStream, body: &[u8], act: Option<Act>, tell: &Sender<usize>) {
    let mut request = [0; 2048];
    let n = caller.read(&mut request).unwrap();
    let request = String::from_utf8_lossy(&request[..n]).to_lowercase();
    let range = request.split_once("range: bytes=").map(|(_, rest)| rest);
    let from = range.map(|r| r.split('-').next().unwrap().parse::<usize>().unwrap());
    let _ = tell.send(from.unwrap_or(0));
    let rest = &body[from.unwrap_or(0)..];
    let status = match (&act, from) {
        (Some(Act::Status(status)), _) => {
            let _ = write!(caller, "HTTP/1.1 {status}\r\nContent-Length: 0\r\n\r\n");
            return;
        }
        (_, Some(from)) => format!("206 Partial Content\r\nContent-Range: bytes {from}-/"),
        (_, None) => "200 OK".into(),
    };
    let length = rest.len();
    let _ = write!(
        caller,
        "HTTP/1.1 {status}\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n"
    );
    let _ = match act {
        Some(Act::Cut(n)) => caller.write_all(&rest[..n]),
        Some(Act::Wrong) => caller.write_all(&vec![b'?'; length]),
        Some(Act::Slow(n, held)) => {
            let _ = caller.write_all(&rest[..n]);
            let _ = held.recv();
            caller.write_all(&rest[n..])
        }
        Some(Act::Hold(n, held)) => {
            let sent = caller.write_all(&rest[..n]);
            let _ = held.recv();
            sent
        }
        _ => caller.write_all(rest),
    };
}

struct Fake {
    room: Arc<AtomicU64>,
    /// How often the screen was told to stay on, less how often not to.
    awake: Arc<AtomicI32>,
}

impl Phone for Fake {
    fn room(&self, _: &Path) -> Option<u64> {
        Some(self.room.load(Ordering::Relaxed))
    }

    fn keep_awake(&self, on: bool) {
        let now = self
            .awake
            .fetch_add(if on { 1 } else { -1 }, Ordering::Relaxed);
        assert_eq!(now, i32::from(!on));
    }
}

/// A phone, its folder, and a server with two models of the same content.
struct Test {
    voice: TempDir,
    server: Server,
    sets: &'static [Set],
    room: Arc<AtomicU64>,
    awake: Arc<AtomicI32>,
}

fn model(id: &'static str, at: &'static str, body: &[u8]) -> &'static Model {
    let sha256: String = Sha256::digest(body)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let source = Source {
        url: at,
        sha256: sha256.leak(),
        size: body.len() as u64,
        files: Files::Single("model"),
    };
    Box::leak(Box::new(Model {
        id,
        sources: vec![source].leak(),
        earlier: &[],
    }))
}

fn set(parts: Vec<(Does, &'static Model)>) -> &'static [Set] {
    let name = Name::Talk;
    let parts = parts.leak();
    vec![Set { name, parts }].leak()
}

impl Test {
    fn new() -> Self {
        Self::with(b"abc".to_vec())
    }

    fn with(body: Vec<u8>) -> Self {
        let server = Server::new(body.clone());
        let sets = set(vec![
            (Does::Notices, model(VAD.id, server.at, &body)),
            (Does::Understands, model(ASR.id, server.at, &body)),
        ]);
        Self {
            voice: tempfile::tempdir().unwrap(),
            server,
            sets,
            room: Arc::new(AtomicU64::new(u64::MAX)),
            awake: Arc::default(),
        }
    }

    fn opens(&self) -> Arc<Fetches> {
        let phone = Fake {
            room: Arc::clone(&self.room),
            awake: Arc::clone(&self.awake),
        };
        Fetches::new(self.voice.path(), self.sets, Box::new(phone))
    }

    /// The app opened over Wi-Fi.
    fn over_wifi(&self) -> Arc<Fetches> {
        let fetches = self.opens();
        fetches.network(Network::Free);
        fetches
    }

    fn folders(&self) -> Vec<String> {
        let entries = std::fs::read_dir(self.voice.path().join("models")).unwrap();
        let mut names: Vec<_> = entries
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    async fn has_part_of_a_model(&self) {
        let is_begun = |name: &String| {
            let file = self.voice.path().join("models").join(name);
            name.ends_with(".download") && file.metadata().is_ok_and(|m| m.len() > 0)
        };
        while !self.folders().iter().any(is_begun) {
            std::thread::sleep(Duration::from_millis(1));
            tokio::task::yield_now().await;
        }
    }
}

async fn until(fetches: &Fetches, is: impl Fn(&Shown) -> bool) -> Shown {
    let mut shown = fetches.shown();
    let came = timeout(Duration::from_secs(3600), shown.wait_for(is)).await;
    came.unwrap_or_else(|_| panic!("it stays {:?}", *fetches.shown().borrow()))
        .unwrap()
        .clone()
}

async fn until_step(fetches: &Fetches, step: Step) -> Shown {
    until(fetches, |shown| shown.sets[0].step == step).await
}

/// Lets what is under way come to rest.
async fn settles() {
    tokio::time::sleep(Duration::from_secs(120)).await;
}

fn lost() -> Step {
    Step::Waiting { why: Wait::Lost }
}

fn stopped(why: Stop) -> Step {
    Step::Stopped { why }
}

#[tokio::test(start_paused = true)]
async fn nothing_is_fetched_until_the_person_asks() {
    let test = Test::new();
    let fetches = test.over_wifi();
    settles().await;
    fetches.returns();
    settles().await;
    assert!(test.server.asked().is_empty());
    let shown = fetches.shown().borrow().clone();
    assert_eq!((shown.sets[0].bytes, shown.sets[0].here), (6, 0));
    assert_eq!(shown.sets[0].step, Step::Missing);
    let missing = fetches.hold(Name::Talk).err().unwrap();
    assert_eq!(
        serde_json::to_value(missing).unwrap(),
        serde_json::json!([{ "id": VAD.id, "bytes": 3 }, { "id": ASR.id, "bytes": 3 }])
    );

    fetches.fetch(Name::Talk, false);
    fetches.fetch(Name::Talk, false);
    let shown = until_step(&fetches, Step::Ready).await;
    settles().await;
    assert_eq!(test.server.asked(), [0, 0]);
    assert!(shown.sets[0].parts.iter().all(|part| part.here));
    assert_eq!(shown.sets[0].here, 6);
    assert!(shown.on_disk > 6);
    assert_eq!(test.awake.load(Ordering::Relaxed), 0);
    assert!(!test.voice.path().join("fetching.json").exists());
}

#[tokio::test(start_paused = true)]
async fn a_lost_connection_is_gone_on_from_by_itself() {
    let test = Test::new();
    test.server
        .will([Act::Cut(1), Act::Status("503 Down"), Act::Cut(0)]);
    let fetches = test.over_wifi();
    fetches.fetch(Name::Talk, false);
    let shown = until_step(&fetches, lost()).await;
    assert_eq!(shown.sets[0].here, 1);
    until_step(&fetches, Step::Ready).await;
    assert_eq!(test.server.asked(), [0, 1, 1, 1, 0]);
}

#[tokio::test(start_paused = true)]
async fn it_waits_for_wifi_unless_the_person_says_otherwise() {
    let test = Test::new();
    let (gate, held) = channel();
    test.server.will([Act::Hold(1, held)]);
    let fetches = test.opens();
    fetches.fetch(Name::Talk, false);
    let waits = |why| Step::Waiting { why };
    until_step(&fetches, waits(Wait::Offline)).await;
    for network in [Network::Mobile, Network::Limited] {
        fetches.network(network);
        settles().await;
        assert_eq!(fetches.shown().borrow().sets[0].step, waits(Wait::Costly));
    }
    assert!(test.server.asked().is_empty());

    fetches.network(Network::Free);
    until_step(&fetches, Step::Fetching).await;
    assert_eq!(test.server.next().await, 0);
    test.has_part_of_a_model().await;
    fetches.network(Network::Mobile);
    until_step(&fetches, waits(Wait::Costly)).await;
    drop(gate);
    settles().await;
    assert!(test.server.asked().is_empty());
    assert_eq!(test.awake.load(Ordering::Relaxed), 0);

    fetches.network(Network::Free);
    until_step(&fetches, Step::Ready).await;
    assert_eq!(test.server.asked(), [1, 0]);
}

#[tokio::test(start_paused = true)]
async fn it_goes_on_over_mobile_data_that_the_person_chose() {
    let test = Test::new();
    let fetches = test.opens();
    fetches.network(Network::Mobile);
    fetches.fetch(Name::Talk, false);
    settles().await;
    assert!(test.server.asked().is_empty());
    fetches.fetch(Name::Talk, true);
    until_step(&fetches, Step::Ready).await;
}

fn runs<T>(test: impl Future<Output = T>) -> T {
    let mut runtime = tokio::runtime::Builder::new_current_thread();
    let runtime = runtime.enable_all().start_paused(true).build().unwrap();
    runtime.block_on(test)
}

#[test]
fn an_app_that_was_killed_goes_on_when_it_is_opened() {
    let test = Test::new();
    test.server.will([Act::Cut(1)]);
    runs(async {
        let fetches = test.over_wifi();
        fetches.fetch(Name::Talk, false);
        until_step(&fetches, lost()).await;
    });
    runs(async {
        let fetches = test.opens();
        assert_eq!(fetches.shown().borrow().sets[0].here, 1);
        fetches.network(Network::Mobile);
        settles().await;
        assert_eq!(test.server.asked(), [0]);
        fetches.network(Network::Free);
        until_step(&fetches, Step::Ready).await;
        assert_eq!(test.server.asked(), [1, 0]);
    });
}

#[test]
fn an_update_that_changes_the_files_asks_the_person_again_and_keeps_the_old_until_then() {
    let mut test = Test::new();
    runs(async {
        let fetches = test.over_wifi();
        fetches.fetch(Name::Talk, false);
        until_step(&fetches, Step::Ready).await;
    });
    let models = test.voice.path().join("models");
    std::fs::rename(models.join(ASR.id), models.join("before")).unwrap();
    let wish = Wish {
        set: Name::Talk,
        costly: false,
        bytes: 5,
    };
    save(&test.voice.path().join("fetching.json"), &wish).unwrap();
    test.server.asked();
    test.server.will([Act::Cut(1)]);
    runs(async {
        let fetches = test.over_wifi();
        settles().await;
        assert_eq!(fetches.shown().borrow().sets[0].step, Step::Missing);
        assert!(test.server.asked().is_empty());
        fetches.fetch(Name::Talk, false);
        until_step(&fetches, lost()).await;
        assert!(models.join("before").exists());
        until_step(&fetches, Step::Ready).await;
        assert_eq!(test.folders(), [ASR.id, VAD.id]);
    });
    test.sets = set(vec![test.sets[0].parts[0]]);
    runs(async {
        test.opens();
        assert_eq!(test.folders(), [VAD.id], "what an update wants no longer");
    });
}

#[tokio::test(start_paused = true)]
async fn it_begins_only_with_room_for_all_and_goes_on_once_there_is() {
    let test = Test::new();
    test.room.store(SPARE + 1, Ordering::Relaxed);
    let fetches = test.over_wifi();
    fetches.fetch(Name::Talk, false);
    until_step(&fetches, stopped(Stop::Full { more: 5 })).await;
    fetches.network(Network::Mobile);
    fetches.network(Network::Free);
    settles().await;
    assert!(test.server.asked().is_empty());
    test.room.store(SPARE + 6, Ordering::Relaxed);
    fetches.returns();
    until_step(&fetches, Step::Ready).await;
}

#[tokio::test(start_paused = true)]
async fn it_stops_before_the_phone_is_full() {
    let half = 12 * MEGABYTE;
    let test = Test::with(vec![7; half as usize]);
    let (gate, held) = channel();
    test.server.will([Act::Slow(2 * MEGABYTE as usize, held)]);
    let fetches = test.over_wifi();
    fetches.fetch(Name::Talk, false);
    until(&fetches, |shown| shown.sets[0].here >= MEGABYTE).await;
    assert_eq!(test.awake.load(Ordering::Relaxed), 1);
    test.room.store(MEGABYTE, Ordering::Relaxed);
    drop(gate);
    let is_full = |shown: &Shown| {
        let step = &shown.sets[0].step;
        matches!(step, Step::Stopped { why: Stop::Full { more } } if *more > SPARE / 2)
    };
    let shown = until(&fetches, is_full).await;
    assert!(
        (LOOKS_EVERY..half).contains(&shown.sets[0].here),
        "{shown:?}"
    );
    assert_eq!(test.awake.load(Ordering::Relaxed), 0);
}

#[tokio::test(start_paused = true)]
async fn what_keeps_coming_wrong_is_not_fetched_without_end() {
    let test = Test::new();
    test.server.will([Act::Wrong, Act::Wrong]);
    let fetches = test.over_wifi();
    fetches.fetch(Name::Talk, false);
    until_step(&fetches, stopped(Stop::Damaged)).await;
    settles().await;
    fetches.returns();
    settles().await;
    assert_eq!(test.server.asked(), [0, 0]);
    assert!(fetches.hold(Name::Talk).is_err());
    fetches.fetch(Name::Talk, false);
    until_step(&fetches, Step::Ready).await;
}

#[tokio::test(start_paused = true)]
async fn a_file_its_address_no_longer_has_is_not_asked_for_again() {
    let test = Test::new();
    test.server.will([Act::Status("404 Not Found")]);
    let fetches = test.over_wifi();
    fetches.fetch(Name::Talk, false);
    until_step(&fetches, stopped(Stop::Gone)).await;
    settles().await;
    assert_eq!(test.server.asked(), [0]);
}

#[tokio::test(start_paused = true)]
async fn cancelled_it_leaves_only_what_is_whole() {
    let test = Test::new();
    test.server.will([Act::Cut(3), Act::Cut(1)]);
    let fetches = test.over_wifi();
    fetches.fetch(Name::Talk, false);
    until_step(&fetches, lost()).await;
    assert_eq!(test.folders(), [&format!(".{}.partial", ASR.id), VAD.id]);
    fetches.cancel();
    assert_eq!(fetches.shown().borrow().sets[0].step, Step::Missing);
    let shown = until(&fetches, |shown| shown.sets[0].here == 3).await;
    settles().await;
    assert_eq!(test.folders(), [VAD.id]);
    assert_eq!(shown.sets[0].step, Step::Missing);
    assert!(!test.voice.path().join("fetching.json").exists());
    assert_eq!(test.server.asked(), [0, 0]);
    fetches.fetch(Name::Talk, false);
    until_step(&fetches, Step::Ready).await;
    assert_eq!(test.server.asked(), [0]);
}

#[tokio::test(start_paused = true)]
async fn cancelled_and_asked_for_at_once_it_begins_again() {
    let test = Test::new();
    let (gate, held) = channel();
    test.server.will([Act::Hold(1, held)]);
    let fetches = test.over_wifi();
    fetches.fetch(Name::Talk, false);
    assert_eq!(test.server.next().await, 0);
    fetches.cancel();
    fetches.fetch(Name::Talk, false);
    drop(gate);
    until_step(&fetches, Step::Ready).await;
    let asked = test.server.asked();
    assert!(asked == [0, 0], "what was half here is gone: {asked:?}");
}

#[test]
fn a_hotspot_and_low_data_mode_cost_the_person_as_mobile_data_does() {
    assert_eq!(Network::of("cellular", true), Network::Mobile);
    assert_eq!(Network::of("wifi", true), Network::Limited);
    assert_eq!(Network::of("other", true), Network::Limited);
    assert_eq!(Network::of("wifi", false), Network::Free);
}

#[tokio::test(start_paused = true)]
async fn the_models_are_not_removed_from_under_a_conversation() {
    let test = Test::new();
    let fetches = test.over_wifi();
    fetches.fetch(Name::Talk, false);
    until_step(&fetches, Step::Ready).await;
    let held = fetches.hold(Name::Talk).ok().unwrap();
    assert!(fetches.shown().borrow().in_use);
    assert_eq!(fetches.remove(Name::Talk).await, Ok(false));
    assert!(held.models().installed(test.sets[0].parts[0].1));
    drop(held);
    assert!(!fetches.shown().borrow().in_use);

    let removing = fetches.remove(Name::Talk);
    let begins_meanwhile = async {
        tokio::task::yield_now().await;
        fetches.hold(Name::Talk).is_err()
    };
    let (removed, is_refused) = tokio::join!(removing, begins_meanwhile);
    assert_eq!((removed, is_refused), (Ok(true), true));
    let shown = fetches.shown().borrow().clone();
    assert_eq!((&shown.sets[0].step, shown.on_disk), (&Step::Missing, 0));
    assert!(test.folders().is_empty());
    settles().await;
    assert_eq!(test.server.asked(), [0, 0]);
}

#[test]
fn what_is_tried_again_waits_longer_each_time_and_not_once_something_changes() {
    let here = Here {
        whole: vec![false],
        bytes: 0,
    };
    let wish = Wish {
        set: Name::Talk,
        costly: false,
        bytes: 3,
    };
    let mut state = State::new(vec![(Name::Talk, here)], 0, Some(wish));
    state.network(Network::Free);
    let now = Instant::now();
    let mut waits = || {
        state.came(Came::Lost, now);
        match state.plan(now) {
            Plan::Until(again) => (again - now).as_secs(),
            plan => panic!("{plan:?}"),
        }
    };
    let waited: Vec<u64> = std::iter::repeat_with(&mut waits).take(7).collect();
    assert_eq!(waited, [1, 2, 4, 8, 16, 30, 30]);
    state.returns();
    assert_eq!(state.plan(now), Plan::Fetch(Name::Talk));
    state.came(Came::Lost, now);
    state.network(Network::Mobile);
    assert_eq!(state.plan(now), Plan::Rest);
    state.network(Network::Free);
    assert_eq!(state.plan(now), Plan::Fetch(Name::Talk));
}

#[test]
fn the_page_is_told_in_its_own_words() {
    let step = |step: Step| serde_json::to_value(step).unwrap();
    assert_eq!(step(Step::Ready), serde_json::json!({ "type": "ready" }));
    assert_eq!(
        step(lost()),
        serde_json::json!({ "type": "waiting", "why": "lost" })
    );
    assert_eq!(
        step(stopped(Stop::Full { more: 7 })),
        serde_json::json!({ "type": "stopped", "why": { "type": "full", "more": 7 } })
    );
}
