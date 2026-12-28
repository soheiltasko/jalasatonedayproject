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

## Build / Static

| موضوع | ابزار | وضعیت |
|---|---|---|
| TypeScript strict در تمام workspaces | `tsc -p tsconfig.json` | ✅ |
| Web production build | `vite build` | ✅ |
| OpenAPI snapshot تولید و کامیت شود | `npm run openapi` | ✅ (`docs/openapi.json`) |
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
> آمار فعلی: **۴۲ تست پاس، ۰ شکست** (contracts 4 · transcript-engine 3 · export 2 · ai-adapters 11 · api 22).
