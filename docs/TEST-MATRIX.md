# ماتریس تست — AI Meeting Intelligence

وضعیت: ✅ = اجرا و پاس‌شده در این محیط (گزارش `npm run test`) · ⏳ = در صف · 🧑‍💻 = نیازمند دستگاه واقعی

## تست‌های واحد (TypeScript strict + `node:test`)

| لایه | موضوع تست | پکیج | وضعیت |
|---|---|---|---|
| Unit | State machine جلسات (۱۰ عبور مجاز/غیرمجاز) | `packages/contracts` | ✅ |
| Unit | اعتبارسنجی Evidence (quote تطبیقی، بازه، نبود بخش) | `packages/contracts` | ✅ |
| Unit | اعتبارسنجی ActionItem (بدون شاهد = needs_review) | `packages/contracts` | ✅ |
| Unit | محاسبه Coverage Ledger (speech/silence/gap/unresolved) | `packages/contracts` | ✅ |
| Unit | Normalization فارسی (نیم‌فاصله، ي→ی، ک→ک، اعداد) | `packages/transcript-engine` | ✅ |
| Unit | Overlap stitching و ادغام بخش‌های هم‌پوشان | `packages/transcript-engine` | ✅ |
| Unit | QA pass (GAP / REPETITION_LOOP / LOW_TEXT_DENSITY) | `packages/transcript-engine` | ✅ |
| Unit | خروجی TXT/MD/JSON/SRT/VTT و CSV ضد formula-injection | `packages/export` | ✅ |
| Unit | کاتالوگ مدل‌ها (چندزبانه، بدون `.en` برای فارسی) | `packages/ai-adapters` | ✅ |
| Unit | آداپتر Mock STT: ممنوعیت تولید متن در capture gap | `packages/ai-adapters` | ✅ |
| Unit | محافظت SSRF (`checkProviderEndpoint`) و mask کردن secret | `packages/ai-adapters` | ✅ |
| Unit | استخراج وظیفه/تصمیم با شاهد + تاریخ خام (بدون حدس ISO) | `packages/ai-adapters` | ✅ |
| Unit | درگاه OpenAI-compatible بدون consent شبکه رد می‌شود | `packages/ai-adapters` | ✅ |
| Unit | MockLlmAdapter: پاسخ با شاهد / رد پاسخ بدون شاهد | `packages/ai-adapters` | ✅ |

## تست‌های یکپارچه‌سازی API (`services/api`، با `app.inject`)

| سناریو | انتظار | وضعیت |
|---|---|---|
| احراز هویت: `/healthz` عمومی، `/v1` نیازمند bearer، توکن نامعتبر | 401 + `AUTH_*` | ✅ |
| Capability probe و کاتالوگ مدل‌ها + سند OpenAPI | `audio.capture=false`، `is_mock=true` | ✅ |
| ایزولاسیون workspace (tokA نمی‌بیند tokB را) | 404 (نه 403) | ✅ |
| State machine: `draft -> ready` غیرمجاز، If-Match کهنه | 409 + `details` | ✅ |
| آپلود قطعه: idempotent replay، تضاد hash، سقف حجم، بستن track | 200/409/413 + capture_gap | ✅ |
| Pause/Resume: ثبت بازه عمدی در Coverage Ledger | `pause_intervals[0]` | ✅ |
| STT بدون رضایت رد می‌شود؛ با رضایت revision + segment می‌سازد | 403 → completed + رویدادها | ✅ |
| Pipeline کامل `ingest→vad→stt→stitch→qa→diarization→minutes→export` | همه completed، ۶ خروجی | ✅ |
| چرخه Job: idempotency، لغو همکاری‌کننده، retry با `attempt++` | 202/200/cancelled/2 | ✅ |
| ویرایش بخش: بدون If-Match، با etag کهنه، normalize + human_edited | 428/409/200 | ✅ |
| ادغام گوینده‌ها (انتقال segmentها، حذف تکراری) | segments_moved | ✅ |
| تایید مستندها و عبور جلسه به `approved` | 200 → 409 در تکرار | ✅ |
| Action item: شاهد ساختگی/خارج از بازه رد، صحیح پذیرفته | 422 / 201 / 200 | ✅ |
| Ask AI: پاسخ با استناد، رد پاسخ بدون شاهد | has_evidence true/false | ✅ |
| خروجی‌ها: checksum، redact، فرمت نامعتبر، CSV ایمن | 6 format + 400 | ✅ |
| Transcript دستی + رویداد section | normalize + human_edited | ✅ |
| SSE: replay با cursor، رد meeting متعلق به workspace دیگر، استریم واقعی | event stream + 404 | ✅ |
| قرارداد خطاها: 400/404 و rate limit با `Retry-After` | shape یکسان + request_id | ✅ |
| حذف: منطقی (tombstone) و کامل (purge) با cascade | 202 + cascaded | ✅ |
| صفحه‌بندی cursor + جستجو در title/tags/notes | next_cursor، بدون تکرار | ✅ |
| هم‌خوانی OpenAPI با routeهای ثبت‌شده | هیچ route بدون سند نه | ✅ |
| Provider test: بلاک metadata/loopback/scheme و عدم نشت کلید | 400 + masked | ✅ |

