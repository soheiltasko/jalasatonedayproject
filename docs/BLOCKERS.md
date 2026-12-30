# محدودیت‌ها و Blockers محیط اجرا

1. **نبود سخت‌افزار صوتی و مرورگر تعاملی در sandbox**: تست واقعی `getUserMedia` / `getDisplayMedia` و اندازه‌گیری کیفیت ضبط باید توسط کاربر در مرورگر واقعی انجام شود.
2. **نبود toolchain بومی Windows/Android**: ساخت و تست binary واقعی Tauri/WASAPI (Windows) و Gradle/NDK/AudioPlaybackCapture (Android) در این محیط لینوکسی بدون SDK ممکن نیست؛ اسکلت و قراردادها آماده می‌شوند تا در محیط هدف build شوند.
3. **نبود مدل‌های وزنی سنگین Whisper/LLM در sandbox**: برای جلوگیری از مصرف بی‌مورد فضا و دانلود بدون تأیید، فایل‌های مدل بزرگ در ریپو قرار نمی‌گیرند و آداپترهای STT/LLM به صورت ماژولار طراحی می‌شوند.
4. **عدم دسترسی به `pnpm`**: این محیط Node 22 و npm 10 دارد؛ از `npm workspaces` استاندارد استفاده شده که بدون نصب ابزار اضافی کار می‌کند.

## محدودیت‌های ثبت‌شده در Phase 4 (سرویس API)

5. **ذخیره‌سازی API در حافظه است**: `services/api/src/store.ts` یک `MemoryStore` است
   (`durable: false`). SQLite در این محیط در دسترس نبود (`better-sqlite3` به native
   toolchain/ساخت نیاز دارد)؛ مرز repository طوری طراحی شده که یک پیاده‌سازی
   SQLite/FTS همان API را بدون تغییر routeها جایگزین کند.
6. **دیکد/انکد صوت انجام نمی‌شود**: FFmpeg و سخت‌افزار صوتی در sandbox نیست؛ سرویس
   فقط **ledger قطعات** (seq، sample range، hash، rms) را می‌پذیرد و Coverage Ledger
   را از همان ledger می‌سازد. اعتبارسنجی واقعی محتوای صوتی (MIME sniff, decoder
   sandbox) باید در کلاینت/سرور هدف انجام شود.
7. **STT/LLM فقط Mock**: هیچ وزن واقعی اجرا نشده و هیچ API پولی فراخوانی نشده است.
   همه خروجی‌ها `is_mock: true` دارند و مسیر `/v1/providers/test` به‌صورت پیش‌فرض
   dry-run است (نیازمند `MI_ALLOW_NETWORK=1` و `allow_network: true`).
8. **DNS pinning برای SSRF انجام نشده**: `checkProviderEndpoint` آدرس/طرح/پورت و
   محدوده‌های خصوصی را قبل از درخواست بررسی می‌کند، اما حمله DNS-rebinding (پاسخ
   DNS متفاوت در لحظه اتصال) نیازمند resolve-then-pin در transport است که پیاده نشده.
   تا آن زمان، endpointهای سفارشی فقط با allowlist اپراتور فعال شوند.
9. **SSE روی preview proxy**: استریم `Last-Event-ID` با بافر حلقوی ۵۰۰ رویداد پیاده
   شده و با تست واقعی HTTP بررسی شده؛ با این حال proxyهای میانی ممکن است buffering
   داشته باشند (`x-accel-buffering: no` تنظیم شده) و برای reconnect طولانی‌مدت
   `GET /v1/events/replay?cursor=` جایگزین موجود است.

## محدودیت‌های ثبت‌شده در Phase 5 (کلاینت‌های native)

