# Benchmark & Stress Procedure · گزارش بنچمارک

> **Current measured result: none.** §13 of the master plan makes WER/DER/RTF/RAM acceptance
> criteria *measured on a labelled corpus and real hardware*. This sandbox has no GPU, no
> Windows WASAPI device, no Android device, no ASR weights and no consented Persian corpus,
> so **any number written here would be fabricated** — see `docs/ACCEPTANCE.md` §2.
> What this document provides instead is the exact, repeatable procedure that produces those
> numbers, plus the tables to paste results into. Filling a table without running it is a
> violation of the §15 honesty rule.

## 0. What has been measured here (the honest baseline)

| metric | value | how |
|---|---|---|
| Node test suite runtime | ~2.5 s wall clock, 109 tests | `time npm test` |
| Web production bundle | 192.44 kB JS (60.13 kB gzip) | `npm run build` output |
| Rust sources | 4,239 lines / 44 `#[test]` | `check-native-sources` + grep |
| Kotlin sources | 2,084 lines / 21 `@Test` | `apps/android` verify script |
| Chunk cadence target | 5–15 s (default ≈8 s) | `CHUNK_TARGET_SAMPLES` unit tests |
| Silence peak gate | 0.0015 | `CHUNK_SILENCE_PEAK` |
| Dependency vulnerabilities | 0 (dev + prod) | `npm audit` |

## 1. Corpus requirements (blocking, §11/§13)

- ≥ 30 hours consented Persian meeting audio (with ≥ 5 hours English-mixed for code-switch),
  multi-speaker, ≥ 3 device classes (laptop mic, headset, phone), ≥ 2 room types.
- Human-verified reference transcript + reference decision/task list (2 annotators, adjudicated).
- Written consent artifacts retained; the corpus itself never enters git (keep under external
  storage, store only SHA-256 of the manifest here).

## 2. ASR quality (WER / CER)

```bash
# after installing a model whose sha256 is recorded (docs/MODELS.md)
node packages/ai-adapters/scripts/model-report.mjs          # must print installable >= 1
./scripts/bench-wer.sh --corpus $MI_CORPUS --model whisper-small-q5
```
Definition: `WER = (S + D + I) / N_ref` after the same normalization pipeline the product
applies (`packages/transcript-engine`), so the number measures the *product*, not the raw model.
Report separately: per device class, per speaker count, per code-switch ratio, and the
`[low-confidence]` calibration table (bucket confidence vs. measured error rate).
**Gate:** publish a target only after the baseline is known (§13 says the target follows the
baseline).

## 3. Diarization (DER)

`DER = (missed + false-alarm + speaker-confusion) / total speech`. Requires a diarization
model; shipped manifests declare `capabilities.diarization: false`, so today DER is **N/A**.
Measure with `pyannote.metrics` on the adjudicated corpus.

## 4. Latency & throughput (RTF)

`RTF = processing_time / audio_duration`. Measure at 3 points and report each:
1. chunk → transcript on the reference desktop (record CPU model, RAM, thread count);
2. chunk → transcript on the reference phone (record chipset, thermal state, battery level);
3. end-of-meeting → reviewable draft (includes QA pass + minutes synthesis).
SLO to validate: draft reviewable within 5 minutes of a 60-minute meeting on desktop.

## 5. Resource limits

| metric | method | SLO to confirm |
|---|---|---|
| RAM peak | `/usr/bin/time -v` (linux), `GetProcessMemoryInfo` (win), `DumpsysMeminfo` (android) | ≤ 1.5 GB during medium model inference |
| Disk growth | `du -s` per hour of 16 kHz mono WAV | 115 MB/h (16k mono) · 230 MB/h (32k dual master) |
| Battery (Android) | 60-min capture, screen off, `batterystats` delta | report mAh, doze/Doze-whitelist behavior |
| Queue depth | `journal_len()` + `pending.len()` sampled every 10 s | never drops; must surface backpressure |
| Web tab | `performance.memory` + DevTools flamegraph during finalize | no long task > 200 ms on finalize of 60-min meeting |

## 6. Long-session stress (180 min — §11 "3-hour audio")

1. Generate or feed a 180-min PCM stream at 16 kHz mono (`ffmpeg -f lavfi -i sine=...`).
2. Capture with the desktop client under normal + constrained conditions
   (network off at t=45 min, disk filled to <1 GB at t=90 min, device unplugged at t=120 min).
3. Assertions, all of which have unit-test analogues already:
   - coverage = 100% *accounted* (`complete == false` with an explicit gap is a pass, silent
     loss is a fail);
   - every chunk exists on disk with matching sha256 after `recover()`;
   - no chunk appears twice in the journal (`seq` unique);
   - the UI never claims `complete` while a gap is open;
   - RSS growth < 10% over the session (no leak);
   - after each injected failure the session continues or stops **loudly** (`DiskSpace` /
     `Backpressure`), never silently.
4. Record: peak RSS, total bytes, chunk count, journal length, number of gaps, wall-clock.

## 7. Concurrency / API load

```bash
npx autocannon -c 100 -d 60 --idempotency-compat \
  -H "authorization=Bearer $MI_DEV_TOKEN" \
  http://127.0.0.1:8787/v1/meetings          # plus a k6 script for the chunk PUT path
```
Targets: p95 < 150 ms for `GET`, 429 behaviour correct at `MI_RATE_MAX`, idempotent chunk
re-POST returns the original result, and **zero** duplicate chunks stored for one `seq`.

## 8. Reporting rule

A result is only admissible in `docs/ACCEPTANCE.md` when the run's environment is recorded
(host, OS build, CPU, RAM, model + sha256, corpus manifest hash, date, command line).
Anything else stays in this file marked `unmeasured`.

## 9. Results

| metric | value | date | environment |
|---|---|---|---|
| WER | `unmeasured` | — | — |
| CER | `unmeasured` | — | — |
| DER | `unmeasured` (no diarization model shipped) | — | — |
| RTF desktop | `unmeasured` | — | — |
| RTF android | `unmeasured` | — | — |
| draft-after-meeting | `unmeasured` | — | — |
| 180-min stress | `unmeasured` | — | — |
| battery drain / 60 min | `unmeasured` | — | — |