## Desktop — `apps/desktop` (Phase 5)

| موضوع | انتظار | وضعیت |
|---|---|---|
| هم‌نامی مدل‌های Rust با `packages/contracts` | Meeting/Track/Chunk/Coverage/Segment/ActionItem/Job | ✅ `desktop.test.mjs` |
| تگ‌های wire (snake_case) یکسان با TS | `silence_verified`, `capture_gap`, `non_speech`, `needs_review` | ✅ |
| chunk ۵ تا ۱۵ ثانیه (§6.2) | clamp `chunk_seconds.max(5)` + default 10 | ✅ source + `cargo test pipeline` |
| نوشتن اتمیک chunk | `.part` → `sync_all` → `rename` | ✅ |
| ژورنال بادوام | `journal.ndjson`، خط پاره‌شده skip | ✅ |
| checksum برای هر chunk | sha256 + تطبیق در replay | ✅ |
| Backpressure/DiskSpace = خطا، نه drop | `QueueFull`/`DiskSpace` | ✅ |
| packet افتاده → `capture_gap` | نه silence | ✅ `cargo test` + source |
| coverage = همه‌چیز محاسبه‌شده | کسر gap از کل | ✅ |
| SQLite: FK cascade + migrations + FTS5 | schema v3، متن خام immutable | ✅ |
| companion فقط loopback/https | `validate_companion_url` | ✅ |
| body آپلود مطابق `chunkPutSchema` | بدون `codec` اضافه | ✅ |
| command surface = پل UI | ۱۳ command، ثبت در `generate_handler` | ✅ |
| CSP + بدون پلاگین fs/http/shell | `assetProtocol.enable=false` | ✅ |
| whisper پشت cargo feature | `default` بدون whisper | ✅ |
| ضبط واقعی WASAPI / loopback | سخت‌افزار ویندوز | 🧑‍💻 (`WINDOWS-CHECK`) |
| `cargo test` (۴۴ test در src-tauri؛ wasapi.rs عمداً بدون test) | محیط با Rust toolchain | ⏳ اینجا اجرا نشده |

## Android — `apps/android` (Phase 5)

