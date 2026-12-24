use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use desk_mobile_link::{Failed, Link, Socket};
use futures_util::{SinkExt as _, StreamExt as _};
use serde_json::json;
use tokio::sync::{Notify, mpsc};
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::Message;

/// The most the page is given that it hasn't taken yet.
const WINDOW: usize = 1024 * 1024;
const MAX_MESSAGE: usize = 16 * 1024 * 1024;
const WAITING: usize = 64;
const FAREWELL: Duration = Duration::from_secs(2);
/// How a socket that broke is said to have closed.
const BROKE: u16 = 1006;
const NO_CODE: u16 = 1005;

/// What passes between the page and a socket. To the page, text is an event
/// in JSON and bytes are a frame.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Frame {
    Text(String),
    Binary(Vec<u8>),
}

/// Gives the page something, in order.
pub type Gives = Box<dyn Fn(Frame) + Send + Sync>;

/// The sockets the page has open to its computers.
#[derive(Default)]
pub struct Sockets {
    last: AtomicU32,
    open: Arc<Mutex<HashMap<u32, Open>>>,
}

struct Open {
    /// Dropped, the socket closes.
    says: mpsc::Sender<Frame>,
    credit: Arc<Credit>,
}

/// What the page has been given and hasn't taken.
#[derive(Default)]
struct Credit {
    owed: AtomicUsize,
    taken: Notify,
}

impl Credit {
    fn has_room(&self) -> bool {
        self.owed.load(Ordering::Acquire) < WINDOW
    }

    fn take(&self, bytes: usize) {
        let less = |owed: usize| Some(owed.saturating_sub(bytes));
        let _ = self
            .owed
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, less);
        self.taken.notify_one();
    }
}

impl Sockets {
    fn open_now(&self) -> MutexGuard<'_, HashMap<u32, Open>> {
        self.open.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Opens the socket at `path` over `link`: its id. How it goes is told to
    /// `gives`.
    pub fn open(&self, link: Arc<Link>, path: String, gives: Gives) -> u32 {
        let id = self.last.fetch_add(1, Ordering::Relaxed);
        let (says, said) = mpsc::channel(WAITING);
        let credit = Arc::new(Credit::default());
        let open = Open {
            says,
            credit: Arc::clone(&credit),
        };
        self.open_now().insert(id, open);
        let all = Arc::clone(&self.open);
        tokio::spawn(async move {
            relay(link, &path, said, &gives, &credit).await;
            all.lock()
                .unwrap_or_else(PoisonError::into_inner)
                .remove(&id);
        });
        id
    }

    /// Sends a frame; one to a socket that has closed goes nowhere, as in a
    /// browser.
    pub async fn send(&self, id: u32, frame: Frame) {
        let says = self.open_now().get(&id).map(|open| open.says.clone());
        if let Some(says) = says {
            let _ = says.send(frame).await;
        }
    }

    /// The page has taken `bytes` more of what it was given.
    pub fn took(&self, id: u32, bytes: usize) {
        if let Some(open) = self.open_now().get(&id) {
            open.credit.take(bytes);
        }
    }

    pub fn close(&self, id: u32) {
        self.open_now().remove(&id);
    }

    /// The page that had them is gone.
    pub fn close_all(&self) {
        self.open_now().clear();
    }
}

fn closed(code: u16, reason: &str) -> Frame {
    let clean = code != BROKE;
    event(&json!({ "type": "close", "code": code, "reason": reason, "clean": clean }))
}

fn event(event: &serde_json::Value) -> Frame {
    Frame::Text(event.to_string())
}

async fn relay(
    link: Arc<Link>,
    path: &str,
    mut said: mpsc::Receiver<Frame>,
    gives: &Gives,
    credit: &Credit,
) {
    let opened = link.socket(path, MAX_MESSAGE).await;
    drop(link);
    match opened {
        Ok(socket) => {
            gives(event(&json!({ "type": "open" })));
            let (code, reason) = pump(socket, &mut said, gives, credit).await;
            gives(closed(code, &reason));
        }
        Err(why) => {
            gives(event(&json!({ "type": "error" })));
            gives(closed(BROKE, &why.to_string()));
        }
    }
}

/// Carries both ways until either side closes: the close's code and reason.
/// Neither way waits for the other, or a hub that sends more than the page
/// takes would never hear from it.
async fn pump(
    socket: Socket,
    said: &mut mpsc::Receiver<Frame>,
    gives: &Gives,
    credit: &Credit,
) -> (u16, String) {
    let broke = || (BROKE, Failed::Lost.to_string());
    let (mut goes, mut comes) = socket.split();
    let hears = async {
        loop {
            if !credit.has_room() {
                credit.taken.notified().await;
                continue;
            }
            match comes.next().await {
                Some(Ok(Message::Text(text))) => {
                    credit.owed.fetch_add(text.len(), Ordering::AcqRel);
                    let n = text.len();
                    gives(event(
                        &json!({ "type": "text", "data": text.as_str(), "n": n }),
                    ));
                }
                Some(Ok(Message::Binary(bytes))) => {
                    credit.owed.fetch_add(bytes.len(), Ordering::AcqRel);
                    gives(Frame::Binary(bytes.to_vec()));
                }
                Some(Ok(Message::Close(close))) => {
                    return close.map_or((NO_CODE, String::new()), |close| {
                        (close.code.into(), close.reason.to_string())
                    });
                }
                Some(Ok(_)) => {}
                Some(Err(_)) | None => return broke(),
            }
        }
    };
    let says = async {
        while let Some(frame) = said.recv().await {
            let message = match frame {
                Frame::Text(text) => Message::text(text),
                Frame::Binary(bytes) => Message::binary(bytes),
            };
            if goes.send(message).await.is_err() {
                return broke();
            }
        }
        let _ = timeout(FAREWELL, goes.close()).await;
        (NO_CODE, String::new())
    };
    tokio::select! {
        ended = hears => ended,
        ended = says => ended,
    }
}

