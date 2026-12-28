import type { FastifyReply } from 'fastify';
import type { UUID } from '@meeting-intel/contracts';

/** Event names required by AI-Meeting-Master-Plan.md Section 9. */
export const DOMAIN_EVENT_TYPES = [
  'recording.health',
  'job.progress',
  'transcript.segment',
  'coverage.updated',
  'artifact.ready',
  'meeting.updated',
  'task.updated',
  'export.ready',
] as const;

export type DomainEventType = (typeof DOMAIN_EVENT_TYPES)[number];

export interface DomainEvent {
  /** Monotonic cursor; used for `Last-Event-ID` reconnect. */
  id: number;
  type: DomainEventType;
  meeting_id: UUID | null;
  payload: Record<string, unknown>;
  timestamp: string;
}

export interface EventFilter {
  types?: DomainEventType[];
  meetingId?: UUID;
  lastEventId?: number;
}

/**
 * Bounded in-process event bus. Events are buffered in a ring so a reconnecting
 * client can replay everything after its cursor (Section 9: "reconnect با event cursor").
 */
export class EventBus {
  private seq = 0;
  private readonly buffer: DomainEvent[] = [];
  private readonly listeners = new Set<(event: DomainEvent) => void>();

  constructor(private readonly capacity = 500) {}

  publish(
    type: DomainEventType,
    payload: Record<string, unknown>,
    meetingId: UUID | null = null
  ): DomainEvent {
    const event: DomainEvent = {
      id: ++this.seq,
      type,
      meeting_id: meetingId,
      payload,
      timestamp: new Date().toISOString(),
    };
    this.buffer.push(event);
    if (this.buffer.length > this.capacity) this.buffer.shift();
    for (const listener of this.listeners) listener(event);
    return event;
  }

  /** Replay window available to a reconnecting client. */
  since(cursor: number, filter: EventFilter = {}): DomainEvent[] {
    return this.buffer
      .filter((e) => e.id > cursor)
      .filter((e) => (filter.types ? filter.types.includes(e.type) : true))
      .filter((e) => (filter.meetingId ? e.meeting_id === filter.meetingId : true));
  }

  latestCursor(): number {
    return this.seq;
  }

  subscribe(listener: (event: DomainEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Attach an SSE stream to a Fastify reply. Returns a detach function. */
  openStream(reply: FastifyReply, filter: EventFilter = {}): () => void {
    reply.hijack();
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });

    const send = (event: DomainEvent): void => {
      reply.raw.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    };

    reply.raw.write(
      `retry: 1500\ndata: ${JSON.stringify({ type: 'stream.open', cursor: this.latestCursor() })}\n\n`
    );

    for (const event of this.since(filter.lastEventId ?? 0, filter)) send(event);

    const matches = (event: DomainEvent): boolean => {
      if (filter.types && !filter.types.includes(event.type)) return false;
      if (filter.meetingId && event.meeting_id !== filter.meetingId) return false;
      return true;
    };
    const detach = this.subscribe((event) => {
      if (matches(event)) send(event);
    });

    const keepAlive = setInterval(() => {
      try {
        reply.raw.write(`: keep-alive ${new Date().toISOString()}\n\n`);
      } catch {
        /* socket already gone */
      }
    }, 15000);

    const close = (): void => {
      clearInterval(keepAlive);
      detach();
    };
    reply.raw.on('close', close);
    reply.raw.on('error', close);
    return close;
  }
}