| موضوع | انتظار | وضعیت |
|---|---|---|
| permissions فقط لازمی | بدون storage/contacts/camera | ✅ `android-contract.test.mjs` |
| FGS type ها | microphone + mediaProjection | ✅ |
| نوتیفیکیشن دائمی ضبط | `setOngoing(true)` + channel | ✅ |
| AudioPlaybackCapture گارد API 29 | بدون token → `stopSelf` | ✅ |
| صف بادوام موبایل | `.part` → `fd.sync()` → `renameTo` + journal | ✅ |
| Recovery بعد از kill پروسه | `recover()` + gap برای فایل گمشده | ✅ |
| Room column names = contracts | snake_case یکسان | ✅ |
| verified action item باید evidence داشته باشد | `require()` در entity | ✅ |
| `due_date_raw` حفظ عبارت فارسی | بدون guess به ISO | ✅ |
| SsrfGuard + network security config | cleartext فقط 127.0.0.1 | ✅ |
| مسیرهای ApiContract موجود در OpenAPI | ۲۱ endpoint چک‌شده | ✅ |
| Idempotency-Key = sha256 chunk | و stop-on-failure | ✅ |
| STT محلی opt-in و صادق | `SttResult.Unavailable` | ✅ |
|_strings fa +en کامل_ | بدون fallback بی‌صدا | ✅ (lint MissingTranslation=error) |
| `./gradlew test` / `assembleDebug` | محیط با Android SDK | ⏳ |
| رفتار واقعی capture روی ROMها | دستگاه واقعی | 🧑‍💻 |

## Native test inventory (نوشته‌شده، اما در این sandbox اجرا نشده)

| پشته | فایل | تعداد test |
|---|---|---|
| Rust (desktop) | `queue.rs` · `pipeline.rs` · `db.rs` · `capture.rs` · `companion.rs` · `stt.rs` · `models.rs` · `audio/{mod,mock}.rs` · `lib.rs` | 44 |
| Kotlin (android) | `CaptureQueueTest` · `SsrfGuardTest` · `EntitiesContractTest` · `WhisperNativeTest` | 21 |

## Guards added from real CI failures (Phase 6)

| تست | باگ واقعی که گرفت |
|---|---|
| `tauri.conf.json only uses fields tauri-build accepts` | run 52374288306: `bundle.language` ناشناخته → شکست build.rs روی ویندوز |
| `rust model literals match the contract mirrors` | ساخت ModelManifest با `path/size/installed_at` در حالی که قرارداد این فیلدها را ندارد |
| `compose compiler plugin is applied ...` | run 52374288306: Kotlin 2.0 بدون پلاگین compose کامپایل نمی‌شود |
| `native build is opt-in and the gradle DSL is real` | run 52372139548: `file = bridge` در DSL |
| `failing native jobs publish their compiler log through git` | لاگ runner از sandbox قابل‌خواندن نیست |
| `scripts/ci-log.sh commits a sanitized log...` | بی‌خطر بودن حلقهٔ CI و حذف ANSI |

## Web — `apps/web` (Phase 6)

| موضوع | انتظار | وضعیت |
|---|---|---|
| بدون شروع ضبط بدون رضایت | gate قبل از `getUserMedia` با پیام فارسی | ✅ |
| بدون XSS sink | `dangerouslySetInnerHTML`/`innerHTML`/`eval` ممنوع | ✅ |
| آفلاین/RTL | `lang="fa" dir="rtl"`، بدون CDN | ✅ |
| storage نسخه‌دار + IndexedDB برای blob | `meeting-intel:records:v1` | ✅ |
| fallback در برابر storage خراب | sample record به‌جای crash | ✅ |
| export surface کامل (txt/md/json/srt/vtt/csv) | از `packages/export` | ✅ |
| تم تاریک/توکن مشترک | `data-theme` + `tokens.css` | ✅ |
| PWA manifest / service worker | نصب آفلاین | ❌ (`docs/ACCEPTANCE.md` §4) |

## CI workflow — `test/ci.test.mjs` (12 tests, repo-level)

