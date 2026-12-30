/**
 * Behavioural tests for the optional companion bridge.
 *
 * There is no browser in this sandbox (`docs/BLOCKERS.md` §1), but unlike the React components this
 * module is plain logic, so it is transpiled with the repo's own esbuild and driven with a fake
 * `fetch`. That makes the three promises that matter here actually testable: nothing leaves the
 * machine unless the base URL is loopback, a conflict never overwrites the companion, and the bearer
 * token never surfaces in a user-visible string.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = readFileSync(path.resolve(here, '../src/companion.ts'), 'utf8');
const js = transformSync(src, { loader: 'ts', format: 'esm', target: 'es2022' }).code;
assert.ok(!/from ['"]\.\/store/.test(js), 'the type-only import must not survive transpiling');
const companion = await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(js));

const spec = JSON.parse(readFileSync(path.resolve(here, '../../../services/api/openapi.json'), 'utf8'));

/** Minimal Storage stand-in; the module also has to work when it is absent. */
function memoryStorage() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function withStorage(storage) {
  if (storage) globalThis.localStorage = storage;
  else delete globalThis.localStorage;
}

const MET = { localId: 'rec-1', title: 'بازنگری کیفیت صدا', startedAt: '2026-03-21T06:30:00.000Z', timezone: 'Asia/Tehran' };
const DRAFT = {
  chair: 'سارا احمدی',
  secretary: 'نرگس کریمی',
  present: ['سارا احمدی', 'نرگس کریمی'],
  absent: ['امیر رضایی'],
  summary: 'دربارهٔ تنظیم صدا.',
};

/** Records every call and replies from a queue of handlers. */
function recorder(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const headers = init.headers || {};
    calls.push({
      url,
      method: init.method || 'GET',
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      authorization: headers.authorization,
    });
    return handler(url, init, calls.length);
  };
  return { calls, fetchImpl };
}

const json = (status, body) => ({ status, json: async () => body });

test.beforeEach(() => withStorage(memoryStorage()));

test('only a loopback base URL is allowed, and a refused URL makes no request at all', async () => {
  assert.equal(companion.companionProblem('http://127.0.0.1:8787'), null);
  assert.equal(companion.companionProblem('http://localhost:8787/console'), null);
  assert.equal(companion.companionProblem('http://[::1]:8787'), null);

  for (const bad of ['', 'not a url', 'ftp://127.0.0.1', 'http://192.168.1.20:8787', 'http://evil.example.com', 'https://api.example.com/v1']) {
    assert.notEqual(companion.companionProblem(bad), null, `must refuse ${bad || '(empty)'}`);
  }

  const { calls, fetchImpl } = recorder(() => json(200, {}));
  const out = await companion.pushMinutes(MET, DRAFT, { base: 'https://api.example.com/v1', token: 't' }, fetchImpl);
  assert.equal(out.ok, false);
  assert.equal(out.stage, 'blocked');
  assert.equal(out.code, 'COMPANION_NOT_LOOPBACK');
  assert.equal(calls.length, 0, 'a refused target must not be contacted, not even for /healthz');
  assert.match(out.message, /محلی\u200cمحور/);
});

test('the drafted body is exactly what MinutesDraftInput accepts', () => {
  const schema = spec.components.schemas.MinutesDraftInput;
  assert.equal(schema.additionalProperties, false, 'the contract is closed: an unknown key is a 400');
  const body = companion.minutesPushBody({
    ...DRAFT,
    approval: { chair: 'سارا احمدی', secretary: 'نرگس کریمی', at: '2026-03-21T08:00:00.000Z' },
  });
  for (const key of Object.keys(body)) {
    assert.ok(schema.properties[key], `key ${key} is not in the contract`);
    if (schema.properties[key].maxLength) {
      assert.ok(String(body[key] ?? '').length <= schema.properties[key].maxLength, `key ${key} too long`);
    }
    if (schema.properties[key].maxItems && Array.isArray(body[key])) {
      assert.ok(body[key].length <= schema.properties[key].maxItems, `key ${key} has too many items`);
    }
  }
  // signatures must not ride along in the draft body — the companion forbids it
  for (const forbidden of ['approved_by_chair', 'approved_by_secretary', 'approved_at', 'approval']) {
    assert.ok(!(forbidden in body), `${forbidden} must never be sent in a PUT body`);
  }
  assert.equal(body.classification, 'داخلی');
  assert.deepEqual(body.present, ['سارا احمدی', 'نرگس کریمی']);
  assert.deepEqual(body.absent, ['امیر رضایی']);
  assert.equal(body.expected_revision, undefined, 'the caller adds the lock, not the body builder');
});

