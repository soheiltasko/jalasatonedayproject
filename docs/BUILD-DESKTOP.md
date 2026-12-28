# ساخت کلاینت دسکتاپ (Windows / Tauri 2 + Rust)

> در این sandbox **نه Rust/Cargo هست و نه ویندوز** (`docs/BLOCKERS.md` بند ۲).
> اسکلت، منطق و تست‌ها نوشته شده‌اند؛ بیلد و اجرای واقعی باید روی ماشین هدف انجام شود.
> چیزی که در CI اینجا اجرا می‌شود: `apps/desktop/test/desktop.test.mjs` (۱۶ تست قرارداد
> روی سورس) + `vite build` برای UI + `tsc --noEmit`.

## ۱. پیش‌نیازها (Windows 10 2004+ / Windows 11)

| ابزار | نسخه | چرا |
|---|---|---|
| Visual Studio Build Tools 2022 | MSVC v143 + Windows 10/11 SDK | لینک Rust + tauri-winres |
| WebView2 Runtime | Evergreen | وب‌ویو Tauri (روی Win 11 از پیش هست) |
| Rust | ≥ 1.77 (`rustup`) | crate `meeting-intel-desktop` |
| Node | ≥ 20 (تست‌شده با 22) | workspace و UI |
| FFmpeg | 6.x روی PATH | تبدیل master → derivative 16k mono |
| whisper.cpp | v1.5+ (build با `GGML_OPENMP=0` روی MSVC) | STT محلی، فقط با feature `whisper` |

```powershell
winget install --id Rustlang.Rustup Microsoft.VisualStudio.2022.BuildTools Microsoft.EdgeWebView2Runtime Gyan.FFmpeg
```

## ۲. ساخت UI و بررسی Rust

```powershell
npm run check:native   # structural lint for the Rust/Kotlin trees (no toolchain needed)
npm install
npm run build --workspace @meeting-intel/desktop   # icons + vite build → apps/desktop/dist-ui
npm run typecheck --workspace @meeting-intel/desktop
cargo check  --manifest-path apps/desktop/src-tauri/Cargo.toml
cargo test   --manifest-path apps/desktop/src-tauri/Cargo.toml
```

`cargo test` شامل تست‌های `queue` (atomic rename + journal replay + backpressure)،
`pipeline` (chunk ۵–۱۵ ثانیه، gap ≠ silence، coverage)، `db` (FK cascade، FTS5، CHECKها)،
`companion` (رد URL غیرloopback، تطابق body با `chunkPutSchema`) و `audio::mock` است.

توجه: `audio/wasapi.rs **بدون unit test** است — هیچ device واقعی در دسترس نبود و
تست ساختگی از روی حدس، بدتر از نبود تست است. پوشش آن مسیر باید با
`cargo test --target x86_64-pc-windows-msvc` روی ماشین ویندوزی + ضبط ۲۰ دقیقه‌ای
تأیید شود (بند ۵ همین سند).

## ۳. موتور STT محلی (اختیاری)

```powershell
# 1) whisper.cpp را کنار پروژه build کنید
git clone --depth 1 https://github.com/ggml-org/whisper.cpp
cmake -S whisper.cpp -B whisper.cpp/build -DWHISPER_BUILD_TESTS=OFF
cmake --build whisper.cpp/build --config Release

