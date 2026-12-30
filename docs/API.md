# راهنمای API محلی (`services/api`) — `/v1`

سرویس **همکار محلی (local companion)** بر پایه Fastify که قرارداد بخش ۹ سند
`AI-Meeting-Master-Plan.md` را پیاده می‌کند. این سرویس **اختیاری** است: مسیر اصلی
محصول در `apps/web` ( مرورگر ) و `apps/desktop` با همان قرارداد domain کار می‌کند و
صوت هرگز برای این سرویس لازم نیست.

## اجرای سرویس

```bash
npm run build -w @meeting-intel/api
node services/api/dist/server.js               # پیش‌فرض: http://127.0.0.1:8787
```

| متغیر محیطی | پیش‌فرض | توضیح |
|---|---|---|
| `MI_HOST` | `127.0.0.1` | فقط loopback؛ bind عمومی نیازمند `MI_ALLOW_REMOTE=1` است |
| `MI_PORT` | `8787` | پورت سرویس |
| `MI_ALLOW_REMOTE` | — | `1` = اجازه bind غیر-loopback (برای preview/تست شبکه) |
| `MI_DEV_TOKEN` / `MI_ALLOWED_ORIGINS` | `dev-local-token` / — | توکن pairing و allowlist مبدأ مرورگر |
| `MI_MAX_BODY_BYTES` / `MI_MAX_CHUNK_BYTES` | 8 MiB / 4 MiB | سقف حجم درخواست/قطعه (413) |
| `MI_RATE_WINDOW_MS` / `MI_RATE_MAX` | 10000 / 240 | سقف نرخ درخواست برای هر workspace (429) |
| `MI_ALLOW_NETWORK` | خاموش | `1` = اجازه اتصال واقعی به provider (با consent اپراتور) |
| `MI_SEED` | `1` | `0` = بدون داده نمونه |
| `MI_JOB_TICK_MS` | `0` | تأخیر ساختیاری stageها برای تست cancel |

صفحه `GET /` یک کنسول عملیاتی فارسی/RTL است: وضعیت سرویس، توانمندی‌های واقعی،
فهرست مسیرها و ارسال درخواست مستقیم با همان توکن.

پنل **«صورت‌جلسهٔ استاندارد»** در همین صفحه: انتخاب جلسه از `/v1/meetings`، نمایش شمارهٔ سند،
تاریخ شمسی، مدت، وضعیت حضور، امضاها و تعداد هشدارهای کیفیت؛ ویرایش حاضرین/غایبین (`PUT`)،
امضای رئیس/دبیر و پس‌گرفتن امضا (`POST /minutes/approval`) — همه با `expected_revision`.
تضاد نسخه (۴۰۹) پیام «نسخهٔ شما قدیمی است (نسخهٔ فعلی: …) — ذخیره نشد؛ کادرها دست‌نخورده‌اند»
می‌دهد، نسخهٔ سرور را برای نمایش دوباره می‌خواند و جدول اختلاف (فقط شما / فقط سرور) را نشان می‌دهد؛
جای‌گیری متن سرور در کادرها دکمهٔ جداگانهٔ `#mn-adopt` است. قطعی سرویس پیام دیگری. مقادیر با `textContent` نوشته می‌شوند (هرگز `innerHTML`) و تست، اسکریپت درون‌خطی را با
`node:vm` کامپایل می‌کند.

## ممیزی صورت‌جلسه

سه کنش صورت‌جلسه در `GET /v1/audit?entity_id={meeting}` دیده می‌شوند:

| اکشن | metadata |
|---|---|
| `minutes.draft.updated` | `revision`, `present`, `absent`, `decisions`, `actor` |
| `minutes.approval.recorded` | `role`, `actor_name`, `at` (مهر زمانی سرور), `revision`, `actor` |
| `minutes.approval.revoked` | همان‌ها؛ ردیف «ضبط» بازنویسی نمی‌شود (ممیزی فقط افزودنی است) |

درخواستی که با ۴۰۰ رد می‌شود هیچ ردیف ممیزی اضافه نمی‌کند (تست در `services/api/test/api.test.mjs`).

## احراز هویت و ایزولاسیون workspace

```
Authorization: Bearer <pairing-token>
```

- هر توکن به **یک workspace** نگاشت می‌شود؛ منابع workspace دیگر با `404 NOT_FOUND`
  پاسخ داده می‌شوند (نه 403) تا وجود منابع افشا نشود.
- توکن‌ها در `MemoryStore.tokens` و کلیدهای provider فقط در vault سرویس‌اند؛ هیچ secret
  در پاسخ، لاگ یا OpenAPI بازنشر نمی‌شود (`GET /v1/providers` فقط `masked_key` می‌دهد).

