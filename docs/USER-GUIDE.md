# User Guide · راهنمای کاربر

**Meeting Intel** — دو بخش دارد: بخش فارسی برای کاربر نهایی، بخش English برای مدیر/توسعه‌دهنده.
هر دو مسیر طلایی (§11 سند مادر) پوشش داده شده: **شروع جلسه، بازبینی، export، sync، restore**.

---

## بخش فارسی — راهنمای کاربر

### ۱) قبل از شروع
- به افراد حاضر در جلسه **اطلاع دهید و رضایت بگیرید**. ضبط بدون اطلاع، هم غیرقانونی است هم
  خلاف سیاست این محصول.
- decide what is **kept on-device**: متن خام و فایل‌های صوتی روی دستگاه شما می‌مانند؛ فقط
  چیزی که خودتان بفرستید (sync یا کلید provider) از دستگاه خارج می‌شود.
- اگر از کلید شخصی استفاده می‌کنید، کلید را در **پروفایل** وارد کنید؛ در لاگ و API فقط
  `sk-ab…yz` نمایش داده می‌شود.

### ۲) شروع جلسه (مسیر اول)
| دستگاه | مراحل |
|---|---|
| **Web** | رکورد جدید → نوع (ملاقات/تلفن/میکسر/آپلود) → **تیک اطلاع و رضایت** → شروع. اگر تب صدا انتخاب شده، مرورگر باید «Share tab audio» را تیک بزند، وگرنه پیام صریح می‌گیرید. |
| **Windows** | کلاینت دسکتاپ → انتخاب device میکروفون → `Start` → پنل سلامت (health panel):: درصد coverage، free disk، اندازه master، تعداد span. پیش از `Start` هیچ فایل صدایی نوشته نمی‌شود. |
| **Android** | در جریان ضبط، notification دائمی نمایش داده می‌شود (نمی‌تواند خاموش شود). صدای سیستم فقط روی **API 29+ و با انتخاب شما** ضبط می‌شود. |

**وقفه/توقف:** Stop → `finalize` → خلاصه‌سازی. اگر دستگاه کرش کند، صف روی دیسک است:
`recover()` هنگام Start دوباره همان chunk‌ها را پیدا می‌کند؛ هیچ داده‌ای بی‌صدا دور ریخته نمی‌شود.
هر وقفه به‌عنوان **`capture_gap`** در Timeline ثبت می‌شود و در coverage کم می‌شود.

### ۳) بازبینی (مسیر دوم)
- ترنسکریپت با **bracket**های `[gap]` / `[inaudible]` / `[low-confidence]` / `[unverified]` نشان
  داده می‌شود؛ این‌ها حدس نیستند، وضعیت‌اند.
- برای هر پاراگراف: **تأیید (approve)**، **رد (reject)**، یا **Flag as unverified**.
- Action item فقط وقتی معتبر است که **evidence** داشته باشد (بازه زمانی + ارجاع به ترنسکریپت).
  آیتم بدون evidence رد می‌شود — حتی اگر متن قشنگی داشته باشد.
- تاریخ فارسی (`۱۴۰۴/۰۵/۲۰`، `جمعه هفته بعد`) در `due_date_raw` **عیناً** می‌ماند.

### ۴) خروجی گرفتن (مسیر سوم)
- فرمت‌ها: `TXT` `MD` `JSON` `SRT` `VTT` `CSV`. برای meeting کامل، **JSON** را بگیرید —
  شامل timeline، آیتم‌ها، events و health است.
- CSV در اکسل فرمول‌تزریق‌نشده است (`'=SUM(...)` به `'=SUM(...)` تبدیل می‌شود).
- SRT/VTT زیرنویس با زمان‌بندی درست (تست‌شده).
- DOCX/PDF در این نسخه پیاده نشده — `docs/ACCEPTANCE.md` §4 مورد ۲.

