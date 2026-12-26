//! A hub to test against, which pairs, renews and forgets a phone as a real
//! one does.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime};

use futures_util::{SinkExt as _, StreamExt as _};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
use url::Url;

use super::Hubs;
use super::door::Reach;
use crate::vault::Vault;

pub(crate) const CODE: &str = "K7Q2XM";

#[derive(Debug, Clone)]
pub(crate) struct Asked {
    pub(crate) what: String,
    pub(crate) token: Option<String>,
    pub(crate) body: Value,
}

#[derive(Default)]
pub(crate) struct Inside {
    pub(crate) asked: Vec<Asked>,
    /// How the code stands.
    pub(crate) standing: &'static str,
    given: u32,
    /// Whom it takes the phone's next codes to be approved by.
    pub(crate) person: &'static str,
    pub(crate) token: Option<String>,
    pub(crate) previous: Option<String>,
    /// What a path is answered with, whatever it would be.
    pub(crate) instead: HashMap<&'static str, (u16, String)>,
    /// The paths whose answers are lost on their way.
    pub(crate) loses: HashSet<&'static str>,
    /// How many of the next requests are lost before they come.
    pub(crate) drops: u32,
    /// Called as a new token is made, before it is sent.
    pub(crate) as_given: Option<Box<dyn Fn() + Send>>,
    /// The hashes of the secrets it lets a phone in by.
    pub(crate) invited: HashSet<String>,
    renewing: u32,
    pub(crate) most_renewing: u32,
}

pub(crate) struct FakeHub {
    pub(crate) address: Url,
    inside: Arc<Mutex<Inside>>,
}

impl Inside {
    fn new_token(&mut self) -> String {
        self.given += 1;
        let token = format!("secret-token-{}", self.given);
        self.previous = self.token.replace(token.clone());
        if let Some(as_given) = &self.as_given {
            as_given();
        }
        token
    }

    fn answer(&mut self, asked: &Asked) -> (u16, Value) {
        let is_known =
            asked.token.is_some() && [&self.token, &self.previous].contains(&&asked.token);
        match asked.what.as_str() {
            "POST /api/pair/device/request" => (
                200,
                json!({
                    "code": CODE,
                    "approve_url": format!("/pair?code={CODE}"),
                    "name": "Example Works",
                }),
            ),
            what if what.starts_with("GET /api/pair/device/status/") => match self.standing {
                "gone" => (404, Value::Null),
                "approved" => {
                    self.standing = "used";
                    let token = self.new_token();
                    self.previous = None;
                    let identity = json!({ "display_name": "Ada Example", "email": null });
                    let body =
                        json!({ "status": "approved", "token": token, "identity": identity });
                    (200, body)
                }
                "used" => (200, json!({ "status": "approved" })),
                standing => (200, json!({ "status": standing })),
            },
            "POST /api/pair/device/join" => {
                let secret = asked.body["secret"].as_str().unwrap_or_default();
                let hash = blake3::hash(secret.as_bytes()).to_hex().to_string();
                match self.invited.contains(&hash) {
                    true => (
                        200,
                        json!({
                            "token": self.new_token(),
                            "expires_at": null,
                            "identity": { "id": self.person, "display_name": "Ada Example" },
                            "name": "Example Works",
                        }),
                    ),
                    false => (403, json!({ "error": "not_invited" })),
                }
            }
            _ if !is_known => (401, Value::Null),
            "POST /api/pair/device/rotate" => match asked.token == self.previous {
                true => (409, Value::Null),
                false => (200, json!({ "rotated": true, "token": self.new_token() })),
            },
            "POST /api/pair/device/revoke-self" => {
                (self.token, self.previous) = (None, None);
                (200, json!({ "revoked": true }))
            }
            "GET /api/me" => (
                200,
                json!({ "id": self.person, "display_name": "Ada Example", "workspace": "Example Works" }),
            ),
            _ => (200, json!({ "asked": asked.what })),
        }
    }
}

