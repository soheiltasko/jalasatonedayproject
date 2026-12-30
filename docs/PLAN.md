# نقشه اجرا و چک‌لیست ساخت — AI Meeting Intelligence

این چک‌لیست مستقیماً از `AI-Meeting-Master-Plan.md` (نسخه ۱.۰) استخراج شده است.

## وضعیت جاری (برش صورت‌جلسه)

- [x] قالب صورت‌جلسهٔ استاندارد `2026.1` + خروجی Markdown/HTML/DOCX/ZIP در `packages/export`
- [x] API: `GET/PUT /v1/meetings/{id}/minutes` با قفل ویرایش هم‌زمان (`REVISION_CONFLICT`) و audit
- [x] بخش ۱۱ (تأیید و امضا) با قواعد راستی‌آزمایی: بدون حاضر تأییدشده ≠ تأیید، پس‌گرفتن فقط توسط
  همان امضاکننده، و `approved_*` از بدنهٔ PUT پذیرفته نمی‌شود (جعل/پاک‌کردن امضا ناممکن)
- [x] بخش ۲ (حاضرین/غایبین) در وب و API ویرایش می‌شود و همان‌طور در سند چاپ می‌شود
  (`present`/`absent`؛ نام تکراری یک ردیف، نام در هر دو فهرست = غایب، حذف کسی انجام نمی‌شود)
- [x] وب: تاریخ/مدت شمسی در فهرست جلسات از تقویم مشترک (`src/dates.ts`)، دسترس‌پذیری (skip link،
  برچسب دکمه‌های آیکونی، `aria-current`)، وضعیت PWA (آفلاین/به‌روزرسانی/نصب) و حالت‌های خالی
- [x] اندروید: زبانهٔ «صورت‌جلسه» که قالب سرور را رندر می‌کند (بدون تقویم تکراری در کلاینت)
- [x] اندروید: نوشتن صورت‌جلسه از گوشی — ذخیرهٔ حاضرین/غایبین، امضا و پس‌گرفتن امضا، همه با
  `expected_revision` و تفکیک پیام ۴۰۹ از قطعی اتصال (تأییدِ گوشی در ممیزی سرور ثبت می‌شود)
- [x] `npm test` = **۱۵۱** (api ۲۶ · web ۲۴ · android ۲۲ · desktop ۲۶ · export ۱۶ · adapters ۱۴ · contracts ۴ · engine ۳ · CI ۱۶)
- [ ] بازبینی انسانی: چاپ HTML روی کاغذ، باز کردن DOCX در Word/LibreOffice، تست صفحه‌خوان، تست روی گوشی واقعی

## Phase 0 — آماده‌سازی ریپو، مستندات و قراردادها (Milestone 0)
- [x] مطالعه کامل `AI-Meeting-Master-Plan.md`
- [x] ایجاد ساختار Monorepo (`package.json`, `tsconfig.base.json`, `.gitignore`)
- [x] ایجاد `docs/PLAN.md`
- [x] ایجاد `docs/ARCHITECTURE.md`
- [x] ایجاد `docs/THREAT-MODEL.md`
- [x] ایجاد `docs/TEST-MATRIX.md`
- [x] ایجاد `docs/BLOCKERS.md`
- [x] ایجاد ADR اولیه (`docs/adr/0001-monorepo-and-stack.md`)

## Phase 1 — هسته مشترک و قراردادهای داده (Milestone 1)
- [x] `packages/contracts`: تعریف تمام Entityها (بخش ۸)، State Machine (بخش ۹)، Schemaهای Evidence/ActionItem/Coverage/AudioChunk/Job، و اعتبارسنجی‌های خالص TypeScript
- [x] `packages/design-tokens`: توکن‌های رنگی Light/Dark، تایپوگرافی، فاصله‌گذاری و RTL (بخش ۱۰)
- [x] تست‌های واحد برای `packages/contracts` (state transitions، evidence validation، coverage ledger)

## Phase 2 — موتور رونویسی، Export و آداپترهای AI (Milestone 2)
- [x] `packages/transcript-engine`: normalization فارسی (فاصله، نیم‌فاصله، نشانه‌گذاری، اعداد)، overlap stitching، coverage ledger calculator، QA pass برای تشخیص hallucination/gap/repetition
- [x] `packages/export`: خروجی TXT، Markdown، JSON versioned، SRT/VTT زمان‌دار، CSV وظایف با جلوگیری از formula injection
- [x] `packages/ai-adapters`: رابط‌های STT/LLM/Diarization، مدل‌منیجر (ModelManifest)، آداپتر Mock/Dev با برچسب واضح برای تست و آداپتر OpenAI-compatible اختیاری (بدون فراخوانی پولی بدون تأیید)
- [x] تست‌های واحد برای همه ماژول‌ها

