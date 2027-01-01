//! Fish Audio, asked by the phone itself for the sound of a sentence, as the
//! person's computer asks it. What it says is never passed on: it can quote
//! the key.

use std::sync::{Mutex, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use desk_mobile_link::{Answer, tls};
use reqwest::header::{CONTENT_TYPE, HeaderValue};
use reqwest::{Client, StatusCode};
use serde_json::json;

use crate::page::MAX_MESSAGE;

const ADDRESS: &str = "https://api.fish.audio";
/// The model that costs nothing, which speaks where none is named. It takes no
/// other speed than its own.
const FREE_MODEL: &str = "s2.1-pro-free";
const SLOWEST: f32 = 0.5;
const FASTEST: f32 = 2.0;
/// However long anyone waits for it.
const MADE_WITHIN: Duration = Duration::from_secs(20);
/// How much one phone may have said in a day, as much as its computer makes for
/// it besides: more than anyone listens to, and an end to what would go on
/// asking by itself. It is counted only for as long as the app runs.
const DAY_BYTES: usize = 200_000;
const DAY: u64 = 24 * 60 * 60;
/// How much of a refusal is looked at.
const MOST_REFUSED: usize = 16 * 1024;

/// What is to be said, and in which voice.
#[derive(Debug, Clone, PartialEq)]
pub struct Words {
    pub model: Option<String>,
    pub voice: Option<String>,
    pub speed: Option<f32>,
    pub text: String,
}

/// Why the phone itself wasn't given the sound of it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum Unspoken {
    #[error("the phone has no key")]
    NoKey,
    #[error("the key isn't taken")]
    NoAccess,
    #[error("there is no credit left")]
    NoCredit,
    #[error("there is no such voice")]
    VoiceGone,
    #[error("it is asked too much")]
    Busy,
    #[error("the phone had as much as it may today")]
    DailyLimit,
    #[error("it can't be reached")]
    Unreachable,
    #[error("it isn't well")]
    Unavailable,
}

pub(crate) struct Fish {
    client: Client,
    address: String,
    had: Mutex<Had>,
}

/// How many bytes were said on a day.
#[derive(Default)]
struct Had {
    day: u64,
    bytes: usize,
}

impl Had {
    /// Whether `more` may be said too, which counts it.
    fn lets(&mut self, day: u64, more: usize) -> bool {
        if self.day != day {
            *self = Self { day, bytes: 0 };
        }
        let may = self.bytes + more <= DAY_BYTES;
        if may {
            self.bytes += more;
        }
        may
    }
}

fn today() -> u64 {
    let since = SystemTime::now().duration_since(UNIX_EPOCH);
    since.unwrap_or_default().as_secs() / DAY
}

