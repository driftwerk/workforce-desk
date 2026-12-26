//! A place that does as a test has it do, reached without any connection.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use bytes::Bytes;
use desk_mobile_core::{Unanswered, Why, Wire};
use desk_mobile_link::Answer;
use serde_json::{Value, json};
use tokio::sync::{mpsc, oneshot};
use tokio::time::{Instant, sleep, timeout};
use uuid::Uuid;

use crate::clock::Clock;
use crate::keep::PING;
use crate::{Coming, Conversation, Event, Outgoing, Way};

/// What the next request to say something meets.
pub enum Meets {
    Answer(u16, Value),
    Late(Duration, u16, Value),
    /// It never leaves the phone.
    NeverLeaves,
    /// It gets there, and its answer doesn't come back.
    Lost,
    Never,
}

#[derive(Debug, Clone)]
pub struct Asked {
    pub what: String,
    pub body: Value,
}

#[derive(Default)]
struct Inside {
    connects: Option<Why>,
    is_silent: bool,
    slept: Duration,
    do_reads_hang: bool,
    dialed: Vec<String>,
    asked: Vec<Asked>,
    rows: Vec<Value>,
    waiting: Option<Vec<Value>>,
    unread: Option<u16>,
    says: VecDeque<Meets>,
    stops: VecDeque<Meets>,
    given_up: usize,
    answered_stops: usize,
}

/// Counts what was asked and not waited for to its end.
struct Waits(Option<Arc<Place>>);

impl Drop for Waits {
    fn drop(&mut self) {
        if let Some(place) = self.0.take() {
            place.inside().given_up += 1;
        }
    }
}

pub struct Place {
    is_hub: bool,
    inside: Mutex<Inside>,
    lines: mpsc::UnboundedSender<Peer>,
}

/// The place's end of a connection, but for its answers to pings.
pub struct Peer {
    says: mpsc::Sender<String>,
    hears: mpsc::Receiver<String>,
    closes: oneshot::Sender<u16>,
}

/// Where a message stands, as a computer says it (`desk_phones::messages`).
pub fn stood(id: &impl serde::Serialize, state: &str, kept: bool) -> Value {
    json!({ "id": id, "state": state, "kept": kept, "by": null, "why": null, "replies": [] })
}

impl Peer {
    pub async fn say(&self, said: Value) {
        self.says.send(said.to_string()).await.unwrap();
    }

    /// Closes the connection, and says by a `code` why.
    pub fn closes(self, code: u16) {
        self.closes.send(code).unwrap();
    }

    /// The next the phone sends.
    pub async fn hear(&mut self) -> Value {
        let said = timeout(Duration::from_secs(600), self.hears.recv())
            .await
            .expect("the phone sent nothing")
            .expect("the phone hung up");
        serde_json::from_str(&said).unwrap()
    }

    pub async fn hears_nothing(&mut self) {
        settle().await;
        if let Ok(said) = self.hears.try_recv() {
            panic!("the phone sent {said}");
        }
    }
}

/// Lets all that can happen without time passing happen.
pub async fn settle() {
    sleep(Duration::from_millis(20)).await;
}