10. **Rust/Kotlin کامپایل نشده‌اند:** در این sandbox `cargo`، `rustc`، `java`،
    `gradle`، `kotlinc`، `sdkmanager` و `cmake` موجود نیستند (بررسی شد). بنابراین
    `apps/desktop/src-tauri/**.rs` هرگز کامپایل/اجرا نشده و `apps/android/**.kt` هرگز
    bytcode نشده است. اعتبار Phase 5 از دو مسیر می‌آید: (الف) تست‌های Node روی **قرارداد
    سورس** (۱۶ + ۱۶) که نام فیلدها، تگ‌های wire، مسیرهای API، policy امنیتی و سطح
    commandها را با `packages/contracts` و `services/api` مقایسه می‌کنند؛ (ب) مسیرهای
    خالص منطقی که در `cargo test` روی هر پلتفرمی اجرا می‌شوند (queue/pipeline/db/
    companion/stt/audio::mock).
11. **`audio/wasapi.rs` عمداً unverified است:** فراخوانی‌های COM وابسته به نسخه
    crate `windows` هستند و بدون هدف‌گیری روی Windows قابل‌تأیید نیستند؛ هر نقطه
    حساس با `// WINDOWS-CHECK:` علامت خورده و در `docs/BUILD-DESKTOP.md` بند ۵
    لیست شده است.مسیر capture در غیر ویندوز `audio/mock.rs` است که با برچسب
    `mock_capture` کار می‌کند و هرگز خودش را صدای واقعی جا نمی‌زند.
12. **no code signing / no installer tested:** `certificateThumbprint` خالی است،
    NSIS/MSI ساخته و امضا نشده و روی ماشین واقعی نصب نشده.
13. **وزن مدل و whisper.cpp در ریپو نیستند:** هم به دلیل حجم و هم لایسنس؛ بیلد
    Android با stub (`MI_HAS_WHISPER=0`) و بیلد دسکتاپ بدون feature `whisper`
    هر دو **صریحاً** گزارش «موتور محلی موجود نیست» می‌دهند (بخش ۱۶).
14. **Gradle wrapper commit نشده:** jar باینری wrapper در sandbox قابل‌تولید نیست؛
    `docs/BUILD-ANDROID.md` دستور `gradle wrapper --gradle-version 8.7` را می‌دهد.

## وضعیت باقی‌ماندهٔ بومی (بعد از چرخه‌های CI)

18. **`wasapi.rs` هنوز کامپایل نمی‌شود:** ۱۳ خطای binding با کریت `windows@0.58` باقی است و
    دقیق در `docs/BUILD-DESKTOP.md` §5.1 فهرست شده. راه فعلی: feature `wasapi` به‌صورت پیش‌فرض
    **خاموش** است (کریت `windows` اختیاری شد) تا CI بتواند هستهٔ مستقل از پلتفرم را واقعاً
    تست کند؛ روی ویندوز بدون این feature، `audio::create` خطای صریح می‌دهد و به mock برنمی‌گردد.
    رفع نهایی نیاز به یک ماشین ویندوزی با دستگاه صوتی دارد.
19. **خطاهای منطقی که CI پیدا کرد و رفع شد:** E0753 (۷ ماژول)، E0507 (۵ site)، E0382 (۲ site)،
    E0599 در probe دیسک، و در Kotlin: `File.length()`، نبودِ `Thread(name=…)`، و `break` در
    lambda. همگی حالا گارد تست دارند.

## محدودیت‌های ثبت‌شده در Phase 6 (نهایی‌سازی)

15. **رمزنگاری at rest انجام نمی‌شود:** فایل‌های chunk و دیتابیس‌ها با اجازه‌های عادی
    فایل‌سیستم نوشته می‌شوند؛ امنیت اضافه‌ای از اپ انتظار نرود — BitLocker/eCryptfs و
    کوفیه‌های OS مسئول‌اند. کلید provider هم در vault in-memory (API) و config (دسکتاپ)
    می‌ماند؛ اتصال به Windows Credential Manager / Android Keystore هنوز پیاده نشده است
    (بخش ۱۳ سند مادر آن را خواسته).
