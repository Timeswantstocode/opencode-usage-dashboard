'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { CardId, RangeKey, StatsResponse } from './types';

export type StatsParams = {
  range: RangeKey;
  /** Custom window start, local `YYYY-MM-DD`; pair it with `to`. */
  from?: string;
  /** Custom window end, local `YYYY-MM-DD`, inclusive. */
  to?: string;
  card: CardId;
  /** Project slug, or `all`. */
  project: string;
  /** Lowercase provider id, or `all`. */
  provider: string;
  /** Set false for pages (System) that must not touch `/api/stats`. */
  enabled?: boolean;
};

export type StatsStatus = 'loading' | 'ready' | 'error';

export type UseStatsResult = {
  data: StatsResponse | null;
  status: StatsStatus;
  /** Client clock of the last successful response, ms. */
  updatedAt: number | null;
  refresh: () => void;
};

const POLL_MS = 2000;
/** Retry schedule after a failed poll; the last value caps every later wait. */
const BACKOFF_MS = [2000, 4000, 8000, 10000] as const;

/**
 * Live stats hook: fetches immediately, then polls while the page is visible.
 * Polls are serialized: a tick never aborts an in-flight request and is skipped
 * until it settles, so a response slower than the poll interval still lands.
 * Requests abort only on a filter change, unmount, or `enabled` turning off.
 * Errors keep the last good payload and retry with capped exponential backoff.
 */
export function useStats({
  range,
  from,
  to,
  card,
  project,
  provider,
  enabled = true,
}: StatsParams): UseStatsResult {
  const [data, setData] = useState<StatsResponse | null>(null);
  const [status, setStatus] = useState<StatsStatus>('loading');
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const refreshRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!enabled) {
      refreshRef.current = null;
      return;
    }

    // A paired from/to is a custom window and wins over the preset range.
    const bounds =
      from && to
        ? `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
        : `range=${encodeURIComponent(range)}`;
    const query = `${bounds}&card=${encodeURIComponent(card)}&project=${encodeURIComponent(project)}&provider=${encodeURIComponent(provider)}`;

    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;
    let seq = 0;
    let inFlight = false;
    let failures = 0;
    let retryAfter = 0;
    let refreshQueued = false;

    function clearTimer(): void {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    }

    function schedule(delay: number): void {
      clearTimer();
      if (disposed || document.hidden) return;
      timer = setTimeout(() => {
        timer = null;
        void load();
      }, Math.max(0, delay));
    }

    async function load(): Promise<void> {
      if (disposed || inFlight) return;
      inFlight = true;
      clearTimer();
      const requestSeq = ++seq;
      const current = new AbortController();
      controller = current;

      let failed = false;
      try {
        const response = await fetch(`/api/stats?${query}`, {
          cache: 'no-store',
          signal: current.signal,
          headers: { accept: 'application/json' },
        });
        if (!response.ok) throw new Error(`stats request failed: ${response.status}`);
        const next = (await response.json()) as StatsResponse;
        if (disposed || requestSeq !== seq) return;

        failures = 0;
        retryAfter = 0;
        setData(next);
        setStatus('ready');
        setUpdatedAt(Date.now());
      } catch {
        if (disposed || current.signal.aborted || requestSeq !== seq) return;

        failed = true;
        const wait = BACKOFF_MS[Math.min(failures, BACKOFF_MS.length - 1)];
        failures += 1;
        retryAfter = Date.now() + wait;
        setStatus('error');
      } finally {
        if (controller === current) controller = null;
        inFlight = false;
        if (!disposed) {
          if (refreshQueued) {
            refreshQueued = false;
            void load();
          } else if (failed) {
            schedule(retryAfter - Date.now());
          } else {
            schedule(POLL_MS);
          }
        }
      }
    }

    function trigger(): void {
      failures = 0;
      retryAfter = 0;
      if (inFlight) {
        refreshQueued = true;
        return;
      }
      clearTimer();
      void load();
    }

    function onVisibility(): void {
      if (document.hidden) {
        clearTimer();
        return;
      }
      if (inFlight) return;
      if (Date.now() < retryAfter) schedule(retryAfter - Date.now());
      else void load();
    }

    refreshRef.current = trigger;
    document.addEventListener('visibilitychange', onVisibility);
    // Fetch on mount and immediately on any filter change, even if hidden.
    void load();

    return () => {
      disposed = true;
      clearTimer();
      document.removeEventListener('visibilitychange', onVisibility);
      controller?.abort();
      if (refreshRef.current === trigger) refreshRef.current = null;
    };
  }, [enabled, range, from, to, card, project, provider]);

  const refresh = useCallback((): void => {
    refreshRef.current?.();
  }, []);

  return { data, status, updatedAt, refresh };
}
