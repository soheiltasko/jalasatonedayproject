# معماری سیستم — AI Meeting Intelligence

## اصول کلیدی
1. **Local-first**: اجرای بدون backend یک مسیر مستقل است؛ هیچ انتقال ابری بدون انتخاب و رضایت صریح انجام نمی‌شود.
2. **جداسازی ضبط از inference**: شکست یا کندی مدل هوش مصنوعی نباید ضبط را متوقف کند.
3. **قرارداد داده مشترک**: تمام کلاینت‌ها (Web، Windows Desktop، Android) از `packages/contracts` استفاده می‌کنند.
4. **معماری لایه‌ای**: `UI -> Application Use Cases -> Domain -> Ports -> Platform Adapters`.

## ساختار Monorepo
```text
apps/web                # React + Vite + TypeScript (RTL, PWA-ready)
apps/desktop            # Tauri 2 + Rust برای Windows (WASAPI + صف بادوام + whisper.cpp)
apps/android            # Kotlin + Jetpack Compose (AudioRecord + AudioPlaybackCapture)
services/api            # (اختیاری) Fastify REST API (/v1)
packages/contracts      # Entityها، State Machine، Schemaها و Validatorها
packages/design-tokens  # توکن‌های طراحی Light/Dark و تایپوگرافی
packages/transcript-engine # Normalization فارسی، Stitching، Coverage Ledger، QA
packages/ai-adapters    # رابط‌های STT/LLM/Diarization و ModelManifest
packages/export         # TXT, Markdown, JSON, SRT/VTT, CSV (safe)
docs/                   # مستندات، ADRها، Threat Model، Test Matrix، Blockers
```

## ذخیره داده محلی
- **Web**: IndexedDB برای metadata و transcriptها؛ ذخیره صوت به صورت Blob در IndexedDB (با بررسی quota مرورگر).
- **Desktop**: SQLite محلی (migrations نسخه‌دار + FTS5) + فایل PCM/WAV دست‌نخورده زیر
  `recordings/<track>/` و صف بادوام `queue/tracks/<track>/<seq>.pcm` با ژورنال ndjson.
  موتور: `apps/desktop/src-tauri/src/{queue,pipeline,db,capture,companion,stt}.rs`.
- **Android**: Room با همان نام ستون‌های قرارداد (`AudioChunkRow`, `CoverageSpanRow`, …) +
  `CaptureQueue` معادل دسکتاپ؛ ضبط در Foreground Service (نوتیفیکیشن دائمی = سیگنال
  رضایت) و همگام‌سازی با `Idempotency-Key = sha256(chunk)`.
- **هر دو**: coverage ledger از همان manifest ساخته می‌شود؛ شکاف ضبط هرگز silence نیست
  (بخش ۶.۵). جزئیات: `docs/adr/0003-desktop-capture-stack.md` و
  `docs/adr/0004-android-capture-stack.md`.

## همکار محلی (`services/api`) — Phase 4
لایه‌ها (وابستگی فقط به سمت پایین، مطابق اصول بالا):

```text
routes/*   HTTP contract: validation, status codes, etag/If-Match, SSE
   ↓
pipeline   use cases: job stages ingest→vad→stt→stitch→qa→diarization→minutes→export
   ↓
store      repository boundary (MemoryStore today, SQLite tomorrow) + audit + vault
   ↓
packages/*  contracts · transcript-engine · export · ai-adapters (ports + mocks)
```

- **Domain از packages می‌آید، نه از سرویس**: `Meeting`، `Segment`، `Job`،
  `CoverageSpan`، state machine و validatorها از `@meeting-intel/contracts` import
  می‌شوند؛ سرویس فقط `etag` (برای `If-Match`) و فیلدهای حاکمیتی
  (`cancel_requested`، `params`) را اضافه می‌کند.
- **Auth = bearer token → workspace**: هر منبع با `workspace_id` غربال می‌شود و
  دسترسی بین workspaceها `404` می‌دهد (نه `403`) تا وجود منابع افشا نشود.
- **صف job درون‌روندی است**: `JobRunner` promise هر job را نگه می‌دارد،
  cancellation همکاری‌کننده است (بررسی بین tickها) و `retry` با `attempt+1`
  کلید idempotency جدید می‌گیرد — طبق بخش ۹ سند.
- **رویدادها**: `EventBus` یک بافر حلقوی ۵۰۰ رویداد است؛ `GET /v1/events` (SSE با
  `Last-Event-ID`) و `GET /v1/events/replay?cursor=` همان cursor را بازیابی می‌کنند.
- **صورت‌جلسه از شاهد جدا نمی‌شود**: `extractActionItems`/`MockLlmAdapter` تنها
  slices literals از متن section را به‌عنوان quote تولید می‌کنند و
  `validateActionItem` قبل از ذخیره اجرا می‌شود؛ مورد نامعتبر `422 EVIDENCE_INVALID`
  یا `validation_issues` روی artifact می‌شود و تایید را بلاک می‌کند.
- **پوشش صدا خودکار است**: `POST /v1/tracks/{id}/complete` با
  `buildCoverageFromChunks` هم spanهای ضبط‌شده و هم `capture_gap` ناشی از seq
  جاافتاده را ثبت می‌کند؛ مکث‌ها به‌عنوان بازه عمدی نگه داشته می‌شوند.
- **بدون bind عمومی**: پیش‌فرض `127.0.0.1`؛ برای شبکه باید `MI_ALLOW_REMOTE=1`
  صریح ست شود (در sandbox برای live preview ست می‌شود).
