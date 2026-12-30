# AI Meeting Intelligence — دستیار امن جلسات

**ضبط، رونویسی و صورت‌جلسه مستند جلسات — محلی‌اول، فارسی‌محور، با شاهد.**

Record meetings (mic + system audio) on your own machine, transcribe them with a local
engine, and produce minutes where **every decision and action item points back to a
timestamped quote from the transcript.** Nothing leaves the device unless you pair a
companion or explicitly enable a provider.

> **Status / وضعیت:** Phases 0–6 of [`AI-Meeting-Master-Plan.md`](AI-Meeting-Master-Plan.md)
> are implemented. `npm run build && npm run typecheck && npm test` → **182 tests pass, 0 fail**.
> Native binaries (Windows installer, Android APK) are **not** built or signed here, and no
> WER/DER/RTF benchmark was measured — see [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md) (what is
> proven vs. what still needs real devices) and [docs/BLOCKERS.md](docs/BLOCKERS.md).

---

## ۱. راهنمای سریع (Persian quick start)

### پیش‌نیاز
- Node.js ≥ 20 (تست‌شده با 22) و npm ≥ 10. **pnpm لازم نیست.**
- برای وب: مرورگر مدرن با `MediaRecorder`. برای ضبط تب: Chrome/Edge (Firefox از `getDisplayMedia` صوتی پشتیبانی نمی‌کند).

```bash
npm install                 # همان npm workspaces، بدون ابزار اضافه
npm run build               # build کل monorepo (exit 0)
npm test                    # 182 tests: contracts/engine/export/adapters/api/web/desktop/android
npm run typecheck           # TypeScript strict در همه پکیج‌ها
```

### ۱.۱ وب‌اپ (مسیر کاملاً آفلاین)
```bash
npm run dev:web             # http://localhost:5173  (RTL فارسی)
```
- **جلسه جدید** → تیک رضایت → **شروع ضبط** (میکروفون) یا **ضبط تب** (صدای Meeting/Teams).
- همه‌چیز در `localStorage` + `IndexedDB` مرورگر شما می‌ماند؛ هیچ درخواست شبکه‌ای به بیرون
  ارسال نمی‌شود.
- **جلسات → جزئیات** → پخش صوت، رونویسی زمان‌دار، تب‌های صورت‌جلسه/وظایف/کیفیت،
  خروجی TXT/MD/JSON/SRT/VTT/CSV.
- **تب «تاریخ»** در فهرست جلسات، تاریخ شمسی را از همان تقویم مشترک `@meeting-intel/export`
  می‌گیرد (`src/dates.ts`)؛ در نتیجه آنچه در فهرست می‌بینید با آنچه در صورت‌جلسه چاپ می‌شود
  یکی است (`۱۴۰۵/۱۰/۰۹`، عدد فارسی، با fallback به ISO اگر تقویم در مرورگر نبود).
- **بخش ۱۱ (تأیید و امضا)**: در وب با دکمهٔ «ثبت تأیید و امضا» (نام رئیس/دبیر + مهر زمانی شمسی)
  و در API با `POST /v1/meetings/{id}/minutes/approval`. بدون هیچ حاضر تأییدشده قابل تأیید نیست،
  فقط همان امضاکننده می‌تواند پس بگیرد، و `approved_*` از بدنهٔ PUT پذیرفته نمی‌شود تا هیچ ویرایشی
  نتواند امضا را جعل یا پاک کند.
- **نامِ چاپ‌شده با امضا اشتباه نمی‌شود**: نام رئیس/دبیر حتی وقتی امضا نشده‌اند در بخش ۱ و ۱۱ چاپ
  می‌شوند، ولی `document.approval` هم `chair_signed`/`secretary_signed` دارد و هم
  `pending_signatures` (فهرست نقش‌های در انتظار امضا). خروجی Markdown/HTML/DOCX برای جای امضای خالی
  «— امضا نکرده» و خط «امضای باقی‌مانده: …» می‌گذارد و وب، کنسول و اندروید همین را نشان می‌دهند؛
  پس هیچ‌کس از روی یک اسم، سند را امضاشده نمی‌پندارد.
