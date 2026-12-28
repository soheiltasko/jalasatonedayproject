# مدل تهدید (Threat Model) — AI Meeting Intelligence

| تهدید | اثر | راهکار کاهش ریسک |
|---|---|---|
| دسترسی غیرمجاز به صوت | نشت اطلاعات محرمانه جلسه | پیش‌فرض local-only، عدم آپلود خودکار، رضایت صریح (`ConsentRecord`) |
| نشت API Key | سوءاستفاده مالی/داده | عدم ذخیره کلید در bundle، git یا log؛ نمایش masked در UI |
| Prompt Injection در متن جلسه | اجرای دستور ناخواسته در LLM | متن جلسه داده غیرقابل اعتماد است؛ ابزار خارجی برای مدل تحلیل غیرفعال |
| ادعای بی‌شاهد در صورت‌جلسه | خطای حقوقی/مدیریتی | اعتبارسنجی اجباری `evidence` به `segment_id` واقعی و نقل‌قول منطبق |
| XSS از طریق متن رونویسی | اجرای اسکریپت در Web | رندر ایمن React (بدون `dangerouslySetInnerHTML`) |
| CSV Formula Injection | اجرای فرمول در Excel | پیشوندگذاری ایمن سلول‌های آغازشده با `=`, `+`, `-`, `@` در `packages/export` |
| SSRF در endpoint سفارشی | دسترسی به شبکه داخلی | اعتبارسنجی URL و allowlist در سرور، تفکیک local از remote |
| حذف خاموش بازه‌های صوتی | از دست رفتن بخشی از جلسه | Coverage Ledger اجباری با وضعیت‌های صریح برای هر بازه زمانی |


## وضعیت کنترل‌ها (Phase 6) — control status & evidence

| کنترل | کد/تست | وضعیت |
|---|---|---|
| جداسازی workspace (cross-tenant → 404) | `services/api/src/context.ts` · api test suite | ✅ تست‌شده |
| احراز هویت bearer + توکن pairing | `MI_DEV_TOKEN` (پیش‌فرض فقط dev) | ✅ · **توکن پیش‌فرض در production باید عوض شود** |
| Rate limit / حجم payload (429/413) | `services/api/src/app.ts` | ✅ تست‌شده |
| SSRF در provider API | `packages/ai-adapters/src/ssrf.ts` (metadata/private/IPv6/link-local) | ✅ تست‌شده · ⚠️ DNS-rebinding (pin) پیاده نشده — BLOCKERS §8 |
| SSRF در کلاینت دسکتاپ/اندروید | `companion.rs::validate_companion_url` · `SsrfGuard.kt` + `network_security_config.xml` | ✅ cleartext فقط loopback، هر دو لایه |
| XSS در رندر رونویسی | `apps/web` بدون `dangerouslySetInnerHTML`؛ CSP در دسکتاپ | ✅ تست source-level |
| Prompt injection از متن جلسه | متن «داده» است؛ هیچ ابزار/فراخوانی به مدل داده نمی‌شود؛ استخراج فقط slice از literal | ✅ در کد · ⚠️ با LLM واقعی باید red-team شود |
| نشت کلید در لاگ/UI | `maskSecret` + `redact()` (desktop) + لاگ‌نکردن token (android) | ✅ تست‌شده |
| Dependency scan | `npm audit` | ✅ **0 آسیب‌پذیری** (بعد از ارتقای vite به 6.4.6 برای رفع RCE بحرانی GHSA-p4f5-76q4-ffq7 روی dev server) |
| Secret scan repo | grep روی `git ls-files` | ✅ فقط fixture تست (`sk-should-not-leak-123`) |
| حذف خاموش داده | Coverage Ledger اجباری + `capture_gap` + خطای صف | ✅ تست‌شده (هر دو کلاینت) |
| Media مخرب (decode bombs) | API فقط hash/size را می‌بیند؛ decode در کلاینت با FFmpeg | ⏳ در این محیط اجرا نشده — BLOCKERS §6 |
| رمزنگاری at rest | وابسته به BitLocker/eCryptfs/فایل‌سیستم | ❌ **پیاده نشده** — BLOCKERS §15 |
| Keystore/Credential Manager برای کلیدها | vault in-memory در API، config در دسکتاپ | ⚠️ موقت — BLOCKERS §15 |
| Backup/restore امن | `apps/android/res/xml/*.xml` (exclusion) + `docs/BACKUP-RESTORE.md` | ✅ config · ⏳ آزمون بازیابی خودکار نشده |
| Consent به‌عنوان کنترل | تیک الزامی وب، `consent_record` دسکتاپ، نوتیفیکیشن دائمی اندروید | ✅ تست source-level |
| Dev server در شبکه | `vite --host 0.0.0.0` (برای preview sandbox) | ⚠️ فقط روی شبکه مورداعتماد؛ در نسخه 6.4.6 اصلاح شد |

> Threat model اولیه در جدول بالا دست‌نخورده مانده؛ این جدول وضعیت **اثبات‌شده** هر کنترل را
> با ارجاع به تست نشان می‌دهد (§13 سند مادر: «mock به‌تنهایی پذیرش نیست»).
