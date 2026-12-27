use desk_mobile_models::Held;
use desk_voice::decode::wav;
use desk_voice::speech::Speaker;
pub use desk_voice::voices::{VoiceInfo, kokoro_voices};
use eyre::{Result, eyre};

/// How `voice`, one of the phone's own, sounds as it says `text` at `speed`: a
/// WAV file. Loading what speaks takes seconds.
pub fn sample(held: &Held, voice: &str, speed: f32, text: &str) -> Result<Vec<u8>> {
    let sound = Speaker::new(held.models())?
        .synthesize(text, Some(voice), Some(speed))
        .ok_or_else(|| eyre!("the voice said nothing"))?;
    Ok(wav(&sound.samples, sound.rate, 1))
}
