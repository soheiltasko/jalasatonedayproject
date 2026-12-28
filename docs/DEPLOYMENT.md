# راهنمای استقرار — Deployment Guide

این سند نحوه اجرای هر چهار سطح را توضیح می‌دهد: **وب استاتیک**، **سرویس همراه (API)**،
**نصب‌کننده ویندوز** و **APK اندروید**. همه دستورات از ریشه ریپو اجرا می‌شوند مگر جایی که
مسیر مشخص شده باشد.

## ۰. پیش‌نیاز مشترک

```bash
node -v        # >= 20 (تست‌شده با 22.22)
npm -v         # >= 10
npm install    # npm workspaces؛ pnpm/yarn لازم نیست
npm run build  # exit 0 — همه پکیج‌ها + UIها
npm test       # 107 test pass
```

---

## ۱. وب‌اپ (استاتیک، بدون سرور)

```bash
npm run build --workspace @meeting-intel/web   # -> apps/web/dist
npx --yes serve -l 8080 apps/web/dist          # یا هر وب‌سرور استاتیک
```

- خروجی یک پوشه استاتیک است؛ هر CDN/nginx/S3/ GitHub Pages کار می‌کند.
- **`getUserMedia` / `getDisplayMedia` فقط در `https` یا `localhost` کار می‌کنند.** برای
  دامنه واقعی حتماً TLS بگذارید.
- داده در همان مرورگر می‌ماند (`localStorage` + `IndexedDB`)؛ هیچ backend لازم نیست.
- اگر اپ را روی دامنه‌ای می‌گذارید که API هم فعال است، مبدأ را در `MI_ALLOWED_ORIGINS`
  اضافه کنید (وگرنه CORS رد می‌شود).

نمونه nginx:
```nginx
server {
  listen 443 ssl http2;
  server_name meetings.example.com;
  root /srv/meeting-intel/web;              # محتوای apps/web/dist
  location / { try_files $uri /index.html; }
  # فقط اگر API را هم روی همان دامنه پروکسی می‌کنید:
  location /v1/ { proxy_pass http://127.0.0.1:8787; proxy_set_header Host $host; }
}
```

## ۲. سرویس همراه (Fastify API)

```bash
npm run build --workspace @meeting-intel/api
MI_HOST=127.0.0.1 MI_PORT=8787 node services/api/dist/server.js
curl -s http://127.0.0.1:8787/healthz
```

**اجرا به‌صورت سرویس (systemd):**
```ini
[Unit]
Description=Meeting Intelligence companion API
After=network.target

[Service]
ExecStart=/usr/bin/node /opt/meeting-intel/services/api/dist/server.js
Environment=MI_HOST=127.0.0.1
Environment=MI_PORT=8787
Environment=MI_DEV_TOKEN=CHANGE-ME            # token pairing; تولید: openssl rand -hex 24
Environment=MI_MAX_BODY_BYTES=8388608
Environment=MI_RATE_WINDOW_MS=10000
Environment=MI_RATE_MAX=240
Restart=on-failure
NoNewPrivileges=true
ProtectHome=read-only
PrivateTmp=true
MemoryMax=1G

[Install]
WantedBy=multi-user.target
```

**تنظیمات (کد منبع: `services/api/src/config.ts`):**

| متغیر | پیش‌فرض | توضیح |
|---|---|---|
| `MI_HOST` | `127.0.0.1` | bind؛ مقادیر غیرloopback نیازمند `MI_ALLOW_REMOTE=1` |
| `MI_PORT` | `8787` | پورت |
| `MI_ALLOW_REMOTE` | — | `1` = اجازه bind عمومی (فقط با TLS در جلو) |
| `MI_DEV_TOKEN` | `dev-local-token` | **در محیط واقعی حتماً عوض شود** |
| `MI_ALLOWED_ORIGINS` | — | allowlist مبدأ مرورگر (CSV) |
| `MI_MAX_BODY_BYTES` / `MI_MAX_CHUNK_BYTES` | 8 MiB / 4 MiB | سقف حجم (413) |
| `MI_RATE_WINDOW_MS` / `MI_RATE_MAX` | 10000 / 240 | سقف نرخ هر workspace (429) |
| `MI_ALLOW_NETWORK` | خاموش | `1` = اجازه تماس با provider (با consent) |
| `MI_DEFAULT_MODE` | `local` | حالت پیش‌فرض جلسات |
| `MI_WORKSPACE_NAME` | `Local Workspace` | نام workspace نمونه |
| `MI_SEED` | `1` | `0` = بدون داده نمونه |
| `MI_JOB_TICK_MS` | `0` | تاخیر ساختیاری stageها (تست cancel) |
| `MI_LOG` | خاموش | لاگ request |

