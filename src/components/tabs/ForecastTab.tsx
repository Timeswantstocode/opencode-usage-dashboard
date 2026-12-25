'use client';

import { useMemo, useState } from 'react';
import type { DailyPoint, StatsResponse, TodayHourPoint } from '@/lib/types';
import {
  backtestSummary,
  forecastUsage,
  historicalPredictions,
  hourProfile,
  serverLocalNow,
  type BacktestCell,
  type ForecastConfidence,
  type ForecastDayPoint,
  type ForecastMetric,
  type ForecastTotals,
  type ForecastUsage,
  type HistoricalPrediction,
  type HourlyProfilePoint,
} from '@/lib/forecast';
import { formatDay, formatNumber, formatTokens, formatUsd } from '@/lib/format';
import { ForecastChart, type ForecastChartPoint } from '@/components/charts/ForecastChart';
import s from './ForecastTab.module.css';

const DAY_MS = 86_400_000;
const MAX_HORIZON = 730;
const BACKTEST_HORIZONS = [1, 7, 30] as const;
const EMPTY_TODAY_HOURLY: TodayHourPoint[] = [];

type HorizonKey = 'day' | 'week' | 'month' | 'year' | 'custom';
type DailyHorizonKey = Exclude<HorizonKey, 'day'>;

const HORIZON_PRESETS: ReadonlyArray<{ key: HorizonKey; label: string; days: number | null }> = [
  { key: 'day', label: 'Day', days: 1 },
  { key: 'week', label: 'Week', days: 7 },
  { key: 'month', label: 'Month', days: 30 },
  { key: 'year', label: 'Year', days: 365 },
  { key: 'custom', label: 'Custom', days: null },
];

const usdWhole = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});
const monthDayFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const monthDayYearFmt = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});
const weekdayDayFmt = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const weekdayDayYearFmt = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});
const shortWeekdayFmt = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' });
const shortMonthFmt = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' });

/** $0 for zero, exact-ish formatUsd under $1k, whole dollars with separators above. */
function usdShort(value: number): string {
  if (!Number.isFinite(value) || value === 0) return '$0';
  if (Math.abs(value) < 1000) return formatUsd(value);
  return usdWhole.format(value);
}

// ---------------------------------------------------------------- UTC date helpers

function toTs(day: string): number {
  const [year, month, date] = day.split('-').map(Number);
  return Date.UTC(year, month - 1, date);
}

function parseDay(day: string): Date {
  return new Date(toTs(day));
}

function addDays(day: string, k: number): string {
  return new Date(toTs(day) + k * DAY_MS).toISOString().slice(0, 10);
}

function dowOf(day: string): number {
  return parseDay(day).getUTCDay();
}

function daysInclusive(from: string, to: string): number {
  return Math.max(1, Math.round((toTs(to) - toTs(from)) / DAY_MS) + 1);
}

function formatMonthDay(day: string): string {
  return monthDayFmt.format(parseDay(day));
}

function formatMonthDayYear(day: string): string {
  return monthDayYearFmt.format(parseDay(day));
}

function formatWeekdayDay(day: string): string {
  return weekdayDayFmt.format(parseDay(day));
}

