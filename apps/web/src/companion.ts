/**
 * Optional bridge between the browser's local minute and the companion API on this machine.
 *
 * Why this exists: an approval clicked in `MinutesPanel` used to live only in `localStorage`, so the
 * audited path (`POST /v1/meetings/{id}/minutes/approval`, which is what the phone and the operator
 * console use) never saw it. This module lets the user *explicitly* mirror the human minute fields
 * and the two signatures into the companion, so the audit trail and the revision lock apply to web
 * work too.
 *
 * Deliberate limits, all asserted in `apps/web/test/web.test.mjs`:
 * - loopback only. The app's promise is local-first, so a base URL pointing at another host is
 *   refused before any request is made.
 * - nothing is sent automatically: every entry point here is called from a click handler.
 * - a revision conflict is reported, never resolved by force. `expected_revision` comes from the last
 *   successful sync, and a 409 tells the user to read the companion first.
 * - the token never appears in a returned message, so it cannot leak into the UI or a log line.
 */
import type { MinutesDraft } from './store.js';

export const COMPANION_TARGET_KEY = 'meeting-intel:companion:v1';
export const COMPANION_LINKS_KEY = 'meeting-intel:companion-links:v1';
export const DEFAULT_COMPANION_BASE = 'http://127.0.0.1:8787';

/** Hosts that are this machine. Anything else is refused (`companionProblem`). */
export const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '::1', '[::1]'];

export interface CompanionTarget {
  base: string;
  token: string;
}

/** What we remember about one mirrored meeting. */
export interface CompanionLink {
  meetingId: string;
  revision: number;
  syncedAt: string;
}

export interface MeetingMeta {
  /** Local record id — used as the key of the link map, not sent. */
  localId: string;
  title: string;
  startedAt?: string | null;
  timezone?: string | null;
  notes?: string | null;
}

export type PushStage = 'blocked' | 'offline' | 'create' | 'minutes' | 'approval' | 'done';

export interface PushOutcome {
  ok: boolean;
  stage: PushStage;
  /** HTTP status; 0 means no response (offline, blocked). */
  status: number;
  code: string;
  message: string;
  meetingId?: string;
  revision?: number;
  serverRevision?: number;
}

/* ------------------------------------------------------------------ guard ----- */

/** Persian reason this base URL is unusable, or `null` when the request may go out. */
export function companionProblem(base: string): string | null {
  const raw = (base || '').trim();
  if (!raw) return 'نشانی همراه خالی است.';
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'نشانی همراه معتبر نیست (مثال: http://127.0.0.1:8787).';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return 'همراه فقط از http یا https پشتیبانی می‌کند.';
  }
  const host = url.hostname.toLowerCase();
  if (!LOOPBACK_HOSTS.includes(host)) {
    return 'این برنامه محلی‌محور است: فقط loopback (127.0.0.1 یا localhost) پذیرفته می‌شود و به رایانهٔ دیگری ارسال نمی‌کند.';
  }
  return null;
}

/* ---------------------------------------------------------------- storage ----- */

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadCompanionTarget(): CompanionTarget | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(COMPANION_TARGET_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CompanionTarget>;
    const base = typeof parsed.base === 'string' ? parsed.base.trim() : '';
    if (!base || companionProblem(base)) return null;
    return { base, token: typeof parsed.token === 'string' ? parsed.token : '' };
  } catch {
    return null;
  }
}

export function saveCompanionTarget(target: CompanionTarget | null): void {
  const store = storage();
  if (!store) return;
  if (!target || !target.base.trim()) {
    store.removeItem(COMPANION_TARGET_KEY);
    return;
  }
  store.setItem(
    COMPANION_TARGET_KEY,
    JSON.stringify({ base: target.base.trim(), token: target.token }),
  );
}

