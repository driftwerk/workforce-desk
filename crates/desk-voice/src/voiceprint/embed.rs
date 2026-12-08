//! Speaker embeddings from 16 kHz speech, by the pinned model
//! ([`crate::models::SPEAKER`]).

use eyre::{Result, eyre};
use sherpa_onnx::{SpeakerEmbeddingExtractor, SpeakerEmbeddingExtractorConfig};

use super::Embedding;
use crate::models::{Models, SPEAKER};
use crate::resample::SPEECH_RATE;

/// What makes embeddings. A trait so voiceprints can be tested without the
/// model.
pub trait Speakers: Send + Sync {
    /// The model's id: embeddings from different models don't compare.
    fn model(&self) -> &str;
    /// `None` when there is too little audio to say.
    fn embed(&self, samples: &[f32]) -> Option<Embedding>;
}

pub struct Embedder {
    extractor: SpeakerEmbeddingExtractor,
}

impl Embedder {
    pub fn new(models: &Models) -> Result<Self> {
        let extractor = SpeakerEmbeddingExtractor::create(&SpeakerEmbeddingExtractorConfig {
            model: Some(models.file_str(&SPEAKER, "speaker.onnx")),
            num_threads: 1,
            ..Default::default()
        })
        .ok_or_else(|| eyre!("couldn't load the voiceprint model"))?;
        Ok(Self { extractor })
    }
}

impl Speakers for Embedder {
    fn model(&self) -> &str {
        SPEAKER.id
    }

    fn embed(&self, samples: &[f32]) -> Option<Embedding> {
        let stream = self.extractor.create_stream()?;
        stream.accept_waveform(SPEECH_RATE as i32, samples);
        stream.input_finished();
        self.extractor
            .is_ready(&stream)
            .then(|| self.extractor.compute(&stream))
            .flatten()
            .and_then(Embedding::new)
    }
}