- **بخش ۲ (حاضرین و غایبین)** در وب و API قابل ویرایش است: `present` / `absent` در پیش‌نویس
  ذخیره می‌شوند، نام تکراری یک ردیف می‌سازد، نامِ ناشناس به فهرست اضافه می‌شود و اگر کسی در هر دو
  فهرست باشد «غایب» ثبت می‌شود — هیچ شرکت‌کننده‌ای حذف نمی‌شود.
- **صورت‌جلسهٔ استاندارد** (قالب `2026.1`، ۱۱ بخش الزامی): پیش‌نویس رئیس/دبیر/محل/محرمانگی/
  دستور/تصمیم‌ها/ریسک‌ها را می‌توان ویرایش و با `PUT /v1/meetings/{id}/minutes` ذخیره کرد؛
  قفل ویرایش هم‌زمان با `expected_revision` و خطای `REVISION_CONFLICT`. خروجی:
  `markdown` · `html` (A4 راست‌به‌چپ آماده چاپ) · `docx` · `zip` (اسناد + CSV + شواهد).
- **اندروید** همین کار را از راه API می‌کند: زبانهٔ «صورت‌جلسه» حاضرین/غایبین را ذخیره می‌کند
  (`PUT`) و امضا یا پس‌گرفتن امضا می‌زند (`POST /v1/meetings/{id}/minutes/approval`)؛ پیام
  «نسخهٔ شما قدیمی است» از پیام قطعی اتصال جداست و هیچ نوشتنی محلی شبیه‌سازی نمی‌شود.
- **کنسول عملیاتی** (`/console`) یک پنل صورت‌جلسه دارد: انتخاب جلسه، نمایش شمارهٔ سند/تاریخ
  شمسی/مدت/وضعیت حضور/«امضای باقی‌مانده»/هشدارهای کیفیت، ویرایش حاضرین و غایبین، امضا و پس‌گرفتن.
  تضاد نسخه (۴۰۹) دیگر کادرها را بازنویسی **نمی‌کند**: پیام «نسخهٔ شما قدیمی است (نسخهٔ فعلی: N) —
  ذخیره نشد؛ کادرها دست‌نخورده‌اند» می‌دهد و جدول اختلاف نشان می‌دهد ( آنچه فقط شما افزوده‌اید / آنچه
  فقط در سرور هست و با ذخیره حذف می‌شود). جای‌گیری نسخهٔ سرور در کادرها یک دکمهٔ جدا است
  (`#mn-adopt`)، نه اثر جانبی. قطعی سرویس پیام دیگری می‌دهد. مقادیر با `textContent` نوشته
  می‌شوند (بدون `innerHTML`).
- **پل وب به همراه** (`apps/web/src/companion.ts`): کارت «همراه محلی (ثبت در ممیزی)» در پنل
  صورت‌جلسه، با سه کنش دستی: آزمون اتصال، خواندن از همراه، و ارسال پیش‌نویس + امضاها. این پل
  امضای وب را از `localStorage` بیرون می‌آورد و از همان `POST /minutes/approval` گوشی/کنسول استفاده
  می‌کند، پس در ممیزی ثبت می‌شود. سرویس از قبل هر نشانی loopback را در CORS می‌پذیرد
  (پیش‌fetch با ۲۰۴ و echo نشانی) و به نشانی غیرلوپ‌بک هدر CORS نمی‌دهد — این هم تست شده است. سه قید سخت: فقط loopback (نشانی غیرلوپ‌بک **بدون هیچ درخواستی**
  رد می‌شود)، فقط با کلیک (هیچ timer یا همگام‌سازی خودکار وجود ندارد)، و تضاد نسخه (۴۰۹) هرگز با
  بازنویسی اجباری حل نمی‌شود. تست‌های رفتاری این ماژول با `esbuild` + `fetch` ساختگی اجرا می‌شوند
  (`apps/web/test/companion.test.mjs`، ۱۴ تست) — نه فقط بررسی متن منبع.