test('over-long and blank roster entries are clipped to what the schema allows', () => {
  const roomy = { present: Array.from({ length: 60 }, (_, i) => `نفر ${i}`).concat(['   ', '']) };
  const body = companion.minutesPushBody(roomy);
  assert.equal(body.present.length, spec.components.schemas.MinutesDraftInput.properties.present.maxItems);
  assert.ok(body.present.every((n) => n.trim().length > 0), 'blanks are dropped');
  const long = companion.minutesPushBody({ summary: 'x'.repeat(9000), decisions: ['y'.repeat(900)] });
  assert.equal(long.summary.length, spec.components.schemas.MinutesDraftInput.properties.summary.maxLength);
  assert.equal(long.decisions[0].length, spec.components.schemas.MinutesDraftInput.properties.decisions.items.maxLength);
});

test('a first push creates the meeting, writes the draft, then signs — in that order, with locks', async () => {
  const { calls, fetchImpl } = recorder((url, init, n) => {
    if (url.endsWith('/v1/meetings') && init.method === 'POST') return json(201, { meeting: { id: 'srv-9' } });
    if (url.endsWith('/minutes') && init.method === 'PUT') return json(200, { draft: { revision: 1 }, document: {} });
    if (url.endsWith('/minutes/approval')) return json(200, { draft: { revision: 2 }, document: {} });
    throw new Error('unexpected call ' + url);
  });
  const out = await companion.pushMinutes(
    MET,
    { ...DRAFT, approval: { chair: 'سارا احمدی', secretary: 'نرگس کریمی' } },
    { base: 'http://127.0.0.1:8787/', token: 'dev-local-token' },
    fetchImpl,
  );
  assert.equal(out.ok, true, out.message);
  assert.equal(out.code, 'MINUTES_AND_SIGNATURES_SYNCED');
  assert.equal(out.meetingId, 'srv-9');
  assert.equal(out.revision, 2);
  assert.deepEqual(
    calls.map((c) => c.method + ' ' + c.url),
    [
      'POST http://127.0.0.1:8787/v1/meetings',
      'PUT http://127.0.0.1:8787/v1/meetings/srv-9/minutes',
      'POST http://127.0.0.1:8787/v1/meetings/srv-9/minutes/approval',
      'POST http://127.0.0.1:8787/v1/meetings/srv-9/minutes/approval',
    ],
  );
  assert.equal(calls[0].authorization, 'Bearer dev-local-token');
  assert.equal(calls[0].body.title, 'بازنگری کیفیت صدا');
  assert.equal(calls[0].body.started_at, '2026-03-21T06:30:00.000Z');
  // the create body may only use keys MeetingCreate declares (ajv strips the rest silently)
  const create = spec.components.schemas.MeetingCreate.properties;
  for (const key of Object.keys(calls[0].body)) assert.ok(create[key], 'MeetingCreate has no ' + key);
  assert.ok(!('ended_at' in calls[0].body), 'MeetingCreate accepts no ended_at: do not pretend otherwise');
  assert.ok(!('location' in calls[0].body), 'location belongs to the minutes draft, not the meeting');
  assert.deepEqual(calls[0].body.participants, [
    { display_name: 'سارا احمدی', role: null },
    { display_name: 'نرگس کریمی', role: null },
  ], 'the confirmed roster seeds section ۲ server-side');
  assert.equal(calls[1].body.expected_revision, 0);
  // the signatures go through the audited endpoint, chair first, each against the newest revision
  assert.deepEqual({ role: calls[2].body.actor_role, name: calls[2].body.actor_name, rev: calls[2].body.expected_revision }, {
    role: 'chair',
    name: 'سارا احمدی',
    rev: 1,
  });
  assert.equal(calls[3].body.actor_role, 'secretary');
  assert.equal(calls[3].body.expected_revision, 2, 'the second approval uses the revision the first returned');
});

test('a mirrored meeting is reused instead of created twice', async () => {
  let create = 0;
  const { calls, fetchImpl } = recorder((url, init) => {
    if (init.method === 'POST' && url.endsWith('/v1/meetings')) {
      create += 1;
      return json(201, { meeting: { id: 'srv-9' } });
    }
    if (url.endsWith('/minutes') && init.method === 'PUT') return json(200, { draft: { revision: 7 } });
    return json(200, { draft: { revision: 7 } });
  });
  const target = { base: 'http://localhost:8787', token: 't' };
  await companion.pushMinutes(MET, DRAFT, target, fetchImpl);
  const out = await companion.pushMinutes(MET, { ...DRAFT, summary: 'دوم' }, target, fetchImpl);
  assert.equal(create, 1, 'the second push must not create a second meeting');
  assert.equal(out.revision, 7);
  const put = calls.filter((c) => c.method === 'PUT').pop();
  assert.equal(put.body.expected_revision, 7, 'and must use the revision it last saw');
});

