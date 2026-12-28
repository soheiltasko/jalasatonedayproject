# معماری سیستم — AI Meeting Intelligence

## اصول کلیدی
1. **Local-first**: اجرای بدون backend یک مسیر مستقل است؛ هیچ انتقال ابری بدون انتخاب و رضایت صریح انجام نمی‌شود.
2. **جداسازی ضبط از inference**: شکست یا کندی مدل هوش مصنوعی نباید ضبط را متوقف کند.
3. **قرارداد داده مشترک**: تمام کلاینت‌ها (Web، Windows Desktop، Android) از `packages/contracts` استفاده می‌کنند.
4. **معماری لایه‌ای**: `UI -> Application Use Cases -> Domain -> Ports -> Platform Adapters`.

## ساختار Monorepo
```text
apps/web                # React + Vite + TypeScript (RTL, PWA-ready)
apps/desktop            # (اسکلت) Tauri 2 + Rust برای Windows
apps/android            # (اسکلت) Kotlin + Jetpack Compose برای Android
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
- **Desktop (هدف)**: SQLite محلی + فایل صوتی raw دست‌نخورده (WAV/FLAC).
- **Android (هدف)**: SQLite/Room + فایل صوتی محلی با Foreground Service.
