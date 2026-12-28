export const API_PREFIX = '/v1';

export const API_ROUTES = {
  meetings: `${API_PREFIX}/meetings`,
  meeting: (id: string) => `${API_PREFIX}/meetings/${id}`,
  tracks: (id: string) => `${API_PREFIX}/meetings/${id}/tracks`,
  trackChunk: (trackId: string, seq: number) =>
    `${API_PREFIX}/tracks/${trackId}/chunks/${seq}`,
  trackComplete: (trackId: string) => `${API_PREFIX}/tracks/${trackId}/complete`,
  jobs: (meetingId: string) => `${API_PREFIX}/meetings/${meetingId}/jobs`,
  job: (jobId: string) => `${API_PREFIX}/jobs/${jobId}`,
  jobCancel: (jobId: string) => `${API_PREFIX}/jobs/${jobId}/cancel`,
  jobRetry: (jobId: string) => `${API_PREFIX}/jobs/${jobId}/retry`,
  transcripts: (meetingId: string) => `${API_PREFIX}/meetings/${meetingId}/transcripts`,
  segment: (segmentId: string) => `${API_PREFIX}/segments/${segmentId}`,
  speakersMerge: (meetingId: string) => `${API_PREFIX}/meetings/${meetingId}/speakers/merge`,
  coverage: (meetingId: string) => `${API_PREFIX}/meetings/${meetingId}/coverage`,
  artifacts: (meetingId: string) => `${API_PREFIX}/meetings/${meetingId}/artifacts`,
  artifactsGenerate: (meetingId: string) =>
    `${API_PREFIX}/meetings/${meetingId}/artifacts/generate`,
  artifactApprove: (artifactId: string) => `${API_PREFIX}/artifacts/${artifactId}/approve`,
  actionItem: (id: string) => `${API_PREFIX}/action-items/${id}`,
  exports: (meetingId: string) => `${API_PREFIX}/meetings/${meetingId}/exports`,
  ask: (meetingId: string) => `${API_PREFIX}/meetings/${meetingId}/ask`,
  capabilities: `${API_PREFIX}/capabilities`,
  models: `${API_PREFIX}/models`,
  providersTest: `${API_PREFIX}/providers/test`,
} as const;

export interface ApiError {
  code: string;
  message: string;
  retryable: boolean;
  request_id: string;
}