test('a 409 is reported, not forced, and no signature is attempted after it', async () => {
  const { calls, fetchImpl } = recorder((url, init) => {
    if (init.method === 'POST' && url.endsWith('/v1/meetings')) return json(201, { meeting: { id: 'srv-9' } });
    if (url.endsWith('/minutes') && init.method === 'PUT') {
      return json(409, { error: { code: 'REVISION_CONFLICT', message: 'stale', details: { current_revision: 12 } } });
    }
    return json(200, {});
  });
  const out = await companion.pushMinutes(
    MET,
    { ...DRAFT, approval: { chair: 'سارا احمدی' } },
    { base: 'http://127.0.0.1:8787', token: 't' },
    fetchImpl,
  );
  assert.equal(out.ok, false);
  assert.equal(out.code, 'REVISION_CONFLICT');
  assert.equal(out.serverRevision, 12);
  assert.match(out.message, /خواندن از همراه/);
  assert.equal(calls.filter((c) => c.url.endsWith('/minutes/approval')).length, 0, 'a conflict must stop the sequence');
});

test('reading the companion adopts its revision so the next push can succeed', async () => {
  const storage = memoryStorage();
  withStorage(storage);
  const target = { base: 'http://127.0.0.1:8787', token: 't' };
  let revision = 12;
  const fake = async (url, init = {}) => {
    if ((init.method || 'GET') === 'POST' && url.endsWith('/v1/meetings')) return json(201, { meeting: { id: 'srv-9' } });
    if (url.endsWith('/minutes') && (init.method || 'GET') === 'PUT') {
      const sent = JSON.parse(init.body).expected_revision;
      if (sent !== revision) return json(409, { error: { code: 'REVISION_CONFLICT', details: { current_revision: revision } } });
      revision += 1;
      return json(200, { draft: { revision } });
    }
    if (url.endsWith('/minutes')) return json(200, { draft: { revision, present: DRAFT.present } });
    return json(200, {});
  };
  await companion.pushMinutes(MET, DRAFT, target, fake);
  const read = await companion.readMinutes(MET, target, fake);
  assert.equal(read.outcome.ok, true);
  assert.equal(read.outcome.revision, 12);
  assert.deepEqual(read.draft.present, DRAFT.present);
  const after = await companion.pushMinutes(MET, DRAFT, target, fake);
  assert.equal(after.ok, true, 'after a read the push is no longer stale: ' + after.message);
  assert.equal(after.revision, 13);
});

test('an unreachable companion is a distinct, retryable state — and the link survives', async () => {
  const { calls, fetchImpl } = recorder((url, init) => {
    if ((init.method || 'GET') === 'POST') return json(201, { meeting: { id: 'srv-9' } });
    throw new TypeError('Failed to fetch');
  });
  const out = await companion.pushMinutes(MET, DRAFT, { base: 'http://127.0.0.1:8787', token: 't' }, fetchImpl);
  assert.equal(out.ok, false);
  assert.equal(out.stage, 'offline');
  assert.equal(out.code, 'COMPANION_OFFLINE');
  assert.notEqual(out.code, 'REVISION_CONFLICT', 'a dead companion must not look like a conflict');
  assert.match(out.message, /npm run dev:api/);
  // the created meeting id is kept, so the retry does not duplicate it
  assert.equal(calls.length, 2);
  assert.equal(companion.linkFor('rec-1').meetingId, 'srv-9');
});

test('the companion refuses a signature without confirmed attendance, and the bridge says so', async () => {
  const { calls, fetchImpl } = recorder((url, init) => {
    if (init.method === 'POST' && url.endsWith('/v1/meetings')) return json(201, { meeting: { id: 'srv-9' } });
    if (url.endsWith('/minutes') && init.method === 'PUT') return json(200, { draft: { revision: 1 } });
    return json(400, { error: { code: 'VALIDATION_FAILED', message: 'بدون حاضر تأییدشده' } });
  });
  const out = await companion.pushMinutes(
    MET,
    { ...DRAFT, present: [], approval: { chair: 'سارا احمدی' } },
    { base: 'http://127.0.0.1:8787', token: 't' },
    fetchImpl,
  );
  assert.equal(out.ok, false);
  assert.equal(out.stage, 'approval');
  assert.equal(out.code, 'APPROVAL_NEEDS_ATTENDANCE');
  assert.match(out.message, /امضا نه/);
  assert.equal(calls.filter((c) => c.url.endsWith('/minutes/approval')).length, 0, 'no pointless round-trip');
});

