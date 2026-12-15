//! The mouths Desk's talking head makes for some speech: mono samples
//! (32-bit float, little-endian) on stdin at the rate given, as
//! `{"step": ms, "mouths": [...]}` on stdout. The face playground
//! (`npm run face`) reads the speech it plays through this.

use std::io::{Read, Write};
use std::num::NonZeroU32;

use desk_voice::face::{Lips, STEP_MS};
use eyre::{Result, eyre};

fn main() -> Result<()> {
    let rate: NonZeroU32 = std::env::args()
        .nth(1)
        .ok_or_else(|| eyre!("usage: lips <sample rate>"))?
        .parse()?;
    let mut bytes = Vec::new();
    std::io::stdin().read_to_end(&mut bytes)?;
    let samples: Vec<f32> = bytes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|b| f32::from_le_bytes(*b))
        .collect();
    let mouths = Lips::new(rate).feed(&samples);
    let mut out = std::io::stdout().lock();
    serde_json::to_writer(
        &mut out,
        &serde_json::json!({ "step": STEP_MS, "mouths": mouths }),
    )?;
    out.flush()?;
    Ok(())
}
