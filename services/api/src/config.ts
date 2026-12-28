import type { ProcessingMode } from '@meeting-intel/contracts';

export interface ApiConfig {
  /** Version of the API contract; routes are mounted under /v1. */
  apiVersion: string;
  /** Absolute body size limit for the HTTP server (bytes). */
  maxBodyBytes: number;
  /** Per-chunk payload limit (bytes) -> 413 PAYLOAD_TOO_LARGE. */
  maxChunkBytes: number;
  /** Sliding-window rate limit per principal. */
  rateLimit: { windowMs: number; max: number };
  /**
   * Local-first companion binds loopback only unless `allowRemoteBind` is set
   * explicitly (Section 4: "عدم bind عمومی").
   */
  host: string;
  port: number;
  allowRemoteBind: boolean;
  /** Extra allowed browser origins for the loopback companion. */
  allowedOrigins: string[];
  /** Job scheduling granularity; 0 makes integration tests synchronous-fast. */
  jobTickMs: number;
  /** Emit verbose Fastify logs. */
  logger: boolean;
  defaultMode: ProcessingMode;
  defaultWorkspaceName: string;
  /**
   * Provider calls (STT/LLM) are disabled unless this is true, so no paid API
   * is ever reached without an explicit operator decision (Section 16).
   */
  allowNetworkProviders: boolean;
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const num = (v: string | undefined, d: number): number => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : d;
  };
  return {
    apiVersion: 'v1',
    maxBodyBytes: num(env.MI_MAX_BODY_BYTES, 8 * 1024 * 1024),
    maxChunkBytes: num(env.MI_MAX_CHUNK_BYTES, 4 * 1024 * 1024),
    rateLimit: {
      windowMs: num(env.MI_RATE_WINDOW_MS, 10_000),
      max: num(env.MI_RATE_MAX, 240),
    },
    host: env.MI_HOST ?? '127.0.0.1',
    port: num(env.MI_PORT, 8787),
    allowRemoteBind: env.MI_ALLOW_REMOTE === '1',
    allowedOrigins: (env.MI_ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    jobTickMs: Number(env.MI_JOB_TICK_MS ?? 0),
    logger: env.MI_LOG === '1',
    defaultMode: (env.MI_DEFAULT_MODE as ProcessingMode) ?? 'local',
    defaultWorkspaceName: env.MI_WORKSPACE_NAME ?? 'Local Workspace',
    allowNetworkProviders: env.MI_ALLOW_NETWORK === '1',
  };
}
