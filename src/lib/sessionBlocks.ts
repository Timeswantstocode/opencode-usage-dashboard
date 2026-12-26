/** Five-hour session start blocks, shared by the stats payload and Trends. */
import type { SessionBlocks, SessionBlockBucket } from './types';

const DAY_MS = 86_400_000;
export const BLOCK_STARTS = [0, 5, 10, 15, 20] as const;

const pad = (value: number): string => String(value).padStart(2, '0');
const endHour = (start: number): string => (start === 20 ? '24' : pad(start + 5));
const round6 = (value: number): number => Math.round(value * 1e6) / 1e6;

/** "00-05" or "00:00-05:00"; the last window ends at midnight ("20-24"). */
export function blockWindowLabel(start: number, long = false): string {
  return long
    ? `${pad(start)}:00-${endHour(start)}:00`
    : `${pad(start)}-${endHour(start)}`;
}

export type BlockSession = { startedAt: number; tokens: number; cost: number };

/**
 * Assign every session whole to the five-hour window containing its first
 * message. The five windows are disjoint and cover local 00:00-24:00.
 */
export function buildSessionBlocks(sessions: Iterable<BlockSession>, tzOffsetMs: number): SessionBlocks {
  const hourOf = (ms: number): number => new Date(ms + tzOffsetMs).getUTCHours();
  const dayKeyOf = (ms: number): string =>
    new Date(Math.floor((ms + tzOffsetMs) / DAY_MS) * DAY_MS).toISOString().slice(0, 10);

  const totals = new Map<number, { tokens: number; cost: number; sessions: number }>();
  const instances = new Map<string, { date: string; start: number; tokens: number; cost: number; sessions: number }>();
  let totalTokens = 0;

  for (const session of sessions) {
    if (!Number.isFinite(session.startedAt)) continue;
    const start = Math.min(20, Math.floor(hourOf(session.startedAt) / 5) * 5);
    const date = dayKeyOf(session.startedAt);
    const key = `${date}:${start}`;

    const instance = instances.get(key) ?? { date, start, tokens: 0, cost: 0, sessions: 0 };
    instance.tokens += session.tokens;
    instance.cost += session.cost;
    instance.sessions += 1;
    instances.set(key, instance);

    const bucket = totals.get(start) ?? { tokens: 0, cost: 0, sessions: 0 };
    bucket.tokens += session.tokens;
    bucket.cost += session.cost;
    bucket.sessions += 1;
    totals.set(start, bucket);
    totalTokens += session.tokens;
  }

  const buckets: SessionBlockBucket[] = BLOCK_STARTS.map((start) => {
    const entry = totals.get(start) ?? { tokens: 0, cost: 0, sessions: 0 };
    return {
      start,
      label: blockWindowLabel(start),
      span: blockWindowLabel(start, true),
      tokens: Math.round(entry.tokens),
      cost: round6(entry.cost),
      sessions: entry.sessions,
    };
  });

  let heaviest: (SessionBlockBucket & { date: string }) | null = null;
  for (const instance of instances.values()) {
    if (!heaviest || instance.tokens > heaviest.tokens) {
      heaviest = {
        date: instance.date,
        start: instance.start,
        label: blockWindowLabel(instance.start),
        span: blockWindowLabel(instance.start, true),
        tokens: Math.round(instance.tokens),
        cost: round6(instance.cost),
        sessions: instance.sessions,
      };
    }
  }

  return { buckets, heaviest, totalTokens: Math.round(totalTokens) };
}
