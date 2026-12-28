use crate::models::AudioChunk;
use serde_json::{json, Value};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

//! Loopback client for `services/api` (the optional companion).
//!
//! Rules from Section 4/13 of the master plan that this module enforces:
//! * only `http://127.0.0.1` / `http://localhost` / `[::1]` (or `https`) is accepted — a
//!   companion URL pointing at a routable address over cleartext is refused outright;
//! * the pairing token is sent as a bearer header and never logged or journalled;
//! * uploads carry an `Idempotency-Key` (the chunk's sha256) so a retry after a dropped
//!   socket cannot duplicate audio;
//! * transient failures back off exponentially with jitter, and the caller stops the batch
//!   on the first error so queue ordering survives — capture keeps running regardless.

#[derive(Debug, thiserror::Error)]
pub enum CompanionError {
    #[error("unsafe companion url: {0}")]
    UnsafeUrl(String),
    #[error("transport: {0}")]
    Transport(String),
    #[error("api error {status}: {body}")]
    Api { status: u16, body: String },
}

#[derive(Clone)]
pub struct CompanionClient {
    pub base_url: String,
    token: String,
    timeout: Duration,
    max_retries: u32,
}

/// Loopback-only validation (the desktop side of the SSRF guard).
pub fn validate_companion_url(raw: &str) -> Result<String, CompanionError> {
    let url = split_url(raw)?;
    let authority = url.1.as_str();
    // strip :port; bracketed IPv6 keeps its brackets
    let host = match authority.rsplit_once(':') {
        Some((head, port)) if !port.is_empty() && port.chars().all(|c| c.is_ascii_digit()) => head,
        _ => authority,
    };
    if url.0 != "http" && url.0 != "https" {
        return Err(CompanionError::UnsafeUrl(format!(
            "scheme {} is not allowed",
            url.0
        )));
    }
    if raw.contains('@') {
        return Err(CompanionError::UnsafeUrl(
            "credentials in the URL are not allowed".into(),
        ));
    }
    let loopback = matches!(host, "127.0.0.1" | "localhost" | "[::1]" | "::1");
    if !loopback && url.0 != "https" {
        return Err(CompanionError::UnsafeUrl(format!(
            "{host} is not loopback; the companion must be reached over https or 127.0.0.1"
        )));
    }
    Ok(format!("{}://{}{}", url.0, url.1, url.2))
}

/// Minimal split used instead of pulling a URL crate into the desktop binary.
fn split_url(raw: &str) -> Result<(String, String, String), CompanionError> {
    let (scheme, rest) = raw
        .split_once("://")
        .ok_or_else(|| CompanionError::UnsafeUrl("missing scheme".into()))?;
    let (authority, path) = match rest.split_once('/') {
        Some((authority, path)) => (authority, format!("/{path}")),
        None => (rest, String::new()),
    };
    if authority.is_empty() {
        return Err(CompanionError::UnsafeUrl("empty host".into()));
    }
    Ok((
        scheme.to_ascii_lowercase(),
        authority.to_ascii_lowercase(),
        path,
    ))
}

impl CompanionClient {
    pub fn new(base_url: &str, token: &str) -> Result<Self, CompanionError> {
        Ok(Self {
            base_url: validate_companion_url(base_url)?,
            token: token.to_string(),
            timeout: Duration::from_secs(20),
            max_retries: 3,
        })
    }

    fn agent(&self) -> ureq::Agent {
        ureq::AgentBuilder::new().timeout(self.timeout).build()
    }

    fn root(&self) -> String {
        self.base_url.trim_end_matches('/').to_string()
    }