function readLinks(): Record<string, CompanionLink> {
  const store = storage();
  if (!store) return {};
  try {
    const parsed = JSON.parse(store.getItem(COMPANION_LINKS_KEY) || '{}') as Record<string, CompanionLink>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function linkFor(localId: string): CompanionLink | null {
  const link = readLinks()[localId];
  return link && typeof link.meetingId === 'string' ? link : null;
}

export function forgetLink(localId: string): void {
  const store = storage();
  if (!store) return;
  const links = readLinks();
  delete links[localId];
  store.setItem(COMPANION_LINKS_KEY, JSON.stringify(links));
}

function saveLink(localId: string, link: CompanionLink): void {
  const store = storage();
  if (!store) return;
  const links = readLinks();
  links[localId] = link;
  store.setItem(COMPANION_LINKS_KEY, JSON.stringify(links));
}

/* ----------------------------------------------------------------- bodies ----- */

const clip = (value: string, max: number) => (value.length > max ? value.slice(0, max) : value);

/** Trim, drop blanks and respect the schema's maxItems, so the companion never answers 400. */
function names(values: string[] | undefined, maxItems: number, maxLength: number): string[] {
  return (values ?? [])
    .map((value) => (value || '').trim())
    .filter(Boolean)
    .slice(0, maxItems)
    .map((value) => clip(value, maxLength));
}

function texts(values: string[] | undefined, maxItems: number, maxLength: number): string[] {
  return names(values, maxItems, maxLength);
}

function optional(value: string | undefined | null, maxLength: number): string | null {
  const trimmed = (value || '').trim();
  return trimmed ? clip(trimmed, maxLength) : null;
}

/**
 * The `MinutesDraftInput` body. `approved_*` is absent on purpose: the companion rejects it in a
 * draft body, and signatures travel through the approval endpoint where they are audited.
 */
export function minutesPushBody(draft: MinutesDraft): Record<string, unknown> {
  return {
    chair: optional(draft.chair, 120),
    secretary: optional(draft.secretary, 120),
    location: optional(draft.location, 200),
    classification: draft.classification === 'عمومی' || draft.classification === 'محرمانه' ? draft.classification : 'داخلی',
    summary: optional(draft.summary, 4000),
    agenda: texts(draft.agenda, 30, 500),
    decisions: texts(draft.decisions, 50, 500),
    risks: texts(draft.risks, 30, 500),
    present: names(draft.present, 40, 120),
    absent: names(draft.absent, 40, 120),
    next_topic: optional(draft.nextTopic, 300),
    next_at: optional(draft.nextAt, 40),
  };
}

/** Signatures typed in the panel, in the order the companion expects (chair first). */
export function approvalBodies(draft: MinutesDraft): { actor_role: 'chair' | 'secretary'; actor_name: string }[] {
  const out: { actor_role: 'chair' | 'secretary'; actor_name: string }[] = [];
  const chair = optional(draft.approval?.chair, 120);
  const secretary = optional(draft.approval?.secretary, 120);
  if (chair) out.push({ actor_role: 'chair', actor_name: chair });
  if (secretary) out.push({ actor_role: 'secretary', actor_name: secretary });
  return out;
}

// `MeetingCreate` carries title/started_at/timezone/language/notes/participants — nothing else.
// It has no ended_at and no location: `location` belongs to the minutes draft, and the end instant is
// derived from the recorded duration, so inventing either here would be a silently dropped key.
function meetingCreateBody(meta: MeetingMeta, draft: MinutesDraft): Record<string, unknown> {
  const body: Record<string, unknown> = { title: clip(meta.title.trim() || 'جلسهٔ ضبط‌شده در وب', 200) };
  const notes = optional(meta.notes, 4000);
  if (notes) body.notes = notes;
  if (meta.startedAt) body.started_at = meta.startedAt;
  if (meta.timezone) body.timezone = meta.timezone;
  body.language = 'fa';
  // Section ۲ needs a roster to exist server-side before the draft can correct it.
  body.participants = names(draft.present, 40, 120).map((display_name) => ({ display_name, role: null }));
  return body;
}

/* ---------------------------------------------------------------- request ----- */

type FetchLike = (input: string, init?: Record<string, unknown>) => Promise<{
  status: number;
  json: () => Promise<Record<string, unknown> | null>;
}>;

interface Responseish {
  status: number;
  body: Record<string, unknown> | null;
}

async function call(
  target: CompanionTarget,
  path: string,
  init: Record<string, unknown>,
  fetchImpl: FetchLike,
): Promise<Responseish> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (target.token) headers.authorization = 'Bearer ' + target.token;
  const res = await fetchImpl(target.base.replace(/\/$/, '') + path, { ...init, headers });
  let body: Record<string, unknown> | null = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

function errorCode(body: Responseish['body'], fallback: string): string {
  const err = body && typeof body === 'object' ? (body as { error?: { code?: string } }).error : undefined;
  return err && typeof err.code === 'string' ? err.code : fallback;
}

function serverRevision(body: Responseish['body']): number | undefined {
  const err = body && typeof body === 'object' ? (body as { error?: { details?: { current_revision?: number } } }).error : undefined;
  const value = err?.details?.current_revision;
  return typeof value === 'number' ? value : undefined;
}

function draftRevision(body: Record<string, unknown> | null): number | undefined {
  const draft = body && typeof body === 'object' ? (body as { draft?: { revision?: number } }).draft : undefined;
  return draft && typeof draft.revision === 'number' ? draft.revision : undefined;
}

const OFFLINE: PushOutcome = {
  ok: false,
  stage: 'offline',
  status: 0,
  code: 'COMPANION_OFFLINE',
  message: 'همراه محلی در دسترس نیست. سرویس را با npm run dev:api بالا بیاورید.',
};

/**
 * Mirror the human minute and its signatures into the companion.
 * Returns a Persian, user-presentable outcome; it never throws and never carries the token.
 */
export async function pushMinutes(
  meta: MeetingMeta,
  draft: MinutesDraft,
  target: CompanionTarget,
  fetchImpl: FetchLike = (input, init) => fetch(input, init as RequestInit),
): Promise<PushOutcome> {
  const problem = companionProblem(target.base);
  if (problem) return { ok: false, stage: 'blocked', status: 0, code: 'COMPANION_NOT_LOOPBACK', message: problem };

  let link = linkFor(meta.localId);
  let offline = false;

  if (!link) {
    let res: Responseish;
    try {
      res = await call(target, '/v1/meetings', { method: 'POST', body: JSON.stringify(meetingCreateBody(meta, draft)) }, fetchImpl);
    } catch {
      offline = true;
      res = { status: 0, body: null };
    }
    if (offline) return OFFLINE;
    const created = res.body && typeof res.body === 'object' ? (res.body as { meeting?: { id?: string } }).meeting : undefined;
    if (res.status < 200 || res.status > 299 || !created || typeof created.id !== 'string') {
      return {
        ok: false,
        stage: 'create',
        status: res.status,
        code: errorCode(res.body, 'MEETING_CREATE_FAILED'),
        message: 'ساخت جلسه در همراه ناموفق بود؛ چیزی ارسال نشده است.',
      };
    }
    link = { meetingId: created.id, revision: 0, syncedAt: new Date().toISOString() };
    saveLink(meta.localId, link);
  }

  const minutesRes = await send(
    target,
    `/v1/meetings/${encodeURIComponent(link.meetingId)}/minutes`,
    { method: 'PUT', body: JSON.stringify({ ...minutesPushBody(draft), expected_revision: link.revision }) },
    fetchImpl,
  );
  if (minutesRes.offline) return OFFLINE;
  if (minutesRes.res.status === 409) {
    return {
      ok: false,
      stage: 'minutes',
      status: 409,
      code: 'REVISION_CONFLICT',
      serverRevision: serverRevision(minutesRes.res.body),
      meetingId: link.meetingId,
      revision: link.revision,
      message: 'نسخهٔ همراه جدیدتر است؛ پیش‌نویس فرستاده نشد. ابتدا «خواندن از همراه» را بزنید و سپس دوباره ارسال کنید.',
    };
  }
  if (minutesRes.res.status < 200 || minutesRes.res.status > 299) {
    return {
      ok: false,
      stage: 'minutes',
      status: minutesRes.res.status,
      code: errorCode(minutesRes.res.body, 'MINUTES_WRITE_FAILED'),
      meetingId: link.meetingId,
      revision: link.revision,
      message: 'ذخیرهٔ پیش‌نویس در همراه رد شد.',
    };
  }
  let revision = draftRevision(minutesRes.res.body) ?? link.revision;

  const approvals = approvalBodies(draft);
  const presentCount = names(draft.present, 40, 120).length;
  if (approvals.length && presentCount === 0) {
    return {
      ok: false,
      stage: 'approval',
      status: 0,
      code: 'APPROVAL_NEEDS_ATTENDANCE',
      meetingId: link.meetingId,
      revision,
      message: 'پیش‌نویس ارسال شد، اما امضا نه: همراه بدون هیچ حاضر تأییدشده‌ای امضا را نمی‌پذیرد. فهرست حاضرین را کامل کنید.',
    };
  }

  for (const approval of approvals) {
    const res = await send(
      target,
      `/v1/meetings/${encodeURIComponent(link.meetingId)}/minutes/approval`,
      { method: 'POST', body: JSON.stringify({ ...approval, expected_revision: revision }) },
      fetchImpl,
    );
    if (res.offline) return { ...OFFLINE, meetingId: link.meetingId, revision };
    if (res.res.status < 200 || res.res.status > 299) {
      return {
        ok: false,
        stage: 'approval',
        status: res.res.status,
        code: errorCode(res.res.body, 'APPROVAL_FAILED'),
        meetingId: link.meetingId,
        revision,
        message: 'امضا در همراه ثبت نشد (' + (approval.actor_role === 'chair' ? 'رئیس جلسه' : 'دبیر جلسه') + ').',
      };
    }
    revision = draftRevision(res.res.body) ?? revision;
  }

  saveLink(meta.localId, { meetingId: link.meetingId, revision, syncedAt: new Date().toISOString() });
  return {
    ok: true,
    stage: 'done',
    status: 200,
    code: approvals.length ? 'MINUTES_AND_SIGNATURES_SYNCED' : 'MINUTES_SYNCED',
    meetingId: link.meetingId,
    revision,
    message: approvals.length
      ? 'پیش‌نویس و ' + approvals.length + ' امضا در همراه ثبت شد (ممیزی‌شده).'
      : 'پیش‌نویس در همراه ثبت شد؛ امضایی برای ارسال نبود.',
  };
}

async function send(
  target: CompanionTarget,
  path: string,
  init: Record<string, unknown>,
  fetchImpl: FetchLike,
): Promise<{ offline: boolean; res: Responseish }> {
  try {
    return { offline: false, res: await call(target, path, init, fetchImpl) };
  } catch {
    return { offline: true, res: { status: 0, body: null } };
  }
}

/** Read the companion's copy so the user can compare before overwriting. */
export async function readMinutes(
  meta: MeetingMeta,
  target: CompanionTarget,
  fetchImpl: FetchLike = (input, init) => fetch(input, init as RequestInit),
): Promise<{ outcome: PushOutcome; draft: Record<string, unknown> | null }> {
  const problem = companionProblem(target.base);
  if (problem) {
    return { outcome: { ok: false, stage: 'blocked', status: 0, code: 'COMPANION_NOT_LOOPBACK', message: problem }, draft: null };
  }
  const link = linkFor(meta.localId);
  if (!link) {
    return {
      outcome: {
        ok: false,
        stage: 'create',
        status: 0,
        code: 'COMPANION_NOT_LINKED',
        message: 'این جلسه هنوز به همراه ارسال نشده است؛ اول «ارسال» را بزنید.',
      },
      draft: null,
    };
  }
  const res = await send(target, `/v1/meetings/${encodeURIComponent(link.meetingId)}/minutes`, { method: 'GET' }, fetchImpl);
  if (res.offline) return { outcome: { ...OFFLINE, meetingId: link.meetingId }, draft: null };
  if (res.res.status < 200 || res.res.status > 299) {
    return {
      outcome: {
        ok: false,
        stage: 'minutes',
        status: res.res.status,
        code: errorCode(res.res.body, 'MINUTES_READ_FAILED'),
        meetingId: link.meetingId,
        message: 'خواندن صورت‌جلسه از همراه ناموفق بود.',
      },
      draft: null,
    };
  }
  const body = res.res.body as { draft?: Record<string, unknown> } | null;
  const draft = body && body.draft && typeof body.draft === 'object' ? body.draft : null;
  const revision = draft && typeof draft.revision === 'number' ? draft.revision : link.revision;
  saveLink(meta.localId, { meetingId: link.meetingId, revision, syncedAt: new Date().toISOString() });
  return {
    outcome: {
      ok: true,
      stage: 'done',
      status: 200,
      code: 'MINUTES_READ',
      meetingId: link.meetingId,
      revision,
      message: 'نسخهٔ همراه خوانده شد (نسخهٔ ' + revision + ').',
    },
    draft,
  };
}

/** Liveness check for the settings row: reports reachability, never a secret. */
export async function pingCompanion(
  target: CompanionTarget,
  fetchImpl: FetchLike = (input, init) => fetch(input, init as RequestInit),
): Promise<PushOutcome> {
  const problem = companionProblem(target.base);
  if (problem) return { ok: false, stage: 'blocked', status: 0, code: 'COMPANION_NOT_LOOPBACK', message: problem };
  const res = await send(target, '/healthz', { method: 'GET' }, fetchImpl);
  if (res.offline) return OFFLINE;
  if (res.res.status < 200 || res.res.status > 299) {
    return {
      ok: false,
      stage: 'offline',
      status: res.res.status,
      code: errorCode(res.res.body, 'HEALTH_FAILED'),
      message: 'همراه پاسخ داد ولی سالم نیست.',
    };
  }
  return { ok: true, stage: 'done', status: res.res.status, code: 'COMPANION_ONLINE', message: 'همراه محلی در دسترس است.' };
}