function formatRange(start: string, end: string): string {
  if (start === end) return formatMonthDayYear(start);
  if (start.slice(0, 4) === end.slice(0, 4)) return `${formatMonthDay(start)} – ${formatMonthDayYear(end)}`;
  return `${formatMonthDayYear(start)} – ${formatMonthDayYear(end)}`;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

/** A real `YYYY-MM-DD` calendar day (UTC round trip, same check as the range picker). */
function isValidDayKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function clampDate(day: string, lo: string, hi: string): string {
  if (day < lo) return lo;
  if (day > hi) return hi;
  return day;
}

function titleCase(value: string): string {
  return value ? value[0].toUpperCase() + value.slice(1) : value;
}

function finiteNonNeg(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Cheap content fingerprint of completed daily rows (all except today's partial
 * row) so heavy model work only reruns when completed history actually changes.
 */
function completedHistoryKey(rows: ReadonlyArray<DailyPoint>): string {
  let sumTokens = 0;
  let sumCost4 = 0;
  let mix = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const tokens = finiteNonNeg(row.tokens);
    const cost = finiteNonNeg(row.cost);
    sumTokens += tokens;
    sumCost4 += Math.round(cost * 10000);
    const dayDigits = Number(row.date.replace(/-/g, '')) || 0;
    mix =
      (Math.imul(mix, 31) +
        (Math.trunc(tokens) % 1_000_003) +
        Math.round(cost * 1_000_000) +
        (dayDigits % 1_000_003)) |
      0;
  }
  const first = rows.length > 0 ? rows[0].date : '';
  const last = rows.length > 0 ? rows[rows.length - 1].date : '';
  return `${rows.length}|${first}|${last}|${sumTokens}|${sumCost4}|${mix}`;
}

function metricValue(row: { tokens: number; cost: number }, metric: ForecastMetric): number {
  const raw = metric === 'tokens' ? row.tokens : row.cost;
  return finiteNonNeg(raw);
}

function hourAxisLabel(hour: number): string {
  if (hour === 0) return '12a';
  if (hour < 12) return `${hour}a`;
  if (hour === 12) return '12p';
  return `${hour - 12}p`;
}

function hour12Label(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  if (h === 0) return '12 AM';
  if (h < 12) return `${h} AM`;
  if (h === 12) return '12 PM';
  return `${h - 12} PM`;
}

// ---------------------------------------------------------------- forecast helpers

const ZERO_TOTALS: ForecastTotals = { forecast: 0, lo80: 0, hi80: 0, lo50: 0, hi50: 0 };

function totalsFrom(point: ForecastDayPoint | undefined): ForecastTotals {
  if (!point) return ZERO_TOTALS;
  return { forecast: point.forecast, lo80: point.lo80, hi80: point.hi80, lo50: point.lo50, hi50: point.hi50 };
}

function findBacktestCell(cells: BacktestCell[], horizon: number): BacktestCell | null {
  return cells.find((cell) => cell.horizon === horizon) ?? null;
}

function formatWape(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : '—';
}

// ---------------------------------------------------------------- periods

type PeriodSpan = { start: string; end: string; remaining: number };

type PeriodSpans = { today: PeriodSpan; week: PeriodSpan; month: PeriodSpan; year: PeriodSpan };

function buildPeriodSpans(todayKey: string): PeriodSpans {
  const year = Number(todayKey.slice(0, 4));
  const month = Number(todayKey.slice(5, 7));
  const dow = dowOf(todayKey);
  // Monday-start week: Mon=0 … Sun=6.
  const mondayOffset = (dow + 6) % 7;
  const monday = addDays(todayKey, -mondayOffset);
  const sunday = addDays(monday, 6);
  const monthStart = `${todayKey.slice(0, 7)}-01`;
  const monthEnd = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  const yearStart = `${todayKey.slice(0, 4)}-01-01`;
  const yearEnd = `${todayKey.slice(0, 4)}-12-31`;
  return {
    today: { start: todayKey, end: todayKey, remaining: 1 },
    week: { start: monday, end: sunday, remaining: daysInclusive(todayKey, sunday) },
    month: { start: monthStart, end: monthEnd, remaining: daysInclusive(todayKey, monthEnd) },
    year: { start: yearStart, end: yearEnd, remaining: daysInclusive(todayKey, yearEnd) },
  };
}

type PeriodStat = {
  usedTok: number;
  usedCost: number;
  projectedTok: number;
  projectedCost: number;
  lo80Tok: number;
  hi80Tok: number;
  lo80Cost: number;
  hi80Cost: number;
  toGoTok: number;
  toGoCost: number;
  progress: number;
};

/** Cumulative actual-so-far plus forecast to period end, anchored on recorded rows. */
function computePeriodStat(
  daily: ReadonlyArray<DailyPoint>,
  todayKey: string,
  span: { start: string; end: string },
  tokenFc: ForecastUsage,
  costFc: ForecastUsage,
): PeriodStat {
  if (span.end < todayKey) {
    // Completed range: every day is actual; no forward forecast or band applies.
    let totalTok = 0;
    let totalCost = 0;
    for (const row of daily) {
      if (row.date < span.start || row.date > span.end) continue;
      totalTok += finiteNonNeg(row.tokens);
      totalCost += finiteNonNeg(row.cost);
    }
    return {
      usedTok: totalTok,
      usedCost: totalCost,
      projectedTok: totalTok,
      projectedCost: totalCost,
      lo80Tok: totalTok,
      hi80Tok: totalTok,
      lo80Cost: totalCost,
      hi80Cost: totalCost,
      toGoTok: 0,
      toGoCost: 0,
      progress: totalTok > 0 ? 1 : 0,
    };
  }
  const remaining = daysInclusive(todayKey, span.end);
  let actualBeforeTok = 0;
  let actualBeforeCost = 0;
  let usedTok = 0;
  let usedCost = 0;
  for (const row of daily) {
    if (row.date < span.start || row.date > todayKey) continue;
    const tokens = finiteNonNeg(row.tokens);
    const cost = finiteNonNeg(row.cost);
    usedTok += tokens;
    usedCost += cost;
    if (row.date < todayKey) {
      actualBeforeTok += tokens;
      actualBeforeCost += cost;
    }
  }
  const tokCum = totalsFrom(tokenFc.cumulative[remaining - 1]);
  const costCum = totalsFrom(costFc.cumulative[remaining - 1]);
  const projectedTok = actualBeforeTok + tokCum.forecast;
  const projectedCost = actualBeforeCost + costCum.forecast;
  return {
    usedTok,
    usedCost,
    projectedTok,
    projectedCost,
    lo80Tok: actualBeforeTok + tokCum.lo80,
    hi80Tok: actualBeforeTok + tokCum.hi80,
    lo80Cost: actualBeforeCost + costCum.lo80,
    hi80Cost: actualBeforeCost + costCum.hi80,
    toGoTok: Math.max(0, projectedTok - usedTok),
    toGoCost: Math.max(0, projectedCost - usedCost),
    progress: projectedTok > 0 ? clamp(usedTok / projectedTok, 0, 1) : 0,
  };
}

// ---------------------------------------------------------------- chart point builders

type ChartSeries = {
  points: ForecastChartPoint[];
  tickIndices: number[];
  projectedTotal: number;
  rangeDescription: string;
  subtitle: string;
  isHourly: boolean;
  nowLabel: string;
};

function evenTicks(n: number, count = 4): number[] {
  if (n <= 0) return [];
  if (n === 1) return [0];
  const last = n - 1;
  const out: number[] = [];
  for (let k = 0; k < count; k += 1) {
    const idx = Math.round((k * last) / (count - 1));
    if (!out.includes(idx)) out.push(idx);
  }
  return out;
}

function yearTickIndices(dates: ReadonlyArray<string>): number[] {
  const candidates: number[] = [];
  for (let i = 0; i < dates.length; i += 1) {
    if (i === 0 || parseDay(dates[i]).getUTCDate() === 1) candidates.push(i);
  }
  if (candidates.length <= 4) return candidates;
  const out: number[] = [];
  for (let k = 0; k < 4; k += 1) {
    const idx = candidates[Math.round((k * (candidates.length - 1)) / 3)];
    if (!out.includes(idx)) out.push(idx);
  }
  return out;
}

/** Hourly x ticks: displayed start hour, available round interior hours, and 11p. */
function hourlyTickIndices(startHour: number): number[] {
  const lastIdx = 23 - startHour;
  if (lastIdx <= 0) return [0];
  if (lastIdx <= 3) return Array.from({ length: lastIdx + 1 }, (_, i) => i);
  const interior: number[] = [];
  for (const hour of [6, 12, 18]) {
    if (hour - startHour >= 2 && 23 - hour >= 2) interior.push(hour);
  }
  if (interior.length === 0) {
    for (const hour of [3, 6, 9, 12, 15, 18, 21]) {
      if (hour - startHour >= 2 && 23 - hour >= 2) interior.push(hour);
    }
  }
  // Keep up to three round interior hours so noon stays on a full-day view.
  const picks =
    interior.length <= 3
      ? interior
      : [interior[0], interior[Math.floor(interior.length / 2)], interior[interior.length - 1]];
  const indices = [0, ...picks.map((hour) => hour - startHour), lastIdx];
  return indices.filter((value, index) => indices.indexOf(value) === index);
}

/** Earliest recorded hour today (either metric), or the current hour when nothing is recorded yet. */
function findStartHour(todayHourly: ReadonlyArray<TodayHourPoint>, currentHour: number): number {
  const byHour = new Map<number, TodayHourPoint>();
  for (const point of todayHourly) {
    if (Number.isInteger(point.hour) && point.hour >= 0 && point.hour <= 23) byHour.set(point.hour, point);
  }
  for (let hour = 0; hour <= currentHour; hour += 1) {
    const point = byHour.get(hour);
    if (!point) continue;
    const hasTokens = Number.isFinite(point.tokens) && point.tokens > 0;
    const hasCost = Number.isFinite(point.cost) && point.cost > 0;
    if (hasTokens || hasCost) return hour;
  }
  return currentHour;
}

/**
 * Builder-stage point: elapsed backtest values and today/future forecast values
 * are kept apart until merged into one continuous predicted line.
 */
type RawChartPoint = {
  key: string;
  axisLabel: string;
  tipTitle: string;
  actualCum: number | null;
  forecastCum: number | null;
  backtestCum: number | null;
  actualDelta: number | null;
  projectedDelta: number | null;
  backtestDelta: number | null;
  isNow: boolean;
};

/**
 * Scale the elapsed backtest path so its last point meets the target value at
 * `anchorIndex` (today's forecast point, or the final actual total for a
 * completed range). Increments use the same factor so tooltips match the drawn
 * line; a missing, zero or non-finite anchor leaves the path unchanged.
 */
function anchorBacktest(points: RawChartPoint[], anchorIndex: number, target: number | null): void {
  if (anchorIndex < 0 || anchorIndex >= points.length) return;
  if (target === null || !Number.isFinite(target) || target <= 0) return;
  let lastIdx = -1;
  for (let i = anchorIndex; i >= 0; i -= 1) {
    if (points[i].backtestCum !== null) {
      lastIdx = i;
      break;
    }
  }
  if (lastIdx < 0) return;
  const lastBacktest = points[lastIdx].backtestCum;
  if (lastBacktest === null || !Number.isFinite(lastBacktest) || lastBacktest <= 0) return;
  const factor = target / lastBacktest;
  if (!Number.isFinite(factor) || factor <= 0) return;
  for (const point of points) {
    if (point.backtestCum !== null) {
      const scaled = point.backtestCum * factor;
      if (Number.isFinite(scaled) && scaled >= 0) point.backtestCum = scaled;
    }
    if (point.backtestDelta !== null) {
      const scaled = point.backtestDelta * factor;
      if (Number.isFinite(scaled) && scaled >= 0) point.backtestDelta = scaled;
    }
  }
  points[lastIdx].backtestCum = target;
}

/** Merge elapsed scaled backtest values and today/future forecasts into one predicted series. */
function toPredictedPoints(raw: ReadonlyArray<RawChartPoint>): ForecastChartPoint[] {
  return raw.map((point) => {
    const elapsed = !point.isNow && point.actualCum !== null && point.backtestCum !== null;
    return {
      key: point.key,
      axisLabel: point.axisLabel,
      tipTitle: point.tipTitle,
      actualCum: point.actualCum,
      predictedCum: elapsed ? point.backtestCum : point.forecastCum,
      actualDelta: point.actualDelta,
      predictedDelta: elapsed ? point.backtestDelta : point.projectedDelta,
      isNow: point.isNow,
    };
  });
}

function buildHourlySeries(args: {
  metric: ForecastMetric;
  fc: ForecastUsage;
  todayKey: string;
  hourly: ReadonlyArray<HourlyProfilePoint>;
  todayHourly: ReadonlyArray<TodayHourPoint>;
  currentHour: number;
  nowMinutes: number;
  startHour: number;
  tickIndices: number[];
  projectedTotal: number;
}): ChartSeries {
  const { metric, fc, todayKey, hourly, todayHourly, currentHour, nowMinutes, startHour, tickIndices, projectedTotal } =
    args;
  const todayProjected = Math.max(0, finiteNonNeg(fc.todayProjected));
  const todayActual = Math.max(0, finiteNonNeg(fc.todayActual));
  const shares = hourProfile(hourly, dowOf(todayKey), metric);

  const byHour = new Map<number, number>();
  for (const point of todayHourly) {
    if (!Number.isInteger(point.hour) || point.hour < 0 || point.hour > 23) continue;
    byHour.set(point.hour, metricValue(point, metric));
  }
  const actualHour = new Array<number>(24).fill(0);
  let recordedTotal = 0;
  for (let h = 0; h < 24; h += 1) {
    actualHour[h] = byHour.get(h) ?? 0;
    recordedTotal += actualHour[h];
  }
  if (recordedTotal <= 0 && todayActual > 0) actualHour[currentHour] = todayActual;

  // Profile shares normalized over the displayed hours startHour..23.
  const displayedHours = 24 - startHour;
  let displayShareTotal = 0;
  for (let h = startHour; h < 24; h += 1) {
    displayShareTotal += Number.isFinite(shares[h]) && shares[h] > 0 ? shares[h] : 0;
  }
  const displayShare = new Array<number>(24).fill(0);
  const displayCum = new Array<number>(24).fill(0);
  let displayAcc = 0;
  for (let h = startHour; h < 24; h += 1) {
    const rawShare = Number.isFinite(shares[h]) && shares[h] > 0 ? shares[h] : 0;
    displayShare[h] = displayShareTotal > 0 ? rawShare / displayShareTotal : 1 / displayedHours;
    displayAcc += displayShare[h];
    displayCum[h] = Math.min(1, displayAcc);
  }

  // Actual cumulative is relative to startHour. The predicted path is its own
  // model profile: expected cumulative by now, then each remaining hour's forecast.
  const actualAt = new Array<number>(24).fill(0);
  let runningActual = 0;
  for (let h = startHour; h < 24; h += 1) {
    runningActual += actualHour[h];
    actualAt[h] = runningActual;
  }
  // Include the elapsed fraction of the current hour in the expected cumulative
  // total by now, so "Predicted by now" reflects the current fractional hour.
  const hourFrac = clamp((nowMinutes % 60) / 60, 0, 1);
  const expectedShareNow = clamp(
    (displayCum[currentHour - 1] ?? 0) + displayShare[currentHour] * hourFrac,
    0,
    1,
  );
  const forecastCumAtNow =
    currentHour === 23 ? todayProjected : clamp(todayProjected * expectedShareNow, 0, todayProjected);
  const remainingAfterNow = Math.max(0, todayProjected - forecastCumAtNow);

  // Remaining forecast spreads over future hours using shares normalized over currentHour+1..23.
  const futureHours = 23 - currentHour;
  let futureShareTotal = 0;
  for (let h = currentHour + 1; h < 24; h += 1) {
    futureShareTotal += Number.isFinite(shares[h]) && shares[h] > 0 ? shares[h] : 0;
  }
  const futureShare = new Array<number>(24).fill(0);
  const futureCum = new Array<number>(24).fill(0);
  let futureAcc = 0;
  for (let h = currentHour + 1; h < 24; h += 1) {
    const rawShare = Number.isFinite(shares[h]) && shares[h] > 0 ? shares[h] : 0;
    const stepShare = futureShareTotal > 0 ? rawShare / futureShareTotal : futureHours > 0 ? 1 / futureHours : 0;
    futureShare[h] = stepShare;
    futureAcc += stepShare;
    futureCum[h] = Math.min(1, futureAcc);
  }

  const raw: RawChartPoint[] = [];
  for (let h = startHour; h < 24; h += 1) {
    const isNow = h === currentHour;
    let actualCum: number | null = null;
    let actualDelta: number | null = null;
    let backtestCum: number | null = null;
    let backtestDelta: number | null = null;
    let forecastCum: number | null = null;
    let projectedDelta: number | null = null;
    if (h <= currentHour) {
      actualCum = actualAt[h];
      actualDelta = actualHour[h];
      backtestCum = todayProjected * displayCum[h];
      backtestDelta = todayProjected * displayShare[h];
    }
    if (isNow) {
      forecastCum = forecastCumAtNow;
    } else if (h > currentHour) {
      forecastCum = forecastCumAtNow + remainingAfterNow * futureCum[h];
      projectedDelta = remainingAfterNow * futureShare[h];
    }
    raw.push({
      key: `h-${h}`,
      axisLabel: hourAxisLabel(h),
      tipTitle: `${hour12Label(h)} – ${hour12Label((h + 1) % 24)}`,
      actualCum,
      forecastCum,
      backtestCum,
      actualDelta,
      projectedDelta,
      backtestDelta,
      isNow,
    });
  }

  const hourlyNowIndex = raw.findIndex((point) => point.isNow);
  anchorBacktest(raw, hourlyNowIndex, hourlyNowIndex >= 0 ? raw[hourlyNowIndex].forecastCum : null);
  const points = toPredictedPoints(raw);

  return {
    points,
    tickIndices,
    projectedTotal,
    rangeDescription: 'today, hourly',
    subtitle: 'cumulative total · hourly',
    isHourly: true,
    nowLabel: 'NOW',
  };
}

function buildDailySeries(args: {
  metric: ForecastMetric;
  fc: ForecastUsage;
  daily: ReadonlyArray<DailyPoint>;
  histPreds: ReadonlyArray<HistoricalPrediction>;
  todayKey: string;
  horizonKey: DailyHorizonKey;
  periodEnd: string;
  windowStart: string;
  complete: boolean;
  projectedTotal: number;
}): ChartSeries {
  const { metric, fc, daily, histPreds, todayKey, horizonKey, periodEnd, windowStart, complete, projectedTotal } = args;
  const windowEnd = periodEnd;
  const rangeDescription =
    horizonKey === 'custom'
      ? `custom range, ${formatMonthDayYear(windowStart)} to ${formatMonthDayYear(windowEnd)}`
      : `${horizonKey === 'week' ? 'this week' : horizonKey === 'month' ? 'this month' : 'this year'}, ${formatMonthDay(windowStart)} to ${formatMonthDay(windowEnd)}`;
  const emptySeries: ChartSeries = {
    points: [],
    tickIndices: [],
    projectedTotal,
    rangeDescription,
    subtitle: 'cumulative total · actual vs predicted',
    isHourly: false,
    nowLabel: 'TODAY',
  };
  if (windowEnd < windowStart) return emptySeries;

  const n = Math.max(1, daysInclusive(windowStart, windowEnd));
  const dates: string[] = [];
  for (let i = 0; i < n; i += 1) dates.push(addDays(windowStart, i));

  const actualByDate = new Map<string, number>();
  for (const row of daily) actualByDate.set(row.date, metricValue(row, metric));
  const histPredByDate = new Map<string, number | null>();
  for (const item of histPreds) {
    const predicted = item.predicted;
    histPredByDate.set(item.date, predicted === null ? null : Math.max(0, finiteNonNeg(predicted)));
  }
  const fcByDate = new Map<string, ForecastDayPoint>();
  for (const day of fc.daily) fcByDate.set(day.date, day);

  const largeCustom = horizonKey === 'custom' && n > 200;
  let actualCum = 0;
  let backtestCum = 0;
  let backtestStarted = false;
  let forecastCum = 0;
  const raw: RawChartPoint[] = [];

  for (let i = 0; i < n; i += 1) {
    const date = dates[i];
    let actualCumVal: number | null = null;
    let forecastCumVal: number | null = null;
    let backtestCumVal: number | null = null;
    let actualDelta: number | null = null;
    let projectedDelta: number | null = null;
    let backtestDelta: number | null = null;
    let isNow = false;

    if (date < todayKey) {
      const delta = actualByDate.get(date) ?? 0;
      actualDelta = delta;
      actualCum += delta;
      actualCumVal = actualCum;
      const predicted = histPredByDate.get(date);
      if (predicted !== null && predicted !== undefined) {
        backtestDelta = predicted;
      } else if (!backtestStarted) {
        // The first history day has no earlier row to fit; seed it with its
        // actual so every displayed day has a predicted increment.
        backtestDelta = delta;
      }
      if (backtestDelta !== null) {
        backtestCum += backtestDelta;
        backtestStarted = true;
      }
      backtestCumVal = backtestStarted ? backtestCum : null;
    } else if (date === todayKey) {
      const delta = actualByDate.get(date) ?? 0;
      actualDelta = delta;
      const beforeToday = actualCum;
      actualCum += delta;
      actualCumVal = actualCum;
      isNow = true;
      const todayFc = fcByDate.get(todayKey) ?? fc.daily[0];
      const todayProjected = Math.max(0, finiteNonNeg(todayFc?.forecast ?? fc.todayProjected));
      projectedDelta = todayProjected;
      forecastCum = beforeToday + todayProjected;
      forecastCumVal = forecastCum;
      // Today's own one-step prediction (fit on completed history only) joins
      // the elapsed backtest path so anchoring lands on today, not yesterday.
      const predictedToday = histPredByDate.get(todayKey);
      const todayOneStep =
        predictedToday !== null && predictedToday !== undefined ? predictedToday : delta;
      backtestDelta = todayOneStep;
      backtestCum += todayOneStep;
      backtestStarted = true;
      backtestCumVal = backtestCum;
    } else {
      const k = Math.round((toTs(date) - toTs(todayKey)) / DAY_MS);
      const fcDay = fc.daily[k] ?? fcByDate.get(date);
      const delta = Math.max(0, finiteNonNeg(fcDay?.forecast ?? 0));
      projectedDelta = delta;
      forecastCum += delta;
      forecastCumVal = forecastCum;
    }

    const dt = parseDay(date);
    const axisLabel =
      horizonKey === 'week'
        ? shortWeekdayFmt.format(dt)
        : horizonKey === 'month'
          ? String(dt.getUTCDate())
          : horizonKey === 'year'
            ? shortMonthFmt.format(dt)
            : largeCustom
              ? shortMonthFmt.format(dt)
              : `${shortMonthFmt.format(dt)} ${dt.getUTCDate()}`;

    raw.push({
      key: date,
      axisLabel,
      tipTitle: weekdayDayYearFmt.format(dt),
      actualCum: actualCumVal,
      forecastCum: forecastCumVal,
      backtestCum: backtestCumVal,
      actualDelta,
      projectedDelta,
      backtestDelta,
      isNow,
    });
  }

  if (complete) {
    const lastIdx = raw.length - 1;
    anchorBacktest(raw, lastIdx, lastIdx >= 0 ? raw[lastIdx].actualCum : null);
  } else {
    const nowIdx = raw.findIndex((point) => point.isNow);
    anchorBacktest(raw, nowIdx, nowIdx >= 0 ? raw[nowIdx].forecastCum : null);
  }
  const points = toPredictedPoints(raw);

  const tickIndices = horizonKey === 'year' ? yearTickIndices(dates) : evenTicks(n);

  return {
    points,
    tickIndices,
    projectedTotal,
    rangeDescription,
    subtitle: 'cumulative total · actual vs predicted',
    isHourly: false,
    nowLabel: 'TODAY',
  };
}

type ChartData = {
  tokens: ChartSeries;
  cost: ChartSeries;
  stat: PeriodStat;
  span: PeriodSpan;
  trimmed: boolean;
  emptyRange: boolean;
};

const CONF_CLASS: Record<ForecastConfidence, string> = {
  high: s.chipHigh,
  medium: s.chipMedium,
  low: s.chipLow,
  none: s.chipNone,
};

/**
 * Forecast: cumulative actual-vs-predicted tokens and cost for the current day
 * (hourly), week, month, year, or a custom From/To date range (past-only or up
 * to 730 days including today), with 80% ranges, end-of-period cards, and
 * rolling-origin backtest accuracy.
 */
export function ForecastTab({ data }: { data: StatsResponse }) {
  const [horizonKey, setHorizonKey] = useState<HorizonKey>('month');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');

  const daily = data.series.daily;
  const hourly = data.series.hourly;
  const todayHourly = data.series.todayHourly ?? EMPTY_TODAY_HOURLY;
  const rangeFrom = data.range.from;
  const firstRangeDay = data.daily[0]?.date;
  const generatedAt = data.generatedAt;

  const todayKey = daily.length > 0 ? daily[daily.length - 1].date : '';
  const hasDay = todayKey !== '';
  const firstHistoryDate = daily.length > 0 ? daily[0].date : todayKey;
  // Full calendar-year ranges are allowed when history starts mid-year (the
  // chart still begins at the first recorded day), but never before the model's
  // 731-day window (today - 730 .. today).
  const historyYearStart = hasDay ? `${firstHistoryDate.slice(0, 4)}-01-01` : '';
  const modelWindowStart = hasDay ? addDays(todayKey, -730) : '';
  const minDate = hasDay ? (historyYearStart > modelWindowStart ? historyYearStart : modelWindowStart) : '';
  const maxFrom = todayKey;
  const maxTo = hasDay ? addDays(todayKey, 729) : '';
  const defaultFrom = hasDay ? addDays(todayKey, -29) : '';
  const defaultTo = todayKey;
  const customFromValue = hasDay
    ? clampDate(isValidDayKey(customFrom) ? customFrom : defaultFrom, minDate, maxFrom)
    : '';
  const customToValue = hasDay
    ? clampDate(isValidDayKey(customTo) ? customTo : defaultTo, minDate, maxTo)
    : '';
  const customStart = hasDay ? (customFromValue <= customToValue ? customFromValue : customToValue) : '';
  const customEnd = hasDay ? (customFromValue <= customToValue ? customToValue : customFromValue) : '';
  const customComplete = horizonKey === 'custom' && hasDay && customEnd < todayKey;
  const customRemaining =
    horizonKey === 'custom' && hasDay && !customComplete ? daysInclusive(todayKey, customEnd) : 0;

  const hasUsage = useMemo(() => daily.some((row) => row.tokens > 0 || row.cost > 0), [daily]);
  // Completed rows exclude today's partial row. The content key keeps heavy
  // model work stable across polls that only change today's partial numbers.
  const completedKey = useMemo(
    () => completedHistoryKey(daily.length > 0 ? daily.slice(0, -1) : []),
    [daily],
  );
  const completed = daily.length > 0 ? daily.slice(0, -1) : [];
  const backtest = useMemo(() => backtestSummary(completed), [completedKey]);
  const now = useMemo(
    () => serverLocalNow(rangeFrom, firstRangeDay, generatedAt),
    [rangeFrom, firstRangeDay, generatedAt],
  );
  const timeBucket = Math.floor(now.minutes / 5);
  // One-step predictions for every completed day plus today's row, which is a
  // zero placeholder so its prediction fits only on completed history.
  const histTok = useMemo(
    () =>
      todayKey
        ? historicalPredictions([...completed, { date: todayKey, tokens: 0, cost: 0 }], 'tokens')
        : [],
    [completedKey, todayKey],
  );
  const histCost = useMemo(
    () =>
      todayKey
        ? historicalPredictions([...completed, { date: todayKey, tokens: 0, cost: 0 }], 'cost')
        : [],
    [completedKey, todayKey],
  );

  const spans = useMemo(() => (todayKey ? buildPeriodSpans(todayKey) : null), [todayKey]);
  // Fixed 730-day horizon covers every calendar period and custom range end
  // (custom To is capped at today + 729). The nowcast refreshes per 5-minute
  // bucket or when completed history changes, not on every 2s poll.
  const tokenFc = useMemo(
    () => forecastUsage(daily, { metric: 'tokens', horizon: MAX_HORIZON, hourly, now }),
    [completedKey, timeBucket],
  );
  const costFc = useMemo(
    () => forecastUsage(daily, { metric: 'cost', horizon: MAX_HORIZON, hourly, now }),
    [completedKey, timeBucket],
  );

  const chartData = useMemo<ChartData | null>(() => {
    if (!spans || !todayKey || daily.length === 0) return null;
    const span: PeriodSpan =
      horizonKey === 'day'
        ? spans.today
        : horizonKey === 'custom'
          ? { start: customStart, end: customEnd, remaining: customRemaining }
          : spans[horizonKey];
    const stat = computePeriodStat(daily, todayKey, span, tokenFc, costFc);
    const firstHist = daily[0]?.date ?? todayKey;
    // Begin from where recorded history begins when it starts after the period start.
    const windowStart = horizonKey === 'day' ? todayKey : span.start > firstHist ? span.start : firstHist;
    const trimmed = horizonKey !== 'day' && windowStart > span.start;
    const emptyRange = horizonKey !== 'day' && span.end < windowStart;
    const complete = horizonKey === 'custom' && span.end < todayKey;

    if (horizonKey === 'day') {
      const currentHour = clamp(Math.floor(now.minutes / 60), 0, 23);
      const startHour = findStartHour(todayHourly, currentHour);
      const tickIndices = hourlyTickIndices(startHour);
      const tokens = buildHourlySeries({
        metric: 'tokens',
        fc: tokenFc,
        todayKey,
        hourly,
        todayHourly,
        currentHour,
        nowMinutes: now.minutes,
        startHour,
        tickIndices,
        projectedTotal: stat.projectedTok,
      });
      const cost = buildHourlySeries({
        metric: 'cost',
        fc: costFc,
        todayKey,
        hourly,
        todayHourly,
        currentHour,
        nowMinutes: now.minutes,
        startHour,
        tickIndices,
        projectedTotal: stat.projectedCost,
      });
      return { tokens, cost, stat, span, trimmed, emptyRange };
    }

    const tokens = buildDailySeries({
      metric: 'tokens',
      fc: tokenFc,
      daily,
      histPreds: histTok,
      todayKey,
      horizonKey,
      periodEnd: span.end,
      windowStart,
      complete,
      projectedTotal: stat.projectedTok,
    });
    const cost = buildDailySeries({
      metric: 'cost',
      fc: costFc,
      daily,
      histPreds: histCost,
      todayKey,
      horizonKey,
      periodEnd: span.end,
      windowStart,
      complete,
      projectedTotal: stat.projectedCost,
    });
    return { tokens, cost, stat, span, trimmed, emptyRange };
  }, [
    spans,
    todayKey,
    daily,
    todayHourly,
    hourly,
    now,
    horizonKey,
    customStart,
    customEnd,
    customRemaining,
    tokenFc,
    costFc,
    histTok,
    histCost,
  ]);

  if (daily.length === 0 || !hasUsage || !spans || !chartData) {
    return (
      <div className={s.root}>
        <section className={s.panel} aria-labelledby="forecast-empty-title">
          <header className={s.head}>
            <div className={s.headText}>
              <p className={s.eyebrow}>01 · forecast</p>
              <h2 className={s.title} id="forecast-empty-title">
                Forecast
              </h2>
            </div>
          </header>
          <p className={s.empty}>No usage recorded yet. A forecast needs at least one day of history.</p>
        </section>
      </div>
    );
  }

  const { stat: selectedStat, span: selectedSpan, tokens: tokenSeries, cost: costSeries, trimmed, emptyRange } =
    chartData;

  const isCompletedCustom = horizonKey === 'custom' && selectedSpan.end < todayKey;
  const customShortLabel =
    customStart === customEnd ? formatMonthDayYear(customStart) : formatRange(customStart, customEnd);
  const customRangeLabel =
    customStart === customEnd
      ? formatMonthDayYear(customStart)
      : `${formatMonthDayYear(customStart)} – ${formatMonthDayYear(customEnd)}`;

  const heading =
    horizonKey === 'day'
      ? 'Today · hourly'
      : horizonKey === 'week'
        ? 'This week'
        : horizonKey === 'month'
          ? 'This month'
          : horizonKey === 'year'
            ? 'This year'
            : 'Custom range';

  const metaLabel =
    horizonKey === 'day'
      ? `${weekdayDayYearFmt.format(parseDay(todayKey))} · hourly · actual so far + predicted finish`
      : horizonKey === 'custom'
        ? `${customRangeLabel} · ${customComplete ? 'completed range' : 'actual so far + predicted finish'}`
        : `${formatRange(selectedSpan.start, selectedSpan.end)} · actual so far + predicted finish`;

  const periodShortLabel =
    horizonKey === 'day'
      ? 'today'
      : horizonKey === 'custom'
        ? customStart === todayKey
          ? 'today'
          : `${formatMonthDay(customStart)} – ${formatMonthDay(todayKey)}`
        : `${formatMonthDay(selectedSpan.start)} – ${formatMonthDay(todayKey)}`;

  const historyStart = daily[0]?.date ?? todayKey;
  const partialYear = historyStart > `${todayKey.slice(0, 4)}-01-01`;
  const customRangeDays = daysInclusive(customStart, customEnd);

  const periodCards = [
    { key: 'today', label: 'End of today', dateLabel: formatWeekdayDay(spans.today.end), span: spans.today },
    { key: 'week', label: 'End of week', dateLabel: formatWeekdayDay(spans.week.end), span: spans.week },
    { key: 'month', label: 'End of month', dateLabel: formatMonthDay(spans.month.end), span: spans.month },
    { key: 'year', label: 'End of year', dateLabel: formatMonthDay(spans.year.end), span: spans.year },
  ].map((item) => ({
    ...item,
    stat: computePeriodStat(daily, todayKey, item.span, tokenFc, costFc),
  }));

  const confTokens = tokenFc.model.confidence;
  const confCost = costFc.model.confidence;

  const warnings: string[] = [];
  if (selectedSpan.remaining > 30) {
    warnings.push('Beyond 30 days the range is an extrapolation, not a backtested guarantee.');
  }
  if (confTokens === 'low' || confTokens === 'none' || confCost === 'low' || confCost === 'none') {
    warnings.push('Sparse or zero-heavy history: treat this forecast as low confidence.');
  }
  if (confCost === 'medium') warnings.push('Cost can jump when the model or price mix changes.');

  function handleFromChange(value: string): void {
    if (!hasDay || !isValidDayKey(value)) return;
    const nextFrom = clampDate(value, minDate, maxFrom);
    setCustomFrom(nextFrom);
    setCustomTo(nextFrom > customEnd ? nextFrom : customEnd);
  }

  function handleToChange(value: string): void {
    if (!hasDay || !isValidDayKey(value)) return;
    const nextTo = clampDate(value, minDate, maxTo);
    setCustomTo(nextTo);
    setCustomFrom(nextTo < customStart ? nextTo : customStart);
  }

  return (
    <div className={s.root}>
      {/* 01 · Forecast hero */}
      <section className={s.panel} aria-labelledby="forecast-title">
        <header className={s.head}>
          <div className={s.headText}>
            <p className={s.eyebrow}>01 · forecast</p>
            <h2 className={s.title} id="forecast-title">
              {heading}
            </h2>
            <p className={s.meta}>{metaLabel}</p>
          </div>
          <p className={s.note}>actual vs predicted · backtested</p>
        </header>

        <div className={s.horizonBar}>
          <span className={s.horizonLabel} id="forecast-period-label">
            Period
          </span>
          <div className={s.horizonGroup} role="group" aria-labelledby="forecast-period-label">
            {HORIZON_PRESETS.map((preset) => (
              <button
                key={preset.key}
                type="button"
                className={s.hButton}
                aria-pressed={horizonKey === preset.key}
                onClick={() => setHorizonKey(preset.key)}
              >
                {preset.label}
              </button>
            ))}
            {horizonKey === 'custom' ? (
              <span className={s.dateRange}>
                <label className={s.dateField}>
                  <span>From</span>
                  <input
                    type="date"
                    aria-label="Custom range start date"
                    value={customFromValue}
                    min={minDate}
                    max={maxFrom}
                    onChange={(event) => handleFromChange(event.target.value)}
                  />
                </label>
                <span className={s.dateSep} aria-hidden="true">
                  –
                </span>
                <label className={s.dateField}>
                  <span>To</span>
                  <input
                    type="date"
                    aria-label="Custom range end date"
                    value={customToValue}
                    min={minDate}
                    max={maxTo}
                    onChange={(event) => handleToChange(event.target.value)}
                  />
                </label>
              </span>
            ) : null}
          </div>
        </div>

        <dl className={s.kpis}>
          {isCompletedCustom ? (
            <>
              <div className={s.kpi}>
                <dt className={s.kpiLabel}>Tokens used</dt>
                <dd className={s.kpiValue}>{formatTokens(selectedStat.usedTok)}</dd>
                <dd className={s.kpiSub}>{customShortLabel} · complete</dd>
              </div>
              <div className={s.kpi}>
                <dt className={s.kpiLabel}>Average / day</dt>
                <dd className={s.kpiValue}>{formatTokens(selectedStat.usedTok / customRangeDays)}</dd>
                <dd className={s.kpiSub}>{usdShort(selectedStat.usedCost / customRangeDays)} per day in cost</dd>
              </div>
              <div className={s.kpi}>
                <dt className={s.kpiLabel}>Cost used</dt>
                <dd className={s.kpiValue}>{usdShort(selectedStat.usedCost)}</dd>
                <dd className={s.kpiSub}>{customShortLabel} · complete</dd>
              </div>
              <div className={s.kpi}>
                <dt className={s.kpiLabel}>Average cost / day</dt>
                <dd className={s.kpiValue}>{usdShort(selectedStat.usedCost / customRangeDays)}</dd>
                <dd className={s.kpiSub}>{formatTokens(selectedStat.usedTok / customRangeDays)} tokens per day</dd>
              </div>
            </>
          ) : (
            <>
              <div className={s.kpi}>
                <dt className={s.kpiLabel}>Tokens used so far</dt>
                <dd className={s.kpiValue}>{formatTokens(selectedStat.usedTok)}</dd>
                <dd className={s.kpiSub}>{periodShortLabel} · actual</dd>
              </div>
              <div className={s.kpi}>
                <dt className={s.kpiLabel}>Projected tokens</dt>
                <dd className={s.kpiValue}>{formatTokens(selectedStat.projectedTok)}</dd>
                <dd className={s.kpiSub}>
                  <span className={s.subLine}>
                    80% range {formatTokens(selectedStat.lo80Tok)} – {formatTokens(selectedStat.hi80Tok)}
                  </span>
                  <span className={s.subLine}>{formatTokens(selectedStat.toGoTok)} to go</span>
                </dd>
              </div>
              <div className={s.kpi}>
                <dt className={s.kpiLabel}>Cost used so far</dt>
                <dd className={s.kpiValue}>{usdShort(selectedStat.usedCost)}</dd>
                <dd className={s.kpiSub}>{periodShortLabel} · actual</dd>
              </div>
              <div className={s.kpi}>
                <dt className={s.kpiLabel}>Projected cost</dt>
                <dd className={s.kpiValue}>{usdShort(selectedStat.projectedCost)}</dd>
                <dd className={s.kpiSub}>
                  <span className={s.subLine}>
                    80% range {usdShort(selectedStat.lo80Cost)} – {usdShort(selectedStat.hi80Cost)}
                  </span>
                  <span className={s.subLine}>{usdShort(selectedStat.toGoCost)} to go</span>
                </dd>
              </div>
            </>
          )}
        </dl>

        <div className={s.charts}>
          <div className={s.chartCell}>
            <ForecastChart
              metric="tokens"
              title="Tokens"
              subtitle={tokenSeries.subtitle}
              points={tokenSeries.points}
              tickIndices={tokenSeries.tickIndices}
              isHourly={tokenSeries.isHourly}
              nowLabel={tokenSeries.nowLabel}
              projectedTotal={tokenSeries.projectedTotal}
              rangeDescription={tokenSeries.rangeDescription}
              emptyMessage={emptyRange ? 'No recorded usage in this range' : undefined}
            />
          </div>
          <div className={s.chartCell}>
            <ForecastChart
              metric="cost"
              title="Cost"
              subtitle={costSeries.subtitle}
              points={costSeries.points}
              tickIndices={costSeries.tickIndices}
              isHourly={costSeries.isHourly}
              nowLabel={costSeries.nowLabel}
              projectedTotal={costSeries.projectedTotal}
              rangeDescription={costSeries.rangeDescription}
              emptyMessage={emptyRange ? 'No recorded usage in this range' : undefined}
            />
          </div>
        </div>

        <p className={s.footnote}>
          {horizonKey === 'custom'
            ? customComplete
              ? 'Completed range: cumulative actual vs the one-step predicted path (scaled to meet the final actual total). Past-only range, so no forward forecast or 80% range applies.'
              : 'Cumulative totals for the selected range. Actual is the ivory line; the single predicted line combines elapsed one-step predictions (scaled to meet today’s forecast) with the forecast to the range end. 80% ranges are in the summary; cost spikes from premium models remain the biggest uncertainty.'
            : 'Cumulative totals for the selected period. Actual is the ivory line; the single predicted line combines elapsed one-step predictions (scaled to meet today’s forecast) with the forecast to period end. 80% ranges are in the summary; cost spikes from premium models remain the biggest uncertainty.'}
          {trimmed ? ` History starts ${formatDay(historyStart)}.` : ''}
        </p>
      </section>

      {/* 02 · All periods */}
      <section className={s.panel} aria-labelledby="period-title">
        <header className={s.head}>
          <div className={s.headText}>
            <p className={s.eyebrow}>02 · all periods</p>
            <h2 className={s.title} id="period-title">
              Where each period lands
            </h2>
          </div>
          <p className={s.note}>actual so far + predicted finish</p>
        </header>

        <div className={s.periods}>
          {periodCards.map((card) => (
            <div className={s.periodCard} key={card.key}>
              <div className={s.periodTop}>
                <span className={s.periodLabel}>{card.label}</span>
                <span className={s.periodDate}>{card.dateLabel}</span>
              </div>
              <p className={s.periodValue}>{formatTokens(card.stat.projectedTok)}</p>
              <p className={s.periodCost}>{usdShort(card.stat.projectedCost)}</p>
              <div className={s.bar} aria-hidden="true">
                <span className={s.barFill} style={{ width: `${(card.stat.progress * 100).toFixed(1)}%` }} />
              </div>
              <p className={s.periodSub}>
                {formatTokens(card.stat.usedTok)} so far · {formatTokens(card.stat.toGoTok)} to go
              </p>
              <p className={s.periodSub}>
                {usdShort(card.stat.usedCost)} so far · {usdShort(card.stat.toGoCost)} to go
              </p>
            </div>
          ))}
        </div>

        <p className={s.footnote}>
          So far covers the recorded history; projected finish = actual through yesterday + forecast from today to
          period end.{partialYear ? ` Year-to-date starts ${formatDay(historyStart)}.` : ''}
        </p>
      </section>

      {/* 03 · Model & accuracy */}
      <section className={s.panel} aria-labelledby="model-title">
        <header className={s.head}>
          <div className={s.headText}>
            <p className={s.eyebrow}>03 · model check</p>
            <h2 className={s.title} id="model-title">
              How the forecast is made
            </h2>
          </div>
          <p className={s.note}>rolling-origin backtest</p>
        </header>

        <div className={s.modelGrid}>
          <dl className={s.methods}>
            <div className={s.methodRow}>
              <dt className={s.methodLabel}>Tokens</dt>
              <dd className={s.methodText}>
                Weekday-adjusted recent level: a fast EWMA(0.6) blended with a 28-day deseasonalized mean. Weekday
                factors come from the last 56 completed days and fade partly; the fast weight decays with a 7-day
                half-life. No runaway trend.
              </dd>
            </div>
            <div className={s.methodRow}>
              <dt className={s.methodLabel}>Cost</dt>
              <dd className={s.methodText}>
                50% token forecast × median cost per token (last 5 active days) + 50% median recent daily cost. This
                adapts within days when your model or price mix changes.
              </dd>
            </div>
            <div className={s.methodRow}>
              <dt className={s.methodLabel}>Chart &amp; range</dt>
              <dd className={s.methodText}>
                Charts accumulate actual and predicted usage across the selected period (hourly for Today). The
                predicted line combines elapsed one-step predictions, scaled to today’s forecast, with the forecast to
                period end; a custom range can be entirely in the past or extend up to 730 days including today. True accuracy is
                in the backtest table. 80% ranges come from empirical rolling-origin errors and widen with horizon;
                beyond 30 days they are extrapolated.
              </dd>
            </div>
          </dl>

          <div className={s.accuracy}>
            <div className={s.chips}>
              <span className={`${s.chip} ${CONF_CLASS[confTokens]}`}>tokens: {titleCase(confTokens)}</span>
              <span className={`${s.chip} ${CONF_CLASS[confCost]}`}>cost: {titleCase(confCost)}</span>
            </div>

            <div className={s.tableWrap}>
              <table className={s.table}>
                <thead>
                  <tr>
                    <th scope="col">Horizon</th>
                    <th scope="col" className={s.num}>
                      Tokens WAPE
                    </th>
                    <th scope="col" className={s.num}>
                      Cost WAPE
                    </th>
                    <th scope="col" className={s.num}>
                      Origins
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {BACKTEST_HORIZONS.map((h) => {
                    const tok = findBacktestCell(backtest.tokens, h);
                    const cost = findBacktestCell(backtest.cost, h);
                    const origins = Math.max(tok?.n ?? 0, cost?.n ?? 0);
                    return (
                      <tr key={h}>
                        <th scope="row">
                          {h} {h === 1 ? 'day' : 'days'}
                        </th>
                        <td className={s.num}>{formatWape(tok?.wapeTotal)}</td>
                        <td className={s.num}>{formatWape(cost?.wapeTotal)}</td>
                        <td className={s.num}>{origins > 0 ? formatNumber(origins) : '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className={s.notes}>
              <p className={s.caption}>
                WAPE = total absolute error ÷ actual total across all rolling origins (models learn only from earlier
                days). Horizons beyond 30 days are extrapolated.
              </p>
              {warnings.map((warning) => (
                <p className={s.warn} key={warning}>
                  {warning}
                </p>
              ))}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