- **PWA**: نصب‌پذیر، آفلاین‌شونده، با نوار وضعیت «آفلاین» و «به‌روزرسانی آماده است»؛
  service worker هرگز به `/v1` دست نمی‌زند.
- **پرسش از AI** فقط روی بخش‌های مرتبط با سوال اجرا می‌شود (context pack) و پاسخ با شاهد
  نمایش داده می‌شود.
- **وارد کردن فایل** (WAV/MP3/M4A/MP4/WebM/FLAC) برای جلسات قبلی.

### ۱.۲ سرویس همراه (API) — اختیاری
```bash
npm run dev:api             # 127.0.0.1:8787، token = dev-local-token
open http://127.0.0.1:8787/console   # کنسول عملیاتی فارسی (پنل صورت‌جلسه: حاضرین، امضا، ۴۰۹)
npm run openapi             # بازتولید docs/openapi.json + services/api/openapi.json (۳۸ path / ۴۵ operation)
```
API فقط روی loopback bind می‌شود مگر `MI_ALLOW_REMOTE=1`. جدول کامل متغیرها:
[docs/API.md](docs/API.md).

### ۱.۳ دسکتاپ ویندوز (Tauri 2 + Rust)
```bash
npm run dev:desktop         # فقط UI (vite) — برای توسعه وب‌ویو
npm run rust:test --workspace @meeting-intel/desktop   # 44 cargo test (نیازمند cargo)
npm run tauri:build --workspace @meeting-intel/desktop # نصب‌کننده NSIS/MSI
```
راهنمای کامل و پیش‌نیازها (MSVC، WebView2، FFmpeg، whisper.cpp):
[docs/BUILD-DESKTOP.md](docs/BUILD-DESKTOP.md) · تصمیمات: [docs/adr/0003](docs/adr/0003-desktop-capture-stack.md)

### ۱.۴ اندروید (Kotlin/Compose)
```bash
cd apps/android && gradle wrapper --gradle-version 8.7   # یک‌بار
./gradlew :app:testDebugUnitTest :app:assembleDebug
```
پیش‌نیاز: Android SDK 35 + JDK 17 (NDK فقط برای موتور محلی).
[docs/BUILD-ANDROID.md](docs/BUILD-ANDROID.md) · تصمیمات: [docs/adr/0004](docs/adr/0004-android-capture-stack.md)

---

## 2. Quick start (English)

| I want to… | Command | Where it runs |
|---|---|---|
| Try the app with no install | `npm run dev:web` | browser, offline, data stays in the browser |
| Run the companion API | `npm run dev:api` | `127.0.0.1:8787`, bearer-token pairing |
| Verify the whole repo | `npm run build && npm test` | CI-safe, no network needed |
| Build the Windows recorder | `npm run tauri:build -w @meeting-intel/desktop` | Windows 10/11 x64 + Rust + MSVC |
| Build the Android recorder | `./gradlew :app:assembleDebug` | API 26+, `minSdk 26 / targetSdk 35` |
| Lint native sources without a toolchain | `npm run check:native` | any machine with Node |

Deployment (static hosting, systemd unit, TLS, pairing over LAN):
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). Backup/restore and secure deletion:
[docs/BACKUP-RESTORE.md](docs/BACKUP-RESTORE.md). Models, licenses and the install gate:
[docs/MODELS.md](docs/MODELS.md). Security controls with test references:
[docs/THREAT-MODEL.md](docs/THREAT-MODEL.md). End-user walkthrough (fa + en):
[docs/USER-GUIDE.md](docs/USER-GUIDE.md). Benchmark/stress procedure (results currently
`unmeasured`, by design): [docs/BENCHMARKS.md](docs/BENCHMARKS.md).

