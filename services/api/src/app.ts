import Fastify, { type FastifyInstance } from 'fastify';
import { buildRouteCtx, type RouteCtx } from './context.js';
import { configFromEnv, type ApiConfig } from './config.js';
import { EventBus } from './events.js';
import { ApiFailure, isApiFailure, toApiError } from './errors.js';
import { makeDeps, type PipelineDeps } from './pipeline.js';
import { registerMeetingRoutes } from './routes/meetings.js';
import { registerOutputRoutes } from './routes/outputs.js';
import { registerPipelineRoutes } from './routes/pipeline.js';
import { registerSystemRoutes } from './routes/system.js';
import { JobRunner } from './runner.js';
import { createRateLimiter, extractBearer } from './security.js';
import { MemoryStore, type Principal } from './store.js';
import { consoleHtml } from './console.js';

export interface BuildOptions {
  config?: Partial<ApiConfig>;
  store?: MemoryStore;
  /** Fixed bearer token for the default workspace (integration tests / dev). */
  devToken?: string;
}

export interface BuiltApp {
  app: FastifyInstance;
  /** Collected via the onRoute hook: method + Fastify url pattern. */
  routes: Array<{ method: string; url: string }>;
  config: ApiConfig;
  store: MemoryStore;
  bus: EventBus;
  deps: PipelineDeps;
  runner: JobRunner;
  ctx: RouteCtx;
  principal: Principal;
  token: string;
}

const PREVIEW_ORIGIN_PATTERN = /^https:\/\/[a-z0-9-]+\.e2b\.app$/i;

export function isOriginAllowed(origin: string | undefined, config: ApiConfig): boolean {
  if (!origin) return true; // same-origin / non-browser client
  if (config.allowedOrigins.includes(origin)) return true;
  if (config.allowedOrigins.includes('*')) return true;
  try {
    const url = new URL(origin);
    const isLoopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
    if (isLoopback && (url.protocol === 'http:' || url.protocol === 'https:')) return true;
    if (config.allowRemoteBind && PREVIEW_ORIGIN_PATTERN.test(origin)) return true;
  } catch {
    return false;
  }
  return false;
}

