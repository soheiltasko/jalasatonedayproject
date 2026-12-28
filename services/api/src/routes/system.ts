import type { FastifyInstance } from 'fastify';
import { DEFAULT_MODEL_MANIFESTS, OpenAiCompatibleAdapter, NetworkDisabledError, checkProviderEndpoint, maskSecret } from '@meeting-intel/ai-adapters';
import { ApiFailure } from '../errors.js';
import { DOMAIN_EVENT_TYPES, type DomainEventType } from '../events.js';
import { requirePrincipal } from '../security.js';
import type { RouteCtx } from '../context.js';
import { providerTestSchema } from '../schemas.js';
import { OPENAPI_SPEC } from '../openapi.js';

export function registerSystemRoutes(app: FastifyInstance, ctx: RouteCtx): void {
  const { store, bus, config } = ctx;

  app.get('/capabilities', async (request) => {
    const principal = requirePrincipal(request);
    const workspace = store.workspaces.get(principal.workspace_id);
    return {
      api_version: config.apiVersion,
      deployment: 'local-companion',
      workspace: { id: workspace?.id ?? null, locale: workspace?.locale ?? null, default_mode: workspace?.policy.defaultMode ?? null },
      bind: {
        host: config.host,
        loopback_only: config.host === '127.0.0.1' || config.host === 'localhost' || config.host === '::1',
        public_bind_allowed: config.allowRemoteBind,
      },
      transport: { sse: true, websocket: false, resumable_upload: true, idempotency_keys: true },
      storage: {
        engine: 'in-memory',
        durable: false,
        audio_blob_storage: false,
        note: 'The companion keeps transcripts and metadata in memory; browser IndexedDB and the desktop store are the durable owners of audio.',
      },
      audio: {
        capture: false,
        playback: false,
        decoding: false,
        reason: 'Sandbox has no audio hardware and no FFmpeg build; capture happens in apps/web (getUserMedia/getDisplayMedia) and apps/desktop (WASAPI).',
      },
      adapters: {
        stt: [{ id: ctx.deps.stt.id, is_mock: ctx.deps.stt.isMock }],
        llm: [{ id: ctx.deps.llm.id, is_mock: ctx.deps.llm.isMock }],
        cloud: { enabled: config.allowNetworkProviders, consent_required: true },
      },
      events: [...DOMAIN_EVENT_TYPES],
      limits: {
        max_body_bytes: config.maxBodyBytes,
        max_chunk_bytes: config.maxChunkBytes,
        rate_limit: config.rateLimit,
      },
      openapi: `/${config.apiVersion}/openapi.json`,
    };
  });

  app.get('/models', async (request) => {
    requirePrincipal(request);
    return {
      models: DEFAULT_MODEL_MANIFESTS.map((m) => ({
        ...m,
        status: 'requires_download',
        license_verified: m.hash !== 'pending-verification',
      })),
      builtin: [
        {
          id: ctx.deps.stt.id,
          version: '0.1.0',
          hash: 'n/a',
          license: 'MIT',
          backend: 'mock',
          size_bytes: 0,
          languages: ['fa', 'en'],
          min_ram_mb: 0,
          capabilities: { timestamps: true, diarization: false, streaming: false },
          status: 'available',
          is_mock: true,
        },
        {
          id: ctx.deps.llm.id,
          version: '0.1.0',
          hash: 'n/a',
          license: 'MIT',
          backend: 'mock',
          size_bytes: 0,
          languages: ['fa', 'en'],
          min_ram_mb: 0,
          capabilities: { timestamps: false, diarization: false, streaming: false },
          status: 'available',
          is_mock: true,
        },
      ],
      note: 'Real STT/LLM weights are never bundled; they are downloaded on demand and license/hash must be verified before commercial use.',
    };
  });

  app.get('/providers', async (request) => {
    const principal = requirePrincipal(request);
    return {
      providers: [...store.providers.values()]
        .filter((p) => p.workspace_id === principal.workspace_id)
        .map(({ secret_ref, ...rest}) => ({ ...rest, secret_stored: store.hasSecret(secret_ref) })),
    };
  });

  app.post('/providers/test', { schema: { body: providerTestSchema } }, async (request) => {
    const principal = requirePrincipal(request);
    const body = request.body as {
      label?: string;
      base_url: string;
      api_key?: string;
      model?: string;
      allow_network?: boolean;
      allow_local_endpoints?: boolean;
    };

    const check = checkProviderEndpoint(body.base_url, {
      allowLocalEndpoints: body.allow_local_endpoints === true,
      allowedPorts: body.allow_local_endpoints
        ? [80, 443, 8080, 8443, 11434, 1234]
        : undefined,
    });
    if (!check.valid) {
      store.auditEvent(principal, 'provider', 'provider.rejected', {
        blocked_by: check.blocked_by ?? 'UNKNOWN',
        hostname: check.hostname ?? 'invalid',
      });
      throw new ApiFailure('PROVIDER_UNSAFE_URL', check.reason ?? 'Provider endpoint rejected', {
        details: { blocked_by: check.blocked_by },
      });
    }

    const provider = store.storeProvider(principal, {
      label: body.label ?? new URL(body.base_url).hostname,
      base_url: body.base_url,
      api_key: body.api_key,
    });

    const wantsNetwork = body.allow_network === true;
    if (!wantsNetwork || !config.allowNetworkProviders) {
      const result = {
        ok: true,
        dry_run: true,
        reason: wantsNetwork
          ? 'Network providers are disabled for this service instance (MI_ALLOW_NETWORK=1 required).'
          : 'Validation-only: set allow_network=true to open a socket. No request was sent.',
        check: { hostname: check.hostname, port: check.port, scheme: check.scheme },
        provider_id: provider.id,
        last_check: provider.last_check,
      };
      return result;
    }

    let probe: { ok: boolean; models: string[]; error?: string };
    try {
      const adapter = new OpenAiCompatibleAdapter({
        baseUrl: body.base_url,
        apiKey: body.api_key,
        model: body.model,
        allowNetwork: true,
        allowLocalEndpoints: body.allow_local_endpoints,
      });
      probe = await adapter.probe();
    } catch (err) {
      if (err instanceof NetworkDisabledError) {
        throw new ApiFailure('PROVIDER_BLOCKED', err.message);
      }
      probe = { ok: false, models: [], error: (err as Error).message };
    }
    provider.last_check = {
      ok: probe.ok,
      reason: probe.error ?? `probe returned ${probe.models.length} models`,
      checked_at: new Date().toISOString(),
    };
    store.providers.set(provider.id, provider);
    if (!probe.ok) {
      throw new ApiFailure('PROVIDER_BLOCKED', probe.error ?? 'Probe failed', {
        details: { provider_id: provider.id },
      });
    }
    return {
      ok: true,
      dry_run: false,
      probe,
      provider_id: provider.id,
      masked_key: maskSecret(body.api_key),
      last_check: provider.last_check,
    };
  });

  app.get('/events', async (request, reply) => {
    const principal = requirePrincipal(request);
    const query = request.query as { types?: string; meeting_id?: string };
    const headerCursor = Number(request.headers['last-event-id'] ?? NaN);
    const types = query.types
      ? (query.types.split(',').map((t) => t.trim()) as DomainEventType[]).filter((t) =>
          (DOMAIN_EVENT_TYPES as readonly string[]).includes(t)
        )
      : undefined;
    for (const t of types ?? []) {
      if (!(DOMAIN_EVENT_TYPES as readonly string[]).includes(t)) {
        throw new ApiFailure('VALIDATION_FAILED', `Unknown event type ${t}`, { details: { allowed: DOMAIN_EVENT_TYPES } });
      }
    }
    if (query.meeting_id && !store.getMeeting(principal, query.meeting_id)) {
      throw new ApiFailure('NOT_FOUND', 'Meeting not found in this workspace');
    }
    return bus.openStream(reply, {
      types,
      meetingId: query.meeting_id,
      lastEventId: Number.isFinite(headerCursor) ? headerCursor : undefined,
    });
  });

  app.get('/events/replay', async (request) => {
    requirePrincipal(request);
    const query = request.query as { cursor?: string; types?: string; meeting_id?: string; limit?: string };
    const cursor = Number(query.cursor ?? 0) || 0;
    const types = query.types
      ? (query.types.split(',').map((t) => t.trim()) as DomainEventType[])
      : undefined;
    const limit = Math.min(500, Number(query.limit ?? 100) || 100);
    const events = bus.since(cursor, { types, meetingId: query.meeting_id });
    return {
      cursor: bus.latestCursor(),
      oldest_available: events.length ? events[0].id - 1 : cursor,
      returned: Math.min(events.length, limit),
      events: events.slice(-limit),
    };
  });

  app.get('/audit', async (request) => {
    const principal = requirePrincipal(request);
    const query = request.query as { entity_id?: string; limit?: string };
    const limit = Math.min(1000, Number(query.limit ?? 100) || 100);
    const items = store.audit
      .filter((a) => a.workspace_id === principal.workspace_id)
      .filter((a) => (query.entity_id ? a.entity_id === query.entity_id : true));
    return { items: items.slice(-limit).reverse(), total: items.length };
  });

  app.get('/openapi.json', async (_request, reply) => {
    reply.header('content-type', 'application/json; charset=utf-8');
    return OPENAPI_SPEC;
  });

  app.get('/stats', async (request) => {
    const principal = requirePrincipal(request);
    const meetings = [...store.meetings.values()].filter(
      (m) => m.workspace_id === principal.workspace_id && !store.tombstones.has(m.id)
    );
    return {
      meetings: meetings.length,
      by_status: meetings.reduce<Record<string, number>>((acc, m) => {
        acc[m.status] = (acc[m.status] ?? 0) + 1;
        return acc;
      }, {}),
      tracks: store.tracks.size,
      chunks: store.chunks.size,
      segments: store.segments.size,
      revisions: store.revisions.size,
      artifacts: store.artifacts.size,
      action_items: store.actionItems.size,
      jobs: store.jobs.size,
      exports: store.exports.size,
      event_cursor: bus.latestCursor(),
      audit_events: store.audit.length,
    };
  });
}
