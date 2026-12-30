package com.meetingintel.net

/**
 * Wire contract for `services/api` — the companion the phone pushes chunks to.
 *
 * Kept as a hand-written table (no codegen) so `apps/android/test/android-contract.test.mjs`
 * can assert that every path here exists in `services/api/openapi.json` and that every
 * error code matches `services/api/src/errors.ts`. Drift fails CI instead of surfacing as
 * a 404 in the middle of a meeting.
 */
object ApiContract {
    const val API_PREFIX = "/v1"

    const val HEALTH = "/healthz"
    const val CAPABILITIES = "$API_PREFIX/capabilities"
    const val MEETINGS = "$API_PREFIX/meetings"
    const val MEETING = "$API_PREFIX/meetings/{id}"
    const val MEETING_CONSENT = "$API_PREFIX/meetings/{id}/consent"
    const val MEETING_COVERAGE = "$API_PREFIX/meetings/{id}/coverage"
    const val MEETING_TRACKS = "$API_PREFIX/meetings/{id}/tracks"
    const val MEETING_JOBS = "$API_PREFIX/meetings/{id}/jobs"
    const val MEETING_TRANSCRIPTS = "$API_PREFIX/meetings/{id}/transcripts"
    const val MEETING_ACTION_ITEMS = "$API_PREFIX/meetings/{id}/action-items"
    const val MEETING_ARTIFACTS = "$API_PREFIX/meetings/{id}/artifacts"
    const val MEETING_GENERATE = "$API_PREFIX/meetings/{id}/artifacts/generate"
    const val MEETING_ASK = "$API_PREFIX/meetings/{id}/ask"
    const val MEETING_EXPORTS = "$API_PREFIX/meetings/{id}/exports"
    const val MEETING_MINUTES = "$API_PREFIX/meetings/{id}/minutes"
    const val MEETING_MINUTES_APPROVAL = "$API_PREFIX/meetings/{id}/minutes/approval"
    const val JOB = "$API_PREFIX/jobs/{id}"
    const val JOB_CANCEL = "$API_PREFIX/jobs/{id}/cancel"
    const val JOB_RETRY = "$API_PREFIX/jobs/{id}/retry"
    const val CHUNK = "$API_PREFIX/tracks/{id}/chunks/{seq}"
    const val TRACK_COMPLETE = "$API_PREFIX/tracks/{id}/complete"
    const val TRACK_PAUSE = "$API_PREFIX/tracks/{id}/pause"
    const val TRACK_RESUME = "$API_PREFIX/tracks/{id}/resume"
    const val SEGMENT = "$API_PREFIX/segments/{id}"
    const val ACTION_ITEM = "$API_PREFIX/action-items/{id}"
    const val EVENTS = "$API_PREFIX/events"
    const val MODELS = "$API_PREFIX/models"

    /** Headers the API's guards require. */
    const val HEADER_AUTHORIZATION = "Authorization"
    const val HEADER_IDEMPOTENCY = "Idempotency-Key"
    const val HEADER_IF_MATCH = "If-Match"

    /** Fields accepted by PUT $CHUNK (`additionalProperties: false` on the server). */
    val CHUNK_FIELDS = setOf(
        "start_sample", "end_sample", "hash", "byte_length", "payload_base64", "rms", "status", "reason",
    )
    val CHUNK_REQUIRED_FIELDS = setOf("start_sample", "end_sample", "hash")

    /** Stages accepted by POST $MEETING_JOBS. */
    val STAGES = setOf("stt", "diarization", "minutes", "qa", "stitch", "export")

    /**
     * `ApiErrorCode` from services/api/src/errors.ts. The mobile client branches on these
     * — for example `RETRYABLE` decides whether the queue keeps the chunk or surfaces a
     * terminal error to the user.
     */
    val ERROR_CODES = setOf(
        "AUTH_REQUIRED",
        "AUTH_INVALID_TOKEN",
        "VALIDATION_FAILED",
        "NOT_FOUND",
        "METHOD_NOT_ALLOWED",
        "REVISION_CONFLICT",
        "CHUNK_CONFLICT",
        "STATE_TRANSITION_INVALID",
        "JOB_ALREADY_ACTIVE",
        "JOB_NOT_RETRYABLE",
        "CONSENT_REQUIRED",
        "ARTIFACT_NEEDS_REVIEW",
        "EVIDENCE_INVALID",
        "PRECONDITION_REQUIRED",
        "PAYLOAD_TOO_LARGE",
        "RATE_LIMITED",
        "PROVIDER_BLOCKED",
        "PROVIDER_UNSAFE_URL",
        "EXPORT_FORMAT_INVALID",
        "INTERNAL_ERROR",
    )

    /** Codes whose upload must be retried rather than dropped (backoff + jitter). */
    val RETRYABLE_ERRORS = setOf("RATE_LIMITED", "PROVIDER_BLOCKED", "INTERNAL_ERROR")
}
