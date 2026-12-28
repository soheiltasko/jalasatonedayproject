# محدودیت‌ها و Blockers محیط اجرا

1. **نبود سخت‌افزار صوتی و مرورگر تعاملی در sandbox**: تست واقعی `getUserMedia` / `getDisplayMedia` و اندازه‌گیری کیفیت ضبط باید توسط کاربر در مرورگر واقعی انجام شود.
2. **نبود toolchain بومی Windows/Android**: ساخت و تست binary واقعی Tauri/WASAPI (Windows) و Gradle/NDK/AudioPlaybackCapture (Android) در این محیط لینوکسی بدون SDK ممکن نیست؛ اسکلت و قراردادها آماده می‌شوند تا در محیط هدف build شوند.
3. **نبود مدل‌های وزنی سنگین Whisper/LLM در sandbox**: برای جلوگیری از مصرف بی‌مورد فضا و دانلود بدون تأیید، فایل‌های مدل بزرگ در ریپو قرار نمی‌گیرند و آداپترهای STT/LLM به صورت ماژولار طراحی می‌شوند.
4. **عدم دسترسی به `pnpm`**: این محیط Node 22 و npm 10 دارد؛ از `npm workspaces` استاندارد استفاده شده که بدون نصب ابزار اضافی کار می‌کند.

## محدودیت‌های ثبت‌شده در Phase 4 (سرویس API)

5. **ذخیره‌سازی API در حافظه است**: `services/api/src/store.ts` یک `MemoryStore` است
   (`durable: false`). SQLite در این محیط در دسترس نبود (`better-sqlite3` به native
   toolchain/ساخت نیاز دارد)؛ مرز repository طوری طراحی شده که یک پیاده‌سازی
   SQLite/FTS همان API را بدون تغییر routeها جایگزین کند.
6. **دیکد/انکد صوت انجام نمی‌شود**: FFmpeg و سخت‌افزار صوتی در sandbox نیست؛ سرویس
   فقط **ledger قطعات** (seq، sample range، hash، rms) را می‌پذیرد و Coverage Ledger
   را از همان ledger می‌سازد. اعتبارسنجی واقعی محتوای صوتی (MIME sniff, decoder
   sandbox) باید در کلاینت/سرور هدف انجام شود.
7. **STT/LLM فقط Mock**: هیچ وزن واقعی اجرا نشده و هیچ API پولی فراخوانی نشده است.
   همه خروجی‌ها `is_mock: true` دارند و مسیر `/v1/providers/test` به‌صورت پیش‌فرض
   dry-run است (نیازمند `MI_ALLOW_NETWORK=1` و `allow_network: true`).
8. **DNS pinning برای SSRF انجام نشده**: `checkProviderEndpoint` آدرس/طرح/پورت و
   محدوده‌های خصوصی را قبل از درخواست بررسی می‌کند، اما حمله DNS-rebinding (پاسخ
   DNS متفاوت در لحظه اتصال) نیازمند resolve-then-pin در transport است که پیاده نشده.
   تا آن زمان، endpointهای سفارشی فقط با allowlist اپراتور فعال شوند.
9. **SSE روی preview proxy**: استریم `Last-Event-ID` با بافر حلقوی ۵۰۰ رویداد پیاده
   شده و با تست واقعی HTTP بررسی شده؛ با این حال proxyهای میانی ممکن است buffering
   داشته باشند (`x-accel-buffering: no` تنظیم شده) و برای reconnect طولانی‌مدت
   `GET /v1/events/replay?cursor=` جایگزین موجود است.
