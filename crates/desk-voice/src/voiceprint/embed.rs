//! Speaker embeddings from 16 kHz speech, by the pinned model
//! ([`crate::models::SPEAKER`]).

use eyre::{Result, eyre};
use sherpa_onnx::{SpeakerEmbeddingExtractor, SpeakerEmbeddingExtractorConfig};

use super::Embedding;
use crate::models::{Model, Models, SPEAKER};
use crate::resample::SPEECH_RATE;

/// What makes embeddings. A trait so voiceprints can be tested without the
/// model.
pub trait Speakers: Send + Sync {
    /// The model's id: embeddings from different models don't compare.
    fn model(&self) -> &str;
    /// `None` when there is too little audio to say.
    fn embed(&self, samples: &[f32]) -> Option<Embedding>;
}

impl<T: Speakers + ?Sized> Speakers for std::sync::Arc<T> {
    fn model(&self) -> &str {
        (**self).model()
    }

    fn embed(&self, samples: &[f32]) -> Option<Embedding> {
        (**self).embed(samples)
    }
}

pub struct Embedder {
    extractor: SpeakerEmbeddingExtractor,
    model: &'static Model,
}

impl Embedder {
    /// The pinned model's.
    pub fn new(models: &Models) -> Result<Self> {
        Self::with(models, &SPEAKER)
    }

    /// `model`'s, a single `speaker.onnx`: how the harness compares
    /// candidates.
    pub fn with(models: &Models, model: &'static Model) -> Result<Self> {
        let extractor = SpeakerEmbeddingExtractor::create(&SpeakerEmbeddingExtractorConfig {
            model: Some(models.file_str(model, "speaker.onnx")),
            num_threads: 1,
            ..Default::default()
        })
        .ok_or_else(|| eyre!("couldn't load the voiceprint model"))?;
        Ok(Self { extractor, model })
    }
}

impl Speakers for Embedder {
    fn model(&self) -> &str {
        self.model.id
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
