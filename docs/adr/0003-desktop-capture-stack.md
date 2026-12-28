# ADR 0003 — پشته ضبط Desktop (Tauri 2 + Rust، WASAPI، whisper.cpp)

- **وضعیت:** پذیرفته‌شده (Phase 5)
- **تاریخ:** 2026-12-28
- **مرتبط:** `AI-Meeting-Master-Plan.md` بخش‌های ۴، ۶، ۸، ۱۲، ۱۳ — `docs/adr/0002-local-companion-api.md`

## زمینه

کلاینت دسکتاپ باید هم‌زمان این خواسته‌ها را برآورده کند:

1. ضبط پیوسته میکروفون **و** صدای سیستم (فراز جلسه در Teams/Meet/Zoom) با ساعت نمونه
   monotonic و بدون افت (بخش ۶.۱/۶.۲).
2. هیچ صدایی نباید به دلایل فضای دیسک، شبکه یا crash از دست برود؛ صف باید بادوام و
   قابل‌ادامه باشد (بخش ۶.۳/۶.۴).
3. داده حساس روی دستگاه می‌ماند؛ رمزنگاری و حذف امن لازم است (بخش ۱۳).
4. STT محلی با whisper.cpp، و در نبود آن، صف سربازمانده برای همراه محلی (بخش ۱۲.۳).
5. مصرف حافظه و اندازه نصب باید برای یک ابزار روزمره قابل‌قبول باشد.

## تصمیم

- **قاب Electron نه، Tauri 2 + Rust.** در Tauri هسته ضبط، صف، دیتابیس و شبکه در Rust
  زندگی می‌کند و webview فقط نمایش می‌دهد. این یعنی:
  - thread صوتی می‌تواند مستقیماً WASAPI را صدا بزند (در Electron باید bridge دو‌باره
    شد و JSON serialize کرد);
  - سطح دسترسی webview با capability‌ها به `core:*` محدود می‌ماند — هیچ پلاگین
    `fs`/`http`/`shell` به UI داده نشده (بخش ۱۳).
- **WASAPI shared mode با `IAudioClient::Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK, …)`.**
  برای صدای سیستم از *render loopback* استفاده می‌شود، نه فیلتر صوتی نصب‌شده:
  فیلترها به‌صورت system-wide رفتار می‌کنند، uninstall آن‌ها خطرناک است و گواهی
  امضای درایور لازم دارند. فرمت mix دستگاه (`GetMixFormat`) **دست‌نخورده** به
  master نگه داشته می‌شود و ۱۶k/mono فقط derivative برای STT است.
- **دو master، یک derivative.** `recordings/<track>/chunk-*.pcm` (+WAV lossless) ارجاع
  اصلی است؛ صف آپلود همان بایت‌ها را می‌فرستد. هیچ‌گاه master resample نمی‌شود.
- **صف بادوام با ژورنال.** `queue/tracks/<track>/<seq>.pcm` با نوشتن اتمیک
  (`.part` → `FlushFileBuffers` → `rename`) + ژورنال append-only ndjson + sha256.
  `Backpressure` و `DiskSpace` **خطا** هستند، نه drop.
- **SQLite محلی با migrations صریح** (نسخه ۳) و FTS5 روی ستون `text_normalized`
  جدا از متن خام: ویرایش/نرمال‌سازی هرگز `raw` را بازنویسی نمی‌کند (بخش ۶.۱۰).
- **whisper.cpp پشت cargo feature.** `default = []`، `whisper = ["dep:whisper-rs"]`.
  بیلد پیش‌فرض بدون toolchain نیتی (CUDA/LLVM کامل) کامپایل می‌شود و در آن حالت
  `stt::transcribe` پیام «این بیلد موتور محلی ندارد» را برمی‌گرداند — نه یک خروجی
  جعلی.
- **همراه محلی فقط loopback.** `configure_companion` هر آدرسی جز
  `http://127.0.0.1|localhost|[::1]` یا `https://…` را رد می‌کند؛ توکن هرگز در URL یا
  لاگ نمی‌نشیند و body خطا قبل از لاگ redact می‌شود.

## پیامدها

- **مثبت:** مصرف رم ~۳۰–۶۰MB (در برابر ~۲۰۰MB+ Electron)، crash-safe بودن صف مستقل از
  UI، امکان اجرای `cargo test` روی لینوکس/macOS با backend mock.
- **منفی:** هیچ تست واقعی WASAPI در CI ما اجرا نمی‌شود؛ `wasapi.rs` روی سخت‌افزار
  Windows تأیید نشده و با علامت `// WINDOWS-CHECK:` برای بازبینی در اولین بیلد
  ویندوزی نشانه‌گذاری شده است (بخش «Proof limits» در `docs/BUILD-DESKTOP.md`).
- **منفی:** Rust یعنی build‌های Windows به MSVC + WebView2 نیاز دارند؛ سند ساخت،
  مراحل نصب پیش‌نیازها را جداگانه لیست می‌کند.
- **ریسک مدیریت‌شده:** اگر `IAudioClient` دستگاه master را ۳۲-bit float بدهد،
  `pipeline::float_to_s16` یک تبدیل **یک‌باره** انجام می‌دهد و master در همان فرمت
  نگه داشته می‌شود؛ تغییر فرمت دستگاه وسط جلسه با `recover_device()` و یک span
  `capture_gap` ثبت می‌شود، نه با بی‌سروصدا continue کردن.

## گزینه‌های ردشده

- **Electron + N-API:** چرخه صدا دو پرش اضافه می‌کند و کلیدهای دسترسی webview
  (`nodeIntegration`/preload) سطح حمله را بالا می‌برند.
- **ذخیره در `localStorage`/IndexedDB دسکتاپ:** سقف حجم، نبود transaction با فایل‌های
  صوتی، و نبود رمزنگاری OS-backed.
- **دانلود خودکار مدل Whisper در اولین اجرا:** خلاف بخش ۱۶ (هیچ دانلود بزرگ/پولی بدون
  تأیید صریح). لایسنس‌های غیرآزاد حتی با تأیید هم در مسیر auto-download رد می‌شوند.
- **شلیک هم‌زمان chunkها به API:** ترتیب seq برای coverage detector لازم است؛ صف
  depth-first با توقف در اولین خطا اجرا می‌شود.
