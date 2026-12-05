//! Hearing a learner: what someone learning a language says, spoken with an
//! English accent, is heard by OpenAI's transcription told as much. The
//! models on this computer hear such speech as English sound-alikes ("You now
//! vo" for *Eu não vou*); told who's speaking, OpenAI's hears what was meant.

use std::sync::Arc;
use std::time::Duration;

use eyre::{Result, bail, eyre};
use serde::Deserialize;

use crate::resample::SPEECH_RATE as RATE;
use crate::voices::Language;

/// Ears in the cloud, for what a learner finishes saying.
pub trait CloudEars: Send + Sync {
    /// What `samples` (16 kHz mono) say, heard as someone learning `language`.
    fn transcribe(&self, samples: &[f32], language: Language) -> Result<String>;
}

/// The key to use, looked up each time: `None` when there's none.
pub type KeySource = Arc<dyn Fn() -> Result<Option<String>> + Send + Sync>;

const MODEL: &str = "gpt-4o-transcribe";

/// OpenAI's transcription, with the key Desk keeps for OpenAI voices.
pub struct OpenAiEars {
    base: String,
    key: KeySource,
    agent: ureq::Agent,
}

impl OpenAiEars {
    pub fn new(key: KeySource) -> Self {
        Self::at("https://api.openai.com", key)
    }

    /// At `base` instead of OpenAI's own address.
    pub fn at(base: impl Into<String>, key: KeySource) -> Self {
        let agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .max_redirects(0)
            .timeout_connect(Some(Duration::from_secs(3)))
            .build()
            .into();
        Self {
            base: base.into().trim_end_matches('/').to_string(),
            key,
            agent,
        }
    }
}

/// What OpenAI is told about who's talking. Naming the language matters:
/// told only "another language", it heard half as much right.
pub fn prompt(language: Language) -> String {
    let name = language.name();
    format!(
        "Someone learning {name}, talking to their tutor. They speak mostly {name}, \
         with a strong English accent and beginner mistakes, and sometimes ask \
         questions in English."
    )
}

/// How long to wait for words back: a couple of seconds over what a turn
/// usually takes, longer for a long one, before hearing it here instead.
fn timeout(samples: usize) -> Duration {
    let seconds = samples as u64 / RATE as u64;
    Duration::from_secs(4 + seconds / 5).min(Duration::from_secs(15))
}

impl CloudEars for OpenAiEars {
    fn transcribe(&self, samples: &[f32], language: Language) -> Result<String> {
        let key =
            (self.key)()?.ok_or_else(|| eyre!("there's no OpenAI key in Settings → Voices"))?;
        let boundary = "desk-voice-learner-7f3a9c";
        let body = multipart(
            boundary,
            &[
                ("model", MODEL),
                ("prompt", &prompt(language)),
                ("response_format", "json"),
            ],
            &wav(samples),
        );
        let mut response = self
            .agent
            .post(&format!("{}/v1/audio/transcriptions", self.base))
            .config()
            .timeout_global(Some(timeout(samples.len())))
            .build()
            .header("Authorization", &format!("Bearer {key}"))
            .content_type(&format!("multipart/form-data; boundary={boundary}"))
            .send(&body[..])
            .map_err(|e| eyre!("couldn't reach OpenAI: {e}"))?;
        let status = response.status();
        let text = response.body_mut().read_to_string()?;
        if !status.is_success() {
            #[derive(Deserialize)]
            struct Failure {
                error: Message,
            }
            #[derive(Deserialize)]
            struct Message {
                message: String,
            }
            let why = serde_json::from_str::<Failure>(&text)
                .map(|f| f.error.message)
                .unwrap_or_else(|_| text.chars().take(200).collect());
            bail!("OpenAI wouldn't transcribe it ({status}): {why}");
        }
        #[derive(Deserialize)]
        struct Heard {
            text: String,
        }
        Ok(serde_json::from_str::<Heard>(&text)?
            .text
            .trim()
            .to_string())
    }
}

/// `fields` and a WAV file, as `multipart/form-data`.
fn multipart(boundary: &str, fields: &[(&str, &str)], wav: &[u8]) -> Vec<u8> {
    let mut body = Vec::with_capacity(wav.len() + 1024);
    for (name, value) in fields {
        body.extend_from_slice(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n"
            )
            .as_bytes(),
        );
    }
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"speech.wav\"\r\n\
             Content-Type: audio/wav\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(wav);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    body
}

/// 16 kHz mono 16-bit WAV.
fn wav(samples: &[f32]) -> Vec<u8> {
    let data = (samples.len() * 2) as u32;
    let mut out = Vec::with_capacity(44 + data as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&RATE.to_le_bytes());
    out.extend_from_slice(&(RATE * 2).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data.to_le_bytes());
    for s in samples {
        out.extend_from_slice(&((s.clamp(-1.0, 1.0) * i16::MAX as f32) as i16).to_le_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::sync::mpsc;

    /// A server that answers one request with `status` and `body`, and hands
    /// back the request it was sent.
    fn serve(status: &'static str, body: &'static str) -> (String, mpsc::Receiver<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut head = String::new();
            let mut length = 0;
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if let Some(v) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = v.trim().parse().unwrap();
                }
                head.push_str(&line);
                if line == "\r\n" {
                    break;
                }
            }
            let mut rest = vec![0; length];
            reader.read_exact(&mut rest).unwrap();
            head.push_str(&String::from_utf8_lossy(&rest));
            let mut stream = stream;
            write!(
                stream,
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
            tx.send(head).unwrap();
        });
        (base, rx)
    }

    fn key(k: Option<&'static str>) -> KeySource {
        Arc::new(move || Ok(k.map(String::from)))
    }

    #[test]
    fn sends_a_learners_speech_with_who_they_are() {
        let (base, sent) = serve("200 OK", r#"{"text":" Eu não vou trabalhar hoje. "}"#);
        let ears = OpenAiEars::at(base, key(Some("sk-test")));
        let text = ears
            .transcribe(&vec![0.1; RATE as usize], Language::BrazilianPortuguese)
            .unwrap();
        assert_eq!(text, "Eu não vou trabalhar hoje.");
        let request = sent.recv().unwrap();
        assert!(request.starts_with("POST /v1/audio/transcriptions"));
        assert!(request.contains("Bearer sk-test"));
        assert!(request.contains("gpt-4o-transcribe"));
        assert!(request.contains("Someone learning Brazilian Portuguese"));
        assert!(request.contains("RIFF"));
    }

    #[test]
    fn a_refusal_says_why() {
        let (base, _sent) = serve(
            "429 Too Many Requests",
            r#"{"error":{"message":"Rate limit reached"}}"#,
        );
        let ears = OpenAiEars::at(base, key(Some("sk-test")));
        let e = ears
            .transcribe(&[0.0; 1600], Language::Spanish)
            .unwrap_err()
            .to_string();
        assert!(e.contains("429") && e.contains("Rate limit reached"), "{e}");
    }

    #[test]
    fn without_a_key_nothing_is_sent() {
        let ears = OpenAiEars::at("http://127.0.0.1:9", key(None));
        let e = ears.transcribe(&[0.0; 1600], Language::French).unwrap_err();
        assert!(e.to_string().contains("no OpenAI key"));
    }

    #[test]
    fn audio_goes_as_16_bit_wav() {
        let w = wav(&[0.0, 1.0, -1.0]);
        assert_eq!(&w[..4], b"RIFF");
        assert_eq!(w.len(), 44 + 6);
        assert_eq!(i16::from_le_bytes([w[46], w[47]]), i16::MAX);
    }
}