export async function buildApp(options: BuildOptions = {}): Promise<BuiltApp> {
  const config: ApiConfig = { ...configFromEnv(), ...options.config };
  const store = options.store ?? new MemoryStore();

  let principal: Principal;
  let token: string;
  if (store.tokens.size > 0) {
    token = [...store.tokens.keys()][0];
    principal = store.tokens.get(token)!;
  } else {
    const created = store.createWorkspace(config.defaultWorkspaceName, {
      defaultMode: config.defaultMode,
      token: options.devToken ?? 'dev-local-token',
    });
    principal = created.principal;
    token = created.principal.token;
  }

  const bus = new EventBus();
  const deps = makeDeps(store, bus, config.jobTickMs);
  const runner = new JobRunner(deps);
  const limiter = createRateLimiter(config.rateLimit.windowMs, config.rateLimit.max);
  const ctx = buildRouteCtx({ config, store, bus, deps, runner, limiter });

  const app = Fastify({
    logger: config.logger ? { level: 'info' } : false,
    bodyLimit: config.maxBodyBytes,
    trustProxy: false,
    genReqId: () => `req_${randomId()}`,
  });

  const routes: Array<{ method: string; url: string }> = [];
  app.addHook('onRoute', (routeOptions) => {
    const methods = Array.isArray(routeOptions.method) ? routeOptions.method : [routeOptions.method];
    for (const method of methods) routes.push({ method: String(method).toUpperCase(), url: routeOptions.url });
  });

  // --- CORS + hardening headers ------------------------------------------
  app.addHook('onRequest', async (request, reply) => {
    const origin = request.headers.origin;
    if (origin && isOriginAllowed(origin, config)) {
      reply.header('access-control-allow-origin', origin);
      reply.header('vary', 'origin');
      reply.header('access-control-allow-methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      reply.header(
        'access-control-allow-headers',
        'authorization,content-type,idempotency-key,if-match,last-event-id'
      );
      reply.header('access-control-max-age', '600');
      reply.header('access-control-expose-headers', 'etag,x-next-cursor,x-checksum-sha256');
    }
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', 'no-referrer');
    reply.header(
      'content-security-policy',
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data:"
    );
    if (request.method === 'OPTIONS') {
      return reply.code(204).send();
    }
    return undefined;
  });

  // --- error contract -----------------------------------------------------
  app.setErrorHandler((error: unknown, request, reply) => {
    const err = error as Error & { code?: string; statusCode?: number; validation?: unknown };
    const requestId = request.id;
    if (isApiFailure(err)) {
      if (err.retryAfterSeconds) reply.header('retry-after', String(err.retryAfterSeconds));
      return reply.status(err.status).send({ error: toApiError(err, requestId) });
    }
    const statusCode = (err as { statusCode?: number }).statusCode ?? 500;
    if (err.code === 'FST_ERR_VALIDATION') {
      return reply.status(400).send({
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Request validation failed',
          retryable: false,
          request_id: requestId,
          details: (err as { validation?: unknown }).validation,
        },
      });
    }
    if (statusCode === 413) {
      return reply.status(413).send({
        error: {
          code: 'PAYLOAD_TOO_LARGE',
          message: 'Request body exceeds the configured limit',
          retryable: false,
          request_id: requestId,
          details: { max_body_bytes: config.maxBodyBytes },
        },
      });
    }
    if (statusCode === 404) {
      return reply.status(404).send({
        error: { code: 'NOT_FOUND', message: 'Route not found', retryable: false, request_id: requestId },
      });
    }
    if (statusCode === 405) {
      return reply.status(405).send({
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed', retryable: false, request_id: requestId },
      });
    }
    request.log?.error({ err }, 'unhandled error');
    return reply.status(500).send({ error: toApiError(err, requestId) });
  });

  app.setNotFoundHandler((request, reply) => {
    return reply.status(404).send({
      error: {
        code: 'NOT_FOUND',
        message: `Route ${request.method}:${request.url} not found`,
        retryable: false,
        request_id: request.id,
      },
    });
  });

  // --- unauthenticated surface -------------------------------------------
  app.get('/healthz', async () => ({
    ok: true,
    service: 'meeting-intel-api',
    api_version: config.apiVersion,
    time: new Date().toISOString(),
    durable_storage: false,
    event_cursor: bus.latestCursor(),
  }));

  app.get('/', async (_request, reply) => {
    reply.header('content-type', 'text/html; charset=utf-8');
    return reply.send(consoleHtml(config, token));
  });

  // --- authenticated /v1 surface -----------------------------------------
  await app.register(
    async (scope) => {
      scope.addHook('preHandler', async (request, reply) => {
        // The OpenAPI document is a public contract; it carries no user data.
        if (request.routeOptions?.url === '/v1/openapi.json') return undefined;
        const bearer = extractBearer(request.headers.authorization);
        if (!bearer) {
          throw new ApiFailure(
            'AUTH_REQUIRED',
            'Missing bearer token. Pair the client with this companion first.'
          );
        }
        const resolved = store.resolveToken(bearer);
        if (!resolved) throw new ApiFailure('AUTH_INVALID_TOKEN', 'Unknown or revoked token');
        request.principal = resolved;

        const verdict = limiter.check(resolved.workspace_id);
        reply.header('x-ratelimit-remaining', String(verdict.remaining));
        if (!verdict.allowed) {
          throw new ApiFailure('RATE_LIMITED', 'Too many requests for this workspace', {
            retryAfterSeconds: verdict.retryAfterSeconds,
          });
        }
        return undefined;
      });

      registerMeetingRoutes(scope, ctx);
      registerPipelineRoutes(scope, ctx);
      registerOutputRoutes(scope, ctx);
      registerSystemRoutes(scope, ctx);
    },
    { prefix: '/v1' }
  );

  await app.ready();
  return { app, config, store, bus, deps, runner, ctx, principal, token, routes };
}

function randomId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}