## Phase 3 — وب‌اپلیکیشن Vertical Slice (Milestone 3)
- [x] `apps/web`: React + Vite + TypeScript، طراحی RTL کامل و Responsive (360px تا 1440px)، Light/Dark mode
- [x] ذخیره محلی در مرورگر (IndexedDB) برای جلسات، trackها، رونویسی و وظایف
- [x] صفحه‌ها: Dashboard، New Meeting / Recorder (ضبط واقعی میکروفون/تب با getUserMedia/getDisplayMedia، تایمر، pause/stop، یادداشت زنده)، Library (جستجو/ستاره/حذف)، Meeting Detail (پخش صوت، رونویسی زمان‌دار، تب‌های Transcript/Minutes/Actions/Quality + خروجی TXT/MD/JSON/SRT/VTT/CSV)، Tasks، Ask AI (مبتنی بر شواهد)، Model Center، Settings
- [x] وارد کردن فایل صوتی/ویدیویی (WAV/MP3/M4A/MP4/WebM/FLAC) با پیش‌نمایش مدت

## Phase 4 — Backend اختیاری و سرویس API (Milestone 4)
- [x] `services/api`: Fastify API طبق قرارداد بخش ۹ (`/v1/meetings`, `/tracks`, `/jobs`, `/transcripts`, `/coverage`, `/artifacts`, `/action-items`, `/exports`, `/ask`, `/capabilities`, `/models`, `/providers`, `/events`)
- [x] احراز هویت bearer + ایزولاسیون workspace، state machine، If-Match/409، idempotency، 413/429، SSE با event cursor
- [x] سرور API (pipeline) با آداپترهای Mock STT/LLM، Coverage Ledger، QA، تولید صورت‌جلسه و ۶ فرمت خروجی
- [x] قرارداد OpenAPI 3.1 (`docs/openapi.json`, `services/api/openapi.json`) + کنسول عملیاتی فارسی
- [x] تست‌های یکپارچه‌سازی API (۲۲ سناریو با `app.inject`)
- [x] `docs/API.md` و ADR مربوط به همکار محلی

## Phase 5 — Desktop (Tauri) و Android (Kotlin/Compose) (Milestone 5)
- [x] `apps/desktop`: هسته Rust (Tauri 2) — `models`, `queue` (atomic + journal + checksum + backpressure), `pipeline` (chunk ۵–۱۵s، WAV، resample، coverage)، `db` (SQLite/Room-equivalent با FTS5 و migrations)، `capture` (ارکستریشن)، `audio/{wasapi,mock}`، `companion` (SSRF-safe loopback client)، `stt` (whisper پشت cargo feature)، `lib.rs` با ۱۳ command
- [x] `apps/desktop/ui`: کنسول ضبط RTL فارسی (منبع/دستگاه/سلامت/صف/پوشش/رویدادها) + `vite.config.ts` + پل typed به commandها
- [x] `apps/desktop/src-tauri/tauri.conf.json` + `capabilities/default.json` (بدون پلاگین fs/http/shell) + آیکون‌های placeholder تولیدی
- [x] `docs/BUILD-DESKTOP.md`: پیش‌نیازهای Windows، cargo test، feature whisper، محدودیت‌های اثبات‌نشده (`WINDOWS-CHECK`)
- [x] `apps/desktop/test/*.test.mjs` — ۲۰ تست قرارداد سورسی (هم‌نامی فیلدها با contracts، تگ‌های wire، SSRF، crash-safety، CSP/command surface، structural lint روست/کاتلین با `scripts/check-native-sources.mjs`)
- [x] `apps/android`: پروژه Gradle (AGP 8.5 / Kotlin 2.0 / compileSdk 35)، `AndroidManifest.xml` با FGS types و بدون permission اضافی، `network_security_config` (cleartext فقط loopback)، backup rules
- [x] `apps/android` Kotlin: `RecordingService` (AudioRecord foreground + نوتیفیکیشن دائمی)، `SystemAudioService` (AudioPlaybackCapture + MediaProjection، گارد API 29)، `CaptureQueue` بادوام، `Entities`/Room، `SsrfGuard`، `ApiContract` (تطابق با openapi.json)، `SyncEngine` (OkHttp + Idempotency-Key)، `WhisperNative` (JNI opt-in)، UI Compose فارسی/انگلیسی
- [x] `apps/android/app/src/test`: ۴ کلاس JUnit (queue durability، SsrfGuard، entity contracts، whisper gating)
- [x] `apps/android/test/android-contract.test.mjs` — ۱۶ تست قرارداد + `scripts/verify-project.mjs`
- [x] `docs/BUILD-ANDROID.md`: SDK/NDK، gradlew، runtime expectations per API level، محدودیت‌های اثبات‌نشده
- [x] `docs/adr/0003-desktop-capture-stack.md` و `docs/adr/0004-android-capture-stack.md`
- [x] ثبت محدودیت‌های محیط sandbox (عدم دسترسی به سخت‌افزار صوتی و toolchain بومی Windows/Android) در `docs/BLOCKERS.md`