impl FakeHub {
    pub(crate) async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let inside = Arc::new(Mutex::new(Inside {
            standing: "pending",
            person: "ada",
            ..Inside::default()
        }));
        let hub = Self {
            address: Url::parse(&address).unwrap(),
            inside: Arc::clone(&inside),
        };
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                tokio::spawn(serve(stream, Arc::clone(&inside)));
            }
        });
        hub
    }

    pub(crate) fn reach() -> Reach {
        desk_mobile_link::tls::install();
        Reach {
            client: desk_net::loopback(),
            allows: |_| true,
        }
    }

    /// The hubs of a phone that reaches those made here.
    pub(crate) fn hubs(vault: Box<dyn Vault>, folder: &Path) -> Arc<Hubs> {
        Hubs::reached(vault, folder, Self::reach(), SystemTime::now)
    }

    pub(crate) fn inside(&self) -> MutexGuard<'_, Inside> {
        self.inside.lock().unwrap()
    }

    /// How often it was asked for what starts with `what`.
    pub(crate) fn times(&self, what: &str) -> usize {
        let inside = self.inside();
        let asked = inside.asked.iter();
        asked.filter(|asked| asked.what.starts_with(what)).count()
    }

    pub(crate) async fn until_asked(&self, what: &str, times: usize) {
        let asked = async {
            while self.times(what) < times {
                tokio::time::sleep(Duration::from_millis(2)).await;
            }
        };
        tokio::time::timeout(Duration::from_secs(20), asked)
            .await
            .unwrap_or_else(|_| panic!("it wasn't asked for {what} {times} times"));
    }
}

async fn serve(mut stream: TcpStream, inside: Arc<Mutex<Inside>>) {
    let mut start = [0; 4];
    while stream.peek(&mut start).await.is_ok_and(|n| n > 0 && n < 4) {
        tokio::task::yield_now().await;
    }
    let mut head = [0; 2048];
    let peeked = stream.peek(&mut head).await.unwrap_or(0);
    if head[..peeked].starts_with(b"GET /ws") {
        return echo(stream, inside).await;
    }
    let mut read = Vec::new();
    let (head_ends, length) = loop {
        let mut some = [0; 4096];
        match stream.read(&mut some).await {
            Ok(n) if n > 0 => read.extend_from_slice(&some[..n]),
            _ => return,
        }
        let Some(ends) = read.windows(4).position(|w| w == b"\r\n\r\n") else {
            continue;
        };
        let head = String::from_utf8_lossy(&read[..ends]).to_lowercase();
        let length = head
            .lines()
            .find_map(|line| line.strip_prefix("content-length: "))
            .map_or(0, |length| length.parse::<usize>().unwrap());
        if read.len() >= ends + 4 + length {
            break (ends, length);
        }
    };
    let head = String::from_utf8_lossy(&read[..head_ends]).into_owned();
    let what: Vec<&str> = head.split(' ').take(2).collect();
    let asked = Asked {
        what: what.join(" "),
        token: head
            .lines()
            .find_map(|line| line.strip_prefix("authorization: Bearer "))
            .map(str::to_owned),
        body: serde_json::from_slice(&read[head_ends + 4..][..length]).unwrap_or(Value::Null),
    };
    let path = what[1].to_owned();
    {
        let mut inside = inside.lock().unwrap();
        if inside.drops > 0 {
            inside.drops -= 1;
            return;
        }
    }
    let is_renewal = path.ends_with("/rotate");
    if is_renewal {
        {
            let mut inside = inside.lock().unwrap();
            inside.renewing += 1;
            inside.most_renewing = inside.most_renewing.max(inside.renewing);
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    let (status, body, is_lost) = {
        let mut inside = inside.lock().unwrap();
        inside.renewing -= u32::from(is_renewal);
        inside.asked.push(asked.clone());
        let (status, body) = match inside.instead.get(path.as_str()) {
            Some((status, body)) => (*status, body.clone()),
            None => {
                let (status, body) = inside.answer(&asked);
                (status, body.to_string())
            }
        };
        (status, body, inside.loses.contains(path.as_str()))
    };
    if is_lost {
        return;
    }
    let place = match status {
        300..=399 => format!("location: {body}\r\n"),
        _ => String::new(),
    };
    let answer = format!(
        "HTTP/1.1 {status} Said\r\n{place}content-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(answer.as_bytes()).await;
    let _ = stream.shutdown().await;
}

async fn echo(stream: TcpStream, inside: Arc<Mutex<Inside>>) {
    let hears = |request: &Request, response: Response| {
        inside.lock().unwrap().asked.push(Asked {
            what: format!("GET {}", request.uri()),
            token: request
                .headers()
                .get("authorization")
                .and_then(|said| said.to_str().ok()?.strip_prefix("Bearer "))
                .map(str::to_owned),
            body: Value::Null,
        });
        let instead = inside
            .lock()
            .unwrap()
            .instead
            .get(request.uri().path())
            .cloned();
        match instead {
            Some((status, body)) => {
                let refusal = Response::builder().status(status).body(Some(body)).unwrap();
                Err(refusal)
            }
            None => Ok(response),
        }
    };
    let Ok(mut socket) = tokio_tungstenite::accept_hdr_async(stream, hears).await else {
        return;
    };
    while let Some(Ok(message)) = socket.next().await {
        if message.is_close() || socket.send(message).await.is_err() {
            return;
        }
    }
}
