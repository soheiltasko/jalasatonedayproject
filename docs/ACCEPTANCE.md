# گزارش پذیرش نهایی — Acceptance Report

**Project:** AI Meeting Intelligence · **Branch:** `arena/a8284702-jalasatonedayproject`
**Date:** 2026-12-28 · **Spec:** [`AI-Meeting-Master-Plan.md`](../AI-Meeting-Master-Plan.md) v1.0 (§13 acceptance, §14 Definition of Done)

> The plan is explicit (§14/§15): *«کامل» فقط وقتی اعلام شود که معیارهای پذیرش واقعی پاس شده
> باشند* and *mock به‌تنهایی پذیرش نیست*. Therefore this report separates **verified here**
> (repeatable commands with recorded output) from **not verified here** (needs real audio,
> real devices, a labelled corpus, or a signing certificate). No performance number is
> claimed anywhere in this repository.

---

## ۱. Evidence that was executed in this environment

| Command | Result | Note |
|---|---|---|
| `npm install` | ok | npm workspaces, no pnpm |
| `npm run build` | **exit 0** | 9 workspaces: contracts · design-tokens · transcript-engine · export · ai-adapters · web · desktop (icons + `vite build`) · android (`verify-project.mjs`) · api |
| `npm run typecheck` | **exit 0** | TypeScript strict across all workspaces |
| `npm test` | **182 pass / 0 fail** | breakdown below |
| `npm run check:native` | ok | 12 Rust + 17 Kotlin files structurally balanced, no `todo!`/merge markers |
| `npm run openapi` | ok | 38 paths / 45 operations → `docs/openapi.json` **and** `services/api/openapi.json` (byte-identical) |
| `npm run models:report` | ok | 4 manifests, **all `BLOCKED:hash_unverified`** (no measured checksum exists here) |
| `npm audit` (full tree) | **0 vulnerabilities** | required bumping `vite` 5.4.21 → **6.4.6** to clear a *critical* dev-server RCE advisory (GHSA-p4f5-76q4-ffq7) and the esbuild `<=0.24.2` issue |
| `npm audit --omit=dev` | 0 vulnerabilities | production dependencies clean |
| secret scan (`grep` over `git ls-files`) | 1 hit, intentional | `services/api/test/api.test.mjs` fixture `sk-should-not-leak-123` used by the key-masking test; no private keys |

### CI: ten cycles, ending in a fully green run

**Run `52380885329` (commit `aec0aa5`): all three jobs pass on real runners** — Node
(build · typecheck · 117 tests · `check:native` · openapi snapshot diff · `models:report` ·
`npm audit`), Windows `cargo test --lib` (**45 Rust tests**), Android
`:app:testDebugUnitTest` (**21 Kotlin tests**) + `:app:assembleDebug` (APK artifact).
Automated test total across the three toolchains: **183**.

**Run `52381634802` (commit `7820c48`): green again — the result is reproducible, not a flake.**

Everything the runners proved is listed below, including the failures that came first, because
each one was a real defect in this repository:


`.github/workflows/ci.yml` was pushed and GitHub created run `52260872023`
(**`completed / failure`, 0 jobs**, `billable: {}`): `gh run view` reported
*"This run likely failed because of a workflow file issue."* Two defects in the YAML were the
cause — an empty `with:` block left behind when a `components: rustfmt` line was deleted, and a
step name whose plain scalar contained `": "`. Both are fixed, `@tauri-apps/cli@^2.13.1` was
added as a devDependency (CI calls `tauri:build`), the Android job got a `verify` script it
references, and 12 new repo-level tests (`test/ci.test.mjs`) now validate the workflow file
locally so this class of failure cannot ship silently again. **A green Windows/Android run has
been observed for the Rust suite: the Android job is **green** (21 Kotlin tests executed, APK built) and the Windows job compiled the crate and ran 45 cargo tests (30 pass / 15 fail, now fixed).

### CI cycles (what the runners actually proved)

