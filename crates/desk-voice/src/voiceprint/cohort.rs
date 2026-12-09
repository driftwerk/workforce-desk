//! Other people's voices, kept to put a score in context: the cohort that
//! AS-norm normalises against, and the reference impostors Test my room
//! scores. Embeddings of real LibriSpeech speakers (CC BY 4.0) under clean,
//! noisy and reverberant conditions, committed as 16-bit floats and tagged
//! with the model that made them.

use eyre::{Result, bail, ensure};

use super::Embedding;

const MAGIC: &[u8; 4] = b"DKCH";
const FORMAT: u8 = 1;
/// How many of the closest cohort scores AS-norm takes its statistics from.
const TOP: usize = 100;

/// An impostor Test my room scores a threshold against.
#[derive(Debug, Clone, PartialEq)]
pub struct Reference {
    /// Which of the reference speakers it is; none is in the AS-norm set.
    pub speaker: u8,
    /// How much speech it was made from, in tenths of a second.
    pub tenths: u8,
    pub embedding: Embedding,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Cohort {
    pub model: String,
    /// What AS-norm normalises against: dev-clean's speakers.
    pub norm: Vec<Embedding>,
    /// Reference impostors: dev-other's speakers, none of them in `norm`.
    pub reference: Vec<Reference>,
}

impl Cohort {
    /// The cohort committed with Desk, made with the pinned embedding model.
    pub fn pinned() -> Cohort {
        Cohort::parse(include_bytes!(
            "../../assets/cohort-wespeaker-en-voxceleb-campp-lm.bin"
        ))
        .expect("the committed cohort is readable")
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        let dim = self.norm.first().map_or(0, |e| e.values().len());
        let mut out = Vec::new();
        out.extend_from_slice(MAGIC);
        out.push(FORMAT);
        out.push(self.model.len() as u8);
        out.extend_from_slice(self.model.as_bytes());
        out.extend_from_slice(&(dim as u16).to_le_bytes());
        out.extend_from_slice(&(self.norm.len() as u32).to_le_bytes());
        out.extend_from_slice(&(self.reference.len() as u32).to_le_bytes());
        let put = |out: &mut Vec<u8>, e: &Embedding| {
            e.values()
                .iter()
                .for_each(|v| out.extend_from_slice(&half(*v).to_le_bytes()))
        };
        self.norm.iter().for_each(|e| put(&mut out, e));
        for r in &self.reference {
            out.extend_from_slice(&[r.speaker, r.tenths]);
            put(&mut out, &r.embedding);
        }
        out
    }

    pub fn parse(bytes: &[u8]) -> Result<Cohort> {
        let mut at = Reader(bytes);
        ensure!(at.take(4)? == MAGIC, "not a cohort");
        ensure!(at.take(1)?[0] == FORMAT, "a cohort of another format");
        let id = at.take(1)?[0] as usize;
        let model = String::from_utf8(at.take(id)?.to_vec())?;
        let dim = u16::from_le_bytes(at.take(2)?.try_into()?) as usize;
        let norm = u32::from_le_bytes(at.take(4)?.try_into()?) as usize;
        let reference = u32::from_le_bytes(at.take(4)?.try_into()?) as usize;
        let embedding = |at: &mut Reader| -> Result<Embedding> {
            let values = at
                .take(dim * 2)?
                .as_chunks::<2>()
                .0
                .iter()
                .map(|c| unhalf(u16::from_le_bytes(*c)))
                .collect();
            match Embedding::new(values) {
                Some(e) => Ok(e),
                None => bail!("an embedding with no direction"),
            }
        };
        let norm = (0..norm)
            .map(|_| embedding(&mut at))
            .collect::<Result<Vec<_>>>()?;
        let reference = (0..reference)
            .map(|_| {
                let [speaker, tenths] = at.take(2)?[..] else {
                    bail!("a cohort cut short")
                };
                Ok(Reference {
                    speaker,
                    tenths,
                    embedding: embedding(&mut at)?,
                })
            })
            .collect::<Result<Vec<_>>>()?;
        ensure!(at.0.is_empty(), "a cohort with more in it than it says");
        Ok(Cohort {
            model,
            norm,
            reference,
        })
    }
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        ensure!(self.0.len() >= n, "a cohort cut short");
        let (head, rest) = self.0.split_at(n);
        self.0 = rest;
        Ok(head)
    }
}

