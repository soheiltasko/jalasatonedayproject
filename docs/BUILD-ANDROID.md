# ساخت کلاینت Android (Kotlin / Jetpack Compose)

> در این sandbox **Android SDK، Gradle و NDK موجود نیست** (`docs/BLOCKERS.md` بند ۲).
> پروژه کامل نوشته شده اما `./gradlew assembleDebug` اینجا اجرا **نشده** است.
> آنچه اینجا اجرا می‌شود: `apps/android/test/android-contract.test.mjs` (۱۶ تست قرارداد)
> و `node apps/android/scripts/verify-project.mjs` (ساختار پروژه، ارجاعات manifest).

## ۱. پیش‌نیازها

| ابزار | نسخه |
|---|---|
| Android Studio | Ladybug+ (SDK Platform 35, Build-Tools 35) |
| JDK | 17 (AGP 8.5 الزامی می‌کند) |
| Gradle | 8.7+ (wrapper را با `gradle wrapper --gradle-version 8.7` بسازید) |
| NDK | r27 — فقط اگر whisper.cpp را کامپایل می‌کنید |
| CMake | 3.22.1 |

```bash
cd apps/android
sdkmanager "platforms;android-35" "build-tools;35.0.0" "ndk;27.0.12077973"
gradle wrapper --gradle-version 8.7        # repo intentionally has no wrapper jar
```

## ۲. ساخت و تست

```bash
./gradlew :app:testDebugUnitTest      # JVM tests: queue durability, SsrfGuard, entities
./gradlew :app:lintDebug              # MissingTranslation is an error (fa + en)
./gradlew :app:assembleDebug          # APK in app/build/outputs/apk/debug/
./gradlew :app:connectedDebugAndroidTest   # نیازمند دستگاه واقعی (API 29+ برای loopback)
```

در ریشه ریپو، بدون SDK:

```bash
npm run build --workspace @meeting-intel/android   # verify-project.mjs
npm run test  --workspace @meeting-intel/android   # node --test test/*.test.mjs
```

## ۳. runtime مورد انتظار

- **API 26–28:** فقط میکروفون. گزینه «صدای سیستم» در UI non-clickable با توضیح
  `Build.VERSION.SDK_INT < Q` است — هیچ fallback بی‌صدایی به میکروفون نمی‌شود.
- **API 29+:** `AudioPlaybackCapture` با MediaProjection. هر اپی capture را opt-out کرده
  در نتایج نیست؛ نتیجه یک span `capture_gap` + نوتیفیکیشن هشدار است.
- **API 34+:** `foregroundServiceType` باید اعلام شود؛ manifest هر دو نوع
  `microphone` و `mediaProjection` را با permission متناظر تعریف کرده است.
- **API 33+:** `POST_NOTIFICATIONS` runtime permission؛ بدون آن ضبط شروع نمی‌شود چون
  نوتیفیکیشن، سیگنال رضایت حاضران است (`AI-Meeting-Master-Plan.md` §13).

## ۴. موتور STT محلی (اختیاری)

پیش‌فرض build **بدون NDK** است: بلوک `externalNativeBuild` در `app/build.gradle.kts` فقط وقتی
فعال می‌شود که `MI_ANDROID_NATIVE=1` ست شده باشد. در حالت پیش‌فرض `WhisperNative.available()`
برابر `false` است (`runCatching { ensureLibrary(); nativeAvailable() }.getOrDefault(false)`) و
رابط، «موتور در دسترس نیست» را نشان می‌دهد — نه crash. (این گیت در چرخهٔ CI #2 اضافه شد؛
`gradle` روی runner اخطار می‌داد و NDK هم لازم داشت.)

```bash
# فعال‌سازی بیلد native:
export MI_ANDROID_NATIVE=1
git clone --depth 1 https://github.com/ggml-org/whisper.cpp \
  apps/android/app/src/main/cpp/whisper
# مدل را روی دستگاه بگذارید (از before download در Settings):
adb push ggml-small.bin /sdcard/Download/   # سپس Import in-app
```

بدون این دایرکتوری، `CMakeLists.txt` همان entry point را با `MI_HAS_WHISPER=0`
کامپایل می‌کند و `WhisperNative.available()` برابر `false` است؛ نتیجه
`SttResult.Unavailable` است و صدا در `CaptureQueue` می‌ماند تا companion آن را پردازش کند.
وزن‌های مدل و `jniLibs/` عمداً در git نیستند (`.gitignore`).

## ۵. همگام‌سازی با companion

1. روی دسکتاپ/سرور: `MI_HOST=127.0.0.1 MI_ALLOW_REMOTE=1 node services/api/dist/server.js`
   و یک pairing token از کنسول بگیرید.
2. روی گوشی (همان LAN یا از طریق `adb reverse tcp:8787 tcp:8787`): نشانی
   `http://127.0.0.1:8787` + توکن را در صفحه اصلی وارد کنید.