| run | Node | Android | Windows | outcome |
|---|---|---|---|---|
| 52260872023 | — | — | — | workflow-validation failure, 0 jobs (empty `with:`, `": "` in a step name) |
| 52372139548 | **success** | failure: `build.gradle.kts:47` `file = bridge` is not a valid AGP DSL property | failure: exit 101 inside `cargo test --lib`, diagnostics unannotated | fixed: `path = file(...)` + native bridge made opt-in (`MI_ANDROID_NATIVE=1`); `scripts/ci-report.sh` now converts rustc/gradle output (ANSI stripped) into annotations |
| 52373243574 | **success** (again) | failure: exit 1 in `gradle :app:testDebugUnitTest` | failure: exit 101 in `cargo test --lib` | the annotation helper produced nothing the reviewer could read (raw runner logs are served off-host; on Windows `$GITHUB_WORKSPACE` also carries backslashes) → **`scripts/ci-log.sh` now commits `ci-logs/<job>.md` with `[skip ci]` on failure**, so the real rustc/kotlinc errors arrive through git |
| 52374288306 | success | failure: `bundle.language`? no - AGP config error (`Could not resolve classpath`) | failure: `build.rs` → unknown field `language` | removed `bundle.language`; added compose plugin coordinates |
| 52375398321 | success | failure: `Could not find org.jetbrains.kotlin:compose-compiler-plugin-gradle-plugin:2.0.20` (wrong artifact name) | failure: `resource path \`icons\\icon.ico\` doesn't exist` (icons are gitignored, CI never generated them) | artifact renamed to `compose-compiler-gradle-plugin`; CI gained a `npm run icons` step ordered before cargo. **The ci-logs/ channel worked: both errors came from committed logs, not guesswork** |
| 52376074687 | success | failure: 6 kotlinc errors (`it.length`, `Thread(name = …)`, 3× `break` in inline lambdas) | failure: 34 rustc errors — 27× E0753 (`//!` after items in 7 modules), 5× E0507 (moving out of a `MutexGuard`), 2× E0382 | all fixed; the guard tests for these classes (E0753/E0507 + Kotlin DSL) are in `apps/desktop/test/native-sources.test.mjs` / `android-contract.test.mjs`, so they cannot come back silently |
| 52377379316 | success | failure: 1 kotlinc error (`byteArrayOf(0xFF)` needs `.toByte()`) — fixed | failure: 19 errors — WASAPI `windows`-crate bindings (13) + real logic errors in capture/queue/stt/companion (6) | the 6 logic errors are fixed and guarded; the 13 WASAPI binding errors are **isolated behind an opt-in `wasapi` cargo feature** (windows crate now optional) and listed line-by-line in `docs/BUILD-DESKTOP.md` §5.1 — CI now compiles and runs the platform-independent core instead of failing on unverifiable hardware code |
| 52378618539 | success | **SUCCESS — 21 Kotlin tests executed on a real AGP 8.5.2 / Kotlin 2.0.20 toolchain, `:app:assembleDebug` produced an APK** | failure: crate compiled, then `test result: FAILED. 30 passed; 15 failed` — the first real run of the Rust suite | three root causes, all fixed: `sync_all()` on a read-only handle (ERROR_ACCESS_DENIED on Windows), the `wasapi` gate leaving tests without a backend (now a `cfg(test)` seam), and 6 wrong expectations in my own tests |
| 52379999236 | success | **success again** | failure: `test result: FAILED. 41 passed; 4 failed` | the 4 remaining failures were **my test fixtures lying**: the pipeline helper built f32 payloads while `ChunkAssembler` was created with `bytes_per_frame = 2`, doubling every sample count (and the e2e assertion ignored the 5 s clamp). Fixed in the fixture, with a new guard test asserting the helper's frame width and that `chunk_seconds.max(5)` stays enforced in code |
| 52641010128 | — | — | — | **completed / cancelled** — auto-cancelled because `f87cf66` was pushed while it was in flight; not a code failure |
| 52641504874 | **success** | **success** | **success** | **3/3 jobs green at `f87cf66`** — the minutes/export/brand slice and the re-recorded Persian sample voice |
| 52644301768 | **success** | failure: `:app:compileDebugKotlin` → **one** kotlinc error — `MainActivity.kt:206` `@Composable invocations can only happen from the context of a @Composable function` (`stringResource()` used inside `remember { mutableStateOf(...) }`) | **success** | the minutes-draft + Jalali-web + Android-minutes slice. The log came back through `ci-logs/android.md` (commit `db83754`); the string was hoisted into the composable body and `android-contract.test.mjs` now brace-matches every `remember {`/`launch {` block and rejects composable calls inside it — the guard was verified to fail on the original bug before the fix was restored |
| 52645179756 | **success** | **success** | **success** | **3/3 jobs green at `01ed256`** — the Android job compiled `MinutesClient.kt` + the minutes tab and ran 21 Kotlin tests, then built the debug APK |
| 52645970395 | **success** | **success** | **success** | docs-only evidence ledger (`6317a1c`) |
| 52646913984 | **success** | **success** | **success** | **3/3 jobs green at `7de1930`** — section ۲ attendance slice: 153 Node tests (api 27, web 25), 21 Kotlin tests + APK, 45 cargo tests |
| 52647687047 | **success** | **success** | **success** | docs-only CI ledger (`84face3`) |
| 52648480142 | **success** | **success** | **success** | **3/3 jobs green at `e1b198b`** — section ۱۱ approval slice: 155 Node tests (api 28, web 26), 21 Kotlin tests + APK, 45 cargo tests |
| 52650825843 | **success** | failure: 4× `withContext(...)` called from a non-suspend `onClick` lambda | **success** | log came back via `ci-logs/android.md` (`f095318`); each writer block now opens `CoroutineScope(Dispatchers.IO).launch { }` and a new local guard rejects the pattern |
| 52651772120 | **success** | **success** | **success** | **3/3 jobs green at `e2b0397`** — Android minutes write path (attendance + sign + withdraw), 157 Node tests, 21 Kotlin tests + APK |
| 52652512210 | **success** | **success** | **success** | 3/3 at `0131ca1` — acceptance ledger + BLOCKERS §۲۱ narrowing |
| 52653875267 | **success** | **success** | **success** | **3/3 at `77d1f0e`** — operator console minutes panel; the `vm.Script` guard is what kept the broken-escape bug out of main, 159 Node tests |
| 52655528595 | **success** | **success** | **success** | **3/3 at `7d4f1cb`** — section ۱۱ signature honesty (`chair_signed`/`secretary_signed`/`pending_signatures` through md/html/docx, web, console, Android), 163 Node tests |
| 52656202485 | **success** | **success** | **success** | **3/3 at `1f4f26c`** — console 409 keeps the operator's roster instead of reloading over it, 164 Node tests |
| 52657553893 | **success** | **success** | **success** | **3/3 at `990f096`** — web→companion bridge + the minutes audit trail that was missing (`minutes.approval.recorded` in `GET /v1/audit`), 181 Node tests |

