# پشتیبان‌گیری، بازیابی و حذف امن — Backup / Restore / Purge

> Design rule (§12 سند مادر): «حذف index هم‌زمان با حذف جلسه» و «redaction نسخه خروجی بدون
> تغییر اصل». هر کلاینت یک مسیر **داده اصل (raw)** و یک مسیر **فرآوری‌شده** دارد؛ پشتیبان
> باید هر دو را بپوشاند و حذف باید هر دو را پاک کند.

## ۱. جای داده‌ها

| کلاینت | داده ساختاریافته | صوت خام / صف | notes |
|---|---|---|---|
| Web | `localStorage` کلیدهای `meeting-intel:records:v1` و `meeting-intel:settings:v1` | `IndexedDB` دیتابیس `meeting-intel-audio`، object store `blobs` | با Clear site data مرورگر **هر دو** می‌روند |
| Desktop (Windows) | `%APPDATA%\AI Meeting Intelligence\meeting-intel.db` (SQLite، WAL) | `…\recordings\<track>\chunk-*.pcm/.wav` و `…\queue\tracks\<track>\*.pcm` + `journal.ndjson` | مسیر با `MI_DATA_DIR` قابل تغییر است (`src/main.rs`) |
| Android | `filesDir/databases/meeting-intel.db` (Room) | `filesDir/queue/tracks/<track>/<seq>.pcm` + `journal.ndjson` | `allowBackup="false"` + excluded rules → هیچ backup ابری ندارد |
| Companion API | **in-memory** (`MemoryStore`, `durable: false`) | ندارد | بعد از restart داده می‌رود — `docs/BLOCKERS.md` §5 |

## ۲. پشتیبان‌گیری

### ۲.۱ وب (خروجی versioned JSON — راه رسمی)
برای هر جلسه: **جلسات → جزئیات → خروجی → JSON**. این فایل شامل meeting، segments (با
`revision_id`)، speakers و action items است.
صوت خام در JSON نیست (Blob در IndexedDB می‌ماند)؛ برای صوت، فایل ضبط‌شده را از پخش‌کننده
ذخیره کنید یا از دسکتاپ/موبایل استفاده کنید.

> محدودیت آگاهانه: **UI بازگردانی (import) JSON در وب پیاده نشده است.** برای بازیابی باید
> داده را دستی به `localStorage` برگردانید یا از دسکتاپ/API استفاده کنید
> (`docs/ACCEPTANCE.md` §۴، آیتم «بازیابی»).

### ۲.۲ دسکتاپ (کپی اتمیک، همان مسیری که صف می‌نویسد)
```powershell
$dst = "D:\backups\mi-$(Get-Date -Format yyyyMMdd-HHmm)"
New-Item -ItemType Directory -Force $dst | Out-Null
Copy-Item "$env:APPDATA\AI Meeting Intelligence\meeting-intel.db*" $dst    # db + -wal + -shm
Copy-Item "$env:APPDATA\AI Meeting Intelligence\recordings" $dst -Recurse
Copy-Item "$env:APPDATA\AI Meeting Intelligence\queue" $dst -Recurse
```
- برای一致性 (consistency)، ضبط باید **متوقف** شده باشد (checkpoint WAL)؛ در غیر این صورت
  `-wal` هم کپی می‌شود و بازیابی معتبر است، فقط ترتیب کپی را رعایت کنید.
- **رمزنگاری:** کل پوشه را در حجم رمزنگاری‌شده (BitLocker/eCryptfs) نگه دارید. اپ به‌طور
  مستقل فایل‌ها را encrypt نمی‌کند — این یک **known limitation** است (§13 سند مادر انتظار
  encryption at rest دارد؛ در BLOCKERS §15 ثبت شده).

