import type { Meeting, UUID } from '@meeting-intel/contracts';
import type { ApiConfig } from './config.js';
import type { EventBus } from './events.js';
import { ApiFailure } from './errors.js';
import type { PipelineDeps } from './pipeline.js';
import type { JobRunner } from './runner.js';
import type { RateLimiter } from './security.js';
import { MemoryStore, type JobRecord, type Principal, type SegmentRecord, type TrackRecord } from './store.js';

export interface RouteCtx {
  config: ApiConfig;
  store: MemoryStore;
  bus: EventBus;
  deps: PipelineDeps;
  runner: JobRunner;
  limiter: RateLimiter;
  mustGetMeeting(principal: Principal, id: UUID): Meeting;
  mustGetTrack(principal: Principal, id: UUID): TrackRecord;
  mustGetSegment(principal: Principal, id: UUID): SegmentRecord;
  mustGetJob(principal: Principal, id: UUID): JobRecord;
  /** Runs a job inline so `wait=true` clients get a deterministic response. */
  runJobNow(job: JobRecord, principal: Principal): Promise<JobRecord>;
}

export function buildRouteCtx(input: {
  config: ApiConfig;
  store: MemoryStore;
  bus: EventBus;
  deps: PipelineDeps;
  runner: JobRunner;
  limiter: RateLimiter;
}): RouteCtx {
  const { config, store, bus, deps, runner, limiter } = input;
  return {
    config,
    store,
    bus,
    deps,
    runner,
    limiter,
    mustGetMeeting(principal, id) {
      const meeting = store.getMeeting(principal, id);
      if (!meeting) throw new ApiFailure('NOT_FOUND', `Meeting ${id} not found in this workspace`);
      return meeting;
    },
    mustGetTrack(principal, id) {
      const track = store.tracks.get(id);
      if (!track || !store.getMeeting(principal, track.meeting_id)) {
        throw new ApiFailure('NOT_FOUND', `Track ${id} not found in this workspace`);
      }
      return track;
    },
    mustGetSegment(principal, id) {
      const segment = store.segments.get(id);
      if (!segment) throw new ApiFailure('NOT_FOUND', `Segment ${id} not found`);
      const revision = store.revisions.get(segment.revision_id);
      if (!revision || !store.getMeeting(principal, revision.meeting_id)) {
        throw new ApiFailure('NOT_FOUND', `Segment ${id} not found in this workspace`);
      }
      return segment;
    },
    mustGetJob(principal, id) {
      const job = store.jobs.get(id);
      if (!job || !store.getMeeting(principal, job.meeting_id)) {
        throw new ApiFailure('NOT_FOUND', `Job ${id} not found in this workspace`);
      }
      return job;
    },
    async runJobNow(job, principal) {
      await runner.start(job, principal);
      return store.jobs.get(job.id) ?? job;
    },
  };
}