16. **CI فقط بخشی سبز است:** در [`.github/workflows/ci.yml`](../.github/workflows/ci.yml)
    job نود روی runner واقعی (`ubuntu-latest`, run 52372139548) **سبز** شد: `npm ci` → build →
    typecheck → ۱۱۶ تست → `check:native` → openapi snapshot diff → `models:report` → `npm audit`.
    دو job دیگر اجرا شدند و شکستند: اندروید به‌خاطر `file = bridge` در `build.gradle.kts:47`
    (خصوصیت معتبر AGP `path` است) که رفع شد و بیلد native هم اختیاری گردید
    (`MI_ANDROID_NATIVE=1`)؛ ویندوز با exit 101 داخل `cargo test --lib` — یعنی اولین کامپایل
    واقعی ۴٬۲۳۹ خط Rust خطا دارد و لاگ runner از این محیط قابل‌خواندن نیست، لذا
    `scripts/ci-report.sh` افزوده شد تا خطاهای rustc/gradle را به‌صورت annotation منتشر کند.
    هیچ artifact امضا نشده، SBOM تولید نشده، release notes نوشته نشده و installer/APK ساخته نشده است.
17. **دستگاه dev با `--host 0.0.0.0` بالا می‌آید** (برای preview sandbox). این حالت فقط روی
    شبکه مورداعتماد مجاز است؛ آسیب‌پذیری بحرانی Vite که این مسیر را خطرناک می‌کرد با ارتقا به
    `vite@6.4.6` برطرف شد (`npm audit` → ۰). برای محیط کاربر نهایی، `npm run build` و سرو
    کردن پوشه `apps/web/dist` پشت HTTPS توصیه می‌شود.

## 20. Minutes/brand pass — what is still unverified (added 2026-12-29)

1. **DOCX is validated structurally, not by Word.** `python-docx` opens the package,
   `python3 -m zipfile` verifies CRCs, and the tests assert ECMA-376 child order
   (`tblPr → tblGrid → tr`, `pStyle → shd → spacing → bidi`, `b → color → sz → rtl`).
   A real Microsoft Word / LibreOffice round-trip has not been performed here.
2. **No server-side PDF.** PDF comes from the browser print engine (or Word). The API
   answers `EXPORT_FORMAT_INVALID` for `format=pdf` on purpose.
3. **Audio meter never ran on hardware.** `AudioSetup.tsx` uses
   `enumerateDevices`/`AnalyserNode`; both need a real microphone, so CI covers the source
   contract only. The −12 dBFS target is an engineering default, not a measured optimum.
4. **Icons were not inspected on device.** Android `assembleDebug` bundles the new mipmap
   set, and Windows `cargo test`/bundler accepts `src-tauri/icons`, but nobody looked at a
   physical launcher/taskbar yet.
5. **The two Persian voice clips are synthetic TTS** (`apps/web/public/audio/*.mp3`), used
   as onboarding material. They are not speech-recognition evidence and are excluded from
   every WER/CER statement.

## 22. Minutes approval (section ۱۱) — limits of what was proven (added 2026-12-30)

1. **An approval is not a legal signature.** There is no cryptographic signature, no certificate
   and no trusted timestamp authority. The server stores a name, a role and a server-side time and
   renders them in section ۱۱. Anyone with the workspace token can approve as anyone else — the
   audit trail says who the API *believed*, not who actually signed.
2. **Two approval paths exist and they are not merged.** The web panel («ثبت تأیید و امضا») writes
   to `localStorage` only — no server call, therefore **no audit event**; the panel states this on
   screen. The Android minutes tab instead goes through `POST .../minutes/approval`, so its
   signatures *are* audited and revision-locked, but that requires a reachable companion. Nobody
   can sign once on the web and have the paper trail know about it. There is no UI that shows
   "signed locally, not yet on the server".