| موضوع | انتظار | چرا |
|---|---|---|
| YAML معتبر + ۳ job | parse می‌شود | اولین run واقعی به دلیل `with:` خالی در مرحلهٔ validation شکست (۰ job ساخته شد) |
| هیچ کلید mapping خالی‌ای نیست | `with:`/`run:` پر است | همان باگ |
| اقدام‌ها پین‌شده + `timeout-minutes` | `@v4` / `@stable` | supply-chain |
| هر `npm run X` در workflow وجود دارد | اسکریپت تعریف‌شده | باگ `verify` گم‌شده |
| نصب با `npm ci` ریشه | نه `-w` تکی | workspaces |
| تولید gradle wrapper قبل از `./gradlew` | ترتیب درست | wrapper commit نشده |
| `@tauri-apps/cli` در devDependencies | CI می‌تواند بسازد | وگرنه `tauri: command not found` |
| guard های spec | openapi diff / check:native / models:report / audit | §13 |
| یادداشت صداقت در فایل | وجود دارد | ادعای ACCEPTANCE به آن تکیه می‌کند |

## Supply chain & model gate (Phase 6)

| موضوع | ابزار | وضعیت |
|---|---|---|
| اسکن وابستگی‌ها | `npm audit` (dev + prod) | ✅ ۰ آسیب‌پذیری (پس از ارتقای vite به ۶.۴.۶) |
| اسکن secret در repo | grep روی `git ls-files` | ✅ فقط fixture عمدی |
| گیت مدل/لایسنس | `checkModelManifest` + `npm run models:report` | ✅ ۴ manifest، همه `hash_unverified` |
| سیاست فضای دیسک جدا از probe | `headroom_decision` + `GetDiskFreeSpaceExW` | ✅ policy تست‌شده (Rust)، probe ویندوز ⏳ |
| امضا / SBOM / release notes | CI | ❌ (`docs/BLOCKERS.md` §16) |

## Build / Static

| موضوع | ابزار | وضعیت |
|---|---|---|
| TypeScript strict در تمام workspaces | `tsc -p tsconfig.json` | ✅ |
| Web production build | `vite build` | ✅ |
| OpenAPI snapshot تولید و کامیت شود | `npm run openapi` | ✅ (`docs/openapi.json`) |
| ساختار سورس‌های native (Rust/Kotlin) بدون toolchain | `npm run check:native` | ✅ ۲۸ فایل balanced |
| اطمینان از نبود secret در repo | grep + vault mock | ✅ |

## تست واقعی (نیازمند سخت‌افزار/سیستم‌عامل — در این sandbox ممکن نیست)

| لایه | موضوع | محیط هدف | وضعیت |
|---|---|---|---|
| Manual/Real | ضبط واقعی میکروفون و تب (`getUserMedia`/`getDisplayMedia`) | Chrome/Edge/Firefox | 🧑‍💻 |
| Manual/Real | صحت STT روی صدای واقعی فارسی (WER/CER) | whisper.cpp local | 🧑‍💻 |
| Manual/Real | WASAPI loopback و device switch | Windows 10/11 x64 | 🧑‍💻 |
| Manual/Real | AudioRecord + AudioPlaybackCapture + Foreground Service | Android 10+ | 🧑‍💻 |
| Manual/Real | DOCX/PDF با فونت فارسی embed + RTL | desktop runtime | 🧑‍💻 |
| Load | اتصال هم‌زمان ۱۰۰ client به `/v1/events` | production | ⏳ |

> جزئیات محدودیت محیط در `docs/BLOCKERS.md` و ADRها (`docs/adr/`) ثبت شده است.
"> آمار نهایی Phase 6: **۱۱۷ تست پاس، ۰ شکست** (شامل ۱۲ تست خودِ workflow در `test/ci.test.mjs`)
> (contracts 4 · transcript-engine 3 · export 2 · ai-adapters 14 · api 22 · web 12 ·
> desktop 20 · android 16) با `npm test`، `npm run build` و `npm run typecheck` (هر دو exit 0)،
> `npm run check:native`، `npm run models:report` و `npm audit` → **۰ آسیب‌پذیری**.
> تست‌های Rust (`cargo test`, ۴۴ test) و Kotlin (`./gradlew testDebugUnitTest`, ۲۱ test) به دلیل نبود
> toolchain در sandbox **اجرا نشده‌اند** — `docs/BLOCKERS.md` بند ۱۰.