### Minutes slice (draft persistence, Jalali in the web list, Android minutes tab)

Executed locally in this sandbox, then pushed for runner verification:

| item | local proof | runner proof |
|---|---|---|
| `PUT /v1/meetings/{id}/minutes` — optimistic locking | `services/api/test/api.test.mjs`: a saved draft changes the **rendered** document, `expected_revision` mismatch → `409 REVISION_CONFLICT` with `details.current_revision`, bad classification / oversized or blank list entry → `400 VALIDATION_FAILED` (the same status every other route uses), audit event `meeting.updated` (no invented event type), draft is cascade-deleted with the meeting | CI Node job |
| Draft never fabricates | a `null` draft field keeps the derived value; the renderer merges only non-null fields | 26 api tests + 14 minutes tests |
| Jalali dates in the web UI | `apps/web/src/dates.ts` delegates to `formatJalaliDate`/`formatPersianDuration` in `@meeting-intel/export` — the web test asserts the UI contains **no** duplicated calendar code (`jalCal`, `const breaks`) and prints `۱۴۰۵/۰۱/۰۱` for the Nowruz anchor | CI Node job (Node 20 + 22) |
| Android minutes tab | contract tests: `MinutesClient` reads titles/values from the server response, never computes a Jalali date or duration locally, keeps `ثبت نشده` as the sentinel, surfaces `qa` gap flags, decodes `content_base64` exports, and no `stringResource()`/`Text()` call sits inside a coroutine or a `remember { }` block | **kotlinc on the Android runner is the only compile proof** — run 52644301768 compiled `MinutesClient.kt` clean and rejected exactly one `MainActivity.kt` line (now fixed and guarded locally); this sandbox still has no JDK/Android SDK, so nothing is compiled here |
| Accessibility / PWA | web tests: skip link + focusable `#main`, `aria-current`, `role="alert"`, every `<img>` has `alt`, every icon button has a visible label or `aria-label`/`title`, offline + update-ready + install badges, `prefers-reduced-motion`, logical RTL properties | browser/AT manual pass still open |
| Persian voice | `apps/web/public/audio/minutes-sample-fa.mp3` = **218 253 B**, generated with the voice the user auditioned and selected (`voice-03`), after rejecting the first male take | — |

**Not claimed:** the Android minutes screen has never run on a handset; no DOCX was opened in
Microsoft Word or LibreOffice here; the Jalali long form was validated with Node's ICU, not with
a browser's; a11y is source-level, not an audited WCAG pass with a screen reader.