impl Place {
    fn inside(&self) -> std::sync::MutexGuard<'_, Inside> {
        self.inside.lock().unwrap()
    }

    /// Whether a connection can be made, or why not.
    pub fn connects(&self, connects: Result<(), Why>) {
        self.inside().connects = connects.err();
    }

    /// The phone sleeps for `time`, which no timer tells.
    pub fn sleeps(&self, time: Duration) {
        self.inside().slept += time;
    }

    /// Whether what it is asked to read is never answered.
    pub fn hangs(&self, do_reads_hang: bool) {
        self.inside().do_reads_hang = do_reads_hang;
    }

    /// It answers no ping any more.
    pub fn falls_silent(&self) {
        self.inside().is_silent = true;
    }

    pub fn keeps(&self, row: Value) {
        self.inside().rows.push(row);
    }

    /// What it says still waits for the person: it can't be read before.
    pub fn waits(&self, needs: Vec<Value>) {
        self.inside().waiting = Some(needs);
    }

    /// What its conversations are answered with, unless they can be read.
    pub fn is_unread(&self, status: Option<u16>) {
        self.inside().unread = status;
    }

    pub fn next_say(&self, meets: Meets) {
        self.inside().says.push_back(meets);
    }

    pub fn next_stop(&self, meets: Meets) {
        self.inside().stops.push_back(meets);
    }

    pub fn given_up(&self) -> usize {
        self.inside().given_up
    }

    pub fn answered_stops(&self) -> usize {
        self.inside().answered_stops
    }

    pub fn dialed(&self) -> Vec<String> {
        self.inside().dialed.clone()
    }

    pub fn asked(&self, what: &str) -> Vec<Asked> {
        let inside = self.inside();
        let asked = inside.asked.iter();
        asked
            .filter(|asked| asked.what.starts_with(what))
            .cloned()
            .collect()
    }

    /// The ids of what it was asked to say, in turn.
    pub fn said(&self) -> Vec<Uuid> {
        self.asked("POST /api/desk/dm/scout/say")
            .iter()
            .map(|asked| asked.body["id"].as_str().unwrap().parse().unwrap())
            .collect()
    }
}

struct Reach(Arc<Place>);

/// The way to `place`.
pub fn way(place: &Arc<Place>) -> Arc<dyn Way> {
    Arc::new(Reach(Arc::clone(place)))
}

impl Way for Reach {
    fn is_hub(&self) -> bool {
        self.0.is_hub
    }

    fn connect(&self, target: String) -> Coming<Wire> {
        let refused = {
            let mut inside = self.0.inside();
            inside.dialed.push(target);
            inside.connects
        };
        if let Some(why) = refused {
            return Box::pin(async move { Err(Unanswered::new(why, "no")) });
        }
        let (to_phone, mut told) = mpsc::channel(256);
        let (carries, hears) = mpsc::channel(256);
        let (says, mut said) = mpsc::channel::<String>(256);
        let (gives, from_phone) = mpsc::channel(256);
        let (closes, closed) = oneshot::channel();
        let place = Arc::clone(&self.0);
        // As the real one: it is gone, with what is on its way, once the phone
        // hears no more, and closes once the phone says no more.
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    told = told.recv() => {
                        let Some(told) = told else { return };
                        if carries.send(told).await.is_err() {
                            return;
                        }
                    }
                    said = said.recv() => match said {
                        Some(said) if said == PING => {
                            if !place.inside().is_silent {
                                let _ = carries.try_send(r#"{"type":"pong"}"#.into());
                            }
                        }
                        Some(said) => {
                            sleep(Duration::from_millis(1)).await;
                            if carries.is_closed() {
                                return;
                            }
                            let _ = gives.send(said).await;
                        }
                        None => return,
                    },
                }
            }
        });
        let _ = self.0.lines.send(Peer {
            says: to_phone,
            hears: from_phone,
            closes,
        });
        Box::pin(async move {
            Ok(Wire {
                says,
                hears,
                closed,
            })
        })
    }

    fn ask(&self, method: &'static str, target: String, body: Option<String>) -> Coming<Answer> {
        let mut inside = self.0.inside();
        let asked = Asked {
            what: format!("{method} {target}"),
            body: body.map_or(Value::Null, |body| serde_json::from_str(&body).unwrap()),
        };
        inside.asked.push(asked.clone());
        let path = target.split('?').next().unwrap();
        let stops = path.split_once("/stop/").map(|(_, id)| id);
        let meets = match stops.map_or(path.rsplit('/').next().unwrap(), |_| "stop") {
            "say" => inside
                .says
                .pop_front()
                .unwrap_or(Meets::Answer(200, json!({ "kept": true }))),
            "stop" => inside.stops.pop_front().unwrap_or_else(|| {
                let stands = stood(&stops, "stopped", true);
                Meets::Answer(200, json!({ "stopped": true, "message": stands }))
            }),
            "floor" => match &inside.waiting {
                Some(needs) => Meets::Answer(200, json!({ "needs": needs })),
                None => Meets::Answer(500, Value::Null),
            },
            _ if inside.do_reads_hang => Meets::Never,
            _ => match inside.unread {
                Some(status) => Meets::Answer(status, Value::Null),
                None => Meets::Answer(200, json!({ "messages": inside.rows, "more": false })),
            },
        };
        let is_stop = stops.is_some();
        let place = Arc::clone(&self.0);
        Box::pin(async move {
            sleep(Duration::from_millis(1)).await;
            if is_stop && matches!(meets, Meets::Answer(..)) {
                place.inside().answered_stops += 1;
            }
            if let Meets::Late(after, ..) = meets {
                sleep(after).await;
            }
            match meets {
                Meets::Answer(status, body) | Meets::Late(_, status, body) => Ok(Answer {
                    status,
                    content_type: Some("application/json".into()),
                    body: Bytes::from(body.to_string()),
                }),
                Meets::NeverLeaves => Err(Unanswered::new(Why::NeverLeft, "away")),
                Meets::Lost => Err(Unanswered::new(Why::Unknown, "lost")),
                Meets::Never => {
                    let _waits = Waits(Some(place));
                    std::future::pending().await
                }
            }
        })
    }
}

