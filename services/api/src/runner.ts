import { executeJob, type PipelineDeps } from './pipeline.js';
import type { JobRecord, Principal } from './store.js';

/**
 * Tracks in-flight jobs so callers (and integration tests) can await completion.
 * Jobs are cooperative: cancellation is observed inside the pipeline loop.
 */
export class JobRunner {
  private readonly inflight = new Map<string, Promise<JobRecord>>();

  constructor(private readonly deps: PipelineDeps) {}

  start(job: JobRecord, principal: Principal): Promise<JobRecord> {
    const existing = this.inflight.get(job.id);
    if (existing) return existing;
    const run = executeJob(this.deps, job, principal).finally(() => this.inflight.delete(job.id));
    this.inflight.set(job.id, run);
    return run;
  }

  running(): string[] {
    return [...this.inflight.keys()];
  }

  /** Await all scheduled jobs (bounded so a stuck job cannot hang the process). */
  async drain(timeoutMs = 5000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (this.inflight.size > 0 && Date.now() < deadline) {
      await Promise.race([
        Promise.allSettled([...this.inflight.values()]),
        new Promise((resolve) => setTimeout(resolve, 10)),
      ]);
    }
  }
}
