use std::collections::VecDeque;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicI32, AtomicU64};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::Duration;

use desk_voice::models::{ASR, ASR_MULTI, Files, Model, Source, VAD};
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
    if from.is_some_and(|from| from >= body.len()) {
        let _ = write!(caller, "HTTP/1.1 416 No\r\nContent-Length: 0\r\n\r\n");
        return;
    }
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

    /// With a set for more languages beside the one to talk with.
    fn with_languages() -> Self {
        let mut test = Self::new();
        let more = model(ASR_MULTI.id, test.server.at, b"abc");
        test.sets = vec![
            Set {
                name: Name::Talk,
                parts: test.sets[0].parts,
            },
            Set {
                name: Name::Languages,
                parts: vec![(Does::Understands, more)].leak(),
            },
        ]
        .leak();
        test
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
        let models = Models::going_on(self.voice.path().join("models"));
        while models.here(self.sets[0].parts[0].1) == 0 {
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

/// Fetches `set` until it is whole.
async fn gets(fetches: &Fetches, set: Name) {
    fetches.fetch(set, Over::Free);
    until(fetches, |shown| step_of(shown, set) == Step::Ready).await;
}

fn step_of(shown: &Shown, set: Name) -> Step {
    let of = shown.sets.iter().find(|of| of.name == set);
    of.unwrap().step.clone()
}

/// Lets what is under way come to rest.
async fn settles() {
    tokio::time::sleep(Duration::from_secs(120)).await;
}

/// Lets all but a server that holds back come to rest.
async fn settles_but_for_the_fetching() {
    for _ in 0..50 {
        tokio::task::yield_now().await;
    }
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

    fetches.fetch(Name::Talk, Over::Free);
    fetches.fetch(Name::Talk, Over::Free);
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
    fetches.fetch(Name::Talk, Over::Free);
    let shown = until_step(&fetches, lost()).await;
    assert_eq!(shown.sets[0].here, 1);
    until_step(&fetches, Step::Ready).await;
    assert_eq!(test.server.asked(), [0, 1, 1, 1, 0]);
}

#[tokio::test(start_paused = true)]
async fn the_screen_may_go_off_while_a_lost_connection_is_tried_again() {
    let test = Test::new();
    let (gate, held) = channel();
    test.server.will([Act::Cut(1), Act::Hold(0, held)]);
    let fetches = test.over_wifi();
    fetches.fetch(Name::Talk, Over::Free);
    until_step(&fetches, lost()).await;
    tokio::time::advance(Duration::from_secs(120)).await;
    assert_eq!((test.server.next().await, test.server.next().await), (0, 1));
    fetches.network(Network::Free);
    settles_but_for_the_fetching().await;
    assert_eq!(fetches.shown().borrow().sets[0].step, lost());
    assert_eq!(test.awake.load(Ordering::Relaxed), 0);
    drop(gate);
    until_step(&fetches, Step::Ready).await;
}

#[tokio::test(start_paused = true)]
async fn it_waits_for_wifi_unless_the_person_says_otherwise() {
    let test = Test::new();
    let (gate, held) = channel();
    test.server.will([Act::Hold(1, held)]);
    let fetches = test.opens();
    fetches.fetch(Name::Talk, Over::Free);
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
    fetches.fetch(Name::Talk, Over::Free);
    settles().await;
    assert!(test.server.asked().is_empty());
    fetches.fetch(Name::Talk, Over::Mobile);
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
        fetches.fetch(Name::Talk, Over::Free);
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
        fetches.fetch(Name::Talk, Over::Free);
        until_step(&fetches, Step::Ready).await;
    });
    let models = test.voice.path().join("models");
    std::fs::rename(models.join(ASR.id), models.join("before")).unwrap();
    let wish = Wish {
        set: Name::Talk,
        over: Over::Free,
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
        assert!(!test.voice.path().join("fetching.json").exists());
        fetches.fetch(Name::Talk, Over::Free);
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
    fetches.fetch(Name::Talk, Over::Free);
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
    fetches.fetch(Name::Talk, Over::Free);
    until(&fetches, |shown| shown.sets[0].here >= MEGABYTE).await;
    assert_eq!(test.awake.load(Ordering::Relaxed), 1);
    test.room.store(MEGABYTE, Ordering::Relaxed);
    drop(gate);
    let is_full = |shown: &Shown| matches!(shown.sets[0].step, Step::Stopped { .. });
    let shown = until(&fetches, is_full).await;
    assert!(
        (LOOKS_EVERY..half).contains(&shown.sets[0].here),
        "{shown:?}"
    );
    assert_eq!(test.awake.load(Ordering::Relaxed), 0);
    let Step::Stopped {
        why: Stop::Full { more },
    } = shown.sets[0].step
    else {
        panic!("{shown:?}")
    };
    test.room.store(MEGABYTE + more, Ordering::Relaxed);
    fetches.returns();
    until_step(&fetches, Step::Ready).await;
}

#[tokio::test(start_paused = true)]
async fn what_keeps_coming_wrong_is_not_fetched_without_end() {
    let test = Test::new();
    test.server.will([Act::Wrong, Act::Wrong]);
    let fetches = test.over_wifi();
    fetches.fetch(Name::Talk, Over::Free);
    until_step(&fetches, stopped(Stop::Damaged)).await;
    settles().await;
    fetches.returns();
    settles().await;
    assert_eq!(test.server.asked(), [0, 0]);
    assert!(fetches.hold(Name::Talk).is_err());
    test.server.will([Act::Wrong]);
    fetches.fetch(Name::Talk, Over::Free);
    until_step(&fetches, Step::Ready).await;
    assert_eq!(test.server.asked(), [0, 0, 0]);
}

#[tokio::test(start_paused = true)]
async fn a_file_its_address_no_longer_has_is_not_asked_for_again() {
    let test = Test::new();
    test.server.will([Act::Status("404 Not Found")]);
    let fetches = test.over_wifi();
    fetches.fetch(Name::Talk, Over::Free);
    until_step(&fetches, stopped(Stop::Gone)).await;
    settles().await;
    assert_eq!(test.server.asked(), [0]);
}

#[tokio::test(start_paused = true)]
async fn cancelled_it_leaves_only_what_is_whole() {
    let test = Test::new();
    test.server.will([Act::Cut(3), Act::Cut(1)]);
    let fetches = test.over_wifi();
    fetches.fetch(Name::Talk, Over::Free);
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
    fetches.fetch(Name::Talk, Over::Free);
    until_step(&fetches, Step::Ready).await;
    assert_eq!(test.server.asked(), [0]);
}

#[tokio::test(start_paused = true)]
async fn cancelled_and_asked_for_at_once_it_begins_again() {
    let test = Test::new();
    let (gate, held) = channel();
    test.server.will([Act::Hold(1, held)]);
    let fetches = test.over_wifi();
    fetches.fetch(Name::Talk, Over::Free);
    assert_eq!(test.server.next().await, 0);
    fetches.cancel();
    fetches.fetch(Name::Talk, Over::Free);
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
    fetches.fetch(Name::Talk, Over::Free);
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
        over: Over::Free,
        bytes: 3,
    };
    let mut state = State::new(vec![(Name::Talk, here)], 0, Some(wish));
    state.network(Network::Free);
    let now = Instant::now();
    let mut waits = || {
        state.came(Name::Talk, Came::Lost, now);
        match state.plan(now) {
            Plan::Until(again) => (again - now).as_secs(),
            plan => panic!("{plan:?}"),
        }
    };
    let waited: Vec<u64> = std::iter::repeat_with(&mut waits).take(7).collect();
    assert_eq!(waited, [1, 2, 4, 8, 16, 30, 30]);
    state.returns();
    assert_eq!(state.plan(now), Plan::Fetch(Name::Talk));
    state.came(Name::Talk, Came::Lost, now);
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

#[tokio::test(start_paused = true)]
async fn what_is_chosen_for_a_hotspot_is_not_chosen_for_mobile_data() {
    let test = Test::new();
    test.server.will([Act::Cut(1)]);
    let fetches = test.opens();
    fetches.network(Network::Limited);
    fetches.fetch(Name::Talk, Over::Limited);
    until_step(&fetches, lost()).await;
    assert_eq!(test.server.asked(), [0]);
    fetches.network(Network::Mobile);
    settles().await;
    let costs = Step::Waiting { why: Wait::Costly };
    assert_eq!(fetches.shown().borrow().sets[0].step, costs);
    assert!(test.server.asked().is_empty());
    fetches.network(Network::Limited);
    until_step(&fetches, Step::Ready).await;
}

#[test]
fn what_was_chosen_is_kept_when_the_app_is_killed() {
    let test = Test::new();
    test.server.will([Act::Cut(1)]);
    runs(async {
        let fetches = test.opens();
        fetches.network(Network::Limited);
        fetches.fetch(Name::Talk, Over::Limited);
        until_step(&fetches, lost()).await;
    });
    test.server.asked();
    runs(async {
        let fetches = test.opens();
        fetches.network(Network::Mobile);
        settles().await;
        assert!(test.server.asked().is_empty());
        fetches.network(Network::Limited);
        until_step(&fetches, Step::Ready).await;
    });
}

#[tokio::test(start_paused = true)]
async fn a_file_that_is_another_size_there_is_not_fetched_without_end() {
    let mut test = Test::with(vec![7; 4 * MEGABYTE as usize]);
    test.server = Server::new(vec![7; 3 * MEGABYTE as usize]);
    let body = vec![7; 4 * MEGABYTE as usize];
    test.sets = set(vec![(Does::Notices, model(VAD.id, test.server.at, &body))]);
    let fetches = test.over_wifi();
    fetches.fetch(Name::Talk, Over::Free);
    until_step(&fetches, stopped(Stop::Damaged)).await;
    settles().await;
    assert_eq!(test.server.asked(), [0, 0]);
}

#[tokio::test(start_paused = true)]
async fn an_attempt_that_was_paused_does_not_count_when_it_ends() {
    let test = Test::new();
    let (gate, held) = channel();
    test.server.will([Act::Slow(1, held)]);
    let fetches = test.over_wifi();
    fetches.fetch(Name::Talk, Over::Free);
    assert_eq!(test.server.next().await, 0);
    test.has_part_of_a_model().await;
    fetches.network(Network::Mobile);
    settles_but_for_the_fetching().await;
    drop(gate);
    settles().await;
    let costs = Step::Waiting { why: Wait::Costly };
    assert_eq!(fetches.shown().borrow().sets[0].step, costs);
    fetches.network(Network::Free);
    until_step(&fetches, Step::Ready).await;
}

#[tokio::test(start_paused = true)]
async fn an_attempt_told_to_stop_is_followed_by_another_when_it_may_go_on() {
    let test = Test::new();
    let (gate, held) = channel();
    test.server.will([Act::Slow(1, held)]);
    let fetches = test.over_wifi();
    fetches.fetch(Name::Talk, Over::Free);
    assert_eq!(test.server.next().await, 0);
    test.has_part_of_a_model().await;
    fetches.network(Network::Mobile);
    settles_but_for_the_fetching().await;
    fetches.network(Network::Free);
    settles_but_for_the_fetching().await;
    drop(gate);
    until_step(&fetches, Step::Ready).await;
}

#[tokio::test(start_paused = true)]
async fn what_is_chosen_midway_is_kept_at_once() {
    let test = Test::new();
    let (gate, held) = channel();
    test.server.will([Act::Slow(1, held)]);
    let fetches = test.over_wifi();
    let wish = test.voice.path().join("fetching.json");
    let kept = || wish_in(&wish, test.sets).map(|wish| wish.over);
    fetches.fetch(Name::Talk, Over::Free);
    assert_eq!(test.server.next().await, 0);
    assert_eq!(kept(), Some(Over::Free));
    fetches.fetch(Name::Talk, Over::Mobile);
    settles_but_for_the_fetching().await;
    assert_eq!(kept(), Some(Over::Mobile));
    fetches.cancel();
    settles_but_for_the_fetching().await;
    assert!(!wish.exists());
    drop(gate);
}

#[tokio::test(start_paused = true)]
async fn what_is_removed_while_it_is_fetched_is_not_fetched_again() {
    let test = Test::new();
    test.server.will([Act::Cut(3), Act::Cut(1)]);
    let fetches = test.over_wifi();
    fetches.fetch(Name::Talk, Over::Free);
    until_step(&fetches, lost()).await;
    test.server.asked();
    assert_eq!(fetches.remove(Name::Talk).await, Ok(true));
    settles().await;
    assert!(test.server.asked().is_empty());
    assert!(test.folders().is_empty());
    assert_eq!(fetches.shown().borrow().sets[0].step, Step::Missing);
    assert!(!test.voice.path().join("fetching.json").exists());
}

#[tokio::test(start_paused = true)]
async fn a_server_that_refuses_is_not_asked_without_end() {
    let test = Test::new();
    test.server.will([Act::Status("403 Forbidden")]);
    let fetches = test.over_wifi();
    fetches.fetch(Name::Talk, Over::Free);
    until_step(&fetches, stopped(Stop::Refused)).await;
    settles().await;
    fetches.returns();
    settles().await;
    assert_eq!(test.server.asked(), [0]);
}

fn fetching(set: Name) -> State {
    let here = |name| {
        let here = Here {
            whole: vec![false],
            bytes: 0,
        };
        (name, here)
    };
    let wish = Wish {
        set,
        over: Over::Free,
        bytes: 3,
    };
    let all = vec![here(Name::Talk), here(Name::Languages)];
    let mut state = State::new(all, 0, Some(wish));
    state.network(Network::Free);
    state
}

#[test]
fn what_comes_takes_up_space_as_it_does() {
    let mut state = fetching(Name::Languages);
    let (_, here) = &mut state.here[1];
    (here.bytes, state.on_disk) = (1, 7);
    state.gets(Name::Languages, 3, false);
    assert_eq!(state.on_disk, 9, "what is left of it is the other set's");
}

#[test]
fn only_what_has_all_come_is_no_longer_wanted() {
    let mut state = fetching(Name::Languages);
    state.came(Name::Talk, Came::Whole, Instant::now());
    assert_eq!(state.plan(Instant::now()), Plan::Fetch(Name::Languages));
    state.came(Name::Languages, Came::Whole, Instant::now());
    assert_eq!(state.plan(Instant::now()), Plan::Rest);
}

#[test]
fn only_more_than_ever_ends_the_longer_waits() {
    let mut state = fetching(Name::Talk);
    let now = Instant::now();
    let mut waited = |bytes| {
        state.gets(Name::Talk, bytes, false);
        state.came(Name::Talk, Came::Lost, now);
        match state.plan(now) {
            Plan::Until(again) => (again - now).as_secs(),
            plan => panic!("{plan:?}"),
        }
    };
    assert_eq!([5, 5, 4, 5, 6, 6].map(&mut waited), [1, 2, 4, 8, 1, 2]);
}

#[test]
fn a_network_that_got_in_the_way_is_tried_again_once_it_may_not() {
    let now = Instant::now();
    let changes: [fn(&mut State); 2] = [State::returns, |state| {
        state.network(Network::None);
        state.network(Network::Free);
    }];
    for change in changes {
        let mut state = fetching(Name::Talk);
        state.came(Name::Talk, Came::Stopped(Stop::Untrusted), now);
        assert_eq!(state.plan(now), Plan::Rest);
        change(&mut state);
        assert_eq!(state.plan(now), Plan::Fetch(Name::Talk));
    }
}

#[tokio::test(start_paused = true)]
async fn either_set_is_removed_without_the_other() {
    for (removed, kept, left) in [
        (Name::Talk, Name::Languages, vec![ASR_MULTI.id]),
        (Name::Languages, Name::Talk, vec![ASR.id, VAD.id]),
    ] {
        let test = Test::with_languages();
        let fetches = test.over_wifi();
        gets(&fetches, Name::Talk).await;
        gets(&fetches, Name::Languages).await;
        assert_eq!(fetches.remove(removed).await, Ok(true));
        assert_eq!(test.folders(), left);
        let shown = fetches.shown().borrow().clone();
        assert_eq!(step_of(&shown, removed), Step::Missing);
        assert_eq!(step_of(&shown, kept), Step::Ready);
        assert!(fetches.hold(kept).is_ok());
        assert!(fetches.hold(removed).is_err());
        gets(&fetches, removed).await;
        assert_eq!(test.server.asked().len(), 3 + 3 - left.len());
    }
}

#[tokio::test(start_paused = true)]
async fn removing_one_set_leaves_the_other_coming() {
    let test = Test::with_languages();
    let fetches = test.over_wifi();
    gets(&fetches, Name::Talk).await;
    test.server.asked();
    test.server.will([Act::Cut(1)]);
    fetches.fetch(Name::Languages, Over::Free);
    until(&fetches, |shown| step_of(shown, Name::Languages) == lost()).await;
    assert_eq!(fetches.remove(Name::Talk).await, Ok(true));
    until(&fetches, |shown| {
        step_of(shown, Name::Languages) == Step::Ready
    })
    .await;
    assert_eq!(test.server.asked(), [0, 1], "it goes on from what was here");
    assert_eq!(test.folders(), [ASR_MULTI.id]);
}

#[tokio::test(start_paused = true)]
async fn a_conversation_begins_while_the_other_set_is_removed_or_fetched() {
    let test = Test::with_languages();
    let fetches = test.over_wifi();
    gets(&fetches, Name::Talk).await;
    test.server.will([Act::Cut(1)]);
    fetches.fetch(Name::Languages, Over::Free);
    fetches.cancel();
    assert!(fetches.hold(Name::Talk).is_ok());
    settles().await;
    let held = fetches.hold(Name::Talk).ok().unwrap();
    gets(&fetches, Name::Languages).await;
    let more = fetches.hold(Name::Languages).ok().unwrap();
    drop(held);
    assert_eq!(fetches.remove(Name::Languages).await, Ok(false));
    drop(more);
    assert_eq!(fetches.remove(Name::Languages).await, Ok(true));
}

#[test]
fn either_set_goes_on_when_the_app_is_opened() {
    let test = Test::with_languages();
    runs(async {
        let fetches = test.over_wifi();
        gets(&fetches, Name::Talk).await;
        test.server.will([Act::Cut(1)]);
        fetches.fetch(Name::Languages, Over::Free);
        until(&fetches, |shown| step_of(shown, Name::Languages) == lost()).await;
    });
    test.server.asked();
    runs(async {
        let fetches = test.over_wifi();
        until(&fetches, |shown| {
            step_of(shown, Name::Languages) == Step::Ready
        })
        .await;
        assert_eq!(test.server.asked(), [1]);
    });
}

#[test]
fn a_model_that_cant_be_loaded_is_tried_once_each_time_the_app_is_opened() {
    let test = Test::with_languages();
    runs(async {
        let fetches = test.over_wifi();
        assert_eq!(fetches.tries_languages().err(), Some(Unheld::Missing));
        gets(&fetches, Name::Languages).await;
        fetches.tries_languages().ok().unwrap().failed();
        for _ in 0..2 {
            assert_eq!(fetches.tries_languages().err(), Some(Unheld::CantLoad));
        }
        assert_eq!(fetches.remove(Name::Languages).await, Ok(true));
        gets(&fetches, Name::Languages).await;
        let held = fetches.tries_languages().ok().unwrap().loaded();
        assert_eq!(fetches.remove(Name::Languages).await, Ok(false));
        drop(held);
        fetches.tries_languages().ok().unwrap().failed();
    });
    runs(async {
        assert!(test.opens().tries_languages().is_ok());
    });
}

/// The app ends while the model is being loaded, as it does where the phone
/// hasn't the memory for it.
fn ends_as_it_loads(test: &Test) {
    runs(async {
        std::mem::forget(test.opens().tries_languages().unwrap());
    });
}

fn cant_load(test: &Test) -> bool {
    runs(async {
        let fetches = test.opens();
        let cant_load = fetches.shown().borrow().cant_load;
        assert_eq!(
            fetches.tries_languages().err(),
            cant_load.then_some(Unheld::CantLoad)
        );
        cant_load
    })
}

#[test]
fn a_model_that_ended_the_app_twice_in_a_row_is_let_be_for_a_day() {
    let test = Test::with_languages();
    let mark = test.voice.path().join("loading");
    runs(async { gets(&test.over_wifi(), Name::Languages).await });
    ends_as_it_loads(&test);
    assert!(mark.exists());
    assert!(!cant_load(&test), "the person may have closed it");
    assert!(!mark.exists(), "it was loaded after all");
    ends_as_it_loads(&test);
    ends_as_it_loads(&test);
    assert!(cant_load(&test));
    assert!(cant_load(&test), "it isn't forgotten by opening the app");
    let yesterday = std::time::SystemTime::now() - Duration::from_secs(25 * 60 * 60);
    let file = std::fs::File::options().write(true).open(&mark).unwrap();
    file.set_modified(yesterday).unwrap();
    ends_as_it_loads(&test);
    assert!(cant_load(&test), "it ended the app again");
}

#[test]
fn a_model_that_couldnt_be_loaded_is_tried_again_when_the_person_asks() {
    let test = Test::with_languages();
    runs(async { gets(&test.over_wifi(), Name::Languages).await });
    ends_as_it_loads(&test);
    ends_as_it_loads(&test);
    runs(async {
        let fetches = test.opens();
        fetches.fetch(Name::Talk, Over::Free);
        assert!(fetches.shown().borrow().cant_load);
        fetches.fetch(Name::Languages, Over::Free);
        assert!(!fetches.shown().borrow().cant_load);
        assert_eq!(
            step_of(&fetches.shown().borrow(), Name::Languages),
            Step::Ready
        );
        assert!(fetches.tries_languages().is_ok());
    });
    ends_as_it_loads(&test);
    assert!(!cant_load(&test), "it is counted anew");
}

/// What it takes in memory to hear with it is taken before this.
#[test]
fn a_model_that_was_loaded_isnt_blamed_for_an_app_that_ends_later() {
    let test = Test::with_languages();
    runs(async { gets(&test.over_wifi(), Name::Languages).await });
    for _ in 0..3 {
        runs(async {
            let held = test.opens().tries_languages().ok().unwrap().loaded();
            std::mem::forget(held);
        });
    }
    assert!(!cant_load(&test));
}

#[tokio::test(start_paused = true)]
async fn of_two_sets_asked_for_the_last_is_fetched_and_the_other_keeps_its_part() {
    let test = Test::with_languages();
    test.server.will([Act::Cut(1)]);
    let fetches = test.over_wifi();
    fetches.fetch(Name::Talk, Over::Free);
    until(&fetches, |shown| step_of(shown, Name::Talk) == lost()).await;
    fetches.fetch(Name::Languages, Over::Free);
    let shown = until(&fetches, |shown| {
        step_of(shown, Name::Languages) == Step::Ready
    })
    .await;
    assert_eq!(step_of(&shown, Name::Talk), Step::Missing);
    let here = |shown: &Shown| {
        shown
            .sets
            .iter()
            .find(|set| set.name == Name::Talk)
            .unwrap()
            .here
    };
    assert!(here(&shown) > 0);
    gets(&fetches, Name::Talk).await;
}