---

## 3. What is in the box

```text
packages/contracts        583 lines  domain model, state machine, validators (single source of truth)
packages/transcript-engine 215       Persian normalization, overlap stitching, coverage ledger, QA pass
packages/export           226        TXT · Markdown · JSON · SRT · VTT · CSV (formula-injection safe)
packages/ai-adapters      1130       STT/LLM/Diarization ports, Mock adapters, SSRF guard, model gate
packages/design-tokens     90        light/dark tokens, Persian typography, RTL
apps/web                 1663       React 18 + Vite, 8 screens, IndexedDB + MediaRecorder
apps/desktop             5329       Tauri 2 + Rust: WASAPI capture, durable queue, SQLite, whisper
apps/android             2888       Kotlin/Compose: FGS recorder, AudioPlaybackCapture, Room
services/api             5937       Fastify companion: 38 paths, SSE, jobs, exports, minutes draft + approval, OpenAPI 3.1
docs/                             PLAN · ARCHITECTURE · API · THREAT-MODEL · TEST-MATRIX · BLOCKERS
                                      · ACCEPTANCE · DEPLOYMENT · MODELS · BACKUP-RESTORE
                                      · BUILD-DESKTOP · BUILD-ANDROID · adr/0001…0004
```

## 4. Non-negotiable rules the code enforces

1. **Consent before capture.** Web refuses to start recording until the consent checkbox is
   ticked; desktop writes a `consent_record` row; Android shows a persistent, ongoing
   notification for the whole session ([docs/THREAT-MODEL.md](docs/THREAT-MODEL.md)).
2. **Audio is never silently dropped.** Overflow surfaces `Backpressure` / `DiskSpace`
   errors; a dropped packet becomes a `capture_gap` span, never silence
   (`apps/desktop/src-tauri/src/queue.rs`, `apps/android/.../CaptureQueue.kt`).
3. **Every claim has an evidence span.** Action items and decisions carry `segment_id` +
   quote + timings; unverified items land in `needs_review` and block approval
   (`packages/contracts/src/validate.ts`).
4. **Local-first, cloud opt-in.** `MI_ALLOW_NETWORK=1` **and** an explicit per-request
   `allow_network: true` are both required before any provider is contacted
   (`services/api/src/security.ts`).
5. **No functional number is claimed without a benchmark.** Persian WER, diarization DER and
   RTF are *not* reported as targets achieved — see [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md).

## 5. Testing

```bash
npm test                # 182 tests (38 packages + 35 api + 42 web + 26 desktop + 25 android + 16 CI)
npm run test:ci         # repo-level tests validating .github/workflows/ci.yml
npm run check:native    # structural lint of 12 Rust + 16 Kotlin files
npm run models:report   # model/license gate: which models may actually install
npm audit               # 0 vulnerabilities (dev + prod)
# On machines with the right toolchain:
npm run rust:test -w @meeting-intel/desktop      # 45 Rust tests
cd apps/android && ./gradlew :app:testDebugUnitTest   # 21 Kotlin tests
```
Coverage of the acceptance criteria: [docs/TEST-MATRIX.md](docs/TEST-MATRIX.md).
What was **not** executed here and why: [docs/BLOCKERS.md](docs/BLOCKERS.md) §10–14.

## 6. Repository map

- Plan/checklist: [docs/PLAN.md](docs/PLAN.md)
- Architecture & data flow: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- API contract: [docs/API.md](docs/API.md) · [docs/openapi.json](docs/openapi.json)
- Decisions: [docs/adr/](docs/adr/)
- Acceptance report: [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md)

## 7. License & distribution

Source is provided under the repository license. Bundled model weights are **not**
redistributed by this project: manifests are shipped with
`hash: "pending-verification"` and the install gate refuses them until you record a measured
checksum and accepted license ([docs/MODELS.md](docs/MODELS.md)).
