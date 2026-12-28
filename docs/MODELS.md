# Model & License Manifest — مدل‌ها و اجازه‌نامه‌ها

> Rule from `AI-Meeting-Master-Plan.md` §5/§16: no model is presented as ready unless its
> checksum, license and measured requirements are known, and no paid/cloud model is contacted
> without explicit user consent. This file is the single place that lists what the product
> *knows how to use* — and what it currently refuses to install.

## ۱. The shipped manifests

Source of truth: `packages/ai-adapters/src/index.ts` → `DEFAULT_MODEL_MANIFESTS`
(shape: `ModelManifest` in `packages/contracts/src/entities.ts`).

| model id | backend | size | min RAM | languages | license (declared) | hash | installable today |
|---|---|---|---|---|---|---|---|
| `whisper-tiny-q5` | whisper.cpp | 31 MiB | 512 MB | fa, en, multilingual | MIT | `pending-verification` | ❌ refused |
| `whisper-base-q5` | whisper.cpp | 57 MiB | 768 MB | fa, en, multilingual | MIT | `pending-verification` | ❌ refused |
| `whisper-small-q5` | whisper.cpp | 181 MiB | 1.5 GB | fa, en, multilingual | MIT | `pending-verification` | ❌ refused |
| `whisper-medium-q5` | whisper.cpp | 512 MiB | 3 GB | fa, en, multilingual | MIT | `pending-verification` | ❌ refused |

**Why every hash is `pending-verification`:** no weight file was downloaded or measured in
this environment (`docs/BLOCKERS.md` §3). Publishing a guessed checksum would be worse than
publishing none, so the manifests are intentionally incomplete and the gate below refuses them.

## ۲. The install gate

```bash
npm run models:report
```
prints (generated from the code, not from this document):

```text
models: total 4 · installable 0 · awaiting measured hash 4 · needing licence confirmation 0
  - whisper-tiny-q5    whisper.cpp    31MiB ram>= 512MB license=MIT      BLOCKED:hash_unverified
  - whisper-base-q5    whisper.cpp    57MiB ram>= 768MB license=MIT      BLOCKED:hash_unverified
  - whisper-small-q5   whisper.cpp   181MiB ram>=1536MB license=MIT      BLOCKED:hash_unverified
  - whisper-medium-q5  whisper.cpp   512MiB ram>=3072MB license=MIT      BLOCKED:hash_unverified
```

Implementation: `checkModelManifest()` and `isAutoDownloadAllowed()` in
`packages/ai-adapters/src/index.ts`. Reasons it can refuse:

| `reason` | meaning |
|---|---|
| `hash_unverified` | hash is empty or still the `pending-verification` sentinel |
| `hash_malformed` | not `^[a-f0-9]{8,128}$` |
| `license_missing` | no license text recorded |
| `size_invalid` / `ram_unstated` | the app cannot pre-flight disk/RAM headroom |
| `languages_missing` | language support was never stated (matters for Persian) |
| `backend_unsupported` | not one of whisper.cpp / onnx / llama.cpp / ollama / cloud / mock |

Native mirrors of the same policy:
- Desktop: `apps/desktop/src-tauri/src/stt.rs` → `verify()` (sha256 of the file on disk +
  `license_is_auto_downloadable`), plus `models_dir()`; the whisper engine itself sits behind
  the optional cargo feature `whisper`.
- Android: `apps/android/.../stt/WhisperNative.kt` → `ModelManifest.isVerified()` (exists +
  size + sha256) and `WhisperNative.load()` refuses non-permissive licenses.
- Companion API: `/v1/models` and `/v1/providers` never fetch by themselves; provider traffic
  needs `MI_ALLOW_NETWORK=1` **and** `allow_network: true` per request.

## ۳. Recording a real checksum (per operator)

```bash
# 1. download the artifact from its official source
curl -LO https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin

# 2. measure it
sha256sum ggml-small.bin            # -> 6d97...  (64 hex chars)
stat -c %s ggml-small.bin           # -> size_bytes

# 3. replace the manifest values (id/version/hash/size_bytes) and re-run the gate
npm run models:report               # installable should now be >= 1
npm test                            # the gate tests assert the refusal behaviour
```

Place the file where each client expects it:

| client | model directory |
|---|---|
| Windows desktop | `%APPDATA%\AI Meeting Intelligence\models\` |
| Android | app-private `filesDir/models/` (imported in-app; never `sdcard` world-readable) |
| companion API (server-side adapter) | no model directory exists yet: `services/api` only runs the labelled Mock adapters (§7 of BLOCKERS) |

## ۴. License acceptance rules

- `MIT`, `Apache-2.0`, `BSD-3-Clause`, `CC0-1.0` → auto-download allowed (`AUTO_DOWNLOAD_LICENSES`).
- Anything else (e.g. research-only or NC licences) → the client must show the license text
  and record an explicit confirmation before download. Desktop returns
  `SttError::License`; Android's `WhisperNative.load()` returns 0 (unusable) until confirmed.
- Cloud LLM/STT: **never** called without consent, and never with a key stored in the bundle,
  git or logs (`packages/ai-adapters/src/ssrf.ts` → `maskSecret`, `services/api` vault is an
  in-memory mock — see `docs/BLOCKERS.md` §7).

## ۵. What is *not* claimed

- No WER/CER/DER number for any model: no audio corpus was benchmarked here (§13 forbids
  claiming unmeasured numbers).
- No diarization model is bundled; `capabilities.diarization` is `false` for every manifest.
- No LLM is bundled; minutes/questions in this build come from `MockLlmAdapter`, which is
  labelled `is_mock: true` everywhere it is used, so demo output can never be mistaken for a
  production result (§14: «هیچ feature نمایشی با داده fake در مسیر production»).