# 2) بیلد اپ با فچر
cargo test   --manifest-path apps/desktop/src-tauri/Cargo.toml --features whisper
npm run tauri:build --workspace @meeting-intel/desktop -- --features whisper
```

اگر فچر فعال نباشد، `stt::transcribe` خطای صریح
`this build has no local STT engine` برمی‌گرداند و UI همان را در پنل رویدادها نشان می‌دهد
(بخش ۱۶: هیچ خروجی جعلی تولید نمی‌شود).

مدل‌ها **هرگز** خودکار دانلود نمی‌شوند: فایل `ggml-*.bin` را در
`%APPDATA%\AI Meeting Intelligence\models\` بگذارید و sha256 + لایسنس را در
`ModelManifest` ثبت کنید؛ `stt::verify` قبل از استفاده hash را چک می‌کند و لایسنس‌های
غیرآزاد (مثلاً `CC-BY-NC-*`) با `License` خطا رد می‌شوند.

## ۴. بیلد نصب‌کننده

```powershell
npm run build --workspaces --if-present
npm run tauri:build --workspace @meeting-intel/desktop
# خروجی: apps/desktop/src-tauri/target/release/bundle/{nsis,msi}
```

- آیکون‌ها در `npm run build` با `apps/desktop/scripts/make-icons.mjs` تولید
  placeholder می‌شوند (PNG/ICO معتبر، CRC سالم). قبل از انتشار با
  `npx @tauri-apps/cli icon artwork.png` جایگزین کنید.
- `bundle.publisher` و `certificateThumbprint` در `tauri.conf.json` خالی/`null` است؛
  برای SmartScreen و توزیع عمومی باید با گواهی code-signing پر شود
  (`docs/BLOCKERS.md` بند ۱۲).

## ۵. محدودیت‌های اثبات‌نشده (باید روی ویندوز تأیید شود)

| مورد | علامت در کد | اقدام اولین بیلد ویندوزی |
|---|---|---|
| فراخوانی‌های COM (Initialize/Start/GetNextPacketSize) | `// WINDOWS-CHECK:` در `audio/wasapi.rs` | `cargo test` + اجرای ضبط ۲۰ دقیقه‌ای |
| رفتار loopback هنگام تغییر device | `recover_device()` | قطع/وصل هدفون وسط جلسه |
| DRIFT ساعت QPC در دقایق طولانی | `CaptureHealth.drift_ppm` | مقایسه با فایل مرجع WAV |
| نصب/آنینستال NSIS و راه‌اندازی خودکار در startup | — | تست روی Windows 10 2004 |

`tauri.conf.json` عمداً سخت‌گیرانه است: CSP بدون `frame-src`، `assetProtocol.enable=false`،
و capability فقط `core:*` را می‌دهد. اگر بعداً پلاگین `fs` لازم شد، scope آن باید به
دایرکتوری داده اپ محدود شود و ADR به‌روز گردد.

## ۵.۱ ویژگی `wasapi` و وضعیت واقعی کامپایل (CI run 52375398321 / 52377379316)

`cargo test --lib` (کاری که CI اجرا می‌کند) **بدون** feature `wasapi` کامپایل می‌شود؛
`windows` در Cargo.toml `optional = true` است. این یک تصمیم صادقانه است، نه فرار از باگ:
ماژول WASAPI تنها بخشی است که بدون سخت‌افزار صوتی ویندوز و بدون تطبیق دقیق API کریت
`windows` نمی‌تواند تأیید شود. وقتی feature را روشن کنید، این ۱۳ خطا باقی است
(دقیقاً از لاگ `ci-logs/desktop.md`):

| خطا | محل | علت |
|---|---|---|
| E0432 | `wasapi.rs:36` | `IMMDevice`/`IMMDeviceEnumerator`/`MMDeviceEnumerator` زیر `Devices::FunctionDiscovery` نیستند (در `Media::Audio::Endpoints`اند) |
| E0433 | `wasapi.rs:241` | `AUDCLNT_STREAMFLAGS` در `Media::Audio` با این نام وجود ندارد |
| E0308 | `wasapi.rs:108` | `eCapture` مقدار `EDataFlow` می‌دهد، نه `DataFlow` |
| E0277 ×4 | `wasapi.rs:157/158/165/388` | `NonNull<c_void>` داخل interface کامپایل‌شده `Send` نیست → `unsafe impl Send for WasapiBackend` (مدل آپارتمانت COM باید روی دستگاه واقعی بازبینی شود) |
| E0061 | `wasapi.rs:287` | فراخوانی با آرگومان اضافه |
| E0599 | `wasapi.rs:298/311/318` | `LockBuffer`/`UnlockBuffer`/`GetPosition` با این امضاها در این نسخه نیستند |
| E0061 | `wasapi.rs:313` | تعداد آرگومان `GetNextPacketSize` |

رفع این‌ها باید روی ویندوز با `cargo test --features wasapi` انجام شود و هر خط با
`// WINDOWS-CHECK:` علامت‌دار است؛ تا آن زمان، `create()` روی ویندوز بدون feature **خطای
صریح** می‌دهد و به mock برنمی‌گردد («شکست ضبط باید بلند باشد، نه خاموش» §6.4).

خطاهای دیگری که در همین چرخه‌ها پیدا و **رفع** شد (و با گارد تست پوشش داده شدند):
`//!` بعد از آیتم در ۷ ماژول (E0753)، `*state.settings.lock()` که MutexGuard را move می‌کرد
(E0507)، `root`/`settings` جابه‌جایی دوباره (E0382)، `as_bool()` روی `Result` (E0599) و
`mut` زائد در companion.