## قرارداد خطاها

همه خطاها بدنه یکسان دارند و `request_id` برای ردیابی دارند:

```json
{ "error": { "code": "REVISION_CONFLICT", "message": "...", "retryable": false,
             "request_id": "req_...", "details": { "current_revision": 3 } } }
```

| کد | HTTP | معنی |
|---|---|---|
| `AUTH_REQUIRED` / `AUTH_INVALID_TOKEN` | 401 | توکن نیست/نامعتبر |
| `VALIDATION_FAILED` | 400 | بدنه نامعتبر (جزئیات در `details`) |
| `PROVIDER_UNSAFE_URL` | 400 | endpoint مسدودشده (SSRF/scheme/port) |
| `EXPORT_FORMAT_INVALID` | 400 | فرمت خروجی پشتیبانی‌نشده |
| `NOT_FOUND` | 404 | منبع در این workspace نیست یا مسیر ثبت‌نشده |
| `REVISION_CONFLICT` / `CHUNK_CONFLICT` | 409 | تضاد If-Match یا hash قطعه |
| `STATE_TRANSITION_INVALID` | 409 | عبور غیرمجاز از state machine |
| `JOB_ALREADY_ACTIVE` / `JOB_NOT_RETRYABLE` | 409 | صف job |
| `CONSENT_REQUIRED` | 403 | رضایت ضبط ثبت نشده |
| `ARTIFACT_NEEDS_REVIEW` | 409 | مستند هنوز ناکارآمدی شاهد دارد |
| `EVIDENCE_INVALID` | 422 | شاهد با متن رونویسی نمی‌خواند |
| `PRECONDITION_REQUIRED` | 428 | ویرایش بخش بدون `If-Match` |
| `PAYLOAD_TOO_LARGE` | 413 | حجم بیش از سقف |
| `RATE_LIMITED` | 429 | سقف نرخ (`retryable: true` + `Retry-After`) |
| `PROVIDER_BLOCKED` / `INTERNAL_ERROR` | 502 / 500 | سمت سرویس (`retryable: true`) |

## چرخه کامل یک جلسه (مثال واقعی curl)

```bash
T="Authorization: Bearer dev-local-token"
H='content-type: application/json'

# ۱) جلسه + مشارکت‌کنندگان + رضایت ضبط (ایدمپوتن با Idempotency-Key)
M=$(curl -s -X POST -H "$T" -H "$H" -H "Idempotency-Key: demo-1" \
  -d '{"title":"بازبینی نسخه","participants":[{"display_name":"سید","role":"PM"}],
       "consent":{"method":"in_app_confirmation","scope":["audio","transcript"]}}' \
  http://127.0.0.1:8787/v1/meetings | jq -r .meeting.id)

# ۲) track و آپلود قطعات (hash + seq)
TR=$(curl -s -X POST -H "$T" -H "$H" -d '{"source":"mic","sample_rate":16000}' \
  http://127.0.0.1:8787/v1/meetings/$M/tracks | jq -r .track.id)
for seq in 0 1 2; do
  curl -s -X PUT -H "$T" -H "$H" \
    -d "{\"start_sample\":$((seq*80000)),\"end_sample\":$(((seq+1)*80000)),\"rms\":0.35,\
         \"hash\":\"$(printf 'pcm-%s' $seq | sha256sum | cut -d' ' -f1)\"}" \
    http://127.0.0.1:8787/v1/tracks/$TR/chunks/$seq > /dev/null
done
curl -s -X POST -H "$T" http://127.0.0.1:8787/v1/tracks/$TR/complete | jq '.holes, .meeting.status'

# ۳) stageها (ingest/vad/stt/stitch/qa/diarization/minutes/export)
for st in ingest vad stt stitch minutes export; do
  curl -s -X POST -H "$T" -H "$H" -d "{\"stage\":\"$st\",\"wait\":true}" \
    http://127.0.0.1:8787/v1/meetings/$M/jobs | jq -r '"\(.job.stage): \(.job.state)"'
done

# ۴) پوشش، رونویسی، وظایف، خروجی و پرسش
curl -s -H "$T" http://127.0.0.1:8787/v1/meetings/$M/coverage | jq .overall
curl -s -H "$T" "http://127.0.0.1:8787/v1/meetings/$M/transcripts?normalized=true" | jq .segment_count
curl -s -X POST -H "$T" -H "$H" -d '{"format":"markdown"}' http://127.0.0.1:8787/v1/meetings/$M/exports | jq .export

# ۵) صورت‌جلسهٔ استاندارد (قالب 2026.1) — خواندن و ذخیرهٔ پیش‌نویس
curl -s -H "$T" -H "$H" http://127.0.0.1:8787/v1/meetings/$M/minutes | jq '.template_version, .sections[0].title_fa, .draft, .document.dates'
curl -s -X PUT -H "$T" -H "$H" http://127.0.0.1:8787/v1/meetings/$M/minutes \
  -d '{"chair":"مریم احمدی","secretary":"علی رضایی","location":"اتاق ۳","classification":"محرمانه",
       "agenda":["بررسی بودجه","تأیید قرارداد"],"decisions":["بودجه ۱۲٪ افزایش یافت"],
       "risks":["تأخیر در تحویل"],"present":["مریم احمدی"],"absent":["امیر رضایی"],
       "next_topic":"بازبینی قرارداد","next_at":"2026-04-04T06:30:00Z",
       "expected_revision":0}' | jq '.draft.revision, .document.dates.jalali'
# ۴۰۹ → error.code = REVISION_CONFLICT (با details.current_revision); ۴۰۰ → VALIDATION_FAILED
# قالب‌های باینری: format=docx|zip با content_base64 برمی‌گردند؛ format=pdf عمداً پشتیبانی نمی‌شود.
curl -s -X POST -H "$T" -H "$H" -d '{"question":"قرار است چه کاری انجام شود؟"}' \
  http://127.0.0.1:8787/v1/meetings/$M/ask | jq '{has_evidence, citations: (.citations|length)}'
```