**چک‌لیست قبل از روشن‌کردن روی شبکه:**
1. `MI_DEV_TOKEN` تصادفی و بلند (`openssl rand -hex 24`).
2. TLS در reverse proxy (Grafana/Caddy/nginx) — خود سرویس TLS ندارد.
3. `MI_ALLOW_NETWORK` خاموش بماند مگر provider لازم باشد؛ در آن صورت endpoint در
   allowlist و DNS-pinning اضافه شود (`docs/BLOCKERS.md` §8).
4. `/v1/events` (SSE) روی proxy بدون buffering: `proxy_buffering off;`.
5. فضای دیسک: store فعلی **in-memory** است (§5 BLOCKERS) — برای داده دائمی API را پشت
   SQLite بگذارید یا فقط به‌عنوان همکار محلی استفاده کنید.

## ۳. دسکتاپ ویندوز

```powershell
npm run build --workspace @meeting-intel/desktop
npm run tauri:build --workspace @meeting-intel/desktop
# خروجی: apps/desktop/src-tauri/target/release/bundle/nsis/*.exe
#        apps/desktop/src-tauri/target/release/bundle/msi/*.msi
```
- پیش‌نیازها و فعال‌سازی موتور محلی: [docs/BUILD-DESKTOP.md](docs/BUILD-DESKTOP.md).
- **امضا:** `certificateThumbprint` در `tauri.conf.json` خالی است. برای توزیع بیرون از تیم،
  code-signing با گواهی OV/EV لازم است (SmartScreen)، وگرنه کاربران باید warning را رد کنند.
- **SBOM:** `cargo bundle-audit` / `npm audit --omit=dev` را در pipeline انتشار اجرا کنید
  (§13 سند مادر: CI شامل artifact signing و SBOM است؛ اینجا اجرا نشده — BLOCKERS §12).

## ۴. اندروید

```bash
cd apps/android
gradle wrapper --gradle-version 8.7
./gradlew :app:assembleDebug          # APK
./gradlew :app:bundleRelease          # AAB برای Play Store
```
- `release` با minify + shrinkResources است (`app/build.gradle.kts`)؛ برای build امضاشده
  `signingConfig` را در `~/.gradle/gradle.properties` بگذارید (نه در ریپو).
- **فرم اعلام Foreground Service** برای Play: دو نوع `microphone` و `mediaProjection`
  استفاده می‌شود؛ هر دو باید در کنسول توسعه‌دهنده توجیه شوند.
- حداقل نسخه: API 26 برای نصب، **API 29+ برای ضبط صدای سیستم** (AudioPlaybackCapture).

## ۵. pairing: تلفن ↔ رایانه

```bash
adb reverse tcp:8787 tcp:8787      # امن‌ترین مسیر: USB loopback
# یا همان LAN با https (cleartext به آدرس private در SsrfGuard رد می‌شود)
```
در صفحه اصلی اپ: نشانی `http://127.0.0.1:8787` + token. صف موبایل تا موفقیت ارسال پاک نمی‌شود.

## ۶. حذف/نگهداری داده

- حذف جلسه در UI = **logical delete** (`deleted_at`)؛ purge واقعی فایل‌ها و ردیف‌ها را
  [docs/BACKUP-RESTORE.md](docs/BACKUP-RESTORE.md) توضیح می‌دهد.
- پشتیبان‌گیری و بازیابی: همان سند.
- مدل‌ها و اجازه‌نامه‌ها: [docs/MODELS.md](docs/MODELS.md).
