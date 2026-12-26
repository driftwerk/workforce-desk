# Only my voice (DW-831)

In a noisy room the microphone hears everyone, and Desk answers whoever says an agent's name. "Only my voice" makes Desk listen to one person: the one who taught it their voice. It runs on this computer; no audio leaves it for this. It can be switched on only after Desk has measured, in the person's own room and on their own microphone, that it gets at least 99% right.

The mobile app's attempt never picked the voice out reliably. This design is built around measuring, not claiming: every phase reports measured false-reject and false-accept rates from a recorded-fixture harness, and the switch itself is gated on a measurement of the person's room.

## What "99%" means

Two rates, each measured on its own, never averaged:

- **False reject (FRR):** something the person said that Desk ignored.
- **False accept (FAR):** something someone else said that Desk acted on.

Only my voice may be switched on when both are at most 1%. Every rate is shown with its trial count and its 95% upper bound (Wilson). With no errors in N trials the bound is about 3/N, so a rate shown as "≤1%" with fewer than about 300 trials says so: the result card shows "0 of 120 missed (could be up to 2.5%)", never a bare "100%".

Trials are counted as independent only when they come from different stretches of speech. Overlapping windows of one recording are never counted as separate trials.

## Models

All run on device through sherpa-onnx, which Desk already ships (`sherpa-onnx = 2.0.1`). They are fetched on first use from pinned URLs, checked against a pinned size and SHA-256, and unpacked with the existing `models.rs` machinery. Each new model is added to `models::ALL`, never to `CASCADE`: `prune()` deletes anything not in `ALL`, and nothing is fetched for people who never turn this on.

| Use | Model | Size | Licence |
|---|---|---|---|
| Speaker embedding (enrolment, personal VAD, verification) | WeSpeaker VoxCeleb CAM++-LM, chosen by the harness over ResNet34-LM and ResNet293-LM | 29 MB | CC BY 4.0 (WeSpeaker's VoxCeleb models follow the dataset's licence) |
| Target-speaker extraction | VoxLock 1.1.1 (`voxlock_enroll.onnx` + `voxlock_chunk_int8.onnx`), a 27M-parameter causal band-split RNN conditioned on a 3-second voice sample | 79 MB | Apache-2.0 |

The candidates come from sherpa-onnx's `speaker-recongition-models` release and VoxLock's `sherpa-onnx-models` release, both of which publish SHA-256 digests. Desk fetches the embedding model from sherpa-onnx's publisher on Hugging Face, at a fixed commit, as a release's file can be replaced. The embedding model is chosen by measurement, not by VoxCeleb EER: VoxCeleb's trials are long, and Desk's are short commands in noise. Phase 1's harness ran all three candidates on short, noisy trials and recorded per-window latency, and pins the best one that embeds a 1.5 s window in under 30 ms on one thread: CAM++-LM (29 MB; see Phase 1, What phase 1 measured).

NOTICE gains a "Models Desk downloads" section crediting WeSpeaker, VoxCeleb (CC BY 4.0), VoxLock (Apache-2.0), LibriSpeech (CC BY 4.0, for the committed cohort) and the DEMAND noise corpus (CC BY 4.0, test-only).

The sherpa-onnx bump to 2.0.3 is not needed: 2.0.2's `SetVoiceSample` (enrolling VoxLock from PCM) has no Rust binding yet, and 2.0.3 changes only diarization and CAM++ graph padding. VoxLock is given its voice sample as a WAV file, which Desk keeps anyway (see Storage).

## Signal path

```
mic → resample 16 kHz ─┬────────────────────────────── raw ───────────────┐
                       │                                                    │
                       └→ VoxLock (streaming, phase 3) → extracted ─┐       │
                                                                     │       │
                              Silero VAD + keyword spotter ←─────────┘       │
                                         │ segment [start, end)              │
                                         ▼                                    ▼
                               Personal VAD + verification (phase 2) ← raw [start, end)
                                         │ who: the person, or someone else
                                         ▼
                               ASR on extracted [kept spans]
```

Desk decides **who** is speaking from the raw audio and **what** they said from the extracted audio. Target-speaker extraction pulls everything it hears towards the enrolled voice, so verifying on its output would accept impostors. The VAD and keyword spotter run on the extracted stream, so another person's speech mostly never becomes a segment at all. What leaks through is caught by verification on the raw audio.

