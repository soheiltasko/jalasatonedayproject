import type { FastifyRequest } from 'fastify';
import type { Principal } from './store.js';

declare module 'fastify' {
  interface FastifyRequest {
    principal?: Principal;
  }
}

export function requirePrincipal(request: FastifyRequest): Principal {
  if (!request.principal) {
    // The preHandler always sets this; defensive guard for route ordering bugs.
    throw new Error('principal missing — auth hook not applied');
  }
  return request.principal;
}

/** Bearer token -> workspace principal (Section 9: auth + workspace isolation). */
export function extractBearer(header: string | undefined): string | null {
  if (!header) return null;
  const [scheme, value] = header.split(/\s+/);
  if (!scheme || scheme.toLowerCase() !== 'bearer' || !value) return null;
  return value.trim();
}

export interface RateLimiter {
  check(key: string): { allowed: boolean; retryAfterSeconds: number; remaining: number };
  reset(): void;
}

/** Fixed-window limiter; 429 with a jittered Retry-After (Section 9 error rules). */
export function createRateLimiter(windowMs: number, max: number): RateLimiter {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return {
    check(key: string) {
      const now = Date.now();
      const bucket = buckets.get(key);
      if (!bucket || bucket.resetAt <= now) {
        buckets.set(key, { count: 1, resetAt: now + windowMs });
        return { allowed: true, retryAfterSeconds: 0, remaining: max - 1 };
      }
      bucket.count += 1;
      if (bucket.count > max) {
        const jitter = 0.8 + Math.random() * 0.4;
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil(((bucket.resetAt - now) / 1000) * jitter)),
          remaining: 0,
        };
      }
      return { allowed: true, retryAfterSeconds: 0, remaining: max - bucket.count };
    },
    reset() {
      buckets.clear();
    },
  };
}
