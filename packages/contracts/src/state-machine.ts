import type { MeetingStatus } from './entities.js';

/**
 * Valid transitions per AI-Meeting-Master-Plan.md Section 9:
 * draft -> recording <-> paused -> finalizing -> recorded -> transcribing
 * -> reviewing -> generating -> ready -> approved
 */
export const MEETING_TRANSITIONS: Record<MeetingStatus, readonly MeetingStatus[]> = {
  draft: ['recording', 'recorded'],
  recording: ['paused', 'finalizing'],
  paused: ['recording', 'finalizing'],
  finalizing: ['recorded'],
  recorded: ['transcribing', 'reviewing'],
  transcribing: ['reviewing', 'recorded'],
  reviewing: ['generating', 'transcribing', 'ready'],
  generating: ['ready', 'reviewing'],
  ready: ['approved', 'reviewing', 'generating'],
  approved: ['reviewing'],
};

export function canTransitionMeetingStatus(
  from: MeetingStatus,
  to: MeetingStatus
): boolean {
  return MEETING_TRANSITIONS[from].includes(to);
}

export function assertMeetingTransition(
  from: MeetingStatus,
  to: MeetingStatus
): void {
  if (!canTransitionMeetingStatus(from, to)) {
    throw new Error(`Invalid meeting status transition: ${from} -> ${to}`);
  }
}
