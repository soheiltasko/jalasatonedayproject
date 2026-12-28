# ADR 0004 — پشته ضبط Android (Kotlin/Compose، AudioRecord + AudioPlaybackCapture)

- **وضعیت:** پذیرفته‌شده (Phase 5)
- **تاریخ:** 2026-12-28
- **مرتبط:** `AI-Meeting-Master-Plan.md` بخش‌های ۵، ۶، ۸، ۱۳ — `docs/adr/0003-desktop-capture-stack.md`

## زمینه

موبایل سخت‌گیرانه‌ترین پلتفرم برای ضبط طولانی است: Service restart توسط سیستم،
Battery optimization، محدودیت‌Foreground Service type در Android 14، و سیاست‌های
AudioPlaybackCapture که هر اپی می‌تواند capture را opt-out کند. خواسته محصول
(ضبط جلسه با coverage کامل و بدون ارسال بدون تأیید) یعنی این محدودیت‌ها باید در
معماری دیده شوند، نه در UI.

## تصمیم

- **`minSdk = 26`، `targetSdk = 35`، Kotlin + Jetpack Compose، Room.**
  Android 8+ پوشش ~۹۹٪ دستگاه‌ها؛ Foreground Service typed (API 29+) و
  `AudioPlaybackCapture` (API 29+) شرط کارکرد اصلی‌اند — روی API 26–28 فقط
  میکروفون ضبط می‌شود و UI این را اعلام می‌کند.
- **ضبط فقط داخل Foreground Service با نوتیفیکیشن دائمی.**
  `RecordingService` با `foregroundServiceType="microphone"`
  (و `FOREGROUND_SERVICE_MICROPHONE` در Android 14+)؛ مسیر صدای سیستم یک
  service جدا با `foregroundServiceType="mediaProjection"` است. نوتیفیکیشن،
  channel با `IMPORTANCE_LOW` و `setOngoing(true)` است: این سیگنال رضایت
  حاضران در اتاق است (بخش ۱۳) و هرگز حذف نمی‌شود تا ضبط باز است.
- **دو مسیر capture، یک pipeline.** `AudioRecorderSource` یک abstraction است؛
  میکروفون از `AudioRecord(VOICE_RECOGNITION, 16k, MONO, PCM_16BIT)` و صدای سیستم
  از `AudioPlaybackCaptureConfiguration` ساخته می‌شود. هر دو در `CaptureQueue`
  می‌نشینند، پس منطق durability یک نسخه است.
- **`CaptureQueue` معادل موبایل صف دسکتاپ:** `<seq>.pcm.part` → `fd.sync()` →
  `renameTo`، ژورنال `journal.ndjson`، sha256 برای هر chunk، سقف بایت
  (`QueueFullException`) و کف فضای آزاد (`LowDiskException`) — هیچ‌کدام drop
  نمی‌کنند. بعد از مرگ پروسه، `recover()` فایل‌های گمشده/خراب را به‌عنوان
  `capture_gap` ثبت می‌کند.
- **Room به‌جای ORM یا فایل‌های JSON:** همان نام ستون‌های `packages/contracts`
  (`track_id`, `start_sample`, `silence_verified`, `needs_review`, …) تا sync با
  `services/api` بدون translate layer انجام شود. `etag` روی `segment` برای
  ویرایش هم‌زمان (409 در تضاد)، و `ActionItemRow.verification = "verified"` با
  `require(evidence != [])` در `init` گارد شده — تخمین تاریخ شمسی به ISO در
  موبایل انجام نمی‌شود (`due_date_raw` کلمه‌به‌کلمه می‌ماند).
- **Sync با OkHttp + `WorkManager`، فقط به companion pair شده.**
  `SsrfGuard` طرح را محدود می‌کند (http فقط به loopback) و
  `network_security_config.xml` هم در سطح پلتفرم cleartext را جز ۱۲۷.۰.۰.۱ بسته
  است — دو لایه، چون یک حلقه نرم‌افزاری نباید تنها دفاع باشد.
- **whisper.cpp به‌صورت NDK/CMake opt-in.** اگر
  `app/src/main/cpp/whisper/` وجود نداشته باشد، CMake یک stub با
  `MI_HAS_WHISPER=0` می‌سازد و `WhisperNative.available()` برابر `false` است؛
  نتیجه `SttResult.Unavailable` است، نه یک ترانسکریپت خالی موفق.

## پیامدها

- **مثبت:** coverage ledger و chunk manifest روی موبایل دقیقاً همان اعداد دسکتاپ را
  تولید می‌کنند؛ crash/kill وسط جلسه حداکثر یک chunk هزینه دارد.
- **مثبت:** هیچ permission غیرضروری درخواست نمی‌شود (بدون
  `READ_EXTERNAL_STORAGE`/`QUERY_ALL_PACKAGES`)، پس review پلی‌استور و اعتماد کاربر
  حفظ می‌شود.
- **منفی:** بدون SDK در CI، صحت این کد با تست‌های Gradle/Instrumented تأیید نشده؛
  `apps/android/test/android-contract.test.mjs` فقط **قراردادها** (manifest, schema,
  paths، policy) را بررسی می‌کند. اجرای واقعی در `docs/BUILD-ANDROID.md` توضیح داده
  شده است.
- **ریسک:** AudioPlaybackCapture روی برخی ROMها (Xiaomi/Samsung) با focus loss
  قطع می‌شود؛ راهبرد: هر read failure یک span `capture_gap` + نوتیفیکیشن هشدار است،
  نه ادامه بی‌صدا.
- **ریسک:** Android 14 محدودیت «startForeground از background» را سخت‌گیرانه‌تر کرده؛
  راه‌اندازی سرویس فقط از action کاربر (تپ روی دکمه/نتیفیکیشن) انجام می‌شود.

## گزینه‌های ردشده

- **MediaRecorder/MPEG-4 TS برای ضبط:** زمان‌بندی sample-level قابل‌اعتماد نیست
  (muxer زمان را با clock سیستم پر می‌کند) و resume بعد از kill دشوار است.
- **Oboe/OpenSL ES:** تأخیر بهتر، اما capture path ما ۱۰ ثانیه‌ای است و پیچیدگی
  NDK اضافی توجیه ندارد؛ `AudioRecord` کافی است.
- **WorkManager برای کل capture:** WorkManager تضمین execution لحظه‌ای نمی‌دهد؛
  ضبط در Foreground Service و drain در WorkManager انجام می‌شود.
- **Room + `fallbackToDestructiveMigration`:** از دست دادن index یک جلسه
  غیرقابل‌قبول است؛ مهاجرت‌ها صریح نوشته می‌شوند.
- **جستجوی FTS روی دستگاه:** ایندکس full-text در موبایل پیاده نشده — جستجو در
  `services/api` / وب انجام می‌شود تا ledger محلی فقط صدای ضبط‌شده را تضمین کند و
  حجم دیتابیس روی دستگاه کم بماند.
