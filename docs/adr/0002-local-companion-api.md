# ADR 0002 — همکار محلی (`services/api`) و قرارداد `/v1`

- **وضعیت**: پذیرفته‌شده (Phase 4)
- **تاریخ**: 2026-12-28
- **مرتبط با**: `AI-Meeting-Master-Plan.md` بخش‌های ۴ (مرزها)، ۸ (entities)، ۹ (API و وضعیت‌ها)، ۱۳ (امنیت)، ۱۵ (Roadmap Phase 5)

## زمینه
محصول local-first است و باید بدون backend کار کند، اما سند بخش ۹ یک API اختیاری `/v1`
با auth، workspace isolation، OpenAPI، صف job و رویدادهای streaming می‌خواهد تا
دسکتاپ/اندروid/یکپارچه‌سازی ERP بتوانند از همان قرارداد domain استفاده کنند.
در این sandbox سخت‌افزار صوتی، FFmpeg، مدل‌های وزنی و SQLite native در دسترس نیست.

## تصمیم
1. **Fastify 5 + TypeScript strict، درون monorepo** (`services/api`) با factory
   `buildApp()` که نمونه خاموش (`logger: false`) می‌سازد؛ تست‌های یکپارچه‌سازی با
   `app.inject()` بدون bind سوکت اجرا می‌شوند و فقط سرور واقعی (`server.ts`) listen می‌کند.
2. **Local-first به‌عنوان محدودیت امنیتی پیش‌فرض**: bind پیش‌فرض `127.0.0.1` است و
   bind عمومی فقط با `MI_ALLOW_REMOTE=1`؛ CORS با allowlist (loopback + origins صریح +
   الگوی preview). این همان «companion اختیاری روی loopback با pairing token،
   origin allowlist، عدم bind عمومی» در بخش ۴ سند است.
3. **احراز هویت: bearer token → workspace**. توکن نقش pairing token را دارد؛
   هر source در `store` با `workspace_id` غربال می‌شود و خطای دسترسی بین workspace
   `404` است نه `403` (جلوگیری از افشای وجود منبع). RBAC چندنفره
   (owner/admin/editor/viewer) عمداً به فاز تیمی موکول شد.
4. **ذخیره‌سازی در حافظه پشت یک مرز repository**. `MemoryStore` تمام entityهای
   بخش ۸ را نگه می‌دارد؛ SQLite/FTS5 مهاجرت داخل همین مرز است بدون تغییر handlerها.
   این تصمیم، محدودیت sandbox را به بدهی فنی تبدیل می‌کند نه به تغییر قرارداد.
5. **استقبال از OpenAPI به‌عنوان قرارداد**: سند استاتیک در `src/openapi.ts` (+ snapshot
   کامیت‌شده `docs/openapi.json`) و تستی که هر route ثبت‌شده (از هوک `onRoute`) را با
   سند مقایسه می‌کند. ریسک drift با همین تست گرفته می‌شود.
6. **idempotency و concurrency**: `Idempotency-Key` روی ساخت جلسه/قطعه/job،
   `If-Match` روی جلسه (revision) و بخش (etag). تضاد → `409` با
   `details.current_revision`؛ ویرایش بخش بدون `If-Match` → `428`.
7. **صف job با cancellation همکاری‌کننده**: stageها در `pipeline.ts` بین tickها
   `cancel_requested` را می‌خوانند؛ لغو هرگز جلسه را حذف نمی‌کند (بخش ۹).
   `retry` با `attempt+1` و کلید idempotency جدید.
8. **رویدادها**: `EventBus` با بافر حلقوی ۵۰۰ رویداد؛ SSE (`text/event-stream`) با
   پشتیبانی `Last-Event-ID` و مسیر JSON `GET /v1/events/replay` برای کلاینت‌هایی که
   پشت proxy با buffering هستند.
9. **آنتی‌هالوسیناسیون در خطوط تولید**: STT فقط برای spanهای
   `speech/pending` متن تولید می‌کند (gapها و `capture_gap` هرگز)، quoteهاslice
   literals متن‌اند، `validateActionItem` قبل از ذخیره اجرا می‌شود، و
   تاریخ نامشخص در `due_date_raw` می‌ماند و `due_at` حدس زده نمی‌شود.
10. **providerها**: SSRF guard (`checkProviderEndpoint`) + mask کردن کلید +
    عدم تماس شبکه تا `MI_ALLOW_NETWORK=1` و `allow_network: true` هر دو ست نشوند.

## گزینه‌های ردشده
- **Express + swagger-jsdoc**: احراز هویت/اعتبارسنجی دستی‌تر و پایداری کمتر نسبت به
  schema-first Fastify؛ رد شد.
- **NestJS**: ساختار سنگین و وابستگی‌های زیاد برای یک سرویس محلی کوچک؛ رد شد.
- **PostgreSQL/Prisma**: برای حالت محلی سنگین و در این sandbox نیازمند سرور؛ رد شد.
- **SQLite با better-sqlite3**: نیازمند native build در محیط بدون toolchain؛ رد شد
  و جانشین در-memory با مرز repository انتخاب شد (قابل تعویض).
- **WebSocket به‌جای SSE**: SSE ساده‌تر، self-healing با `Last-Event-ID` و از نظر
  payload یک‌طرفه کافی است؛ رد شد.
- **auth مبتنی بر cookie/session**: روی loopback و کلاینت‌های native مناسب نیست؛
  bearer token pairing انتخاب شد.
- **فراخوانی خودکار provider برای test**: بدون consent مالک و درsandbox بدون شبکه
  آزاد نامعتبر است؛ dry-run پیش‌فرض شد.

## پیامدها
- API با ۲۲ سناریوی یکپارچه‌سازی کاملاً تست‌شده و قابل اجراست، اما **ماندگار نیست**؛
  تا پیاده‌سازی SQLite، restart داده را از بین می‌برد (در `/v1/capabilities` و
  `/healthz` صریح اعلام می‌شود: `durable_storage: false`).
- خروجی‌های STT/LLM در این محیط **mock** هستند و همه‌جا `is_mock: true` دارند؛
  بنابراین تست‌های صحت (WER/CER) همچنان باید روی دستگاه واقعی انجام شوند.
- سند OpenAPI استاتیک است و با تست coverage هم‌گام نگه داشته می‌شود؛ افزودن route
  جدید بدون سند باعث fail شدن تست می‌شود.
- DNS-rebinding همچنان باز است (ثبت در `docs/BLOCKERS.md` بند ۸).
