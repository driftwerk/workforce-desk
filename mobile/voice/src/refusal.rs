use desk_mobile_models::Missing;
use serde::Serialize;

/// Why a conversation can't begin.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Refusal {
    pub code: Refused,
    /// A sentence to show.
    pub words: String,
    /// The speech models that aren't on this phone, if it is for those.
    pub missing: Vec<Missing>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Refused {
    /// Another conversation is going on.
    Another,
    /// The last one is still ending.
    NotOver,
    /// The page ended it before this came.
    Ended,
    Missing,
    /// No such computer or workspace is connected to this phone.
    NoSuch,
    /// The phone's sound can't be had.
    NoSound,
}

impl Refusal {
    pub fn new(code: Refused, words: impl Into<String>) -> Self {
        Self {
            code,
            words: words.into(),
            missing: Vec::new(),
        }
    }

    pub fn missing(missing: Vec<Missing>) -> Self {
        let words = "The voices aren’t on this phone yet.";
        Self {
            missing,
            ..Self::new(Refused::Missing, words)
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn the_page_is_told_by_the_names_it_knows() {
        let model = Missing {
            id: "ears",
            bytes: 5,
        };
        assert_eq!(
            serde_json::to_value(Refusal::missing(vec![model])).unwrap(),
            json!({
                "code": "missing",
                "words": "The voices aren’t on this phone yet.",
                "missing": [{ "id": "ears", "bytes": 5 }],
            })
        );
        let codes = [
            Refused::Another,
            Refused::NotOver,
            Refused::Ended,
            Refused::NoSuch,
            Refused::NoSound,
        ];
        assert_eq!(
            serde_json::to_value(codes).unwrap(),
            json!(["another", "notOver", "ended", "noSuch", "noSound"])
        );
    }
}
