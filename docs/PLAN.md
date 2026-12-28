# نقشه اجرا و چک‌لیست ساخت — AI Meeting Intelligence

این چک‌لیست مستقیماً از `AI-Meeting-Master-Plan.md` (نسخه ۱.۰) استخراج شده است.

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
- [ ] اسکلت `apps/desktop` (Tauri 2 + Rust) و سند راهنمای build برای Windows (WASAPI loopback + whisper.cpp)
- [ ] اسکلت `apps/android` (Kotlin/Jetpack Compose) و سند راهنمای build برای Android (AudioRecord + AudioPlaybackCapture + Foreground Service)
- [ ] ثبت محدودیت‌های محیط sandbox (عدم دسترسی به سخت‌افزار صوتی و toolchain بومی Windows/Android) در `docs/BLOCKERS.md`

## Phase 6 — نهایی‌سازی و کیفیت (Milestone 6)
- [ ] Build و Typecheck و Test کامل کل Monorepo
- [ ] راهنمای کاربر فارسی/انگلیسی و راهنمای استقرار (`README.md`)
- [ ] بررسی چک‌لیست پذیرش و گزارش محدودیت‌های واقعی