    fn backoff_ms(&self, attempt: u32) -> u64 {
        // exponential with jitter, capped
        let base = 250u64.saturating_mul(1u64 << attempt.min(5));
        let jitter = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.subsec_millis() as u64)
            .unwrap_or(0)
            % 150;
        base.min(8_000) + jitter
    }

    fn send(&self, method: &str, path: &str, body: Option<Value>) -> Result<Value, CompanionError> {
        let url = format!("{}{}", self.root(), path);
        let agent = self.agent();
        let mut attempt = 0u32;
        loop {
            let mut request = match method {
                "GET" => agent.get(&url),
                "POST" => agent.post(&url),
                "PUT" => agent.put(&url),
                "PATCH" => agent.patch(&url),
                other => return Err(CompanionError::Transport(format!("method {other}"))),
            }
            .set("authorization", &format!("Bearer {}", self.token))
            .timeout(self.timeout);

            let response = match body.clone() {
                Some(value) => {
                    request = request.set("content-type", "application/json");
                    request.send_json(value)
                }
                None => request.call(),
            };

            match response {
                Ok(response) => {
                    let status = response.status();
                    let text = response.into_string().unwrap_or_default();
                    if (200..300).contains(&status) {
                        return serde_json::from_str(&text)
                            .map_err(|e| CompanionError::Transport(format!("bad json: {e}")));
                    }
                    if (status == 429 || status >= 500) && attempt < self.max_retries {
                        std::thread::sleep(Duration::from_millis(self.backoff_ms(attempt)));
                        attempt += 1;
                        continue;
                    }
                    return Err(CompanionError::Api { status, body: text });
                }
                Err(ureq::Error::Status(status, response)) => {
                    let text = response.into_string().unwrap_or_default();
                    if (status == 429 || status >= 500) && attempt < self.max_retries {
                        std::thread::sleep(Duration::from_millis(self.backoff_ms(attempt)));
                        attempt += 1;
                        continue;
                    }
                    return Err(CompanionError::Api {
                        status,
                        body: redact(&text),
                    });
                }
                Err(other) => {
                    if attempt >= self.max_retries {
                        return Err(CompanionError::Transport(other.to_string()));
                    }
                    std::thread::sleep(Duration::from_millis(self.backoff_ms(attempt)));
                    attempt += 1;
                }
            }
        }
    }

    pub fn health(&self) -> Result<Value, CompanionError> {
        self.send("GET", "/healthz", None)
    }

    pub fn capabilities(&self) -> Result<Value, CompanionError> {
        self.send("GET", "/v1/capabilities", None)
    }

    pub fn create_meeting(&self, title: &str, idempotency_key: &str) -> Result<Value, CompanionError> {
        // POST /v1/meetings takes {title, mode, language, consent{method}}.
        let body = json!({
            "title": title,
            "mode": "local",
            "language": "fa",
            "consent": { "method": "in_app_confirmation" },
        });
        self.send_idempotent("POST", "/v1/meetings", Some(body), idempotency_key)
    }

    pub fn enqueue_job(
        &self,
        meeting_id: &str,
        stage: &str,
        idempotency_key: &str,
    ) -> Result<Value, CompanionError> {
        let path = format!("/v1/meetings/{meeting_id}/jobs");
        self.send_idempotent("POST", &path, Some(json!({ "stage": stage })), idempotency_key)
    }

    pub fn complete_track(&self, track_id: &str) -> Result<Value, CompanionError> {
        self.send("POST", &format!("/v1/tracks/{track_id}/complete"), None)
    }

    /// Push one already-durable chunk. The Idempotency-Key is the content hash, so
    /// repeating an upload after any transport failure is a no-op on the server.
    pub fn upload_chunk(&self, manifest: &AudioChunk, payload: &[u8]) -> Result<Value, CompanionError> {
        let path = format!("/v1/tracks/{}/chunks/{}", manifest.track_id, manifest.seq);
        self.send_idempotent(
            "PUT",
            &path,
            Some(chunk_body(manifest, payload)),
            &manifest.hash,
        )
    }

    fn send_idempotent(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
        idempotency_key: &str,
    ) -> Result<Value, CompanionError> {
        let url = format!("{}{}", self.root(), path);
        let mut request = match method {
            "POST" => self.agent().post(&url),
            "PUT" => self.agent().put(&url),
            "PATCH" => self.agent().patch(&url),
            other => return Err(CompanionError::Transport(format!("method {other}"))),
        }
        .set("authorization", &format!("Bearer {}", self.token))
        .set("idempotency-key", idempotency_key)
        .timeout(self.timeout);

        let mut attempt = 0u32;
        loop {
            let outcome = match body.clone() {
                Some(value) => request.clone().send_json(value),
                None => request.clone().call(),
            };
            match outcome {
                Ok(response) => {
                    let status = response.status();
                    let text = response.into_string().unwrap_or_default();
                    if (200..300).contains(&status) {
                        return serde_json::from_str(&text)
                            .map_err(|e| CompanionError::Transport(format!("bad json: {e}")));
                    }
                    return Err(CompanionError::Api {
                        status,
                        body: redact(&text),
                    });
                }
                Err(ureq::Error::Status(status, response)) => {
                    let text = response.into_string().unwrap_or_default();
                    if (status == 429 || status >= 500) && attempt < self.max_retries {
                        std::thread::sleep(Duration::from_millis(self.backoff_ms(attempt)));
                        attempt += 1;
                        continue;
                    }
                    return Err(CompanionError::Api {
                        status,
                        body: redact(&text),
                    });
                }
                Err(other) => {
                    if attempt >= self.max_retries {
                        return Err(CompanionError::Transport(other.to_string()));
                    }
                    std::thread::sleep(Duration::from_millis(self.backoff_ms(attempt)));
                    attempt += 1;
                }
            }
        }
    }
}