## Phase 6 — نهایی‌سازی و کیفیت (Milestone 6)
- [x] Build و Typecheck و Test کامل کل Monorepo → **exit 0 / exit 0 / ۱۱۷ تست پاس، ۰ شکست**
- [x] `README.md` دوزبانه (فارسی/انگلیسی): راهنمای سریع وب/API/دسکتاپ/اندروید، جدول «چه چیزی در جعبه است»، قوانین غیرقابل‌مذاکره، نحوه re-verify
- [x] `docs/DEPLOYMENT.md`: استقرار وب استاتیک + systemd برای API + جدول کامل env + ساخت نصب‌کننده ویندوز و AAB اندروید + pairing تلفن↔رایانه
- [x] `docs/BACKUP-RESTORE.md`: مسیر داده هر کلاینت، پشتیبان اتمیک، بازیابی، حذف امن (logical → purge)، آزمون بازیابی
- [x] `docs/MODELS.md` + `npm run models:report`: manifest مدل/لایسنس با گیت `checkModelManifest` (هیچ مدلی بدون sha256 اندازه‌گیری‌شده نصب نمی‌شود)
- [x] تست‌های `apps/web` (۱۲ تست source-contract: consent gate، بدون XSS، storage نسخه‌دار، export surface، RTL/dark)
- [x] امنیت supply chain: ارتقای `vite` 5.4.21 → **6.4.6** برای رفع RCE بحرانی dev-server (GHSA-p4f5-76q4-ffq7) و esbuild `<=0.24.2` → `npm audit` **۰ آسیب‌پذیری**
- [x] سیاست فضای دیسک دسکتاپ از probe جدا شد (`headroom_decision`) + probe واقعی `GetDiskFreeSpaceExW` (Windows) و تست خط‌مشی
- [x] `docs/ACCEPTANCE.md`: چک‌لیست §13 و DoD §14 با شاهد قابل‌تکرار + ۱۵ محدودیت واقعی
- [x] `docs/THREAT-MODEL.md`: جدول وضعیت کنترل‌ها با ارجاع به تست‌ها
- [x] رفع اولین شکست CI: run #52260872023 با ۰ job بسته شد (`with:` خالی + `": "` در `name:`) → YAML اصلاح، `@tauri-apps/cli@^2.13.1` به devDependencies، اسکریپت `verify` اندروید، و ۱۲ تست `test/ci.test.mjs` (کل: **۱۱۷ تست، ۰ شکست**)
- [x] **قالب صورت‌جلسهٔ استاندارد فارسی** (`docs/MEETING-MINUTES.md`): ۱۱ بخش با تاریخ شمسی (ICU)، حاضرین/غایبین، موضوع، خلاصه، تصمیم‌ها، اقدامات با مسئول و مهلت، ریسک، جلسهٔ بعد، کیفیت صوت و پوشش، تأیید و امضا + خروجی **DOCX/HTML چاپی/Markdown/ZIP** و پنل **تنظیم دقیق صدا** با متر RMS/پیک؛ آیکون‌های اختصاصی تولید و در سه پلتفرم جای‌گذاری شد؛ PWA (manifest + service worker) و راهنمای صوتی فارسی افزوده شد — مجموع تست‌ها **۱۴۱**
- [x] **تکرارپذیری: run 52381634802 روی کامیت `7820c48` هم ۳/۳ سبز** (یعنی سبزی CI نوسانی نیست)
- [x] **run 52380885329: سه job CI همگی سبز** — Node (build/typecheck/۱۱۷ تست/openapi/audit)، Windows `cargo test --lib` (۴۵ تست Rust پاس)، Android `testDebugUnitTest` (۲۱ تست Kotlin پاس) + ساخت APK. مجموع تست‌های خودکار اجراشده: **۱۸۳**
- [x] چرخه‌های ۳ تا ۹ CI با کانال `ci-logs/`: **job اندروید سبز شد** (۲۱ تست Kotlin روی toolchain واقعی + APK)؛ job ویندوز کامپایل کرد و ۳۰/۴۵ تست Rust پاس شد؛ ۱۵ شکست با ۳ ریشه رفع شد (fsync روی handle فقط‌خواندنی، seam تستی بک‌اند، expectation های نادرست)
- [x] چرخهٔ ۲ CI: **Node job روی runner سبز شد**؛ باگ DSL اندروید (`file =` → `path = file()`، بیلد native اختیاری با `MI_ANDROID_NATIVE=1`) و `scripts/ci-report.sh` برای آشکارکردن خطاهای rustc/gradle به‌جای لاگ خواندنی‌نبودنی اضافه شد (۱۳ تست CI + ۱۷ تست اندروید → کل **۱۱۷ تست، ۰ شکست**)
- [x] `.github/workflows/ci.yml`: سه job (Node build/typecheck/test + `openapi` snapshot diff + `npm audit` / Windows `cargo test` / Android gradle unit+assemble) — **هنوز روی runner اجرا نشده**
- [x] `docs/USER-GUIDE.md` دوزبانه (۵ مسیر طلایی §11: شروع، بازبینی، export، sync، restore + عیب‌یابی)
- [x] `docs/BENCHMARKS.md`: پروتکل اندازه‌گیری WER/CER/DER/RTF/RAM/stress-180min + جدول نتایج (همه `unmeasured` — عدد ساختیم)
- [x] `docs/BLOCKERS.md` §15–17 (رمزنگاری at rest، نبود CI/signing/SBOM اجراشده، dev-server)
