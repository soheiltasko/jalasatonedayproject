import type { ApiError } from '@meeting-intel/contracts';

export type ApiErrorCode =
  | 'AUTH_REQUIRED'
  | 'AUTH_INVALID_TOKEN'
  | 'VALIDATION_FAILED'
  | 'NOT_FOUND'
  | 'METHOD_NOT_ALLOWED'
  | 'REVISION_CONFLICT'
  | 'CHUNK_CONFLICT'
  | 'STATE_TRANSITION_INVALID'
  | 'JOB_ALREADY_ACTIVE'
  | 'JOB_NOT_RETRYABLE'
  | 'CONSENT_REQUIRED'
  | 'ARTIFACT_NEEDS_REVIEW'
  | 'EVIDENCE_INVALID'
  | 'PRECONDITION_REQUIRED'
  | 'PAYLOAD_TOO_LARGE'
  | 'RATE_LIMITED'
  | 'PROVIDER_BLOCKED'
  | 'PROVIDER_UNSAFE_URL'
  | 'EXPORT_FORMAT_INVALID'
  | 'INTERNAL_ERROR';

const DEFAULT_STATUS: Record<ApiErrorCode, number> = {
  AUTH_REQUIRED: 401,
  AUTH_INVALID_TOKEN: 401,
  VALIDATION_FAILED: 400,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  REVISION_CONFLICT: 409,
  CHUNK_CONFLICT: 409,
  STATE_TRANSITION_INVALID: 409,
  JOB_ALREADY_ACTIVE: 409,
  JOB_NOT_RETRYABLE: 409,
  CONSENT_REQUIRED: 403,
  ARTIFACT_NEEDS_REVIEW: 409,
  EVIDENCE_INVALID: 422,
  PRECONDITION_REQUIRED: 428,
  PAYLOAD_TOO_LARGE: 413,
  RATE_LIMITED: 429,
  PROVIDER_BLOCKED: 502,
  PROVIDER_UNSAFE_URL: 400,
  EXPORT_FORMAT_INVALID: 400,
  INTERNAL_ERROR: 500,
};

const RETRYABLE: ReadonlySet<ApiErrorCode> = new Set([
  'RATE_LIMITED',
  'PROVIDER_BLOCKED',
  'INTERNAL_ERROR',
]);

/** Domain error carrying an OpenAPI-compatible error body. */
export class ApiFailure extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;
  readonly retryable: boolean;
  readonly details?: unknown;
  readonly retryAfterSeconds?: number;

  constructor(
    code: ApiErrorCode,
    message: string,
    opts: { details?: unknown; retryAfterSeconds?: number } = {}
  ) {
    super(message);
    this.name = 'ApiFailure';
    this.code = code;
    this.status = DEFAULT_STATUS[code];
    this.retryable = RETRYABLE.has(code);
    this.details = opts.details;
    this.retryAfterSeconds = opts.retryAfterSeconds;
  }
}

export function toApiError(err: unknown, requestId: string): ApiError & { details?: unknown } {
  if (err instanceof ApiFailure) {
    return {
      code: err.code,
      message: err.message,
      retryable: err.retryable,
      request_id: requestId,
      ...(err.details !== undefined ? { details: err.details } : {}),
    };
  }
  const message = err instanceof Error ? err.message : String(err);
  return {
    code: 'INTERNAL_ERROR',
    message,
    retryable: true,
    request_id: requestId,
  };
}

export const isApiFailure = (err: unknown): err is ApiFailure => err instanceof ApiFailure;
