/**
 * OpenAPI 3.1 contract for the local companion API (Section 9: "API اختیاری /v1، OpenAPI").
 * Kept as a plain object so it can be served at /v1/openapi.json and written to
 * docs/openapi.json by `npm run openapi -w @meeting-intel/api`.
 */

const errorResponse = {
  description: 'خطای استاندارد API',
  content: {
    'application/json': {
      schema: { $ref: '#/components/schemas/ApiError' },
    },
  },
};

function ref(name: string): { $ref: string } {
  return { $ref: `#/components/schemas/${name}` };
}

function ok(schema: Record<string, unknown>, description = 'OK') {
  return {
    description,
    content: { 'application/json': { schema } },
  };
}

export const OPENAPI_SPEC = {
  openapi: '3.1.0',
  info: {
    title: 'AI Meeting Intelligence — Local Companion API',
    version: '0.1.0',
    summary: 'API محلی همکار برای جلسات، صف پردازش، پوشش صدا و خروجی‌ها',
    description:
      'قرارداد /v1 مطابق بخش ۹ سند AI-Meeting-Master-Plan.md. سرویس local-first است: ' +
      'صوت در کلاینت ضبط می‌شود، این API فقط metadata، قطعات، رونویسی، مستندات و job‌ها را نگهداری می‌کند. ' +
      'در این محیط sandbox ذخیره‌سازی در حافظه است و آداپترهای STT/LLM از نوع Mock (is_mock=true) هستند.',
    license: { name: 'UNLICENSED (internal)' },
  },
  servers: [{ url: 'http://127.0.0.1:8787', description: 'loopback companion (default)' }],
  security: [{ bearerAuth: [] }],
  tags: [
    { name: 'meetings', description: 'چرخه حیات جلسه و state machine' },
    { name: 'capture', description: 'track، قطعات صوتی، pause و Coverage Ledger' },
    { name: 'jobs', description: 'stage‌های پردازش با cancellation همکاری‌کننده' },
    { name: 'transcripts', description: 'رونویسی، نسخه‌ها و ویرایش با If-Match' },
    { name: 'artifacts', description: 'صورت‌جلسه، تصمیم‌ها و وظایف با شاهد' },
    { name: 'outputs', description: 'خروجی‌ها و پرسش‌وجواب مبتنی بر شاهد' },
    { name: 'system', description: 'توانمندی‌ها، مدل‌ها، provider‌ها و رویدادها' },
  ],
  paths: {
    '/healthz': {
      get: {
        tags: ['system'],
        summary: 'بازداشت سلامت (بدون احراز هویت)',
        security: [],
        responses: { '200': ok({ type: 'object', properties: { ok: { type: 'boolean' } } }) },
      },
    },
    '/v1/meetings': {
      post: {
        tags: ['meetings'],
        summary: 'ایجاد جلسه',
        parameters: [
          { name: 'Idempotency-Key', in: 'header', required: false, schema: { type: 'string' } },
        ],
        requestBody: { required: true, content: { 'application/json': { schema: ref('MeetingCreate') } } },
        responses: {
          '201': ok({ type: 'object', properties: { meeting: ref('Meeting'), consent: ref('ConsentRecord') } }, 'ایجاد شد'),
          '400': errorResponse,
          '401': errorResponse,
          '429': errorResponse,
        },
      },
      get: {
        tags: ['meetings'],
        summary: 'فهرست جلسات با صفحه‌بندی cursor و جستجو',
        parameters: [
          { name: 'cursor', in: 'query', schema: { type: 'string' } },
          { name: 'q', in: 'query', schema: { type: 'string' } },
          { name: 'status', in: 'query', schema: { enum: ['draft', 'recording', 'paused', 'finalizing', 'recorded', 'transcribing', 'reviewing', 'generating', 'ready', 'approved'] } },
          { name: 'starred', in: 'query', schema: { type: 'boolean' } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } },
        ],
        responses: {
          '200': ok({
            type: 'object',
            properties: {
              items: { type: 'array', items: ref('Meeting') },
              next_cursor: { type: ['string', 'null'] },
              total: { type: 'integer' },
            },
          }),
          '401': errorResponse,
        },
      },
    },
    '/v1/meetings/{id}': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      get: {
        tags: ['meetings'],
        summary: 'جزئیات جلسه',
        responses: { '200': ok({ type: 'object' }), '404': errorResponse },
      },
      patch: {
        tags: ['meetings'],
        summary: 'ویرایش جلسه/وضعیت با احترام به state machine',
        description: 'در صورت ارسال If-Match، تضاد نسخه با 409 REVISION_CONFLICT پاسخ داده می‌شود.',
        parameters: [{ name: 'If-Match', in: 'header', schema: { type: 'string', example: '"rev-3"' } }],
        requestBody: { required: true, content: { 'application/json': { schema: ref('MeetingPatch') } } },
        responses: { '200': ok({ type: 'object', properties: { meeting: ref('Meeting') } }), '409': errorResponse, '404': errorResponse },
      },
      delete: {
        tags: ['meetings'],
        summary: 'حذف منطقی (tombstone) یا حذف کامل با purge=true',
        parameters: [{ name: 'purge', in: 'query', schema: { type: 'boolean' } }],
        responses: { '202': ok({ type: 'object', properties: { deleted_at: { type: 'string' } } }), '404': errorResponse },
      },
    },
    '/v1/meetings/{id}/consent': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      post: {
        tags: ['capture'],
        summary: 'ثبت/پس‌گرفتن رضایت ضبط',
        requestBody: { required: true, content: { 'application/json': { schema: ref('ConsentRequest') } } },
        responses: { '200': ok({ type: 'object' }), '400': errorResponse },
      },
    },
    '/v1/meetings/{id}/tracks': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      post: {
        tags: ['capture'],
        summary: 'ایجاد track ضبط',
        requestBody: { required: true, content: { 'application/json': { schema: ref('TrackCreate') } } },
        responses: { '201': ok({ type: 'object', properties: { track: ref('AudioTrack') } }), '404': errorResponse },
      },
    },
    '/v1/tracks/{id}/pause': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      post: {
        tags: ['capture'],
        summary: 'شروع مکث (بازه عمدی در Coverage Ledger ثبت می‌شود)',
        responses: { '200': ok({ type: 'object' }) },
      },
    },
    '/v1/tracks/{id}/resume': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      post: { tags: ['capture'], summary: 'پایان مکث', responses: { '200': ok({ type: 'object' }) } },
    },
    '/v1/tracks/{id}/chunks/{seq}': {
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'seq', in: 'path', required: true, schema: { type: 'integer', minimum: 0 } },
        { name: 'Idempotency-Key', in: 'header', schema: { type: 'string' } },
      ],
      put: {
        tags: ['capture'],
        summary: 'آپلود قطعه صوتی (hash + idempotency + resume)',
        description: 'تکرار همان seq با همان hash => 200 deduplicated؛ hash متفاوت => 409 CHUNK_CONFLICT؛ بزرگ‌تر از حد => 413.',
        requestBody: { required: true, content: { 'application/json': { schema: ref('ChunkPut') } } },
        responses: {
          '200': ok({ type: 'object', properties: { chunk: ref('AudioChunk'), deduplicated: { type: 'boolean' } } }),
          '201': ok({ type: 'object', properties: { chunk: ref('AudioChunk') }, }),
          '409': errorResponse,
          '413': errorResponse,
        },
      },
    },
    '/v1/tracks/{id}/complete': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      post: {
        tags: ['capture'],
        summary: 'بستن track و محاسبه Coverage Ledger',
        responses: { '200': ok({ type: 'object', properties: { coverage: { type: 'array', items: ref('CoverageSpan') } } }) },
      },
    },
    '/v1/meetings/{id}/jobs': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      post: {
        tags: ['jobs'],
        summary: 'صف کردن یک stage پردازش',
        requestBody: { required: true, content: { 'application/json': { schema: ref('JobCreate') } } },
        responses: {
          '202': ok({ type: 'object', properties: { job: ref('Job') } }, 'پذیرفته شد'),
          '200': ok({ type: 'object', properties: { job: ref('Job') } }, 'همان کلید idempotency'),
          '409': errorResponse,
        },
      },
    },
    '/v1/jobs/{id}': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      get: { tags: ['jobs'], summary: 'وضعیت job', responses: { '200': ok({ type: 'object', properties: { job: ref('Job') } }) } },
    },
    '/v1/jobs/{id}/cancel': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      post: { tags: ['jobs'], summary: 'لغو همکاری‌کننده', responses: { '200': ok({ type: 'object' }) } },
    },
    '/v1/jobs/{id}/retry': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      post: { tags: ['jobs'], summary: 'تلاش مجدد (attempt+1)', responses: { '200': ok({ type: 'object' }), '409': errorResponse } },
    },
    '/v1/meetings/{id}/transcripts': {
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'revision', in: 'query', schema: { type: 'string' } },
        { name: 'kind', in: 'query', schema: { enum: ['raw', 'normalized', 'human_edited'] } },
        { name: 'normalized', in: 'query', schema: { type: 'boolean' } },
      ],
      get: {
        tags: ['transcripts'],
        summary: 'خواندن رونویسی و نسخه‌های آن',
        responses: { '200': ok({ type: 'object', properties: { segments: { type: 'array', items: ref('Segment') } } }) },
      },
      post: {
        tags: ['transcripts'],
        summary: 'ثبت رونویسی دستی/وارداتی',
        requestBody: { required: true, content: { 'application/json': { schema: ref('TranscriptCreate') } } },
        responses: { '201': ok({ type: 'object' }), '400': errorResponse },
      },
    },
    '/v1/segments/{id}': {
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'If-Match', in: 'header', required: true, schema: { type: 'string', example: '"4"' } },
      ],
      patch: {
        tags: ['transcripts'],
        summary: 'ویرایش یک بخش (رونویسی نسخه‌مند، 409 در تضاد etag، 428 بدون If-Match)',
        requestBody: { required: true, content: { 'application/json': { schema: ref('SegmentPatch') } } },
        responses: { '200': ok({ type: 'object', properties: { segment: ref('Segment') } }), '409': errorResponse, '428': errorResponse },
      },
    },
    '/v1/meetings/{id}/speakers/merge': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      post: {
        tags: ['transcripts'],
        summary: 'ادغام دو گوینده',
        requestBody: { required: true, content: { 'application/json': { schema: ref('SpeakersMerge') } } },
        responses: { '200': ok({ type: 'object' }) },
      },
    },
    '/v1/meetings/{id}/coverage': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      get: {
        tags: ['capture'],
        summary: 'گزارش پوشش (صحبت/سکوت تاییدشده/فاصله ضبط) + یافته‌های QA',
        responses: { '200': ok({ type: 'object', properties: { overall: ref('CoverageSummary') } }) },
      },
    },
    '/v1/meetings/{id}/artifacts': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      get: { tags: ['artifacts'], summary: 'مستندات جلسه', responses: { '200': ok({ type: 'object' }) } },
    },
    '/v1/meetings/{id}/artifacts/generate': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      post: {
        tags: ['artifacts'],
        summary: 'تولید صورت‌جلسه/تصمیم/وظایف با اعتبارسنجی شاهد',
        requestBody: { content: { 'application/json': { schema: ref('ArtifactGenerate') } } },
        responses: { '200': ok({ type: 'object' }), '400': errorResponse },
      },
    },
    '/v1/artifacts/{id}': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      get: { tags: ['artifacts'], summary: 'خواندن یک مستند', responses: { '200': ok({ type: 'object' }) } },
    },
    '/v1/artifacts/{id}/approve': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      post: {
        tags: ['artifacts'],
        summary: 'تایید مستند (409 اگر ناکارآمدی شاهد باقی مانده باشد)',
        requestBody: { required: true, content: { 'application/json': { schema: ref('ArtifactApprove') } } },
        responses: { '200': ok({ type: 'object' }), '409': errorResponse },
      },
    },
    '/v1/action-items': {
      get: {
        tags: ['artifacts'],
        summary: 'فهرست وظایف',
        parameters: [
          { name: 'meeting_id', in: 'query', schema: { type: 'string' } },
          { name: 'status', in: 'query', schema: { enum: ['proposed', 'confirmed', 'in_progress', 'done', 'cancelled'] } },
        ],
        responses: { '200': ok({ type: 'object' }) },
      },
    },
    '/v1/meetings/{id}/action-items': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      post: {
        tags: ['artifacts'],
        summary: 'ثبت دستی وظیفه با شاهد (422 اگر شاهد با متن نخواند)',
        requestBody: { required: true, content: { 'application/json': { schema: ref('ActionItemBody') } } },
        responses: { '201': ok({ type: 'object' }), '422': errorResponse },
      },
    },
    '/v1/action-items/{id}': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      get: { tags: ['artifacts'], summary: 'خواندن یک وظیفه', responses: { '200': ok({ type: 'object' }) } },
      patch: {
        tags: ['artifacts'],
        summary: 'ویرایش وضعیت/مسئول/موعد وظیفه',
        requestBody: { required: true, content: { 'application/json': { schema: ref('ActionItemBody') } } },
        responses: { '200': ok({ type: 'object' }), '422': errorResponse },
      },
    },
    '/v1/meetings/{id}/exports': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      post: {
        tags: ['outputs'],
        summary: 'ساخت خروجی TXT/Markdown/JSON/SRT/VTT/CSV',
        requestBody: { required: true, content: { 'application/json': { schema: ref('ExportCreate') } } },
        responses: { '201': ok({ type: 'object', properties: { export: ref('ExportMeta') } }), '400': errorResponse },
      },
      get: { tags: ['outputs'], summary: 'فهرست خروجی‌های جلسه', responses: { '200': ok({ type: 'object' }) } },
    },
    '/v1/meetings/{id}/minutes': {
      get: {
        tags: ['outputs'],
        summary: 'صورت‌جلسهٔ استاندارد (Meeting minutes document)',
        description:
          'Document JSON plus the section template. Persian-first: Jalali date via ICU, ' +
          'participants, subject, summary, decisions, actions, recording coverage and QA warnings.',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'redact', in: 'query', required: false, schema: { type: 'boolean' } },
        ],
        responses: {
          '200': {
            description: 'قالب و سند',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    template_version: { type: 'string' },
                    sections: { type: 'array', items: ref('MinutesSection') },
                    draft: ref('MinutesDraft'),
                    document: ref('MinutesDocument'),
                  },
                },
              },
            },
          },
          '401': errorResponse,
          '404': errorResponse,
        },
      },
      put: {
        tags: ['outputs'],
        summary: 'ذخیرهٔ بخش‌های انسانی صورت‌جلسه',
        description:
          'فقط فیلدهای انسانی (رئیس/دبیر جلسه، محل، محرمانگی، حاضرین/غایبین، خلاصه، دستور جلسه، تصمیم‌ها، ریسک‌ها، جلسهٔ بعد) ذخیره می‌شوند. ' +
          'فهرست حاضرین/غایبین بخش ۲ را اصلاح می‌کند: نام‌های مطابقی شرکت‌کنندهٔ موجود فقط وضعیت حضورشان عوض می‌شود (نقش و پیوند گوینده می‌ماند)، و کسی حذف نمی‌شود. ' +
          'سایر بندهای سند همیشه از داده‌های ضبط و رونویسی مشتق می‌شوند.',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: ref('MinutesDraftInput') } },
        },
        responses: {
          '200': {
            description: 'پیش‌نویس ذخیره‌شده و سند تازه',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { draft: ref('MinutesDraft'), document: ref('MinutesDocument') } },
              },
            },
          },
          '401': errorResponse,
          '409': errorResponse,
          // VALIDATION_FAILED maps to 400 in errors.ts, like every other route
          '400': errorResponse,
        },
      },
    },
    '/v1/meetings/{id}/minutes/approval': {
      post: {
        tags: ['outputs'],
        summary: 'تأیید یا پس‌گرفتن امضای صورت‌جلسه (بخش ۱۱)',
        description:
          'فقط نقش‌های رئیس جلسه و دبیر می‌توانند امضا کنند. صورت‌جلسه‌ای که هیچ حاضر تأییدشده ندارد ' +
          'قابل تأیید نیست؛ پس‌گرفتن امضا فقط توسط همان شخص ممکن است؛ اگر نام رئیس/دبیر در بخش ۱ خالی باشد، ' +
          'امضاکننده به‌عنوان آن نقش پر می‌شود اما هرگز نام موجود را تغییر نمی‌دهد. ' +
          'این کار نسخهٔ پیش‌نویس را افزایش داده و در ممیزی ثبت می‌شود.',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: ref('MinutesApprovalInput') } },
        },
        responses: {
          '200': {
            description: 'پیش‌نویس پس از تأیید و سند تازه (بخش ۱۱ امضا را نشان می‌دهد)',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { draft: ref('MinutesDraft'), document: ref('MinutesDocument') },
                },
              },
            },
          },
          '400': errorResponse,
          '401': errorResponse,
          '409': errorResponse,
          '422': errorResponse,
        },
      },
    },
    '/v1/exports/{id}': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      get: {
        tags: ['outputs'],
        summary: 'دانلود فایل خروجی',
        responses: { '200': { description: 'محتوای فایل', headers: { 'x-checksum-sha256': { schema: { type: 'string' } } }, content: { 'application/octet-stream': { schema: { type: 'string' } } } } },
      },
    },
    '/v1/meetings/{id}/ask': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      post: {
        tags: ['outputs'],
        summary: 'پرسش از جلسه؛ پاسخ بدون شاهد رد می‌شود',
        requestBody: { required: true, content: { 'application/json': { schema: ref('AskRequest') } } },
        responses: { '200': ok({ type: 'object', properties: { citations: { type: 'array', items: ref('Evidence') } } }) },
      },
    },
    '/v1/capabilities': {
      get: { tags: ['system'], summary: 'توانمندی واقعی این محیط (capability probe)', responses: { '200': ok({ type: 'object' }) } },
    },
    '/v1/models': {
      get: { tags: ['system'], summary: 'کاتالوگ ModelManifest + مدل‌های mock', responses: { '200': ok({ type: 'object' }) } },
    },
    '/v1/providers': {
      get: { tags: ['system'], summary: 'provider‌های ثبت‌شده (کلیدها فقط mask می‌شوند)', responses: { '200': ok({ type: 'object' }) } },
    },
    '/v1/providers/test': {
      post: {
        tags: ['system'],
        summary: 'اعتبارسنجی endpoint با محافظت SSRF؛ بدون بازگرداندن secret',
        description: 'پیش از هر اتصال شبکه، allowlist طرح/پورت و محدوده‌های خصوصی بررسی می‌شود. فراخوانی واقعی فقط با allow_network=true و MI_ALLOW_NETWORK=1.',
        requestBody: { required: true, content: { 'application/json': { schema: ref('ProviderTest') } } },
        responses: { '200': ok({ type: 'object' }), '400': errorResponse },
      },
    },
    '/v1/events': {
      get: {
        tags: ['system'],
        summary: 'جریان SSE رویدادها (recording.health, job.progress, transcript.segment, coverage.updated, artifact.ready)',
        parameters: [
          { name: 'types', in: 'query', schema: { type: 'string' } },
          { name: 'meeting_id', in: 'query', schema: { type: 'string' } },
          { name: 'Last-Event-ID', in: 'header', schema: { type: 'integer' }, description: 'reconnect با event cursor' },
        ],
        responses: { '200': { description: 'text/event-stream' } },
      },
    },
    '/v1/events/replay': {
      get: {
        tags: ['system'],
        summary: 'بازیابی JSON رویدادها بعد از cursor (برای کلاینت‌های بدون SSE)',
        parameters: [
          { name: 'cursor', in: 'query', schema: { type: 'integer' } },
          { name: 'types', in: 'query', schema: { type: 'string' } },
          { name: 'limit', in: 'query', schema: { type: 'integer' } },
        ],
        responses: { '200': ok({ type: 'object' }) },
      },
    },
    '/v1/audit': {
      get: { tags: ['system'], summary: 'رویدادهای ممیزی (بدون داده حساس)', responses: { '200': ok({ type: 'object' }) } },
    },
    '/v1/stats': {
      get: { tags: ['system'], summary: 'شمارنده‌های داخلی سرویس', responses: { '200': ok({ type: 'object' }) } },
    },
    '/v1/openapi.json': {
      get: { tags: ['system'], summary: 'همین سند', security: [], responses: { '200': ok({ type: 'object' }) } },
    },
  },
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', description: 'توکن جفت‌شدن (pairing token) هر workspace' },
    },
    schemas: {
      ApiError: {
        type: 'object',
        required: ['code', 'message', 'retryable', 'request_id'],
        properties: {
          code: {
            type: 'string',
            enum: [
              'AUTH_REQUIRED',
              'AUTH_INVALID_TOKEN',
              'VALIDATION_FAILED',
              'NOT_FOUND',
              'METHOD_NOT_ALLOWED',
              'REVISION_CONFLICT',
              'CHUNK_CONFLICT',
              'STATE_TRANSITION_INVALID',
              'JOB_ALREADY_ACTIVE',
              'JOB_NOT_RETRYABLE',
              'CONSENT_REQUIRED',
              'ARTIFACT_NEEDS_REVIEW',
              'EVIDENCE_INVALID',
              'PRECONDITION_REQUIRED',
              'PAYLOAD_TOO_LARGE',
              'RATE_LIMITED',
              'PROVIDER_BLOCKED',
              'PROVIDER_UNSAFE_URL',
              'EXPORT_FORMAT_INVALID',
              'INTERNAL_ERROR',
            ],
          },
          message: { type: 'string' },
          retryable: { type: 'boolean' },
          request_id: { type: 'string' },
          details: { type: 'object', additionalProperties: true },
        },
      },
      Meeting: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          workspace_id: { type: 'string' },
          title: { type: 'string' },
          started_at: { type: 'string', format: 'date-time' },
          timezone: { type: 'string' },
          status: {
            type: 'string',
            enum: ['draft', 'recording', 'paused', 'finalizing', 'recorded', 'transcribing', 'reviewing', 'generating', 'ready', 'approved'],
          },
          mode: { type: 'string', enum: ['local', 'cloud', 'hybrid'] },
          revision: { type: 'integer' },
          consent_state: { type: 'string', enum: ['pending', 'granted', 'withdrawn'] },
          language: { type: 'string' },
          duration_ms: { type: 'number' },
          tags: { type: 'array', items: { type: 'string' } },
          starred: { type: 'boolean' },
          archived: { type: 'boolean' },
        },
      },
      MeetingCreate: {
        type: 'object',
        required: ['title'],
        properties: {
          title: { type: 'string', minLength: 1, maxLength: 200 },
          started_at: { type: 'string' },
          timezone: { type: 'string' },
          mode: { type: 'string', enum: ['local', 'cloud', 'hybrid'] },
          language: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
          notes: { type: 'string' },
          participants: { type: 'array', items: { type: 'object', properties: { display_name: { type: 'string' }, role: { type: ['string', 'null'] } } } },
          consent: { type: 'object', properties: { method: { type: 'string' }, scope: { type: 'array', items: { type: 'string' } } } },
        },
      },
      MeetingPatch: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          status: { type: 'string' },
          mode: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
          starred: { type: 'boolean' },
          archived: { type: 'boolean' },
          notes: { type: 'string' },
          duration_ms: { type: 'number' },
        },
      },
      ConsentRecord: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          meeting_id: { type: 'string' },
          method: { type: 'string', enum: ['in_app_confirmation', 'verbal_recorded', 'written'] },
          recorded_at: { type: 'string' },
          scope: { type: 'array', items: { type: 'string' } },
          withdrawn_at: { type: ['string', 'null'] },
        },
      },
      ConsentRequest: {
        type: 'object',
        required: ['method'],
        properties: {
          method: { type: 'string', enum: ['in_app_confirmation', 'verbal_recorded', 'written'] },
          scope: { type: 'array', items: { type: 'string' } },
          withdraw: { type: 'boolean' },
        },
      },
      TrackCreate: {
        type: 'object',
        required: ['source'],
        properties: {
          source: { type: 'string', enum: ['mic', 'system', 'tab', 'import', 'manual'] },
          codec: { type: 'string' },
          sample_rate: { type: 'integer' },
          channels: { type: 'integer' },
          duration_ms: { type: 'number' },
          mime: { type: 'string' },
        },
      },
      AudioTrack: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          meeting_id: { type: 'string' },
          source: { type: 'string' },
          codec: { type: 'string' },
          sample_rate: { type: 'integer' },
          channels: { type: 'integer' },
          uri: { type: 'string' },
          duration_ms: { type: 'number' },
          status: { type: 'string', enum: ['open', 'completed'] },
        },
      },
      ChunkPut: {
        type: 'object',
        required: ['start_sample', 'end_sample', 'hash'],
        properties: {
          start_sample: { type: 'integer', minimum: 0 },
          end_sample: { type: 'integer', minimum: 0 },
          hash: { type: 'string', description: 'sha256 hex محتوای قطعه' },
          byte_length: { type: 'integer', minimum: 0 },
          payload_base64: { type: 'string' },
          rms: { type: 'number', minimum: 0, maximum: 1 },
          status: { type: 'string', enum: ['pending', 'recorded', 'verified', 'failed'] },
        },
      },
      AudioChunk: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          track_id: { type: 'string' },
          seq: { type: 'integer' },
          start_sample: { type: 'integer' },
          end_sample: { type: 'integer' },
          hash: { type: 'string' },
          status: { type: 'string', enum: ['pending', 'recorded', 'verified', 'gap', 'failed'] },
          byte_length: { type: 'integer' },
          rms: { type: ['number', 'null'] },
        },
      },
      JobCreate: {
        type: 'object',
        required: ['stage'],
        properties: {
          stage: { type: 'string', enum: ['ingest', 'vad', 'stt', 'stitch', 'qa', 'diarization', 'minutes', 'export'] },
          profile: { type: 'string' },
          revision: { type: 'string' },
          track_id: { type: 'string' },
          range: { type: 'object', properties: { start_ms: { type: 'integer' }, end_ms: { type: 'integer' } } },
          idempotency_key: { type: 'string' },
          wait: { type: 'boolean', description: 'اجرای inline و پاسخ نهایی به‌جای 202' },
        },
      },
      Job: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          meeting_id: { type: 'string' },
          stage: { type: 'string' },
          state: { type: 'string', enum: ['queued', 'running', 'completed', 'failed', 'partial', 'cancelled'] },
          attempt: { type: 'integer' },
          progress: { type: 'number' },
          error_code: { type: ['string', 'null'] },
          idempotency_key: { type: 'string' },
        },
      },
      Segment: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          revision_id: { type: 'string' },
          track_id: { type: 'string' },
          speaker_id: { type: ['string', 'null'] },
          start_ms: { type: 'integer' },
          end_ms: { type: 'integer' },
          text: { type: 'string' },
          language: { type: 'string' },
          confidence: { type: ['number', 'null'] },
          flags: { type: 'array', items: { type: 'string' } },
          etag: { type: 'integer' },
        },
      },
      SegmentPatch: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          speaker_id: { type: ['string', 'null'] },
          flags: { type: 'array', items: { type: 'string' } },
          confidence: { type: ['number', 'null'] },
        },
      },
      TranscriptCreate: {
        type: 'object',
        required: ['segments'],
        properties: {
          kind: { type: 'string', enum: ['raw', 'normalized', 'human_edited'] },
          model_id: { type: 'string' },
          segments: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              required: ['start_ms', 'end_ms', 'text'],
              properties: {
                start_ms: { type: 'integer' },
                end_ms: { type: 'integer' },
                text: { type: 'string' },
                speaker_label: { type: ['string', 'null'] },
                confidence: { type: ['number', 'null'] },
                language: { type: 'string' },
              },
            },
          },
        },
      },
      SpeakersMerge: {
        type: 'object',
        required: ['from_speaker_id', 'to_speaker_id'],
        properties: { from_speaker_id: { type: 'string' }, to_speaker_id: { type: 'string' }, label: { type: 'string' } },
      },
      CoverageSpan: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          track_id: { type: 'string' },
          start_ms: { type: 'integer' },
          end_ms: { type: 'integer' },
          status: {
            type: 'string',
            enum: ['speech', 'silence_verified', 'uncertain', 'capture_gap', 'pending', 'failed', 'non_speech'],
          },
          reason: { type: ['string', 'null'] },
        },
      },
      CoverageSummary: {
        type: 'object',
        properties: {
          expected_ms: { type: 'number' },
          accounted_ms: { type: 'number' },
          coverage_ratio: { type: 'number' },
          speech_ms: { type: 'number' },
          silence_verified_ms: { type: 'number' },
          uncertain_ms: { type: 'number' },
          capture_gap_ms: { type: 'number' },
          unresolved_ms: { type: 'number' },
        },
      },
      ArtifactGenerate: {
        type: 'object',
        properties: { types: { type: 'array', items: { type: 'string' } }, wait: { type: 'boolean' } },
      },
      ArtifactApprove: {
        type: 'object',
        required: ['approved_by'],
        properties: { approved_by: { type: 'string' }, note: { type: 'string' } },
      },
      Evidence: {
        type: 'object',
        required: ['segment_id', 'start_ms', 'end_ms', 'quote'],
        properties: {
          segment_id: { type: 'string' },
          start_ms: { type: 'integer' },
          end_ms: { type: 'integer' },
          quote: { type: 'string' },
        },
      },
      ActionItemBody: {
        type: 'object',
        properties: {
          description: { type: 'string' },
          owner: { type: ['string', 'null'] },
          due_at: { type: ['string', 'null'] },
          due_date_raw: { type: ['string', 'null'] },
          status: { type: 'string', enum: ['proposed', 'confirmed', 'in_progress', 'done', 'cancelled'] },
          evidence: { type: 'array', items: ref('Evidence') },
        },
      },
      MinutesField: {
        type: 'object',
        properties: {
          key: { type: 'string' },
          label_fa: { type: 'string' },
          kind: { type: 'string', enum: ['text', 'date', 'time', 'select', 'list', 'number'] },
          required: { type: 'boolean' },
          hint_fa: { type: 'string' },
        },
      },
      MinutesSection: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          title_fa: { type: 'string' },
          title_en: { type: 'string' },
          required: { type: 'boolean' },
          hint_fa: { type: 'string' },
          fields: { type: 'array', items: ref('MinutesField') },
        },
      },
      MinutesDraftInput: {
        type: 'object',
        additionalProperties: false,
        properties: {
          chair: { type: ['string', 'null'], maxLength: 120 },
          secretary: { type: ['string', 'null'], maxLength: 120 },
          location: { type: ['string', 'null'], maxLength: 200 },
          classification: { type: 'string', enum: ['عمومی', 'داخلی', 'محرمانه'] },
          summary: { type: ['string', 'null'], maxLength: 4000 },
          agenda: { type: 'array', maxItems: 30, items: { type: 'string', maxLength: 500 } },
          decisions: { type: 'array', maxItems: 50, items: { type: 'string', maxLength: 500 } },
          risks: { type: 'array', maxItems: 30, items: { type: 'string', maxLength: 500 } },
          present: {
            type: 'array',
            maxItems: 40,
            items: { type: 'string', maxLength: 120 },
            description: 'حاضرینی که دبیر جلسه تأیید کرده؛ بخش ۲ صورت‌جلسه را اصلاح می‌کند و کسی را حذف نمی‌کند',
          },
          absent: {
            type: 'array',
            maxItems: 40,
            items: { type: 'string', maxLength: 120 },
            description: 'غایبین؛ اگر نامی در هر دو فهرست باشد، «غایب» برنده است',
          },
          next_topic: { type: ['string', 'null'], maxLength: 300 },
          next_at: { type: ['string', 'null'], maxLength: 40 },
          expected_revision: { type: 'integer', minimum: 0, description: 'برای جلوگیری از بازنویسی نسخهٔ قدیمی' },
        },
      },
      MinutesApprovalInput: {
        type: 'object',
        additionalProperties: false,
        required: ['actor_role', 'actor_name'],
        properties: {
          actor_role: { type: 'string', enum: ['chair', 'secretary'] },
          actor_name: { type: 'string', minLength: 2, maxLength: 120 },
          at: { type: 'string', maxLength: 40, description: 'ISO 8601؛ پیش‌فرض زمان سرور' },
          revoke: { type: 'boolean', description: 'پس‌گرفتن امضای همان نقش' },
          expected_revision: { type: 'integer', minimum: 0 },
        },
      },
      MinutesDraft: {
        allOf: [
          { $ref: '#/components/schemas/MinutesDraftInput' },
          {
            type: 'object',
            properties: {
              meeting_id: { type: 'string' },
              workspace_id: { type: 'string' },
              // read-only: written only by POST /v1/meetings/{id}/minutes/approval. A draft PUT
              // strips these keys (Fastify's ajv removes additional properties), so an edit can
              // neither forge nor clear a signature.
              approved_by_chair: { type: ['string', 'null'], maxLength: 120, readOnly: true },
              approved_by_secretary: { type: ['string', 'null'], maxLength: 120, readOnly: true },
              approved_at: { type: ['string', 'null'], maxLength: 40, readOnly: true },
              revision: { type: 'integer' },
              updated_at: { type: 'string' },
              updated_by: { type: 'string' },
            },
          },
        ],
      },
      MinutesDocument: {
        type: 'object',
        description: 'سند صورت‌جلسه؛ همهٔ مقادیر از داده‌های ذخیره‌شده مشتق شده‌اند.',
        properties: {
          template_version: { type: 'string' },
          schema_version: { type: 'string' },
          language: { type: 'string', enum: ['fa'] },
          direction: { type: 'string', enum: ['rtl'] },
          classification: { type: 'string', enum: ['عمومی', 'داخلی', 'محرمانه'] },
          document_no: { type: 'string', description: 'شناسهٔ ASCII برای نام فایل' },
          document_no_fa: { type: 'string', description: 'همان شناسه با ارقام فارسی' },
          subject: { type: 'string' },
          calendar_available: { type: 'boolean' },
          dates: { type: 'object' },
          roster: { type: 'object' },
          audio: { type: 'object' },
          agenda: { type: 'array', items: { type: 'object' } },
          summary: { type: 'string' },
          summary_source: { type: 'string', enum: ['model', 'extractive'] },
          key_points: { type: 'array', items: { type: 'object' } },
          decisions: { type: 'array', items: { type: 'object' } },
          actions: { type: 'array', items: { type: 'object' } },
          risks: { type: 'array', items: { type: 'string' } },
          next: { type: 'object' },
          approval: { type: 'object' },
          appendix: { type: 'object' },
          qa: { type: 'array', items: { type: 'string' } },
          footnotes: { type: 'array', items: { type: 'string' } },
        },
      },
      ExportCreate: {
        type: 'object',
        required: ['format'],
        properties: {
          format: {
            type: 'string',
            enum: ['txt', 'markdown', 'md', 'json', 'srt', 'vtt', 'csv', 'minutes', 'html', 'docx', 'zip'],
            description:
              'minutes = صورت‌جلسه Markdown، html = نسخهٔ چاپی A4 راست‌به‌چپ (برای Save as PDF در مرورگر)، ' +
              'docx = سند OOXML، zip = بستهٔ کامل با manifest. PDF سمت سرور تولید نمی‌شود.',
          },
          redact: { type: 'boolean', description: 'نسخه خروجی بدون نام مشارکت‌کنندگان؛ متن اصلی تغییر نمی‌کند' },
        },
      },
      ExportMeta: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          format: { type: 'string' },
          filename: { type: 'string' },
          content_type: { type: 'string' },
          bytes: { type: 'integer' },
          checksum_sha256: { type: 'string' },
          encoding: { type: 'string', enum: ['utf8', 'base64'], description: 'base64 برای docx/zip' },
          redacted: { type: 'boolean' },
          download_url: { type: 'string' },
        },
      },
      AskRequest: {
        type: 'object',
        required: ['question'],
        properties: { question: { type: 'string' }, scope: { type: 'string', enum: ['meeting', 'workspace'] } },
      },
      ProviderTest: {
        type: 'object',
        required: ['base_url'],
        properties: {
          label: { type: 'string' },
          base_url: { type: 'string', format: 'uri' },
          api_key: { type: 'string', description: 'هرگز در پاسخ بازنشر نمی‌شود' },
          model: { type: 'string' },
          allow_network: { type: 'boolean' },
          allow_local_endpoints: { type: 'boolean' },
        },
      },
    },
  },
} as const;