3. **`approved_*` is read-only by construction, not by UI.** The draft PUT schema rejects nothing —
   Fastify's ajv *strips* unknown body keys — so the route re-reads the stored signature block and
   passes it forward. The behaviour is asserted in tests (`a plain draft edit cannot clear a
   signature`, `approved_* in the body is ignored, never applied`), but it depends on that ajv
   default; changing the validator config must keep these two tests green.
4. **No notification of a pending signature**, no approval queue, no reminder before the next
   meeting, and no way to see "who has not signed yet" across a workspace.

## 23. Operator console minutes panel — limits (added 2026-12-30)

1. **The console script is compile-checked, not browser-run.** *(and the check has earned its keep
   twice: the same `\n`-inside-a-template-literal escape bug appeared again while adding the conflict
   panel, and `not ok` fired before any browser was involved)* `services/api/test/api.test.mjs`
   extracts the inline `<script>` and builds a `node:vm` Script from it — that already caught one
   real bug (a `\n` inside the outer template literal emitted broken JS). There is no DOM, no
   Playwright/jsdom run, so layout, `fetch` behaviour and the click handlers have never executed.
2. **Conflict handling is console-only.** The 409 diff/merge that keeps the operator's roster lives in
   `services/api/src/console.ts`. The web app (`apps/web`) still has no conflict UI at all: it is
   single-writer/local-only, so the risk there is losing an edit to `localStorage` churn rather than a
   server 409 — untested by anything.
3. **No approval workflow for a room of people.** The panel signs as one named person per click and
   cannot show "who still has to sign"; it is an operator tool, not a signature ceremony.
4. **The console talks to the loopback API only.** It cannot read the browser-local web app data
   (`localStorage`/IndexedDB), so a meeting recorded purely in the web app must be pushed to the
   companion before its minutes appear here. Web→API sync does not exist in either direction yet.

## 24. Signature honesty — what is still not real (added 2026-12-30)

`document.approval.chair_signed` / `secretary_signed` / `pending_signatures` now separate «this
person is named in section ۱» from «this person signed», in Markdown, HTML, DOCX, web, console and
Android. That removes the misleading-rendering risk, **not** the identity risk:

1. **A signature is a typed name.** No key, no certificate, no password — anyone holding a valid
   token can call `POST /minutes/approval` and sign as anyone. The audit trail records what was
   claimed, not who proved it.
2. **No cryptographic binding in the file.** The DOCX/HTML carry a text stamp; nothing ties the
   bytes to the signer, so a document can be edited after signing with no way to detect it. Real
   non-repudiation (PDF digital signature, or a detached signature + manifest) is not implemented.
3. **Withdrawal is same-name, not same-session.** A case-folded name compare is the only check, so
   two people with the same name can revoke each other.
4. **Web approval reaches the API only when the user sends it.** Since §25 the browser can mirror
   `draft.approval` through `POST /minutes/approval`, but nothing happens on its own: an approval
   that was never sent is still unaudited and the server's `pending_signatures` list still shows both
   roles outstanding (§18, §23.3).

## 25. Web → companion bridge — limits (added 2026-12-30)

`apps/web/src/companion.ts` and the «همراه محلی» card mirror the human minute and its signatures into
the loopback API, so a web approval can now be audited. What it does **not** do:

1. **No transcript, audio or coverage.** Only `MeetingCreate` plus the minutes draft fields travel, so
   a mirrored meeting has thin sections ۳–۷ server-side; the browser's own export (built from local
   segments) remains the complete document.
2. **The link lives in one browser.** `meeting-intel:companion-links:v1` maps local record → server
   meeting id in `localStorage`. Clearing site data, another profile or another machine silently
   creates a *second* server meeting; nothing in the API can tell they were the same recording.
3. **Conflict reporting without merging.** A 409 stops the sequence and tells the user to read the
   companion first; `readMinutes` reports the server revision and roster count as text. Unlike the
   operator console there is no side-by-side roster diff and no "take the server copy" action.