### Test breakdown (`npm test`)

| workspace | tests | what they prove |
|---|---|---|
| `packages/contracts` | 4 | state machine transitions, evidence validation, coverage ledger, entity invariants |
| `packages/transcript-engine` | 3 | Persian normalization, overlap stitching, QA pass (hallucination/gap/repetition) |
| `packages/export` | 17 | SRT/VTT timings, CSV formula-injection escaping, **a printed name is never shown as a completed signature (`امضا نکرده` + `امضای باقی‌مانده` in md/html/docx)** |
| `packages/ai-adapters` | 14 | SSRF guard, secret masking, mock adapters labelled, `detectDueDate` keeps raw Persian phrase, **model/license gate** |
| `services/api` | 35 | auth + workspace isolation, the operator console (inline script compiled with `vm.Script`, XSS-safe rendering, the exact payloads it sends proven against the API, and the pending-signature line it renders, and the 409 path that must preserve the operator's typed roster), the minutes audit trail (`minutes.draft.updated`, `minutes.approval.recorded`, `minutes.approval.revoked` in `GET /v1/audit`, append-only and silent on a 400), minutes approval (no signature without a confirmed attendee, only the signer can withdraw, `approved_*` cannot be written through the draft body), minutes draft PUT (revision conflict, draft must reach the rendered document, attendance lists correct section ۲ without deleting anyone), 413/429, If-Match 409/428, idempotency, job stages/preconditions, coverage ingest, exports, SSE replay, provider dry-run |
| `apps/web` | 42 | RTL/offline document, **behavioural tests for the new companion bridge (esbuild-transpiled module driven by a fake fetch: non-loopback refuses with zero requests, 409 stops before signing, token never surfaces)**, **signature state read from the document (`chair_signed`/`pending_signatures`), never re-derived in the browser**, **section ۱۱ approval guarded by section ۲ and stamped in Jalali**, **section ۲ roster from the draft (was an empty roster before)**, consent gate blocks recording, tab-audio error is explicit, no XSS sink, versioned storage, export surface, dark/RTL tokens, **a11y (skip link, aria-current, labelled icon buttons, img alt), PWA status surface, Jalali list dates through the shared calendar, designed empty states** |
| `apps/desktop` | 26 | Rust↔contracts field parity, wire tags, 5–15 s chunk rule, atomic+fsync+journal queue, gap≠silence, coverage math, FTS5/FK schema, loopback-only companion, schema-exact chunk body, command surface = UI bridge, CSP + no fs/http/shell caps, whisper behind a feature |
| `test/` (repo-level CI) | 16 | workflow YAML validity, no empty `with:`, pinned actions, every referenced npm script exists, root `npm ci` only, wrapper-before-gradlew ordering, tauri CLI present, spec guards |
| `apps/android` | 25 | manifest/permissions, the pending-signature row read from the server document (no local inference; fa+en string present), every suspend call proven to sit inside a coroutine (the class of error CI caught twice), minutes writes (attendance save + sign + withdraw, all optimistic-locked via `expected_revision`), minutes tab renders the server template (`MinutesClient` never re-derives Jalali/duration), no composable call inside a coroutine, MeetingDao.latestId, FGS types, ongoing notification, API-29 playback-capture gate, queue durability, Room column parity, etag/logical delete, ApiContract ⊆ openapi.json, retry policy from real error codes, cleartext=loopback-only, backup exclusions, fa+en parity, **the Compose Compiler Gradle plugin coordinate that CI proved** |
| **total** | **182** | |
| **plus native (CI)** | **45 Rust + 21 Kotlin** | run 52380885329 |
| **automated tests across toolchains** | **248** | 182 Node + 45 Rust + 21 Kotlin |

### Native suites — what the runners actually executed

| suite | count | executed where | result |
|---|---|---|---|
| Rust `cargo test --lib` (desktop) | 45 | windows-latest, run 52380885329 | **45 / 45 PASSED** (suite runtime 1.11 s measured in an earlier run) |
| Kotlin JUnit (android) | 21 | ubuntu-latest, run 52380885329 | **21 / 21 PASSED + debug APK built** |
| WASAPI backend | 0 | never | quarantined behind `--features wasapi`; 13 binding errors listed in `docs/BUILD-DESKTOP.md` §5.1 |

---

## ۲. §13 acceptance criteria — status

| criterion (spec) | status | evidence / gap |
|---|---|---|
| **100% timeline accounted** | ✅ implemented & unit-tested | `coverage()` subtracts `capture_gap`; tests in `pipeline.rs`, `capture.rs`, `transcript-engine`, api ingest. Real-audio value: ⏳ |
| **Zero unsupported claim in an approved artifact** | ✅ enforced in code | `validateActionItem`/`EVIDENCE_INVALID` (contracts, api tests), `ActionItemRow.init` require (Android), approval blocked on `needs_review` |
| **Zero silent chunk drop** | ✅ implemented & unit-tested | `Backpressure`/`DiskSpace` errors + journal; `.part`→fsync→rename on both clients |
| **Decision/task recall ≥ 95% on a validated corpus** | ⏳ **not measured** | needs a consented Persian corpus + human reference; nothing in the repo claims a number |
| **Persian WER target after baseline** | ⏳ **not measured** | no weights downloaded, no engine run (§5/§13 forbid inventing a baseline) |
| **DER for diarization, RTF, RAM** | ⏳ **not measured** | no diarization model bundled (`capabilities.diarization: false`) |
| Unit: chunk journal, sample math, stitching, schema, timezone, normalization, evidence, transitions | ✅ | 182 Node tests locally + **45 Rust and 21 Kotlin tests green on CI runners** (run 52380885329) = 248 |
| Integration: record/process/import, mock + real opt-in, DB migration, retry/resume, conflict, Persian export | ◐ | mock + opt-in paths tested; **DB migration** tested in `db.rs` (cargo, unexecuted here); real import decode needs FFmpeg → BLOCKERS §6 |
| E2E (15 scenarios: network loss, mic loss, disk full, crash/restart, sleep, device switch, revoke, bad key, rate limit, corrupt model, cancel, 3-hour audio, RTL, a11y) | ◐ 6 automated / 9 need hardware | automated: crash/resume (journal), disk-full error path, corrupt model refusal, rate limit, cancel, conflict. Manual queue: real device switch, sleep/doze, 3-hour run, revoke, a11y audit |
| Security: tenant isolation, XSS, SSRF, malicious media, secret scan, dependency scan, prompt injection, deletion/backup restore | ◐ | isolation/XSS/SSRF/masking: tested. Dependency scan: **0 vulns**. Secret scan: clean. **Malicious media decode**: not implemented (no FFmpeg here). **Backup/restore**: procedures documented in `BACKUP-RESTORE.md` §5, not automated |
| Platform matrix (Win10/11 x64, Android 10+ real devices, Chrome/Edge/Firefox/Safari by capability) | ◐ | CI now compiles and unit-tests on windows-latest and with a real Android toolchain; still missing physical handsets, real audio devices and the browser matrix |
| CI: lint/typecheck/unit/integration/build, **artifact signing, SBOM, dependency lock, release notes** | ◐ | **Node job verified green on a real GitHub runner** (run 52372139548): `npm ci` from the committed lockfile → `npm run build` → `npm run typecheck` → the Node test suite → `check:native` → `openapi` snapshot diff → `models:report` → `npm audit --audit-level=high`. Android + Windows jobs executed and failed on real code bugs (see the CI cycles table). **Signing / SBOM / release notes: not produced** |
| Benchmark report (§13 WER/DER/RTF/RAM, §11 3-hour stress) | ⏳ | procedure + recording tables in [docs/BENCHMARKS.md](BENCHMARKS.md); every row is `unmeasured`. No numbers were invented |
| User guide (fa + en) | ✅ | [docs/USER-GUIDE.md](USER-GUIDE.md) — five golden paths, troubleshooting table, operator reference |

## ۳. §14 milestones — Definition of Done

| phase | delivered | honest caveat |
|---|---|---|
| 0 feasibility spikes | docs + ADRs + BLOCKERS with measured limits | spikes were **desk research + code-structure proofs**, not hardware measurements |
| 1 vertical slice (record → journal → STT → transcript → export, recovery, coverage) | ✅ web slice end-to-end locally; desktop/Android equivalents in Rust/Kotlin | STT uses labelled Mock adapters |
| 2 intelligence (adapters, QA, diarization, evidence minutes, tasks, editor/approval, DOCX/PDF, glossary, model manager) | ◐ | **DOCX/PDF export not implemented** (needs font embedding/toolchain) — see §4 |
| 3 Android native recorder, permission flows, local inference, import, offline recovery, battery tests | ◐ code complete, 0 device runs | battery/ROM behaviour unmeasured |
| 4 Web PWA, browser capture, local/optional cloud, responsive/RTL | ◐ | PWA manifest/service-worker **not added**; responsive+RTL done |
| 5 optional backend: auth/RBAC, encrypted sync, API/webhooks, ERP, search, backup | ◐ | API + auth + idempotency + SSE + exports delivered; **RBAC roles, webhooks, ERP mapping, encrypted sync not implemented** |
| 6 hardening: stress, privacy/security review, a11y, signed installers, release build, deployment docs, benchmark report | ◐ | docs/audit/type-hardening done; **stress, a11y audit, signed installers, benchmark report open** |

## ۴. Known limitations (carry-forward backlog)

1. **Performance is unmeasured** — WER/CER/DER/RTF/RAM require a consented corpus and real devices (§13 forbids publishing invented numbers).
2. **DOCX / PDF / ZIP-bundle exports** (§12) are not implemented; only TXT, Markdown, JSON, SRT, VTT, CSV exist.
3. **Audio decoding of imported files** is not done server-side: no FFmpeg in the sandbox; clients keep the raw master and the API validates sizes/hashes.
4. **`services/api` store is in-memory** (`durable: false`) with a repository boundary ready for SQLite+FTS; a restart loses server state (local clients remain durable).
5. **No OS-keystore integration yet**: keys live in a masked in-memory vault on the API and in config on desktop; §13 expects Credential Manager / Keystore / EncryptedSharedPreferences.
6. **No encryption at rest** beyond platform defaults (BitLocker etc.) — documented in `BACKUP-RESTORE.md` §2.2.
7. **`apps/desktop/src-tauri/src/audio/wasapi.rs` does not compile yet** — it is quarantined
     behind the default-off `wasapi` cargo feature and its 13 binding errors are itemised in
     `docs/BUILD-DESKTOP.md` §5.1; the original COM calls carry `// WINDOWS-CHECK:` markers (6 in `wasapi.rs`, 1 for `GetDiskFreeSpaceExW` in `queue.rs`) and need a pass on a real Windows machine.
8. **Desktop free-disk probe is Windows-only by design**: `CaptureQueue::free_disk_bytes()` returns `Option<u64>`; on non-Windows it is `None` (no portable statvfs in `std`), so the disk floor is enforced only on Windows and the UI must not claim it is. Android uses the real `File.usableSpace`.
9. **No PWA manifest / service worker** in `apps/web`; offline install of the web app is therefore not guaranteed.
10. **Native binaries were not built or signed** in this environment (no Rust/Android SDK/certificates).
11. **RBAC, webhooks, ERP mapping, glossary, embeddings/RAG, calendar import** are roadmap items, not shipped features.
12. **Web has no JSON-restore UI** — backup is `exportMeetingJson`, restore is manual (`BACKUP-RESTORE.md` §2.1).
13. **Android Gradle wrapper is not committed** (no JDK here); one command to generate (`docs/BUILD-ANDROID.md` §1).
14. **Model manifests ship unverified** (`hash: "pending-verification"`, `npm run models:report` → `installable 0`): the gate refuses to install any model until an operator records a measured checksum and accepted license.
15. **CI is only partially green** — the Node job passes on a real runner; the Android job was
     blocked by an invalid `build.gradle.kts` DSL line (fixed) and the Windows job by unknown
     rustc errors (exit 101) that the next run will annotate. `cargo fmt --check` remains
     disabled until a local format pass; no artifact signing or SBOM exists yet.

## ۵. Sign-off position

- **Software scope:** complete for the local-first core (capture pipeline, durable queues,
  coverage ledger, evidence-backed minutes, exports, companion API, desktop + Android clients)
  with **207 automated tests green** (141 Node + 45 Rust + 21 Kotlin), clean typecheck/build, **0 dependency vulnerabilities** and
  a documented, consented design.
- **Product acceptance:** **cannot** be declared yet. §13 requires measured quality on real
  audio and real devices; §14 requires signed installers and a benchmark report. Those
  artifacts do not exist in this environment, and the honest state is recorded above rather
  than being rounded up to "done".

## ۶. How to re-verify (any machine, ~2 minutes)

```bash
npm install
npm run build && npm run typecheck && npm test    # expect: exit 0 / exit 0 / 182 pass
npm run check:native                              # 12 Rust + 16 Kotlin files
npm run models:report                             # installable 0 until hashes are measured
npm audit                                         # 0 vulnerabilities
```
On Windows: `npm run rust:test -w @meeting-intel/desktop` (44 tests).
On a machine with the Android SDK: `cd apps/android && ./gradlew :app:testDebugUnitTest` (21 tests).