## Guards added from the Persian minutes/brand pass

| area | automated | manual / open |
|---|---|---|
| Minutes template | 14 tests in `packages/export/test/minutes.test.mjs`: section order, ICU Jalali dates (Nowruz + leap-boundary), roster split, extractive labelling, action due dates, QA honesty, markdown/HTML/DOCX/ZIP shapes, zip CRC vs `zlib`, traversal refusal, determinism | open the DOCX in MS Word/LibreOffice, print the HTML to real paper |
| API minutes | `/v1/meetings/{id}/minutes`, `format=minutes|html|docx|zip` + binary download checksums (24 api tests) | — |
| Web minutes/audio | 7 tests: PWA manifest/icons, SW bypass rules, index.html metadata, panel export paths, extractive label, audio setup persistence, no untranslated/CJK copy | real device meter test with a loudspeaker; browser print preview |
| Brand | desktop/android tests assert committed artwork and that the placeholder generator cannot overwrite it | visual check on a Windows taskbar + Android launcher |

## Guards added from the web → companion bridge (`apps/web/src/companion.ts`)

This is the first *behavioural* browser-side suite in the repo: the module is transpiled with the
repo's own esbuild and imported from a data URL, then driven by a fake `fetch`. No DOM, no React.

| invariant | how it is enforced |
|---|---|
| local-first is a hard gate | non-loopback/`ftp:`/empty/garbage bases return a Persian refusal and the recorded call list is **empty** — not one request, not even `/healthz` |
| optimistic locking | first push sends `expected_revision: 0`, the reused link sends the last seen revision, each approval uses the revision the previous response returned; removing the lock turns 3 tests red (verified) |
| a conflict is not resolved by force | a 409 on the PUT yields `REVISION_CONFLICT` + `serverRevision`, and **zero** approval calls follow |
| read-then-push recovers | after `readMinutes` adopts the server revision, the same push that conflicted succeeds |
| offline ≠ conflict | a throwing `fetch` gives `COMPANION_OFFLINE` with a retry hint, and the created meeting id is kept so a retry does not duplicate the meeting |
| no pointless round-trip | approval names without a confirmed roster stop locally with `APPROVAL_NEEDS_ATTENDANCE` before any call |
| payload honesty | every key of the create/PUT bodies is checked against `MeetingCreate`/`MinutesDraftInput` in `services/api/openapi.json`; `approved_*` must never appear in the draft body; arrays/strings are clipped to `maxItems`/`maxLength` |
| secret hygiene | the token appears only in the `authorization` header; three failure scenarios assert it is absent from the whole JSON outcome and from the request body (verified by mutation) |
| no hidden automation | the web suite asserts each of `pushMinutes(`/`readMinutes(`/`pingCompanion(` appears only after an `onClick=` in the panel, and the module has no timers, load listeners or top-level request |
| degraded storage | with `localStorage` absent (private mode) nothing throws and nothing is remembered |
| the bridge is reachable from the web dev origin | api suite: `OPTIONS /v1/meetings/x/minutes` from `http://localhost:5173` → 204 echoing the origin (never `*`), listing `authorization`/`content-type` and `Max-Age: 600`; the subsequent simple GET repeats the header with `Vary: origin`; `127.0.0.1:4173` and `[::1]:5173` also allowed |
| CORS is not an authorisation hole | non-loopback origins (`collector.example.com`, `192.168.1.30:5173`, `example.localhost.attacker.test`, `null`) receive no `access-control-allow-origin` on GET **and** on preflight; an unauthenticated request from an allowed origin still returns 401 |

## Guards added from section ۱۱ signature honesty