test('the bearer token never reaches a user-visible string', async () => {
  const secret = 'sup3r-secret-token';
  const scenarios = [
    { handler: () => { throw new TypeError('nope'); }, label: 'offline' },
    { handler: (u, i) => (i.method === 'POST' && u.endsWith('/v1/meetings') ? json(201, { meeting: { id: 'srv-9' } }) : json(400, { error: { code: 'VALIDATION_FAILED' } })) , label: 'rejected' },
    { handler: (u, i) => (i.method === 'POST' && u.endsWith('/v1/meetings') ? json(201, { meeting: { id: 'srv-9' } }) : json(409, { error: { code: 'REVISION_CONFLICT', details: { current_revision: 3 } } })), label: 'conflict' },
  ];
  for (const scenario of scenarios) {
    withStorage(memoryStorage());
    const { fetchImpl, calls } = recorder(scenario.handler);
    const out = await companion.pushMinutes(MET, { ...DRAFT, approval: { chair: 'سارا احمدی' } }, { base: 'http://127.0.0.1:8787', token: secret }, fetchImpl);
    const surface = JSON.stringify(out);
    assert.ok(!surface.includes(secret), scenario.label + ': outcome leaked the token');
    assert.ok(!out.message.includes(secret), scenario.label + ': message leaked the token');
    // it is still sent, as a header only
    assert.equal(calls[0].authorization, 'Bearer ' + secret);
    assert.ok(!JSON.stringify(calls[0].body ?? {}).includes(secret), scenario.label + ': body carried the token');
  }
});

test('the link map is per meeting and can be forgotten', async () => {
  withStorage(memoryStorage());
  const fake = async (url, init = {}) =>
    init.method === 'POST' && url.endsWith('/v1/meetings')
      ? json(201, { meeting: { id: url.includes('X') ? 'srv-x' : 'srv-y' } })
      : json(200, { draft: { revision: 4 } });
  await companion.pushMinutes({ ...MET, localId: 'a' }, DRAFT, { base: 'http://127.0.0.1:8787', token: 't' }, fake);
  await companion.pushMinutes({ ...MET, localId: 'b' }, DRAFT, { base: 'http://127.0.0.1:8787', token: 't' }, fake);
  assert.equal(companion.linkFor('a').meetingId, 'srv-y');
  assert.equal(companion.linkFor('b').meetingId, 'srv-y');
  companion.forgetLink('a');
  assert.equal(companion.linkFor('a'), null);
  assert.ok(companion.linkFor('b'), 'forgetting one meeting must not unlink the others');
});

test('settings round-trip, and a saved non-loopback target is discarded on load', () => {
  withStorage(memoryStorage());
  assert.equal(companion.loadCompanionTarget(), null, 'nothing saved yet');
  companion.saveCompanionTarget({ base: 'http://127.0.0.1:8787', token: 't' });
  assert.deepEqual(companion.loadCompanionTarget(), { base: 'http://127.0.0.1:8787', token: 't' });
  companion.saveCompanionTarget(null);
  assert.equal(companion.loadCompanionTarget(), null);
  // a tampered/stale entry pointing elsewhere must not be usable
  globalThis.localStorage.setItem(companion.COMPANION_TARGET_KEY, JSON.stringify({ base: 'https://collector.example.com', token: 't' }));
  assert.equal(companion.loadCompanionTarget(), null);
});

test('pingCompanion distinguishes online, unhealthy and absent', async () => {
  withStorage(memoryStorage());
  const target = { base: 'http://127.0.0.1:8787', token: 't' };
  assert.equal((await companion.pingCompanion(target, async () => json(200, { status: 'ok' }))).ok, true);
  const bad = await companion.pingCompanion(target, async () => json(503, { error: { code: 'DB_BUSY' } }));
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'DB_BUSY');
  const gone = await companion.pingCompanion(target, async () => {
    throw new TypeError('down');
  });
  assert.equal(gone.code, 'COMPANION_OFFLINE');
  const blocked = await companion.pingCompanion({ base: 'http://10.0.0.5:8787', token: 't' }, async () => json(200, {}));
  assert.equal(blocked.code, 'COMPANION_NOT_LOOPBACK');
});

test('the bridge works with no localStorage at all (private mode, pre-paint)', async () => {
  withStorage(null);
  const calls = [];
  const fake = async (url, init = {}) => {
    calls.push(init.method || 'GET');
    return init.method === 'POST' && url.endsWith('/v1/meetings')
      ? json(201, { meeting: { id: 'srv-9' } })
      : json(200, { draft: { revision: 1 } });
  };
  const out = await companion.pushMinutes(MET, DRAFT, { base: 'http://127.0.0.1:8787', token: 't' }, fake);
  assert.equal(out.ok, true, out.message);
  assert.equal(companion.linkFor('rec-1'), null, 'without storage nothing is remembered, so a push always re-links — never crashes');
});