## ویرایش هم‌زمان (Optimistic concurrency)

- `GET /v1/meetings/{id}` هدر `etag: "rev-<revision>"` می‌دهد؛ `PATCH` با
  `If-Match: "rev-3"` انجام شود، در غیر این صورت `409 REVISION_CONFLICT` با
  `details.current_revision`.
- `PATCH /v1/segments/{id}` **نیازمند** `If-Match: "<segment.etag>"` است
  (۴۲۸ اگر نباشد، ۴۰۹ اگر کهنه باشد). متن ویرایش‌شده normalize می‌شود،
  `flags` برچسب `human_edited` می‌گیرد و مقدار قبلی در پاسخ `previous` برمی‌گردد
  تا Undo ممکن باشد. نسخهٔ خام رونویسی با `?revision=<raw>` قابل بازیابی است.

## رویدادها (SSE + replay)

```bash
curl -N -H "$T" -H 'accept: text/event-stream' \
  -H 'Last-Event-ID: 41' 'http://127.0.0.1:8787/v1/events?meeting_id='$M
```

- نوع‌ها: `recording.health`، `job.progress`، `transcript.segment`،
  `coverage.updated`، `artifact.ready`، `meeting.updated`، `task.updated`، `export.ready`.
- بافر حلقوی ۵۰۰ رویداد آخر نگه داشته می‌شود تا reconnect با `Last-Event-ID`
  (یا `GET /v1/events/replay?cursor=`) هیچ رویدادی را از دست ندهد.

## شفافیت محدودیت‌های این محیط

- **ذخیره‌سازی در حافظه** است (`durable: false`). پیاده‌سازی SQLite/FTS همان
  `MemoryStore` را پشت یک repository یکسان جایگزین می‌کند (بند ۸ سند).
- **ضبط/دیکد صوت انجام نمی‌شود** — سخت‌افزار صوتی و FFmpeg در sandbox نیست؛
  ضبط در کلاینت‌هاست و سرویس فقط ledger قطعات را می‌پذیرد.
- **STT/LLM از نوع Mock** هستند و همه خروجی‌ها `is_mock: true` دارند؛ تحلیل ابری
  تنها با `MI_ALLOW_NETWORK=1` و درخواست صریح کلاینت (`allow_network: true`) فعال می‌شود.
- **محافظت SSRF** در `POST /v1/providers/test`: طرح/پورت/محدوده‌های خصوصی و
  نام‌های metadata مسدود‌اند. توجه: DNS-rebinding نیازمند pin کردن IP حل‌شده در
  لحظه درخواست است که در این نسخه انجام نشده (در `docs/BLOCKERS.md` ثبت شده).

## قرارداد OpenAPI

- زنده: `GET /v1/openapi.json`
- snapshot کامیت‌شده: `docs/openapi.json` و `services/api/openapi.json`
- بازتولید: `npm run openapi` (۳۶ مسیر، شامل اجزای `ApiError`, `Job`, `CoverageSpan`, …)
- تست `openapi document covers every registered /v1 route` تضمین می‌کند هیچ route
  ثبت‌شده‌ای بیرون از سند نماند.