### ۲.۳ اندروید
```bash
# فقط با adb و روی دستگاه خودتان (allowBackup=false عمدی است)
adb exec-out run-as com.meetingintel tar -c -C /data/data/com.meetingintel/files queue > queue.tar
adb exec-out run-as com.meetingintel cat /data/data/com.meetingintel/databases/meeting-intel.db > mi.db
```
مسیر روزمره و پیشنهادی: **sync با companion** (`SyncEngine`) تا صف به سرور محلی برسد؛
پشتیبان اصلی همان سرور/دسکتاپ است.

## ۳. بازیابی

### دسکتاپ
```powershell
$src = "D:\backups\mi-20261228-1015"
$base = "$env:APPDATA\AI Meeting Intelligence"
# اپ را ببندید، سپس:
Copy-Item "$src\meeting-intel.db*" $base -Force
Copy-Item "$src\recordings" $base -Recurse -Force
Copy-Item "$src\queue" $base -Recurse -Force
npm run rust:test -w @meeting-intel/desktop   # migrations idempotent: db::migrate re-runs safely
```
- `queue/journal.ndjson` منبع حقیقت resume است: فایل بدون ردیف journal = orphan که با
  `orphan_files()` پاک می‌شود؛ ردیف journal بدون فایل = `capture_gap` (نه حذف بی‌صدا).
- **شکست‌ناپذیری:** اگر checksum هر chunk با ژورنال نخواند، آن قطعه `Corrupt` گزارش می‌شود و
  در coverage به‌صورت gap دیده می‌شود.

### اندروید
`run-as` + بازگردانی همان مسیرها (اپ بسته باشد). بعد از نصب مجدد از Play، داده قبلی به دلیل
`allowBackup="false"` بازیابی نمی‌شود — عمداً، تا صوت جلسه به Google Drive نرود.

### وب
`JSON` را در DevTools → Application → Local Storage برگردانید و blobهای صوت را دوباره
«وارد کردن فایل» کنید.

## ۴. حذف امن (right to be forgotten)

| مرحله | وب | دسکتاپ | اندروید |
|---|---|---|---|
| حذف منطقی | حذف جلسه از Library (ردیف `deleted`) | `mark_meeting_deleted(purge=false)` | `MeetingDao.softClose()` |
| پاک‌سازی فایل | `deleteAudioBlob(id)` (IndexedDB) | `DELETE FROM … CASCADE` + `orphan_files()` | `CASCADE` روی `audio_chunk` + حذف فایل queue |
| حذف قطعی | — | `mark_meeting_deleted(purge=true)` | `MeetingDao.purge(id)` |
| audit | — | `audit_event` (بدون محتوای خام) | — |

```sql
-- دسکتاپ: حذف قطعی یک جلسه و ردیابی فایل‌های یتیم
DELETE FROM meeting WHERE id = 'meeting-…';      -- FK CASCADE تا audio_chunk
SELECT uri FROM audio_chunk WHERE uri LIKE '%/queue/%';   -- قبل از purge
```
> پس از purge، فایل‌ها را با `Remove-Item` (یا shred روی لینوکس) پاک کنید و **cache
> پوشه exports** را هم بررسی کنید؛ خروجی‌های Markdown/SRT/CSV کپی متن جلسه هستند و باید
> جداگانه پاک شوند (§12: حذف index هم‌زمان با جلسه).

## ۵. آزمون بازیابی (هر بار قبل از اتکا)

1. ضبط کوتاه ۱۰ دقیقه‌ای → stop → backup.
2. حذف کامل دیتابیس و پوشه‌ها.
3. restore → `npm run rust:test -w @meeting-intel/desktop` و بازکردن اپ:
   - coverage همان مقدار قبلی باشد،
   - chunkهای `verified` دوباره آپلود نشوند (idempotency)،
   - هیچ `capture_gap` جدید ایجاد نشود.
4. اگر step ۳ شکست خورد، پشتیبان قابل‌اتکا نیست — در `docs/ACCEPTANCE.md` به‌عنوان شکست ثبتش کنید.