| area | automated | manual / open |
|---|---|---|
| Export renderers | export suite: an unsigned chair renders `مریم احمدی — امضا نکرده` and `**امضای باقی‌مانده:** رئیس جلسه، دبیر جلسه` in Markdown, the same in HTML, and in the **DOCX part read back from the zip** (`word/document.xml`); half-signed leaves only `دبیر جلسه`; fully signed has no warning and exactly two `✓` | opening the DOCX in Word/LibreOffice |
| API | api suite: `GET` → both roles pending; chair approval → `['دبیر جلسه']` + `chair_signed: true`; secretary approval → `[]` + Jalali stamp; **withdraw puts the role back on the list** (approval is not monotonic) | — |
| Console | renders `امضای باقی‌مانده:` / `هیچ امضایی ثبت نشده` from `document.approval` | browser click-through |
| Web | panel reads `document_.approval.chair_signed` / `secretary_signed` / `pending_signatures`; the test forbids inferring state from `draft.approval.at` | — |
| Android | `pendingOf(document)` reads `approval.pending_signatures` from server JSON, no timestamp sniffing, `minutes_pending` in **both** `values/` and `values-en/` | the phone has not run this code |

### 409 must not destroy the operator's work

| invariant | how it is enforced |
|---|---|
| a conflict reloads for display only | the api suite extracts the 409 branch of the console script and asserts it calls `mnGet(true)` and contains **no** bare `await mnGet();` |
| editor writes are conditional | `if (!keepText) { … }` must gate both textarea assignments |
| the difference is shown, both directions | `onlyMine` / `onlyServer` exist and the label says the server-only names are the ones a save would delete |
| replacing text is a deliberate act | `#mn-adopt` starts `hidden`, and only its click handler copies `mnServer` into the boxes |
| a successful write clears the conflict | `mnRev = res.body.draft.revision; … mnMine = null; return res.body;` |
| regression proof | restoring `await mnGet();` in the 409 branch turns the suite to `not ok 32`; the fix returns it to 32/32 |

## Guards added from the operator console (minutes panel)

| area | automated | manual / open |
|---|---|---|
| Console script | api test (suite 30): `GET /` returns the Persian RTL console and its inline `<script>` is compiled with `node:vm` — a broken string escape inside the template literal fails the suite instead of silently breaking the browser (this exact bug was found and fixed this way) | a real browser click-through |
| XSS policy | `innerHTML` must not appear in the console script; names/dates are rendered with `textContent` | — |
| Contract honesty | every path the panel calls (`/minutes`, `/minutes/approval`) and every row of the endpoint table must exist in `OPENAPI_SPEC`, including the PUT/post verbs | — |
| Payload honesty | a second api test sends the **literal bodies** the console builds (`{present, absent, expected_revision}`, `{actor_role, actor_name, expected_revision}`, `revoke: true`) and asserts 200 / 409 / `details.current_revision` | — |
| UX states | conflict text is distinct from the offline text in the source, and a stale write triggers a reload | no automated browser run (no DOM harness in this repo) |

## Guards added from the Android write path (attendance + signature on the phone)

| area | automated | manual / open |
|---|---|---|
| Contract | android test (suite 23): `MEETING_MINUTES_APPROVAL` exists in `ApiContract` **and** in `services/api/openapi.json`; `saveAttendance`/`approve` send `expected_revision`; `WriteResult` separates ok / conflict / failure; `ok = false, revision = -1` on a transport error | — |
| UI | conflict copy is distinct from offline copy; revision is updated only from a real server response; blank textarea lines are dropped before sending; withdraw only offered when the typed name matches the stored signer; no hardcoded Persian copy in Kotlin (it lives in `values/strings.xml`) | a two-device conflict test (one phone + console) |
| Localisation | every new key exists in `values/` (fa) **and** `values-en/` | wording review by a native speaker |
| Compose safety | brace-matched guard rejects `stringResource()`/`Text()` inside `remember {` or `launch {` (CI run 52644301768) **and** rejects any `withContext(` that is not inside a `launch { }` or a `suspend fun` body (CI run 52650825843 — four onClick lambdas called a suspend function directly). Both guards were verified to fail after re-introducing the original bug | — |

