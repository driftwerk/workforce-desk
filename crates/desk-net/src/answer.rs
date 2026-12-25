use std::fmt;

/// Why a hub gave no answer that can be used. None says where it was asked:
/// a pairing's address has its code in it.
#[derive(Debug)]
pub enum Unanswered {
    /// It was never asked, for this reason.
    Unsent(String),
    Unreachable(reqwest::Error),
    BrokeOff(reqwest::Error),
    TooBig,
    Status(u16),
    Unreadable,
}

impl fmt::Display for Unanswered {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unsent(why) => f.write_str(why),
            Self::Unreachable(why) => write!(f, "The workspace can't be reached: {why}"),
            Self::BrokeOff(why) => write!(f, "The workspace's answer broke off: {why}"),
            Self::TooBig => f.write_str("The workspace's answer is too big."),
            Self::Status(status) => {
                write!(
                    f,
                    "The workspace could not say how the request went ({status})."
                )
            }
            Self::Unreadable => f.write_str("The workspace's answer couldn't be read."),
        }
    }
}

/// `response`'s body, refused past `cap` bytes.
pub async fn read_capped(
    response: &mut reqwest::Response,
    cap: usize,
) -> Result<Vec<u8>, Unanswered> {
    if response.content_length().is_some_and(|n| n > cap as u64) {
        return Err(Unanswered::TooBig);
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| Unanswered::BrokeOff(e.without_url()))?
    {
        if body.len() + chunk.len() > cap {
            return Err(Unanswered::TooBig);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}
