use std::collections::HashSet;
use std::sync::{Mutex, MutexGuard, PoisonError};

use serde::Deserialize as _;
use serde_json::{Value, json};
use uuid::Uuid;

/// The most the page is given at once: an answer, or a socket's message.
pub(crate) const MAX_MESSAGE: usize = 16 * 1024 * 1024;

/// The page's calls, by the id it gave each. The page makes one again when it
/// can't tell what became of it: as iOS puts the app away, most often.
#[derive(Default)]
pub struct Calls(Mutex<HashSet<Uuid>>);

impl Calls {
    fn heard(&self) -> MutexGuard<'_, HashSet<Uuid>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether this is the first of that id.
    pub fn is_new(&self, id: Uuid) -> bool {
        self.heard().insert(id)
    }

    /// The page that made them is gone.
    pub fn forget(&self) {
        self.heard().clear();
    }
}

/// The bytes the page sent as a list of numbers, as it does once its own way
/// to send bytes has failed. None for anything else.
pub fn listed_bytes(list: &Value) -> Option<Vec<u8>> {
    Vec::deserialize(list).ok()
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
    use super::*;

    #[test]
    fn a_call_made_again_is_known_until_its_page_is_gone() {
        let calls = Calls::default();
        let [one, other] = [1, 2].map(Uuid::from_u128);
        assert!(calls.is_new(one));
        assert!(calls.is_new(other));
        assert!(!calls.is_new(one));
        calls.forget();
        assert!(calls.is_new(one));
    }

    #[test]
    fn only_a_list_of_bytes_is_taken_for_one() {
        assert_eq!(listed_bytes(&json!([])), Some(vec![]));
        assert_eq!(listed_bytes(&json!([0, 123, 255])), Some(vec![0, 123, 255]));
        for other in [
            json!({}),
            json!(null),
            json!("{}"),
            json!([256]),
            json!([-1]),
            json!([1.5]),
            json!(["1"]),
        ] {
            assert_eq!(listed_bytes(&other), None, "{other}");
        }
    }

    #[test]
    fn an_answer_is_framed_as_the_page_reads_it() {
        let framed = framed(200, Some("text/plain"), b"body");
        let (length, rest) = framed.split_first_chunk::<4>().unwrap();
        let (head, body) = rest.split_at(u32::from_be_bytes(*length) as usize);
        let head: Value = serde_json::from_slice(head).unwrap();
        assert_eq!(head, json!({ "status": 200, "contentType": "text/plain" }));
        assert_eq!(body, b"body");
    }
}