## Guards added from the approval (section ۱۱) pass

| area | automated | manual / open |
|---|---|---|
| Approval rules | api test (suite 28): unsigned document prints «ثبت نشده»; approval refused with zero confirmed attendees; signature name trimmed; stamp prints as a Jalali date in Persian digits; stale `expected_revision` → `409`; withdrawal by another person → `400`; revoke clears name **and** stamp when nothing remains; a plain draft PUT cannot clear or forge `approved_*` | a real two-person sign-off ceremony |
| Identity safety | approving as chair fills section ۱ **only when empty**; revoking does not rename anyone | — |
| Web | panel cannot offer «ثبت تأیید» while section ۲ is empty, requires both names, prints the Jalali stamp through `jalaliLabel`, and tells the user the signature is device-local | browser manual pass |
| Android | contract test asserts section ۱۱ lines come from `document.approval` (no local clock, no invented date) | — |

## Guards added from the attendance (section ۲) pass

| area | automated | manual / open |
|---|---|---|
| Attendance merge | api test (suite 27): trimmed + duplicated names collapse to one row; a name with no participant row is **added**; a name in both lists is recorded **absent**; unlisted people stay `unconfirmed`; omitting the lists resets them and falls back to the store | confirming a real room of people on paper |
| Web roster editor | web test (suite 25): `rosterFromDraft` feeds `buildMinutesDocument`, absent wins over present, Persian case-fold dedup, Persian labels for both fields, an empty roster is announced | typing 20 names on a phone keyboard |
| Contract | `present`/`absent` exist in `MinutesDraftInput`; a blank name is rejected with `400 VALIDATION_FAILED`; the PUT description states the merge rules | — |

## Guards added from the minutes-draft / Jalali-UI / Android-minutes pass

| area | automated | manual / open |
|---|---|---|
| Server-side draft | 2 new api tests (`services/api/test/api.test.mjs`, suite = 26): saving a draft **changes the rendered document**; stale `expected_revision` → `409 REVISION_CONFLICT` with `details.current_revision`; invalid classification / oversized list → `422`; draft deleted with the meeting | concurrent editing from two clients (only optimistic locking is proven, not a UX flow) |
| Jalali in the web UI | 3 new web tests (`apps/web/test/web.test.mjs`, suite = 24): the list prints a تاریخ column through `jalaliLabel`, `dates.ts` contains **no** duplicated calendar algorithm, invalid dates never render `Invalid Date`, durations use `formatPersianDuration` | visual check on a browser without `persian` ICU (fallback = ISO date, must stay readable) |
| Accessibility | skip link + `#main` focus target, `aria-current` on nav, `role="alert"` on the recording error, **every** `<img>` has `alt`, every icon-only button has a visible label/`aria-label`/`title`; CSS: `:focus-visible`, `prefers-reduced-motion`, logical properties (`inset-inline-start`) | a screen-reader pass (NVDA/Tracker) and a keyboard-only walkthrough remain **unaudited** |
| PWA status | `src/pwa.ts` is feature-guarded (`typeof navigator/window`), a missing service-worker registration is swallowed, offline + update-ready + install badges are rendered in Persian | real install/updated flow in Chrome/Edge; `sw.js` update cycle on a device |
| Android minutes tab | 3 new contract tests (`apps/android/test/android-contract.test.mjs`, suite = 22): `MinutesClient` renders server `sections`/`title_fa` + `document_no_fa`, keeps the `ثبت نشده` sentinel, surfaces `qa` gap flags and `summary_source`, decodes `content_base64` exports, never computes Jalali/duration; **no `stringResource()`/`Text()` inside a coroutine** (brace-matched); `MeetingDao.latestId()` exists | kotlinc on the CI Android runner is the only compile proof; no handset run, no screenshot |
| Empty states | the library renders a designed empty state and a "no result" state instead of an empty table | copy review by a native speaker |
