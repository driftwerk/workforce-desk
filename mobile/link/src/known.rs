use serde::{Deserialize, Serialize};
use uuid::Uuid;
use workforce_phone_link::envelope::RelayAddress;
use workforce_phone_link::{LinkKeys, PublicKey, RoomId, Secret};

/// Longer than any code a computer shows.
const MAX_CODE: usize = 4 * 1024;

/// What a computer's QR code says.
#[derive(Debug, Clone, Deserialize)]
pub struct Code {
    pub(crate) relay: RelayAddress,
    pub(crate) room: RoomId,
    pub(crate) key: PublicKey,
    pub(crate) offer: Uuid,
    pub(crate) secret: Secret,
    /// What the computer is called, where it says.
    #[serde(default)]
    pub computer: Option<String>,
}

impl Code {
    /// The code in `text`, if it is one of Desk's.
    pub fn read(text: &str) -> Option<Self> {
        (text.len() <= MAX_CODE)
            .then(|| serde_json::from_str(text).ok())
            .flatten()
    }
}

/// A computer this phone is paired with: all it takes to reach it again.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Known {
    pub(crate) relay: RelayAddress,
    pub(crate) room: RoomId,
    pub(crate) key: PublicKey,
    pub(crate) phone: Uuid,
    pub(crate) pass: Secret,
    #[serde(with = "private")]
    pub(crate) keys: LinkKeys,
}

impl Known {
    /// Whether both are the same computer, however often it was paired.
    pub fn same_computer(&self, other: &Self) -> bool {
        self.key == other.key
    }
}

mod private {
    use base64::Engine as _;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use serde::{Deserialize as _, Deserializer, Serializer, de};
    use workforce_phone_link::LinkKeys;
    use zeroize::Zeroizing;

    pub(super) fn serialize<S: Serializer>(keys: &LinkKeys, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&Zeroizing::new(URL_SAFE_NO_PAD.encode(keys.private())))
    }

    pub(super) fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<LinkKeys, D::Error> {
        let text = Zeroizing::new(String::deserialize(d)?);
        let bytes = URL_SAFE_NO_PAD
            .decode(text.as_bytes())
            .map(Zeroizing::new)
            .map_err(|_| de::Error::custom("a key that isn't base64url"))?;
        let private = <[u8; 32]>::try_from(bytes.as_slice())
            .map_err(|_| de::Error::custom("a key that isn't 32 bytes"))?;
        LinkKeys::from_private(Zeroizing::new(private)).map_err(de::Error::custom)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(more: &str) -> String {
        let bytes = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE";
        format!(
            r#"{{"relay":"https://relay.example","room":"{bytes}","key":"{bytes}",
                "offer":"6b0f8f0e-3a43-4f0e-9a1c-0d5d8c2f1a11","secret":"{bytes}"{more}}}"#
        )
    }

    #[test]
    fn a_code_is_read_with_or_without_the_computers_name() {
        assert_eq!(Code::read(&code("")).unwrap().computer, None);
        let named = Code::read(&code(r#","computer":"Studio","later":[1]"#)).unwrap();
        assert_eq!(named.computer.as_deref(), Some("Studio"));
    }

    #[test]
    fn what_isnt_a_code_of_desks_isnt_read() {
        let http = code("").replace("https", "http");
        let long = code(&format!(r#","x":"{}""#, "a".repeat(MAX_CODE)));
        ["", "https://example.com", "{}", &http, &long]
            .iter()
            .for_each(|text| assert!(Code::read(text).is_none(), "{text}"));
    }

    #[test]
    fn a_known_computer_is_kept_whole() {
        let code = Code::read(&code("")).unwrap();
        let known = Known {
            relay: code.relay,
            room: code.room,
            key: code.key,
            phone: code.offer,
            pass: code.secret,
            keys: LinkKeys::generate().unwrap(),
        };
        let kept = serde_json::to_string(&known).unwrap();
        let back: Known = serde_json::from_str(&kept).unwrap();
        assert_eq!(serde_json::to_string(&back).unwrap(), kept);
        assert_eq!(back.keys.public(), known.keys.public());
        assert!(back.same_computer(&known));
    }

    #[test]
    fn a_known_computer_never_shows_its_secrets() {
        let code = Code::read(&code("")).unwrap();
        assert!(!format!("{code:?}").contains("AQEB"), "{code:?}");
    }
}