4. **Never exercised by a real browser.** The suite drives the module through a fake `fetch`; the
   React card has never been clicked in a browser, so layout and click wiring are unverified.
   *(I first wrote here that the companion sends no CORS headers and that a `localhost:5173` preflight
   would fail. That was wrong and I checked: `services/api/src/app.ts` already allows any loopback
   http/https origin, answers `OPTIONS` with 204 and echoes the origin. A new api test now pins it —
   `http://localhost:5173`, `http://127.0.0.1:4173`, `http://[::1]:5173` allowed;
   `https://collector.example.com`, `http://192.168.1.30:5173`, `http://example.localhost.attacker.test`
   and `null` get no `access-control-allow-origin`, and CORS is not an auth bypass: an anonymous call
   from an allowed origin still gets 401.)*

**Correction to §24.4 and to earlier README prose:** before this commit `PUT /minutes` and
`POST /minutes/approval` published SSE events but wrote **no** audit rows, so "phone signatures are
recorded in the audit" was only half-true — the revision lock and server stamp existed, the trail did
not. `minutes.draft.updated`, `minutes.approval.recorded` and `minutes.approval.revoked` were added
here and are covered by tests (append-only, silent on a 400).

## 21. Minutes-draft / Jalali-UI / Android-minutes pass — still unverified (added 2026-12-30)

1. **The Android minutes screen is compile-proved only on a runner, never on a handset.**
   `MinutesClient.kt` and the minutes tab in `MainActivity.kt` cannot be compiled here (no JDK or
   Android SDK in this sandbox). Two real kotlinc error classes were caught by the runner and are now
   guarded locally: `stringResource()` inside `remember { }` (run 52644301768, fixed on 52645179756)
   and four `withContext(...)` calls written straight into an `onClick = { ... }` lambda, i.e. outside
   any coroutine (run 52650825843, fixed on 52651772120 — Android, Node and Windows all green).
   `android-contract.test.mjs` now brace-matches `launch {`/`remember {`/`suspend fun` ranges and
   rejects both patterns; each guard was verified to fail against the re-introduced bug. Still open: **no device run, no screenshot, no instrumentation
   test**, and the two Room/KSP warnings visible in `ci-logs/android.md` (`meeting_id` is a foreign
   key that is not indexed in `Entities.kt:137` and `:172`) were deliberately left alone — adding an
   `@Index` changes the Room schema and needs a migration + regenerated schema JSON, which cannot be
   verified without the Android toolchain.
2. **Concurrent draft editing is proven as optimistic locking, and only that.** The 409 path and
   `details.current_revision` are unit-tested, and the Android tab shows a distinct message
   ("نسخهٔ شما قدیمی است — صورت‌جلسه را دوباره بارگذاری کنید") instead of overwriting. What does not
   exist: a diff between the two versions, an merge/retry affordance, or any conflict UI in the web
   app — so the recovery step is still "press reload and hope your typing survives".
3. **Accessibility is source-level, not an audited pass.** The web tests assert a skip link,
   `aria-current`, `role="alert"` and labelled icon buttons, and the stylesheet ships
   `:focus-visible` + `prefers-reduced-motion`. There has been **no** NVDA/screen-reader walkthrough,
   no keyboard-only task completion test, and no measured contrast report, so no WCAG level is
   claimed.
4. **Jalali rendering depends on ICU.** `dates.ts` delegates to `@meeting-intel/export`; the
   fallback (ISO date) is unit-exercised only through the code path, not on a browser that lacks
   the `persian` calendar. Safari/iOS behaviour is unmeasured.
5. **PWA install/update flow is unexercised.** `src/pwa.ts` is feature-guarded and the badges are
   asserted in source, but no browser has actually installed this app or served an updated
   service worker in this environment.
6. **The minutes draft still never fabricates.** Nothing changed about the rule in §20: an absent
   field prints «ثبت نشده», and a `null` draft field keeps the derived value. A human-typed draft
   that contradicts the transcript is *not* detected — the audit trail records who saved it, not
   whether it is true.