/// `v` as an IEEE half-precision float's bits, rounded to nearest even.
pub fn half(v: f32) -> u16 {
    let bits = v.to_bits();
    let sign = ((bits >> 16) & 0x8000) as u16;
    let exp = ((bits >> 23) & 0xff) as i32;
    let mant = bits & 0x007f_ffff;
    if exp == 0xff {
        return sign | 0x7c00 | if mant != 0 { 0x200 } else { 0 };
    }
    let e = exp - 127 + 15;
    if e >= 0x1f {
        return sign | 0x7c00;
    }
    if e <= 0 {
        if e < -10 {
            return sign;
        }
        let m = mant | 0x0080_0000;
        let shift = (14 - e) as u32;
        let kept = (m >> shift) as u16;
        let rest = m & ((1 << shift) - 1);
        let mid = 1 << (shift - 1);
        let up = rest > mid || (rest == mid && kept & 1 == 1);
        return sign | (kept + up as u16);
    }
    let kept = ((e as u16) << 10) | (mant >> 13) as u16;
    let rest = mant & 0x1fff;
    let up = rest > 0x1000 || (rest == 0x1000 && kept & 1 == 1);
    sign | (kept + up as u16)
}

/// The value of half-precision bits.
pub fn unhalf(h: u16) -> f32 {
    let sign = if h & 0x8000 != 0 { -1.0 } else { 1.0 };
    let exp = ((h >> 10) & 0x1f) as i32;
    let mant = (h & 0x3ff) as f32;
    match exp {
        0 => sign * mant * 2f32.powi(-24),
        0x1f if mant == 0.0 => sign * f32::INFINITY,
        0x1f => f32::NAN,
        _ => sign * (1.0 + mant / 1024.0) * 2f32.powi(exp - 15),
    }
}

/// The mean and spread of the `TOP` closest scores of `e` against `cohort`.
fn top_stats(e: &Embedding, cohort: &[Embedding]) -> (f32, f32) {
    let mut s: Vec<f32> = cohort.iter().map(|c| c.cosine(e)).collect();
    s.sort_by(|a, b| b.total_cmp(a));
    let top = &s[..TOP.min(s.len())];
    if top.is_empty() {
        return (0.0, 1.0);
    }
    let m = top.iter().sum::<f32>() / top.len() as f32;
    let sd = (top.iter().map(|x| (x - m).powi(2)).sum::<f32>() / top.len() as f32).sqrt();
    (m, sd.max(1e-4))
}

/// Adaptive symmetric score normalisation of `test` against `enrol`: its
/// cosine, in units of how far each voice usually sits from the cohort.
pub fn as_norm(enrol: &Embedding, test: &Embedding, cohort: &[Embedding]) -> f32 {
    normed(enrol.cosine(test), top_stats(enrol, cohort), test, cohort)
}

fn normed(s: f32, enrol: (f32, f32), test: &Embedding, cohort: &[Embedding]) -> f32 {
    let (mt, st) = top_stats(test, cohort);
    0.5 * ((s - enrol.0) / enrol.1 + (s - mt) / st)
}

/// Scores embeddings against one enrolled voice, normalised by a cohort.
#[derive(Debug, Clone)]
pub struct Scorer {
    centroid: Embedding,
    stats: (f32, f32),
    cohort: Vec<Embedding>,
}

impl Scorer {
    pub fn new(centroid: Embedding, cohort: Vec<Embedding>) -> Self {
        let stats = top_stats(&centroid, &cohort);
        Self {
            centroid,
            stats,
            cohort,
        }
    }

    pub fn centroid(&self) -> &Embedding {
        &self.centroid
    }

