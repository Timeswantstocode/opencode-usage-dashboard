import { formatDay } from './format';
import { localDayKey } from './time';
import type { StatsResponse } from './types';

/** `Oct 1 - Oct 10` from a window's ISO bounds: local days, sentence case. */
export function formatWindow(from: string, to: string): string {
  const start = formatDay(localDayKey(Date.parse(from)));
  const end = formatDay(localDayKey(Date.parse(to)));
  return start === end ? start : `${start} - ${end}`;
}

/**
 * Human label for the selected range. A request-supplied `from`/`to` pair is
 * `custom` and is named by its own local days; otherwise the length of
 * `range.days` picks the bucket, and a range that starts on the first charted
 * day is all-time however many days that happens to be.
 */
export function rangeLabel(data: StatsResponse): string {
  const { range } = data;
  if (range.key === 'custom') return `Custom · ${formatWindow(range.from, range.to)}`;
  if (range.days <= 1) return 'Today';
  const firstDay = data.series?.daily?.[0]?.date;
  if (firstDay && localDayKey(Date.parse(range.from)) === firstDay) return 'All time';
  if (range.days <= 7) return 'Last 7 days';
  if (range.days <= 30) return 'Last 30 days';
  if (range.days <= 90) return 'Last 90 days';
  return 'All time';
}