/// A conversation with `scout`, and the place it is at.
pub struct Phone {
    pub place: Arc<Place>,
    pub talk: Conversation,
    events: mpsc::UnboundedReceiver<Event>,
    lines: mpsc::UnboundedReceiver<Peer>,
}

pub fn place(is_hub: bool) -> (Arc<Place>, mpsc::UnboundedReceiver<Peer>) {
    let (lines, lined) = mpsc::unbounded_channel();
    let place = Place {
        is_hub,
        inside: Mutex::default(),
        lines,
    };
    (Arc::new(place), lined)
}

impl Phone {
    pub fn at(is_hub: bool) -> Self {
        Self::with(is_hub, Vec::new(), |_| {})
    }

    pub fn with(is_hub: bool, held: Vec<Outgoing>, has: impl FnOnce(&Place)) -> Self {
        Self::to("scout", is_hub, held, has)
    }

    pub fn to(agent: &str, is_hub: bool, held: Vec<Outgoing>, has: impl FnOnce(&Place)) -> Self {
        let (place, lines) = place(is_hub);
        has(&place);
        let way = way(&place);
        let (began, sleeps) = (Instant::now(), Arc::clone(&place));
        let clock = Clock::by(move || began.elapsed() + sleeps.inside().slept);
        let (talk, events) = Conversation::open_by(clock, way, agent, held);
        Self {
            place,
            talk,
            events,
            lines,
        }
    }

    pub async fn line(&mut self) -> Peer {
        timeout(Duration::from_secs(600), self.lines.recv())
            .await
            .expect("the phone doesn't connect")
            .unwrap()
    }

    pub fn say(&self, text: &str) -> Uuid {
        let id = Uuid::new_v4();
        self.talk.say(id, text);
        id
    }

    /// All that happened, up to now.
    pub async fn told(&mut self) -> Vec<Event> {
        settle().await;
        std::iter::from_fn(|| self.events.try_recv().ok()).collect()
    }

    /// All that happens up to `last`.
    pub async fn until(&mut self, last: &Event) -> Vec<Event> {
        let mut told = Vec::new();
        while told.last() != Some(last) {
            match timeout(Duration::from_secs(600), self.events.recv()).await {
                Ok(Some(event)) => told.push(event),
                _ => panic!("{last:?} didn't happen, but {told:?}"),
            }
        }
        told
    }
}

pub fn sentences(told: &[Event]) -> Vec<&str> {
    told.iter()
        .filter_map(|event| match event {
            Event::Sentence { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

/// `told` without the words as they came and the times.
pub fn plain(told: Vec<Event>) -> Vec<Event> {
    told.into_iter()
        .filter(|event| !matches!(event, Event::Words { .. } | Event::Timed { .. }))
        .collect()
}

/// When something was written that is too old to go to a workspace unasked.
pub const LONG_AGO: &str = "2026-01-01T21:00:00.000Z";

pub fn typed(text: &str) -> Outgoing {
    serde_json::from_value(json!({
        "id": Uuid::new_v4(),
        "agent": "scout",
        "text": text,
        "at": humantime::format_rfc3339_millis(SystemTime::now()).to_string(),
        "state": "waiting",
        "tried": false,
    }))
    .unwrap()
}