    pub fn score(&self, e: &Embedding) -> f32 {
        normed(self.centroid.cosine(e), self.stats, e, &self.cohort)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn e(values: &[f32]) -> Embedding {
        Embedding::new(values.to_vec()).unwrap()
    }

    #[test]
    fn halves_round_trip_what_embeddings_hold() {
        for v in [0.0, 1.0, -1.0, 0.5, 0.123_456, -0.987_654, 1e-5, 65504.0] {
            let back = unhalf(half(v));
            assert!(
                (back - v).abs() <= v.abs() * 1e-3 + 1e-7,
                "{v} came back {back}"
            );
        }
        assert_eq!(half(1.0), 0x3c00);
        assert_eq!(half(-2.0), 0xc000);
        assert_eq!(half(f32::INFINITY), 0x7c00);
        assert!(unhalf(half(f32::NAN)).is_nan());
        assert_eq!(half(1e6), 0x7c00);
        assert_eq!(unhalf(0x0001), 2f32.powi(-24));
    }

    #[test]
    fn a_cohort_is_kept_and_read_back_as_written() {
        let cohort = Cohort {
            model: "m".into(),
            norm: vec![e(&[1.0, 0.0, 0.5]), e(&[0.0, 1.0, -0.5])],
            reference: vec![Reference {
                speaker: 3,
                tenths: 15,
                embedding: e(&[0.3, 0.3, 0.9]),
            }],
        };
        let back = Cohort::parse(&cohort.to_bytes()).unwrap();
        assert_eq!(back.model, "m");
        assert_eq!((back.norm.len(), back.reference.len()), (2, 1));
        assert_eq!(
            (back.reference[0].speaker, back.reference[0].tenths),
            (3, 15)
        );
        assert!(back.norm[0].cosine(&cohort.norm[0]) > 0.9999);
        assert!(Cohort::parse(&cohort.to_bytes()[..20]).is_err());
        assert!(Cohort::parse(b"nope").is_err());
        let mut longer = cohort.to_bytes();
        longer.push(0);
        assert!(Cohort::parse(&longer).is_err());
    }

    #[test]
    fn the_committed_cohort_is_for_the_pinned_model_in_two_sets() {
        let cohort = Cohort::pinned();
        assert_eq!(cohort.model, crate::models::SPEAKER.id);
        assert_eq!(cohort.norm.len(), 222);
        assert_eq!(cohort.reference.len(), 557);
        for (b, least) in [(0, 40), (1, 40), (2, 40), (3, 20)] {
            let n = cohort
                .reference
                .iter()
                .filter(|r| crate::personal::bucket(f32::from(r.tenths) / 10.0) == b)
                .count();
            assert!(n >= least, "{n} reference voices of length bucket {b}");
        }
        assert_eq!(
            cohort
                .reference
                .iter()
                .map(|r| r.speaker)
                .collect::<std::collections::BTreeSet<_>>()
                .len(),
            33
        );
        assert!(
            cohort
                .reference
                .iter()
                .all(|r| cohort.norm.iter().all(|n| n.cosine(&r.embedding) < 0.999)),
            "a reference voice is also in the AS-norm cohort"
        );
        let dim = cohort.norm[0].values().len();
        assert!(cohort.norm.iter().all(|e| e.values().len() == dim));
    }

    #[test]
    fn as_norm_puts_a_score_in_the_context_of_the_cohort() {
        let cohort = vec![e(&[1.0, 0.2]), e(&[1.0, 0.4]), e(&[0.8, 0.6])];
        let enrol = e(&[1.0, 0.3]);
        let same = as_norm(&enrol, &e(&[1.0, 0.31]), &cohort);
        let other = as_norm(&enrol, &e(&[0.1, 1.0]), &cohort);
        assert!(same > other);
        let scorer = Scorer::new(enrol.clone(), cohort);
        assert_eq!(scorer.score(&e(&[0.1, 1.0])), other);
        assert!(
            Scorer::new(enrol, vec![])
                .score(&e(&[1.0, 0.3]))
                .is_finite()
        );
    }
}