/// An answer as the page reads it: the length of its head, big-endian in four
/// bytes, the head's JSON, then the body.
pub fn framed(status: u16, content_type: Option<&str>, body: &[u8]) -> Vec<u8> {
    let head = json!({ "status": status, "contentType": content_type }).to_string();
    let length = u32::try_from(head.len()).unwrap_or(u32::MAX);
    [&length.to_be_bytes(), head.as_bytes(), body].concat()
}

#[cfg(test)]
mod tests {
    use desk_mobile_link::testing::Computer;
    use tokio::sync::mpsc::UnboundedReceiver;

    use super::*;

    struct Page {
        sockets: Sockets,
        link: Arc<Link>,
        computer: Arc<Computer>,
    }

    impl Page {
        fn new() -> Self {
            let computer = Computer::new([]);
            let link = Link::keep(computer.known(), computer.dial(), Arc::new(|| true));
            Self {
                sockets: Sockets::default(),
                link: Arc::new(link),
                computer,
            }
        }

        fn open(&self, path: &str) -> (u32, UnboundedReceiver<Frame>) {
            let (gives, given) = mpsc::unbounded_channel();
            let gives = Box::new(move |frame| {
                let _ = gives.send(frame);
            });
            let id = self
                .sockets
                .open(Arc::clone(&self.link), path.into(), gives);
            (id, given)
        }
    }

    async fn next(given: &mut UnboundedReceiver<Frame>) -> Frame {
        timeout(Duration::from_secs(20), given.recv())
            .await
            .expect("waited too long")
            .expect("no more to come")
    }

    #[tokio::test]
    async fn text_and_bytes_go_both_ways_until_the_page_closes() {
        let page = Page::new();
        let (id, mut given) = page.open("/ws/echo");
        assert_eq!(next(&mut given).await, event(&json!({ "type": "open" })));
        page.sockets.send(id, Frame::Text("héllo".into())).await;
        let text = json!({ "type": "text", "data": "héllo", "n": 6 });
        assert_eq!(next(&mut given).await, event(&text));
        page.sockets.send(id, Frame::Binary(vec![1, 2])).await;
        assert_eq!(next(&mut given).await, Frame::Binary(vec![1, 2]));
        page.sockets.close(id);
        assert_eq!(next(&mut given).await, closed(NO_CODE, ""));
        assert_eq!(given.recv().await, None);
        page.sockets.send(id, Frame::Text("late".into())).await;
        page.sockets.took(id, 5);
    }

    #[tokio::test]
    async fn one_that_doesnt_open_or_breaks_says_so() {
        let page = Page::new();
        let (_, mut given) = page.open("/ws/no");
        assert_eq!(next(&mut given).await, event(&json!({ "type": "error" })));
        assert_eq!(
            next(&mut given).await,
            closed(BROKE, &Failed::Refused.to_string())
        );

        let (_, mut given) = page.open("/ws/echo");
        assert_eq!(next(&mut given).await, event(&json!({ "type": "open" })));
        page.computer.hang_up.notify_one();
        assert_eq!(
            next(&mut given).await,
            closed(BROKE, &Failed::Lost.to_string())
        );
    }

    #[tokio::test]
    async fn the_page_is_given_no_more_than_it_takes() {
        const FRAME: usize = 256 * 1024;
        let page = Page::new();
        let (id, mut given) = page.open("/ws/echo");
        next(&mut given).await;
        for _ in 0..6 {
            page.sockets.send(id, Frame::Binary(vec![9; FRAME])).await;
        }
        for _ in 0..WINDOW / FRAME {
            next(&mut given).await;
        }
        let more = timeout(Duration::from_millis(300), given.recv()).await;
        assert!(more.is_err(), "it was given more than it took");
        page.sockets.took(id, WINDOW);
        next(&mut given).await;
        next(&mut given).await;
    }

    #[test]
    fn an_answer_is_framed_as_the_page_reads_it() {
        let framed = framed(200, Some("text/plain"), b"body");
        let (length, rest) = framed.split_first_chunk::<4>().unwrap();
        let (head, body) = rest.split_at(u32::from_be_bytes(*length) as usize);
        let head: serde_json::Value = serde_json::from_slice(head).unwrap();
        assert_eq!(head, json!({ "status": 200, "contentType": "text/plain" }));
        assert_eq!(body, b"body");
    }
}