/// Whether `id` can be a voice's at all.
fn is_plausible(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

impl Fish {
    /// Over https, and never sent on elsewhere.
    pub(crate) fn over_https() -> Self {
        tls::install();
        Self::at(ADDRESS, desk_net::remote())
    }

    pub(crate) fn at(address: &str, client: Client) -> Self {
        Self {
            client,
            address: address.trim_end_matches('/').to_owned(),
            had: Mutex::default(),
        }
    }

    /// The sound of `words`, asked for once with `key`. Dropped, it is asked
    /// for no more.
    pub(crate) async fn says(&self, key: &str, words: &Words) -> Result<Answer, Unspoken> {
        let model = words.model.as_deref().map(str::trim);
        let model = model.filter(|model| !model.is_empty());
        let model = model.unwrap_or(FREE_MODEL);
        let mut body = json!({
            "text": words.text,
            "format": "mp3",
            "mp3_bitrate": 128,
            "latency": "balanced",
        });
        if let Some(voice) = &words.voice {
            if !is_plausible(voice) {
                return Err(Unspoken::VoiceGone);
            }
            body["reference_id"] = json!(voice);
        }
        if let Some(speed) = words.speed.filter(|speed| *speed > 0.0)
            && model != FREE_MODEL
        {
            body["prosody"] = json!({ "speed": speed.clamp(SLOWEST, FASTEST) });
        }
        let model = HeaderValue::from_str(model).map_err(|_| Unspoken::Unavailable)?;
        let may = {
            let mut had = self.had.lock().unwrap_or_else(PoisonError::into_inner);
            had.lets(today(), words.text.len())
        };
        if !may {
            return Err(Unspoken::DailyLimit);
        }
        let asked = self
            .client
            .post(format!("{}/v1/tts", self.address))
            .timeout(MADE_WITHIN)
            .bearer_auth(key)
            .header("model", model)
            .header(CONTENT_TYPE, "application/json")
            .body(body.to_string());
        let mut answer = asked.send().await.map_err(|why| match why.is_builder() {
            true => Unspoken::NoAccess,
            false => Unspoken::Unreachable,
        })?;
        let status = answer.status();
        if status != StatusCode::OK {
            let said = desk_net::read_capped(&mut answer, MOST_REFUSED).await;
            let why = why_refused(status, &said.unwrap_or_default());
            tracing::warn!(status = status.as_u16(), %why, "Fish Audio made no voice for the phone");
            return Err(why);
        }
        let kind = answer.headers().get(CONTENT_TYPE);
        let content_type = kind.and_then(|kind| kind.to_str().ok()).map(str::to_owned);
        let body = desk_net::read_capped(&mut answer, MAX_MESSAGE)
            .await
            .map_err(|_| Unspoken::Unreachable)?;
        Ok(Answer {
            status: status.as_u16(),
            content_type,
            body: body.into(),
        })
    }
}

/// As the computer takes it.
fn why_refused(status: StatusCode, said: &[u8]) -> Unspoken {
    let said = String::from_utf8_lossy(said).to_ascii_lowercase();
    let says = |words: &[&str]| words.iter().any(|words| said.contains(words));
    if says(&["quota_exceeded", "insufficient_quota"]) {
        return Unspoken::NoCredit;
    }
    if says(&[
        "reference not found",
        "model not found",
        "voice not found",
        "voice_not_found",
    ]) {
        return Unspoken::VoiceGone;
    }
    match status.as_u16() {
        402 => Unspoken::NoCredit,
        404 => Unspoken::VoiceGone,
        401 | 403 => Unspoken::NoAccess,
        429 => Unspoken::Busy,
        _ => Unspoken::Unavailable,
    }
}

#[cfg(test)]
pub(crate) mod testing {
    use std::sync::Arc;

    use serde_json::Value;
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
    use tokio::net::TcpListener;

    use super::*;

    /// What a request had: its headers in small letters, and its body.
    #[derive(Debug, Clone)]
    pub(crate) struct Asked {
        pub(crate) head: String,
        pub(crate) body: Value,
    }

    /// One that answers each request as it is told to.
    pub(crate) struct FakeFish {
        pub(crate) address: String,
        pub(crate) asked: Arc<Mutex<Vec<Asked>>>,
        pub(crate) answers: Arc<Mutex<(u16, &'static str)>>,
    }

    /// One that can't be reached.
    pub(crate) fn nowhere() -> Fish {
        tls::install();
        Fish::at("http://127.0.0.1:9", desk_net::loopback())
    }

    impl FakeFish {
        pub(crate) async fn start() -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let fake = Self {
                address: format!("http://{}", listener.local_addr().unwrap()),
                asked: Arc::default(),
                answers: Arc::new(Mutex::new((200, "sound"))),
            };
            let (asked, answers) = (Arc::clone(&fake.asked), Arc::clone(&fake.answers));
            tokio::spawn(async move {
                while let Ok((mut stream, _)) = listener.accept().await {
                    let mut read = Vec::new();
                    let (head, length) = loop {
                        if stream.read_buf(&mut read).await.unwrap_or(0) == 0 {
                            break (None, 0);
                        }
                        let text = String::from_utf8_lossy(&read);
                        let Some((head, _)) = text.split_once("\r\n\r\n") else {
                            continue;
                        };
                        let head = head.to_owned();
                        let length = head
                            .to_ascii_lowercase()
                            .lines()
                            .find_map(|line| line.strip_prefix("content-length: ")?.parse().ok());
                        break (Some(head), length.unwrap_or(0));
                    };
                    let Some(head) = head else { continue };
                    let from = head.len() + 4;
                    while read.len() < from + length {
                        if stream.read_buf(&mut read).await.unwrap_or(0) == 0 {
                            break;
                        }
                    }
                    let body = serde_json::from_slice(&read[from..]).unwrap_or_default();
                    asked.lock().unwrap().push(Asked { head, body });
                    let (status, said) = *answers.lock().unwrap();
                    let answer = format!(
                        "HTTP/1.1 {status} Said\r\ncontent-type: audio/mpeg\r\n\
                         location: /elsewhere\r\nconnection: close\r\n\
                         content-length: {}\r\n\r\n{said}",
                        said.len()
                    );
                    let _ = stream.write_all(answer.as_bytes()).await;
                }
            });
            fake
        }

        pub(crate) fn fish(&self) -> Fish {
            tls::install();
            Fish::at(&self.address, desk_net::loopback())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::testing::FakeFish;
    use super::*;

    fn words() -> Words {
        Words {
            model: Some("s2-pro".into()),
            voice: Some("0123".into()),
            speed: Some(1.2),
            text: "Good morning.".into(),
        }
    }

    #[tokio::test]
    async fn it_is_asked_as_the_computer_asks_it() {
        let fake = FakeFish::start().await;
        let fish = fake.fish();
        let answer = fish.says("a-key", &words()).await.unwrap();
        assert_eq!(&answer.body[..], b"sound");
        assert_eq!(answer.content_type.as_deref(), Some("audio/mpeg"));
        let free = Words {
            model: None,
            voice: None,
            ..words()
        };
        fish.says("a-key", &free).await.unwrap();

        let asked = fake.asked.lock().unwrap();
        let head = |of: usize| asked[of].head.to_ascii_lowercase();
        assert!(head(0).starts_with("post /v1/tts "));
        assert!(head(0).contains("\r\nauthorization: bearer a-key"));
        assert!(head(0).contains("\r\nmodel: s2-pro"));
        let speed = asked[0].body["prosody"]["speed"].as_f64().unwrap();
        assert!((speed - 1.2).abs() < 0.001);
        let mut body = asked[0].body.clone();
        body.as_object_mut().unwrap().remove("prosody");
        assert_eq!(
            body,
            json!({
                "text": "Good morning.",
                "format": "mp3",
                "mp3_bitrate": 128,
                "latency": "balanced",
                "reference_id": "0123",
            })
        );
        assert!(head(1).contains("\r\nmodel: s2.1-pro-free"));
        assert!(asked[1].body.get("prosody").is_none(), "it takes no speed");
        assert!(asked[1].body.get("reference_id").is_none());
    }

    #[tokio::test]
    async fn why_it_makes_none_is_told_without_what_it_says() {
        let fake = FakeFish::start().await;
        let fish = fake.fish();
        for (answer, why) in [
            ((401, "a-key is no key"), Unspoken::NoAccess),
            ((402, ""), Unspoken::NoCredit),
            ((400, "Reference not found"), Unspoken::VoiceGone),
            ((429, ""), Unspoken::Busy),
            ((500, ""), Unspoken::Unavailable),
            // It isn't followed elsewhere with the key.
            ((307, ""), Unspoken::Unavailable),
        ] {
            *fake.answers.lock().unwrap() = answer;
            let said = fish.says("a-key", &words()).await.err().unwrap();
            assert_eq!(said, why, "{answer:?}");
            assert!(!format!("{said} {said:?}").contains("a-key"));
        }
        assert_eq!(fake.asked.lock().unwrap().len(), 6);
        let odd = Words {
            voice: Some("../0123".into()),
            ..words()
        };
        assert_eq!(
            fish.says("a-key", &odd).await.err(),
            Some(Unspoken::VoiceGone)
        );
        assert_eq!(fake.asked.lock().unwrap().len(), 6);
    }

    #[test]
    fn a_phone_has_so_much_said_in_a_day() {
        let mut had = Had::default();
        assert!(had.lets(1, DAY_BYTES - 1));
        assert!(!had.lets(1, 2));
        assert!(had.lets(1, 1));
        assert!(!had.lets(1, 1));
        assert!(had.lets(2, 1));
    }
}