### ۵) Sync به API (مسیر چهارم)
1. API را بالا بیاورید: `MI_ALLOW_NETWORK=1 MI_DEV_TOKEN=<token-long> npm run start:api`
2. در کلاینت، آدرس companion را وارد کنید (فقط `http://127.0.0.1|localhost:<port>` یا HTTPS).
   آدرس LAN با cleartext **رد می‌شود** (SSRF/plaintext guard).
3. `Sync now` → هر chunk با `Idempotency-Key` (sha256 همان chunk) و `If-Match` ارسال می‌شود.
   خطای retryable (429/PROVIDER_BLOCKED/INTERNAL_ERROR) با backoff + jitter تلاش مجدد می‌کند؛
   خطای غیرقابل‌تلاش **توقف می‌دهد و لاگ می‌کند**، نه حذف.
4. در صورت اختلاف نسخه، chunk بعدی همان `seq` با etag جدید ارسال می‌شود (resume).

### ۶) بازیابی (مسیر پنجم)
- پشتیبان: پوشه session (chunk‌ها + `ndjson` journal) و دیتابیس. دستورهای دقیق و
  restore-tested: `docs/BACKUP-RESTORE.md`.
- `Meeting ID` را گم کردید؟ JSON export همان meeting را با شناسه و timeline برمی‌گرداند.
- حذف: ابتدا **logical delete** (قابل بازگشت)، سپس **purge** (حذف فیزیکی chunk + رکورد).

### ۷) حریم خصوصی و عیب‌یابی سریع
| مشکل | علت احتمالی | کار |
|---|---|---|
| صدای ضبط‌شده خالی است | تب بدون audio به اشتراک گذاشته شد | دوباره با «Also share tab audio» |
| coverage زیر ۱۰۰٪ | وقفه/توقف شبکه یا disk full | Timeline را ببینید؛ gapها واقعیت‌اند، نه باگ |
| «هیچ مدلی نصب نشده» | sha256 اندازه‌گیری نشده | `npm run models:report` → `docs/MODELS.md` §3 |
| sync مکرراً ۴۲۹ می‌گیرد | rate limit API | `MI_RATE_MAX` را بالا نبرید؛ client backoff می‌کند |
| Android: فقط میکروفون ضبط می‌شود | دستگاه API < 29 | ارتقا یا ضبط میکروفون + آپلود فایل |

---

## English — operator quick reference

**Five golden paths (§11):** start a session, review a transcript, export an artifact,
sync chunks to the API, restore from backup.

| Path | Where | What to expect |
|---|---|---|
| Start | web consent gate → `startSession`; desktop `start_session`; Android `RecordingService` | No audio file is written before consent. A persistent notification (Android) and a live health panel (desktop) are always visible while recording. |
| Review | web `Review` section | Bracket markers are *states*, not guesses: `[gap]`, `[inaudible]`, `[low-confidence]`, `[unverified]`. Approve/reject/flag writes audit history; action items without evidence are rejected by the contract. |
| Export | `TXT/MD/JSON/SRT/VTT/CSV` | JSON is the complete artifact (timeline + items + events + health). CSV is formula-injection escaped. DOCX/PDF: not implemented (§4 of ACCEPTANCE). |
| Sync | `PUT /v1/tracks/{id}/chunks/{seq}` | Body is exactly `{start_sample,end_sample,hash[,byte_length,payload_base64,rms,status,reason]}`; `Idempotency-Key` = chunk sha256. Only `RATE_LIMITED`, `PROVIDER_BLOCKED`, `INTERNAL_ERROR` are retried. |
| Restore | `docs/BACKUP-RESTORE.md` | Sessions are `.part` → fsync → rename + journal, so recovery is mechanical: `recover()` re-reads the folder on next start. |

**Consent & privacy:** participants must be informed; recordings stay on-device unless the
user explicitly enables a provider key or sync; deleting a meeting is a two-step logical
delete → purge. **Never** expose the dev API on a network without changing `MI_DEV_TOKEN`.

**Accessibility notes for users:** full keyboard operation of the web console, Persian RTL
throughout, dark/light theme, and no motion that cannot be stopped. A formal WCAG audit has
**not** been performed in this environment (`docs/ACCEPTANCE.md` §2, security/a11y row).
