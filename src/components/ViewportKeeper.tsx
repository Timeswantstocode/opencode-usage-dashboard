'use client';

import { useEffect } from 'react';

/** Only a reader who stopped this close to the bottom counts as pinned. */
const NEAR_BOTTOM = 32;

/**
 * Android Chrome hides its bottom toolbar on scroll down, growing the viewport
 * after layout has settled. When the reader was sitting at the bottom, re-pin to
 * the new bottom so the last card sits above the toolbar instead of leaving a
 * black band in the newly revealed space. Shrinks, readers parked above the
 * bottom, and upward scrolls are left alone; an open drawer/popover
 * (`[role="dialog"]`) suspends it.
 */
export function ViewportKeeper() {
  useEffect(() => {
    const distanceFromBottom = (): number =>
      Math.max(0, document.documentElement.scrollHeight - window.innerHeight - window.scrollY);

    let lastHeight = window.innerHeight;
    let timers: number[] = [];
    let frames: number[] = [];

    const clearPending = (): void => {
      for (const id of timers) window.clearTimeout(id);
      for (const id of frames) window.cancelAnimationFrame(id);
      timers = [];
      frames = [];
    };

    const pin = (): void => {
      if (document.querySelector('[role="dialog"]') || distanceFromBottom() > NEAR_BOTTOM) return;
      window.scrollTo(0, document.documentElement.scrollHeight);
    };

    const onResize = (): void => {
      const height = window.innerHeight;
      const grew = height > lastHeight + 1;
      // Measured against the previous height, so it is the distance the reader
      // had chosen before the toolbar collapsed.
      const distanceBefore = Math.max(
        0,
        document.documentElement.scrollHeight - lastHeight - window.scrollY,
      );
      lastHeight = height;
      if (!grew || distanceBefore > NEAR_BOTTOM) return;
      clearPending();
      pin();
      frames.push(
        window.requestAnimationFrame(() => {
          pin();
          frames.push(window.requestAnimationFrame(pin));
        }),
      );
      timers.push(window.setTimeout(pin, 80));
      timers.push(window.setTimeout(pin, 250));
    };

    window.addEventListener('resize', onResize, { passive: true });
    window.visualViewport?.addEventListener('resize', onResize, { passive: true });

    return () => {
      clearPending();
      window.removeEventListener('resize', onResize);
      window.visualViewport?.removeEventListener('resize', onResize);
    };
  }, []);

  return null;
}
