/**
 * Active-time accounting shared by the stats payload and the extras view.
 *
 * A session's working time is its messages, not its `sess.created`..`updated`
 * stamps: the agent loop keeps touching a session long after the last message,
 * so those intervals overstate work by orders of magnitude. Instead, two
 * consecutive messages of one session at most `ACTIVE_GAP_MS` apart form an
 * active interval; a longer silence is idle and counts for nothing.
 */

/** Longest silence between two messages of one session that still counts as work. */
export const ACTIVE_GAP_MS = 5 * 60_000;

export type ActiveInterval = { start: number; end: number };

/** First and last message of one session. */
export type SessionSpan = { start: number; end: number };

export type MessageActivity = {
  /** Every active interval across sessions, unmerged. */
  intervals: ActiveInterval[];
  /** One span per session that has at least one message. */
  spans: SessionSpan[];
};

/**
 * Per-session message timestamps -> active intervals and session spans. Each
 * session is sorted first, so timestamps may arrive in any order.
 */
export function messageActivity(perSession: Iterable<number[]>): MessageActivity {
  const intervals: ActiveInterval[] = [];
  const spans: SessionSpan[] = [];
  for (const timestamps of perSession) {
    if (timestamps.length === 0) continue;
    const sorted = [...timestamps].sort((a, b) => a - b);
    spans.push({ start: sorted[0], end: sorted[sorted.length - 1] });
    for (let index = 1; index < sorted.length; index += 1) {
      const previous = sorted[index - 1];
      const current = sorted[index];
      const gap = current - previous;
      if (gap > 0 && gap <= ACTIVE_GAP_MS) intervals.push({ start: previous, end: current });
    }
  }
  return { intervals, spans };
}

/**
 * Peak number of distinct session active intervals overlapping at one instant,
 * plus the UTC ms of the first event where the peak was reached. Touching
 * intervals end before the next starts, so consecutive intervals never double
 * count.
 */
export function peakConcurrent(intervals: Iterable<ActiveInterval>): { peak: number; at: number | null } {
  const events: Array<{ ts: number; delta: number }> = [];
  for (const interval of intervals) {
    if (interval.end > interval.start) {
      events.push({ ts: interval.start, delta: 1 });
      events.push({ ts: interval.end, delta: -1 });
    }
  }
  events.sort((a, b) => a.ts - b.ts || a.delta - b.delta);
  let live = 0;
  let peak = 0;
  let at: number | null = null;
  for (const event of events) {
    live += event.delta;
    if (live > peak) {
      peak = live;
      at = event.ts;
    }
  }
  return { peak, at };
}

/**
 * Merged duration of the intervals in ms, clipped to `[start, end]` first when
 * given. Overlapping or touching intervals count once, so concurrent parent
 * and subagent sessions do not add up.
 */
export function unionMs(intervals: ActiveInterval[], clip?: { start: number; end: number }): number {
  const blocks: ActiveInterval[] = [];
  for (const interval of intervals) {
    const start = clip ? Math.max(interval.start, clip.start) : interval.start;
    const end = clip ? Math.min(interval.end, clip.end) : interval.end;
    if (end > start) blocks.push({ start, end });
  }
  blocks.sort((a, b) => a.start - b.start);
  if (blocks.length === 0) return 0;

  let total = 0;
  let start = blocks[0].start;
  let end = blocks[0].end;
  for (let index = 1; index < blocks.length; index += 1) {
    const next = blocks[index];
    if (next.start <= end) {
      if (next.end > end) end = next.end;
      continue;
    }
    total += end - start;
    start = next.start;
    end = next.end;
  }
  return total + (end - start);
}