Both streams are indexed by absolute sample position from the moment audio opens. The extractor's output delay (its chunk of `frames_per_chunk × hop` samples, read from the model rather than assumed) is subtracted, so `extracted[i]` and `raw[i]` are the same instant. A test sends an impulse through the real alignment code and checks it lands on the same index. `Wake::reset` and `follow_sensitivity` restart Silero's sample count and clear `recent`. The filter keeps its own monotonic clock and maps Silero's segment offsets through a base offset, so alignment survives both.

## Components

New code goes in `crates/desk-voice/src/`. Pure functions are kept apart from the models, so the decisions are unit-tested without them.

| Module | Phase | What it is |
|---|---|---|
| `voiceprint/mod.rs` | 1 | `Embedding` (L2-normalised `Vec<f32>` with its model id), `Voiceprint`, scoring |
| `voiceprint/embed.rs` | 1 | `Embedder`: sherpa's `SpeakerEmbeddingExtractor` behind a `Speakers` trait (fake in tests) |
| `voiceprint/store.rs` | 1 | Loading, saving and forgetting the voiceprint |
| `voiceprint/enrol.rs` | 1 | Enrolment steps, their quality checks, and building the voiceprint |
| `mix.rs` | 1 | Pure DSP: RMS, frame levels, percentiles, clipping, scale to SNR, mixing, windows. Used by enrolment, the harness and Test my room. The harness's synthetic rooms (room impulse responses, noise, talkers, babble) live with it in `tests/only_my_voice/rooms.rs` |
| `trials.rs` | 1 | Rates, Wilson bounds, EER, threshold choice: one implementation for the harness and for Test my room |
| `personal.rs` | 2 | `Personal`: personal VAD and end-of-utterance verification over a segment, behind a `Judge` trait |
| `extract.rs` | 3 | `Extractor`: streaming VoxLock with sample-aligned output |
| `room.rs` | 4 | Test my room: recording plan, trials, calibration, result |
| `voiceprint/cohort.rs` + `assets/cohort-<model>.bin` | 2 | Embeddings of 73 real LibriSpeech speakers in two sets that never mix (dev-clean's 40 for AS-norm, dev-other's 33 as reference impostors; both disjoint from the eval speakers and the harness's outsiders) under clean, noisy and reverberant conditions, tagged with the model id |

The cohort is about 0.8 MB of f16 embeddings (222 AS-norm recordings and 557 reference recordings, the latter at 0.8, 1.5, 3 and 5 s so every duration bucket has trials), so it is committed rather than downloaded. It is regenerated by an ignored harness test, and a unit test fails if its model id differs from the pinned embedding model. Phase 1's harness showed AS-norm lowers short-trial error (see Phase 1, Measured), so the cohort arrives in phase 2 for AS-norm. It is split in two, so no voice both normalises a score and is scored as an impostor: dev-clean's 40 speakers are the AS-norm cohort, and dev-other's 33 speakers are Test my room's reference impostors (phase 4). AS-norm with the impostor among its cohort would push that impostor's score down and understate the false-accept rate.

## Storage

Everything lives under `paths.root/voice/voiceprint/`, the same root as the models, and never in a temporary folder:

- `voiceprint.json`: format version; embedding model id and dimension; enrolled samples (embedding, condition, input device name, seconds of speech); adapted embeddings (bounded, oldest dropped first); calibrations by input device (threshold, the measured rates with their counts, the centroid at calibration, date); when it was made.
- `enrol-<step>.wav`: the speech-only audio of each enrolment step, 16 kHz 16-bit mono. It is kept so that:
  - VoxLock's voice sample (the clearest 3 s) can be cut from it;
  - a future model pin can re-embed without asking the person to enrol again;
  - Test my room can mix it with room recordings.
- `sample.wav`: the 3 s voice sample VoxLock reads (phase 3).

A save writes the whole folder beside it (`.voiceprint.partial`), each file flushed to disk, then sets the old folder aside (`.voiceprint.old`), moves the new one in and deletes the old one. A save cut short between the two moves is finished on the next read by restoring the folder set aside, so a voiceprint is never lost or half written. A voiceprint from a newer Desk (a higher format version) reads as none. A voiceprint whose model id is not the pinned one is re-embedded from the kept WAVs on load. If the WAVs are missing, it reads as "teach Desk your voice again". "Forget my voice" removes what a save set aside first, then the folder, so nothing forgotten can be restored.

## Phase 1: enrolment and the voiceprint store

**The flow.** Settings › Voice gets an "Only my voice" section after "Microphone and speaker", built from the same `setting-card`, `SwitchRow`, `btn` and token classes. The section shows:

- **Before enrolment:** what the feature does, and "Teach Desk your voice".
- **During enrolment:** a stepper in the same card. Each step shows a passage to read aloud (short commands, for step 3), where to be, a live level meter (the existing `LevelMeter`) and a countdown bar of the step's 25 s. The steps:
  1. Quiet, close, normal voice.
  2. Quiet, arm's length.
  3. Natural, as you'd talk to Desk: short commands with pauses between.
  4. The room as it usually is (noise, others talking), close.
  5. The room as it usually is, arm's length.
  6. Optional: on a headset. This step is offered only when another input device is connected; the person chooses it as the microphone in the section above, and the step shows which microphone it will record from.

  Each step records 25 s.
- **After enrolment:** "Desk knows your voice". It shows when you enrolled, the seconds of speech, the microphones used, and "Teach again" and "Forget my voice".
- **Always:** a faint line crediting the embedding model, WeSpeaker's CAM++ trained on VoxCeleb and converted by sherpa-onnx, with a link to CC BY 4.0, which asks for the credit where the model is used.

Stop ends only the step being recorded, and the steps already taken are kept. Cancel leaves enrolment and drops them; a voiceprint taught before stays until a new one is finished.

**Recording.** `audio::live` gains `record(seconds, cancel) -> Recording`, generalising Test's recorder without playback. A conversation listening meanwhile hears silence, exactly as during Test. Each step's audio is cut to speech by Silero. It is refused with a reason worded for the person when:

- there is less than 10 s of speech ("Desk heard only 7 seconds of speech. Read the whole sentence again.");
- it is clipped for more than 1% of samples;
- the speech is less than 6 dB above the room: the median level of 25 ms frames within speech against the 10th percentile of all frames, so speech Silero trimmed from a span's edges is never taken for the room;
- its embedding disagrees with the steps already taken (cosine to their centroid below a bound the harness sets). This catches someone else reading a step;
- Desk spoke while it recorded, so Desk's own voice may be in it ("read it again once Desk is quiet");
- the microphone changed while it recorded;
- or it is the headset step on the microphone another step used (when the microphone is named).

**Building it.** Each step yields embeddings of 3 s windows (hop 1.5 s) and one of the whole step. The voiceprint keeps them with the step's condition. The score of a trial is the cosine to the centroid of its best-matching condition group, in the scoring the harness selects (best condition centroid, or AS-norm over it). Adaptation (phase 2) adds only embeddings of utterances accepted with a high-confidence margin. Adapted embeddings form their own group, capped at 40 and weighted no more than the enrolled groups.

**Commands.** These are Tauri commands, with TypeScript wrappers in `src/voice/api.ts`:

- `voice_voiceprint() -> Summary | null`: when it was made, and each step's microphone and seconds of speech;
- `voice_enrol_step(step) -> seconds`, which records, checks and keeps the step, returning the seconds of speech kept, or rejects with the refusal worded for the person (or "cancelled" once stopped);
- `voice_enrol_stop()`, which stops the step being recorded and keeps the steps taken;
- `voice_enrol_cancel()`, which also drops the steps taken;
- `voice_enrol_finish() -> Summary`;
- `voice_voiceprint_forget()`;
- `voice_enrol_prepare()`, which fetches and loads the embedding model before the first step, with `voice-state` showing "downloading" as for the multilingual model.

**Measured.** The harness reports EER, plus FRR and FAR at a threshold fixed on held-out speakers. Both are broken down by duration bucket and by condition. Its second test compares the candidate models and scorings.

**What phase 1 measured** (40 test-clean speakers enrolled, 20 choosing thresholds and 20 reported, each against 35 other people; no voice in both halves; the AS-norm cohort is 222 recordings of dev-clean's 40 speakers; pooled rates carry no bound because one utterance is heard at several lengths and in every condition; full tables in PR 1):

| Model | 1.5 s window, one thread | EER 0.8 s / 1.5 s / 3 s (AS-norm) | EER, noisy and far ≤1.5 s (AS-norm) | Pooled ≥1.5 s, raw best-step cosine: missed / accepted |
|---|---|---|---|---|
| ResNet34-LM | 55 ms (11% of a core per 0.5 s hop) | 6.5% / 3.3% / 1.3% | 5.5% | 2.80% / 2.90% |
| **CAM++-LM (pinned)** | **15 ms (3%)** | 7.4% / 3.1% / 1.2% | 6.2% | 2.56% / 3.51% |
| ResNet293-LM | 259 ms (52%) | 5.4% / 2.4% / 0.9% | 4.3% | 1.81% / 2.30% |

CAM++ is the only candidate under the 30 ms bound, and from 1.5 s up it is at least as good as ResNet34. ResNet293 is the most accurate but far too slow to embed every 0.5 s hop. Phase 2 may still use it for end-of-utterance verification, where it embeds once per utterance, if its harness shows the gain is worth the delay.

- The best threshold rises with trial length under every scoring (CAM++, best cosine 0.25 at 0.8 s, 0.33 at 1.5 s, 0.42 at 3 s). One threshold for all lengths trades false accepts on long trials for misses on short ones. So phase 2 scores with **duration-aware thresholds** (by kept-speech length bucket), and Test my room calibrates each bucket.
- AS-norm (top 100 of the dev-clean cohort) lowers EER at every length against one centroid (CAM++ 0.8 s: 8.4% to 7.4%; 1.5 s: 3.6% to 3.1%; 3 s: 1.4% to 1.2%; short noisy trials 7.1% to 6.2%), so phase 2 scores with AS-norm over the single enrolment centroid. Centring alone helps less; taking the best of the step centroids helps no more than one centroid.
- Verification alone, on raw audio, is not at 99% for short trials in noise or under another talker. Phase 2's end-of-utterance verification on the whole utterance, phase 3's extraction, and Test my room's per-room calibration exist to close that gap, and the switch stays unreachable until Test my room measures it.

## Phase 2: personal VAD and end-of-utterance verification

`Personal` sits between the wake path and the listener. While a segment is going on, it embeds the raw audio in 1.5 s windows every 0.5 s, so the work is spread across the speech and the segment's end waits only for its final window and the whole-utterance embedding. At segment end:

1. **Personal VAD:**
   - Each 0.5 s frame is the person's if any window covering it scores at or above the frame threshold.
   - Runs of frames that aren't theirs, and longer than 0.5 s, are cut out.
   - Kept spans get 0.2 s of padding so word edges survive.
   - A segment with no kept span is ignored.
2. **End-of-utterance verification:** the kept audio, joined, is embedded whole and scored. Below the utterance threshold it is ignored. Utterances under 0.6 s of kept speech are scored together with the name or speech that came just before them in the same stretch, never alone. A bare "stop" is too short to verify on its own.
3. **Adaptation:** an utterance of at least 2 s, with every frame the person's and a score at least the calibrated margin above the threshold, adds its embedding to the adapted group. Its cosine to the enrolled centroid must also stay above the enrolment consistency bound. Each calibration stores the centroid it was measured with. When adaptation has moved the centroid more than the harness's drift bound from it, Settings suggests measuring again. The switch stays on.

**Touchpoints in `speech.rs`:**

- `Sound::Name` is held as pending, with its sample position, instead of calling `wake` at once. When the segment holding it ends, it is applied only if that segment verifies. Someone else saying "Robin" neither wakes Desk nor shows "heard Robin".
- `weigh` and `segment` over playback: a barge-in needs the judged audio to verify as the person, so someone else talking over Desk doesn't stop it.
- `finish_segment`: verification runs before transcription. An ignored segment is never transcribed, and emits `Heard::Ignored`.
- `finish_push_to_talk` and `finish_capture`: the person's intent is known. They get extraction (phase 3) but are never rejected.
- `realtime/mod.rs`: a name opens a cloud session only once the stretch holding it verifies, with up to 1.5 s more speech awaited for a trial long enough to verify. The look-back sent covers the name. Inside a session, the stream sent to the cloud is the extracted stream from phase 3.

**Testing and measurement.** The listener's tests use a fake `Judge`, as `Ears` is faked today, covering every touchpoint above. **Measured:** utterance-level FRR and FAR through the real `Personal`, on target-only, impostor-only and mixed segments, by duration and condition. Also how much of the person's speech personal VAD cuts (kept-speech recall).

The switch isn't reachable in this phase (see Phase 4). The code is wired in, and off.

## Phase 3: target-speaker extraction

`Extractor` wraps `OnlineSpeechDenoiser` with VoxLock:

- Its voice sample is `sample.wav`, the clearest 3 s of enrolment speech. "Clearest" means the 3 s window with the highest score against the enrolled centroid and the highest speech-to-noise ratio.
- It runs on its own thread, fed the 16 kHz stream, and hands back aligned extracted samples.
- To bound CPU, it runs from 0.5 s before each Silero onset (on the raw stream) until 1 s after the segment ends. In between, its state is reset and it passes nothing. The pre-roll is replayed from the raw ring, so its LSTM warms on real audio before the speech.
- If running it has come to take a second longer than the audio it ran lasts, less what it has since made up, or more than 10 s of audio waits to be run, it stops, says so once (`notice`), and the pipeline continues with personal VAD and verification on raw audio. How fast audio is handed over doesn't count. Extraction never holds up listening beyond 400 ms for an utterance it has still to make. It tries again from the start of later speech, after 30 s of microphone audio, then twice as long each time, to at most 8 minutes; after 3 minutes of audio run without giving up, the next pause is 30 s again.

**Measured:**

- Verification and kept-speech results with and without extraction on overlapped mixes, at 10, 5 and 0 dB signal-to-interference ratio.
- Parakeet word error rate on the person's words in the same mixes, with and without extraction.
- The real-time factor on the devbox, with one and two threads. It was 0.40 with one thread for 100 ms pieces. VoxLock costs about 20 ms a call however little it is given (2.17 of real time at 10 ms pieces, 1.3 at 20 ms, 0.93 at 32 ms), so what is fed is gathered into 100 ms before it is run, unless the speech has ended or the audio is asked for.

## Phase 4: Test my room, calibration and the switch

**Recording.** Test my room records in two parts, each with a countdown and level meter:

1. **"Stay quiet":** 30 s of the room without the person (others talking, noise).
2. **"Read these aloud":** the person reading short commands of Desk-like length, as they normally would, in rounds of 90 s. 90 s holds only about 30 independent stretches of speech, so a pass (at least 100) needs about four rounds; Desk keeps offering another until it has heard 100, and measures whenever the person asks, saying so if there are too few.

**Trials:**

- **Target trials:** each Silero segment of part 2, run through the real `Personal` exactly as at runtime. Long segments are split at pauses into separate trials, never into overlapping windows.
- **Impostor trials from the room:** each speech segment of part 1, through `Personal`.
- **Impostor trials from the reference cohort:** the committed cohort's embeddings. These are scored as utterance trials of dev-other's 33 real speakers in noisy and reverberant conditions, none of whom is in the AS-norm cohort.
- **Overlap trials:** part 2's segments mixed (`mix.rs`) with part 1's speech at the room's own level. These measure whether the person is still heard when someone talks over them.

**Calibration.** A threshold for each length of speech (the four duration buckets; a bucket with fewer than 10 trials of either kind keeps the measured threshold) is chosen on half the trials, alternating by recording order (reference voices alternate by voice), and the rates are counted on the other half. Then the halves swap, and each trial is counted once, by thresholds that never saw it: those pooled held-out counts are the rates reported and gated. The thresholds Desk keeps are chosen on all the trials. Personal VAD's frame threshold depends on the thresholds, so the procedure measures twice: once at the measured frame threshold, then again at the one the first pass chose. The frame threshold sits at the same margin below the utterance threshold that the harness found best.

**Result card:**

- "Missed you: 1 of 142 (0.7%, could be up to 3.9%)" and "Answered someone else: 0 of 610 (0%, up to 0.6%)". Each line shows where its trials came from: "people in your room: 18, Desk's reference voices: 592".
- Pass means both point rates are ≤1%, with at least 100 target trials and 300 impostor trials.
- If nobody spoke in part 1, the card says the room's own voices couldn't be measured.

**Storage.** The calibration is stored per input device, with the threshold, rates, counts, centroid and date.

**The switch.** `AudioPrefs` gains `onlyMyVoice: bool`. The "Only my voice" switch in the section is disabled, with the reason shown, unless the current input device has a passing calibration with the current voiceprint. Turning it on stores it like every other audio pref, and the listener reads it as it reads sensitivity.

When the input device in use has no passing calibration (a different microphone was plugged in), Only my voice is suspended, not silently weakened. Desk listens as it used to, and the pill and Settings say "Only my voice is paused: test your room with <device>". Changing the device back resumes it.

**Measured:** the harness runs the whole Test my room procedure on synthetic rooms (an enrolled LibriSpeech speaker; cafeteria noise plus two other speakers), and reports the calibrated rates against rates on a separate held-out set from the same room. This shows the calibration's estimate is honest.

## Phase 5: the live indicator and suggestions

- **The indicator:**
  - `VoiceEvents` gains `heard(who: Who)`, where `Who` is `You` or `Someone`, and Tauri emits it as `voice-heard`.
  - The voice pill and the talk pill show a short-lived chip, "Heard you" (accent tone) or "Ignored someone" (muted tone), for 2 s, from existing tokens only.
  - "Ignored someone" is rate-limited to once per 5 s, so a busy room doesn't flicker.
  - Screen readers get it through a polite live region.
- **Suggestions:**
  - When a Test my room result fails, the card names why and what would help:
    - Missed-you failures with a high room level suggest a headset, or moving closer to the mic.
    - Answered-someone-else failures suggest push to talk, with a button that turns on "Push to talk only" (the existing pref).
    - A built-in mic in a loud room suggests a headset, naming the connected one when there is one.
  - The same suggestion shows in the pill's problem line when Only my voice is paused for a device.

## Evaluation harness

`crates/desk-voice/tests/only_my_voice/` (`main.rs`, `corpus.rs`, `rooms.rs`) holds `#[ignore]` tests, so CI on the three operating systems never downloads anything: `only_my_voice_is_measured` (the pinned model's report) and `speaker_models_are_compared` (the candidates and scorings). They run on the devbox with:

```
DESK_VOICE_EVAL=~/voice-eval rbuild <wt> -- cargo test -p desk-voice --release --test only_my_voice -- --ignored --nocapture --test-threads=6
```

`DESK_VOICE_EVAL` points outside `~/src/<name>` (wiped by rbuild's sync) and `~/target/<name>` (pruned hourly). Its parts:

- **Corpus** (pinned SHA-256, fetched once into `DESK_VOICE_EVAL`):
  - LibriSpeech test-clean: 40 eval speakers, alternately 20 for choosing thresholds and 20 for reporting.
  - LibriSpeech test-other: 33 outsiders, heard only as other people (one recording each per target), split alternately between the two halves (17 and 16), so no voice both chooses a threshold and is reported against. False accepts are measured against 35 voices rather than the reported group alone. The test asserts the halves share no voice.
  - LibriSpeech dev-clean: the AS-norm cohort in phase 1's comparison, and the committed cohort from phase 2. The test asserts none of its speakers is enrolled or heard as an impostor. Its Over and babble mixes take their talkers from the cohort itself.
  - LibriSpeech dev-other: Test my room's reference impostors (phase 4), never the cohort.
  - DEMAND PCAFETER, OOFFICE, OMEETING and DLIVING, channel 1 at 16 kHz: rooms.
  - The archive readers (`flate2`, `zip`, symphonia's FLAC) are dev-dependencies only.
- **Mixes:** generated deterministically from a fixed seed with `mix.rs`:
  - clean;
  - noise at 20, 10, 5 and 0 dB SNR;
  - synthetic reverb (RT60 0.3–0.7 s, as far-field);
  - one interferer at 10, 5 and 0 dB SIR;
  - babble of four talkers at 5 dB.
  - Utterances are cropped to the buckets <1 s, 1–2 s, 2–4 s and >4 s.
- **Enrolment:** each target speaker's enrolment is built through the real `enrol.rs`, from about 16 s of their speech per step in clean, noisy and reverberant conditions. A refused step is read again with their next recordings, as a person would, and the report counts readings and refusals. Their test utterances are disjoint from it. All of a speaker's steps come from one LibriSpeech recording session, so the same-voice bound is not validated across microphones (the headset step).
- **Report:** a table per condition × duration of FRR and FAR, each with N and its 95% upper bound, plus EER. Within a cell each trial is a different utterance. Pooled rows (all conditions, or several lengths) hear one utterance at several lengths and in every condition, so they show errors/trials without a bound. It is printed, and written as `DESK_VOICE_EVAL/report-<phase>.md` for the PR body.
- **Unit tests** cover `mix.rs` and `trials.rs` (SNR scaling, Wilson bounds, EER, threshold choice, split calibration) and run in normal CI.

## Edge cases

- **Microphone not allowed:** enrolment and Test my room refuse with `MIC_NOT_ALLOWED`, as Test does.
- **The microphone changes mid-step:** the step is refused, saying the microphone changed, and is recorded again.
- **Voice off:** enrolment and Test my room open the microphone themselves, as Test does, and close it after.
- **A conversation is running:** it hears silence while a step records.
- **A model download fails or is cancelled:** the step reports it, and nothing is saved.
- **A voiceprint from another model:** re-embedded from the kept audio. If the audio is gone, Desk asks to enrol again, and Only my voice is suspended until then.
- **Calibration made with an older voiceprint:** "Teach again" invalidates every calibration. The switch turns off, with a note to test the room again.
- **Short utterances** ("stop", "yes") are verified together with the speech before them in the same stretch, never on their own. With nothing before them they are verified alone against the short-trial threshold that Test my room measured, and the result card reports short trials separately.
- **Echo of Desk's own voice:** the echo canceller and the existing gate and echo verdict run first, so Desk's voice is never scored as a person. Kokoro's voice is never enrolled, because enrolment refuses audio recorded while Desk is speaking.
- **Push to talk and recordings for the app:** never rejected, only extracted.
- **Engines:** the cascade, GPT-Live and Gemini Live all apply it (see Phase 2). The switch is never shown on while not applying.
- **CPU:** embedding runs on the listener thread at about 15–18 ms per 0.5 s hop (CAM++ embeds a 1.5 s window in 15–18 ms on one devbox thread: 3–4% of a core). Extraction runs on its own thread, only around speech, and falls back to raw audio if it falls behind.
- **Privacy:** enrolment audio and the voiceprint stay in Desk's folder on this computer. They are deleted by "Forget my voice" and never sent anywhere.

## Engineering rules for every phase

- No TODOs, stubs or partial implementations. Each phase is complete for what it covers, and anything not yet reachable is unreachable, not half-working.
- Functional style: decisions are pure functions over data (`trials`, `mix`, the personal-VAD span logic, scoring). State lives only in the components that own the models.
- No comments that aren't needed. Doc comments follow the crate's existing voice.
- No duplication. The harness and Test my room share `mix.rs`, `trials.rs` and `Personal`. Enrolment reuses the recorder that Test uses, and models reuse `models.rs`.
- Tests in every phase:
  - unit tests for every pure function;
  - fake-model tests for every listener touchpoint;
  - React tests for every new view state;
  - the ignored harness for the measured rates.
- `cargo fmt`, `clippy -D warnings`, `tsc` and `vitest` are clean.
- The UI uses Desk's tokens and existing component classes only, with no new colours. New CSS goes in `settings.css` and `voice.css`, beside the audio settings.

## Delivery

Each phase is one PR off `main`, titled `DW-831 phase N: …`, built after the previous one merges:

1. Enrolment, voiceprint store, `mix`, `trials` and the harness, with the model comparison.
2. Personal VAD and end-of-utterance verification, wired in and off.
3. Target-speaker extraction.
4. Test my room, calibration and the switch.
5. Live indicator, and headset and push-to-talk suggestions.