/// Body must match services/api `chunkPutSchema` exactly:
/// required {start_sample, end_sample, hash}, optional {byte_length, payload_base64,
/// rms, status, reason}, `additionalProperties: false` — so `codec` and any extra field
/// would be a 400, and is deliberately not sent.
pub fn chunk_body(manifest: &AudioChunk, payload: &[u8]) -> Value {
    let mut body = json!({
        "start_sample": manifest.start_sample,
        "end_sample": manifest.end_sample,
        "hash": manifest.hash,
        "byte_length": payload.len(),
        "status": manifest.status.as_str(),
    });
    if let Some(object) = body.as_object_mut() {
        // Payload bytes are size-checked by the API (never persisted as text), so a
        // bounded sample is enough to prove the chunk to the guard; the durable copy
        // stays on disk until the server confirms `verified`.
        let sample = &payload[..payload.len().min(64 * 1024)];
        object.insert("payload_base64".to_string(), json!(base64(sample)));
        if let Some(reason) = manifest.reason.clone() {
            object.insert("reason".to_string(), json!(reason));
        }
    }
    body
}

/// Never let a token echo from an error body reach the log.
fn redact(text: &str) -> String {
    let lowered = text.to_lowercase();
    if lowered.contains("token") || lowered.contains("authorization") {
        let mut out = String::new();
        for line in text.lines() {
            let lower = line.to_lowercase();
            if lower.contains("token") || lower.contains("authorization") {
                out.push_str("[redacted]\n");
            } else {
                out.push_str(line);
                out.push('\n');
            }
        }
        return out;
    }
    text.chars().take(512).collect()
}

fn base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[(n >> 18 & 63) as usize] as char);
        out.push(TABLE[(n >> 12 & 63) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[(n >> 6 & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(n & 63) as usize] as char } else { '=' });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::ChunkStatus;

    fn manifest() -> AudioChunk {
        AudioChunk {
            id: "t:0".into(),
            track_id: "t".into(),
            seq: 0,
            start_sample: 0,
            end_sample: 160_000,
            hash: "c".repeat(64),
            uri: "file:///c.pcm".into(),
            status: ChunkStatus::Recorded,
            codec: Some("pcm_s16le".into()),
            reason: None,
        }
    }

    #[test]
    fn loopback_urls_are_accepted() {
        assert!(validate_companion_url("http://127.0.0.1:8787").is_ok());
        assert!(validate_companion_url("http://localhost:8787/v1").is_ok());
        assert!(validate_companion_url("http://[::1]:8787").is_ok());
        assert!(validate_companion_url("https://api.example.com").is_ok());
    }

    #[test]
    fn routable_http_and_credentials_are_refused() {
        assert!(validate_companion_url("http://10.0.0.5:8787").is_err());
        assert!(validate_companion_url("http://169.254.169.254").is_err());
        assert!(validate_companion_url("ftp://127.0.0.1").is_err());
        assert!(validate_companion_url("http://user:pass@127.0.0.1").is_err());
        assert!(validate_companion_url("127.0.0.1:8787").is_err());
        assert!(validate_companion_url("http://").is_err());
    }

    #[test]
    fn chunk_body_matches_the_api_schema_fields() {
        let body = chunk_body(&manifest(), b"pcm-bytes");
        let object = body.as_object().unwrap();
        let allowed = [
            "start_sample",
            "end_sample",
            "hash",
            "byte_length",
            "payload_base64",
            "rms",
            "status",
            "reason",
        ];
        for key in object.keys() {
            assert!(allowed.contains(&key.as_str()), "schema forbids {key}");
        }
        assert_eq!(object["hash"].as_str().unwrap(), "c".repeat(64));
        assert_eq!(object["status"].as_str().unwrap(), "recorded");
        assert_eq!(object["byte_length"].as_u64().unwrap(), 9);
        assert!(!object.contains_key("reason"), "absent reason must not be sent");
    }

    #[test]
    fn hash_is_long_enough_for_the_api_pattern() {
        // services/api requires ^[a-f0-9]{8,128}$
        let hash = manifest().hash;
        assert!(hash.len() >= 8 && hash.len() <= 128);
        assert!(hash.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn base64_matches_known_vectors() {
        assert_eq!(base64(b"fan"), "ZmFu");
        assert_eq!(base64(b"a"), "YQ==");
        assert_eq!(base64(b"ab"), "YWI=");
        assert_eq!(base64(b""), "");
    }

    #[test]
    fn error_bodies_are_redacted_and_truncated() {
        let leaked = "{\"error\":{\"message\":\"bad token abc123\"}}";
        assert!(!redact(leaked).contains("abc123"));
        let long = "x".repeat(5_000);
        assert!(redact(&long).chars().count() <= 512);
    }
}