## ۵.۱ زبانهٔ «صورت‌جلسه» (دنبالهٔ بخش ۵)

صفحهٔ اصلی دو زبانه دارد: **ضبط** و **صورت‌جلسه**. زبانهٔ صورت‌جلسه به
`GET /v1/meetings/{id}/minutes` وصل می‌شود (`net/MinutesClient.kt`) و **همان چیزی را نشان می‌دهد
که سرور تولید کرده است**:

- ترتیب و عنوان بخش‌ها از `sections` (قالب `2026.1`) خوانده می‌شود، نه از متن ثابت در Kotlin؛
- شمارهٔ سند، تاریخ شمسی، مدت و «ثبت نشده» همگی از `document` می‌آیند — گوشی هیچ‌گاه
  تقویم جلالی یا مدت را خودش محاسبه نمی‌کند (تست قرارداد این را تضمین می‌کند)؛
- اگر `qa` شامل «شکاف ضبط» باشد، هشدار در همان صفحه نمایش داده می‌شود؛ خلاصهٔ استخراجی با
  برچسب «بدون مدل زبانی»؛
- قطع بودن سرور = پیام «صورت‌جلسه در دسترس نیست (داده‌های محلی همچنان ذخیره‌اند)» — ضبط
  محلی و صف آفلاین هیچ وابستگی‌ای به این فراخوانی ندارند؛
- `POST /v1/meetings/{id}/exports` با `format=docx|zip` آرایهٔ `content_base64` را با
  `android.util.Base64.decode` رمزگشایی می‌کند.

### ۵.۱.۱ نوشتن از گوشی (حاضرین و امضا)

زبانهٔ صورت‌جلسه فقط خواندنی نیست؛ سه کنترل نوشتن دارد و همه از همان مسیرهای API استفاده می‌کنند:

| کنترل | فراخوان | نکته |
|---|---|---|
| ذخیرهٔ حاضرین و غایبین | `PUT /v1/meetings/{id}/minutes` | هر خط یک نام؛ خطوط خالی حذف می‌شوند (`lineList`) |
| امضای رئیس جلسه / دبیر جلسه | `POST /v1/meetings/{id}/minutes/approval` | اگر بخش ۲ خالی باشد سرور ۴۰۰ می‌دهد و پیام روی صفحه می‌آید |
| پس‌گرفتن امضای من | همان مسیر با `revoke: true` | فقط اگر نام تایپ‌شده با امضای ذخیره‌شدهٔ همان نقش بخواند؛ وگرنه پیام «شما امضای ثبت‌شده‌ای ندارید» |

هر نوشتن `expected_revision` را از آخرین `GET` می‌فرستد. تضاد نسخه با پیام
«نسخهٔ شما قدیمی است — صورت‌جلسه را دوباره بارگذاری کنید» از قطعی بودن اتصال
(«صورت‌جلسه در دسترس نیست…») **جدا** نمایش داده می‌شود؛ این دو هرگز با هم اشتباه نمی‌شوند.
هیچ نوشتنی در گوشی به‌صورت محلی شبیه‌سازی نمی‌شود و پاسخ خطا هرگز «موفق» گزارش نمی‌شود
(`ok = false, conflict = false, revision = -1`).

شناسهٔ جلسه از `MeetingDao.latestId()` گرفته می‌شود (تازه‌ترین `started_at`)؛ این کد فقط روی
رانر CI (JDK 17 + AGP 8.5.2) کامپایل شده و روی دستگاه واقعی اجرا نشده است — `docs/BLOCKERS.md` بند ۲۱.
3. `SsrfGuard` هر هوست http غیرloopback را رد می‌کند و
   `network_security_config.xml` هم cleartext را بسته است؛ برای استفاده از راه دور
   باید endpoint `https` با گواهی معتبر بگذارید.

ارسال chunk: `PUT /v1/tracks/{id}/chunks/{seq}` با هدر `Idempotency-Key` = sha256
محتوا. حذف فایل فقط بعد از پاسخ موفق سرور (`markFlushed`) انجام می‌شود، پس شبکه‌قطع
هزینه‌اش صف بزرگ‌تر است، نه صدای از‌دست‌رفته.

## ۶. محدودیت‌های اثبات‌نشده

| مورد | چرا اینجا تأیید نشده | اقدام |
|---|---|---|
| کامپایل Kotlin/Room KSP | نبود JDK+SDK | `./gradlew :app:assembleDebug` |
| رفتار واقعی AudioPlaybackCapture روی ROMهای مختلف | نبود دستگاه | تست instrumented |
| Battery optimization / doze در جلسه ۹۰ دقیقه‌ای | — | تست میدانی + `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` prompt |
| Play Store policy (FGS justification) | — | فرم اعلام FGS type قبل از انتشار |
