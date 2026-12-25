#!/usr/bin/env node
/**
 * Self-check for the forecast model in src/lib/forecast.ts.
 *
 *   node scripts/check-forecast.mjs
 *
 * Node 24 strips the TypeScript annotations on import, so this exercises the
 * real module the Forecast page uses. Deterministic synthetic data only.
 */
import assert from 'node:assert/strict';
import {
  forecastSeries,
  forecastUsage,
  completionFraction,
  projectEndOfDay,
  backtestSummary,
  serverLocalNow,
  historicalPredictions,
  hourProfile,
} from '../src/lib/forecast.ts';

let checks = 0;

function pass(label) {
  checks += 1;
  console.log(`ok ${checks} - ${label}`);
}

// ---------------------------------------------------------------- helpers

const DAY_MS = 86_400_000;

function toTs(date) {
  return Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10));
}

function fmtDate(ts) {
  return new Date(ts).toISOString().slice(0, 10);
}

function addDays(date, k) {
  return fmtDate(toTs(date) + k * DAY_MS);
}

function near(a, b, tol = 1e-9) {
  return Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));
}

function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Deterministic positive series ending 2026-12-24 (a Thursday). */
function makeSeries(n, seed = 7, endDate = '2026-12-24') {
  const rand = lcg(seed);
  const rows = [];
  for (let i = 0; i < n; i++) {
    const date = addDays(endDate, -(n - 1 - i));
    const dow = new Date(toTs(date)).getUTCDay();
    const weekday = dow === 0 || dow === 1 || dow === 6 ? 1.3 : dow === 2 || dow === 3 ? 0.75 : 1;
    const growth = 1 + 0.01 * i;
    const spike = i % 9 === 0 ? 1.5 : 1;
    const tokens = Math.round((50_000_000 + 20_000_000 * rand()) * weekday * growth * spike);
    const cost = Number(((tokens / 1e6) * (0.4 + 0.8 * rand())).toFixed(4));
    rows.push({ date, tokens, cost });
  }
  return rows;
}

/** Deterministic hour-of-week profile: all weekday-hours have positive weight. */
function makeHourly() {
  const rows = [];
  for (let dow = 0; dow < 7; dow++) {
    for (let hour = 0; hour < 24; hour++) {
      const active = hour >= 9 && hour <= 23 ? 1 : 0.05;
      const peak = hour >= 14 && hour <= 21 ? 2 : 1;
      const tokens = Math.round(1_000_000 * active * peak * (1 + 0.1 * dow));
      const cost = Number((tokens / 1e6) * (0.5 + 0.2 * ((hour + dow) % 3)) + 1);
      rows.push({ dow, hour, tokens, cost });
    }
  }
  return rows;
}

function uniformHourly(dow = 0, tokenWeight = 1, costWeight = 2) {
  const rows = [];
  for (let hour = 0; hour < 24; hour++) rows.push({ dow, hour, tokens: tokenWeight, cost: costWeight });
  return rows;
}

function assertShares(shares, label) {
  assert.equal(shares.length, 24, `${label}: 24 shares`);
  assert.ok(
    shares.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0),
    `${label}: all shares finite and nonnegative`
  );
  assert.ok(near(shares.reduce((a, b) => a + b, 0), 1, 1e-12), `${label}: shares sum to 1`);
}

function assertBand(point, label) {
  for (const key of ['forecast', 'lo80', 'hi80', 'lo50', 'hi50']) {
    assert.ok(
      typeof point[key] === 'number' && Number.isFinite(point[key]) && point[key] >= 0,
      `${label}.${key} must be finite and nonnegative (got ${point[key]})`
    );
  }
  assert.ok(point.lo80 <= point.forecast, `${label}: lo80 <= forecast`);
  assert.ok(point.forecast <= point.hi80, `${label}: forecast <= hi80`);
  assert.ok(point.lo50 <= point.forecast, `${label}: lo50 <= forecast`);
  assert.ok(point.forecast <= point.hi50, `${label}: forecast <= hi50`);
  assert.ok(point.lo80 <= point.lo50, `${label}: lo80 <= lo50`);
  assert.ok(point.hi50 <= point.hi80, `${label}: hi50 <= hi80`);
}

function assertSeriesCore(series, label) {
  assert.ok(Number.isInteger(series.horizon) && series.horizon >= 1 && series.horizon <= 730, `${label}: horizon in 1..730`);
  assert.equal(series.daily.length, series.horizon, `${label}: daily length`);
  assert.equal(series.cumulative.length, series.horizon, `${label}: cumulative length`);
  assert.equal(series.daily[0].date, series.startDate, `${label}: startDate is first daily date`);
  assert.equal(series.daily[series.horizon - 1].date, series.endDate, `${label}: endDate is last daily date`);
  for (let i = 0; i < series.horizon; i++) {
    if (i > 0) {
      assert.ok(series.daily[i].date > series.daily[i - 1].date, `${label}: dates strictly increasing at ${i}`);
      assert.equal(series.daily[i].date, addDays(series.daily[i - 1].date, 1), `${label}: dates consecutive at ${i}`);
    }
    assert.equal(series.cumulative[i].date, series.daily[i].date, `${label}: cumulative date ${i}`);
    assertBand(series.daily[i], `${label} daily[${i}]`);
    assertBand(series.cumulative[i], `${label} cumulative[${i}]`);
  }
  let running = 0;
  for (let i = 0; i < series.horizon; i++) {
    running += series.daily[i].forecast;
    assert.ok(near(series.cumulative[i].forecast, running), `${label}: cumulative[${i}] is running sum`);
  }
  const last = series.cumulative[series.horizon - 1];
  for (const key of ['forecast', 'lo80', 'hi80', 'lo50', 'hi50']) {
    assert.equal(series.totals[key], last[key], `${label}: totals.${key} equals last cumulative`);
  }
  assert.ok(near(series.totals.forecast, running), `${label}: totals.forecast equals daily sum`);
  assert.ok(['none', 'low', 'medium', 'high'].includes(series.model.confidence), `${label}: confidence enum`);
  assert.ok(Array.isArray(series.model.warnings), `${label}: warnings array`);
  assert.ok(series.model.warnings.every((w) => typeof w === 'string'), `${label}: warning strings`);
  assert.ok(typeof series.model.name === 'string' && series.model.name.length > 0, `${label}: model name`);
  assert.ok(Number.isInteger(series.model.effectiveHistoryDays) && series.model.effectiveHistoryDays >= 0, `${label}: effectiveHistoryDays`);
  assert.ok(series.model.zeroRateLast7 >= 0 && series.model.zeroRateLast7 <= 1, `${label}: zeroRateLast7`);
  assert.ok(series.model.zeroRateLast28 >= 0 && series.model.zeroRateLast28 <= 1, `${label}: zeroRateLast28`);
  assert.ok(Number.isInteger(series.model.trailingZeroRun) && series.model.trailingZeroRun >= 0, `${label}: trailingZeroRun`);
  const cal = series.model.calibration;
  assert.ok(Number.isFinite(cal.kappa) && cal.kappa > 0, `${label}: cal.kappa`);
  assert.ok(Number.isInteger(cal.maxCalibratedHorizon) && cal.maxCalibratedHorizon >= 0, `${label}: cal.maxCalibratedHorizon`);
  assert.ok(Number.isInteger(cal.originsEvaluated) && cal.originsEvaluated >= 0, `${label}: cal.originsEvaluated`);
  for (const hKey of ['residualsAtH1', 'residualsAtHMax']) {
    assert.ok(Number.isFinite(cal[hKey].daily) && cal[hKey].daily >= 0, `${label}: cal.${hKey}.daily`);
    assert.ok(Number.isFinite(cal[hKey].cumulative) && cal[hKey].cumulative >= 0, `${label}: cal.${hKey}.cumulative`);
  }
  assert.ok(Array.isArray(cal.fallbackHorizons) && cal.fallbackHorizons.every((h) => Number.isInteger(h)), `${label}: fallbackHorizons`);
  assert.ok(Number.isInteger(cal.calibrateHorizonsBeyond) && cal.calibrateHorizonsBeyond >= 0, `${label}: calibrateHorizonsBeyond`);
}

function assertUsage(usage, input, metric, horizon, label) {
  assertSeriesCore(usage, label);
  assert.equal(usage.metric, metric, `${label}: metric`);
  assert.equal(usage.horizon, horizon, `${label}: horizon`);
  const lastRow = input.length ? input[input.length - 1] : null;
  const completed = input.slice(0, -1);
  if (lastRow) {
    assert.equal(usage.startDate, lastRow.date, `${label}: starts today`);
    assert.equal(usage.daily[0].date, lastRow.date, `${label}: day 0 is today`);
    assert.equal(usage.todayActual, lastRow[metric], `${label}: todayActual`);
  } else {
    assert.equal(usage.todayActual, 0, `${label}: empty todayActual`);
  }
  assert.equal(usage.model.effectiveHistoryDays, completed.length, `${label}: effectiveHistoryDays = completed rows`);
  assert.equal(usage.partialLastDay, input.length > 0, `${label}: partialLastDay`);
  assert.equal(usage.model.partialLastDay, usage.partialLastDay, `${label}: model.partialLastDay`);
  if (usage.todayFraction !== null) {
    assert.ok(usage.todayFraction >= 0.01 && usage.todayFraction <= 0.98, `${label}: todayFraction range`);
  }
  assert.equal(
    usage.todayProjected,
    projectEndOfDay(usage.todayActual, usage.todayBaseline, usage.todayFraction),
    `${label}: todayProjected matches projectEndOfDay`
  );
  assert.ok(usage.todayProjected >= usage.todayActual, `${label}: projected >= actual`);
  assert.ok(Number.isFinite(usage.todayBaseline) && usage.todayBaseline >= 0, `${label}: baseline finite nonnegative`);
  assert.equal(usage.daily[0].forecast, usage.todayProjected, `${label}: day 0 forecast = todayProjected`);
  assert.equal(usage.cumulative[0].forecast, usage.todayProjected, `${label}: cumulative day 0 = todayProjected`);
  assert.ok(usage.daily[0].lo80 >= usage.todayActual && usage.daily[0].lo50 >= usage.todayActual, `${label}: day 0 lower bounds >= todayActual`);
  assert.ok(usage.cumulative[0].lo80 >= usage.todayActual && usage.cumulative[0].lo50 >= usage.todayActual, `${label}: cumulative day 0 lower bounds >= todayActual`);
  // Today counted once: total = projected today + future days.
  let futureSum = 0;
  for (let i = 1; i < usage.horizon; i++) futureSum += usage.daily[i].forecast;
  assert.ok(near(usage.totals.forecast, usage.todayProjected + futureSum), `${label}: totals = todayProjected + future days`);
  // Future daily rows are the core forecast untouched.
  const core = forecastSeries(completed, { metric, horizon, startDate: usage.startDate });
  assert.ok(near(usage.todayBaseline, core.daily[0]?.forecast ?? 0), `${label}: todayBaseline matches core day 0`);
  for (let i = 1; i < usage.horizon; i++) {
    assert.deepEqual(usage.daily[i], core.daily[i], `${label}: future daily[${i}] unchanged`);
  }
  if (completed.length > 0) {
    assert.ok(usage.model.warnings.includes('partial-last-day-dropped-from-fit'), `${label}: partial-day warning`);
  }
}

// ---------------------------------------------------------------- forecastSeries edge cases

{
  const empty = forecastSeries([], { metric: 'tokens', horizon: 7, startDate: '2027-01-10' });
  assertSeriesCore(empty, 'empty');
  assert.equal(empty.startDate, '2027-01-10');
  assert.equal(empty.endDate, '2027-01-16');
  assert.equal(empty.lastObservedDate, null);
  assert.equal(empty.model.confidence, 'none');
  assert.equal(empty.model.effectiveHistoryDays, 0);
  assert.ok(empty.model.warnings.includes('no-data'));
  assert.equal(empty.totals.forecast, 0);
  assert.equal(empty.totals.hi80, 0);
  const emptyDefault = forecastSeries([], { metric: 'cost', horizon: 3 });
  assertSeriesCore(emptyDefault, 'empty-default');
  assert.match(emptyDefault.startDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(emptyDefault.totals.forecast, 0);
  pass('forecastSeries empty input -> zero forecast, no-data warning');
}

{
  const zeros = Array.from({ length: 30 }, (_, i) => ({ date: addDays('2026-12-24', -(29 - i)), tokens: 0, cost: 0 }));
  for (const metric of ['tokens', 'cost']) {
    const series = forecastSeries(zeros, { metric, horizon: 7 });
    assertSeriesCore(series, `all-zero-${metric}`);
    assert.equal(series.startDate, '2026-12-25');
    assert.equal(series.totals.forecast, 0);
    assert.equal(series.totals.lo80, 0);
    assert.equal(series.totals.hi80, 0);
    assert.equal(series.model.confidence, 'none');
    assert.equal(series.model.effectiveHistoryDays, 30);
    assert.equal(series.model.zeroRateLast7, 1);
    assert.equal(series.model.zeroRateLast28, 1);
    assert.equal(series.model.trailingZeroRun, 30);
    assert.ok(series.model.warnings.includes('all-zero-history'));
    assert.ok(!series.model.warnings.includes('intervals-fallback-or-degenerate'));
  }
  pass('forecastSeries all-zero history -> zeros, confidence none');
}

{
  const row = { date: '2026-12-24', tokens: 500, cost: 2 };
  const tok = forecastSeries([row], { metric: 'tokens', horizon: 7 });
  assertSeriesCore(tok, 'single-row-tokens');
  assert.equal(tok.startDate, '2026-12-25');
  assert.equal(tok.lastObservedDate, '2026-12-24');
  assert.equal(tok.model.effectiveHistoryDays, 1);
  assert.equal(tok.model.confidence, 'low');
  for (const day of tok.daily) assert.ok(near(day.forecast, 500), 'single row forecast flat at observed value');
  assert.equal(tok.totals.forecast, 3500);
  assert.deepEqual(tok.model.calibration.fallbackHorizons, [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(tok.model.calibration.residualsAtH1, { daily: 0, cumulative: 0 });
  assert.ok(tok.model.warnings.includes('short-history'));
  assert.ok(tok.model.warnings.includes('intervals-fallback-or-degenerate'));

  const cost = forecastSeries([row], { metric: 'cost', horizon: 7 });
  assertSeriesCore(cost, 'single-row-cost');
  for (const day of cost.daily) assert.ok(near(day.forecast, 2), 'single row cost flat');
  assert.equal(cost.totals.forecast, 14);
  pass('forecastSeries single row -> flat value, no trend explosion');
}

{
  const rows = makeSeries(10, 3);
  for (const metric of ['tokens', 'cost']) {
    const series = forecastSeries(rows, { metric, horizon: 7 });
    assertSeriesCore(series, `short-${metric}`);
    assert.equal(series.model.effectiveHistoryDays, 10);
    assert.equal(series.model.confidence, 'low');
    assert.ok(series.model.warnings.includes('short-history'));
    assert.ok(series.daily.every((d) => d.forecast > 0));
  }
  pass('forecastSeries short history -> low confidence, weekday factors off');
}

{
  const base = makeSeries(30, 11);
  const spiked = base.map((r, i) => (i === 29 ? { date: r.date, tokens: 1e12, cost: 50_000 } : r));
  const tok = forecastSeries(spiked, { metric: 'tokens', horizon: 30 });
  assertSeriesCore(tok, 'spike-tokens');
  assert.ok(tok.daily[0].forecast <= 10 * 1e12, 'spike capped at 10x recent max');
  assert.ok(tok.daily[0].forecast < 1e12, 'spike damped below the raw spike');
  assert.ok(tok.daily[0].forecast > 0);
  const cost = forecastSeries(spiked, { metric: 'cost', horizon: 30 });
  assertSeriesCore(cost, 'spike-cost');

  const extreme = base.map((r, i) => (i === 29 ? { date: r.date, tokens: 1e300, cost: 1e300 } : r));
  const extTok = forecastSeries(extreme, { metric: 'tokens', horizon: 30 });
  assertSeriesCore(extTok, 'extreme-tokens');
  assert.ok(extTok.daily[0].forecast <= 1e15);
  const extCost = forecastSeries(extreme, { metric: 'cost', horizon: 30 });
  assertSeriesCore(extCost, 'extreme-cost');
  assert.ok(extCost.daily[0].forecast <= 1e15);
  pass('forecastSeries huge spike -> capped, finite, damped');
}

{
  const rows = makeSeries(30, 5).map((r, i) => (i >= 20 ? { date: r.date, tokens: 0, cost: 0 } : r));
  for (const metric of ['tokens', 'cost']) {
    const series = forecastSeries(rows, { metric, horizon: 7 });
    assertSeriesCore(series, `trailing-zero-${metric}`);
    assert.equal(series.model.trailingZeroRun, 10);
    assert.equal(series.model.zeroRateLast7, 1);
    assert.ok(series.model.zeroRateLast28 > 0.3 && series.model.zeroRateLast28 < 0.4);
    assert.equal(series.model.confidence, 'low');
    assert.ok(series.model.warnings.includes('trailing-zero-days'));
  }
  const allTrailing = makeSeries(60, 5).map((r, i) => (i >= 30 ? { date: r.date, tokens: 0, cost: 0 } : r));
  const decayed = forecastSeries(allTrailing, { metric: 'tokens', horizon: 7 });
  assertSeriesCore(decayed, 'trailing-zero-30');
  assert.equal(decayed.model.trailingZeroRun, 30);
  assert.equal(decayed.model.zeroRateLast28, 1);
  assert.equal(decayed.daily[0].forecast, 0, '28-day zero window drives forecast to zero');
  pass('forecastSeries trailing zero run -> decay metadata and warnings');
}

{
  const rows = makeSeries(75, 7);
  for (const metric of ['tokens', 'cost']) {
    for (const horizon of [1, 7, 30, 365]) {
      const series = forecastSeries(rows, { metric, horizon });
      assertSeriesCore(series, `grid-${metric}-h${horizon}`);
      assert.equal(series.metric, metric);
      assert.equal(series.lastObservedDate, '2026-12-24');
      assert.equal(series.startDate, '2026-12-25');
      assert.equal(series.endDate, addDays('2026-12-25', horizon - 1));
      assert.equal(series.model.effectiveHistoryDays, 75);
      assert.equal(series.model.partialLastDay, false);
      assert.equal(series.model.calibration.maxCalibratedHorizon, Math.min(horizon, 30));
      assert.equal(series.model.calibration.calibrateHorizonsBeyond, Math.max(0, horizon - 30));
      assert.equal(series.model.calibration.originsEvaluated > 0, true);
      assert.ok(series.model.calibration.fallbackHorizons.length === 0);
      assert.equal(series.model.confidence, metric === 'tokens' ? 'high' : 'medium');
    }
  }
  assert.equal(forecastSeries(rows, { metric: 'tokens', horizon: 0 }).horizon, 1);
  assert.equal(forecastSeries(rows, { metric: 'tokens', horizon: -5 }).horizon, 1);
  assert.equal(forecastSeries(rows, { metric: 'tokens', horizon: 1000 }).horizon, 730);
  assert.equal(forecastSeries(rows, { metric: 'tokens', horizon: 12.9 }).horizon, 12);
  assert.equal(forecastSeries(rows, { metric: 'tokens', horizon: NaN }).horizon, 1);
  const noIntervals = forecastSeries(rows, { metric: 'tokens', horizon: 7, intervals: false });
  assert.equal(noIntervals.model.calibration.originsEvaluated, 0);
  assert.equal(noIntervals.totals.lo80, noIntervals.totals.forecast);
  assert.equal(noIntervals.totals.hi80, noIntervals.totals.forecast);
  pass('forecastSeries tokens/cost H=1/7/30/365 -> finite, nonnegative, point in band; clamps');
}

{
  const dirty = [
    { date: '2026-12-24', tokens: 100, cost: 1 },
    { date: '2026-12-20', tokens: -5, cost: 'abc' },
    { date: '2026-12-22', tokens: 200, cost: 2 },
    { date: '2026-12-22', tokens: 300, cost: 3 },
    { date: 'not-a-date', tokens: 1, cost: 1 },
    null,
  ];
  const series = forecastSeries(dirty, { metric: 'tokens', horizon: 3 });
  assertSeriesCore(series, 'dirty');
  assert.equal(series.lastObservedDate, '2026-12-24');
  assert.equal(series.model.effectiveHistoryDays, 5);
  assert.ok(series.model.warnings.includes('values-clamped-or-defaulted'));
  assert.ok(series.model.warnings.includes('invalid-rows-ignored'));
  assert.ok(series.model.warnings.includes('calendar-gaps-zero-filled'));

  const longRows = [];
  for (let i = 0; i < 800; i++) longRows.push({ date: addDays('2026-12-24', -(799 - i)), tokens: 1000 + i, cost: 1 });
  const truncated = forecastSeries(longRows, { metric: 'tokens', horizon: 1 });
  assertSeriesCore(truncated, 'truncated');
  assert.equal(truncated.model.effectiveHistoryDays, 731);
  assert.ok(truncated.model.warnings.includes('history-truncated-to-731-days'));

  const partial = forecastSeries(makeSeries(30, 9), { metric: 'tokens', horizon: 7, partialLastDay: true });
  assertSeriesCore(partial, 'partial');
  assert.equal(partial.model.effectiveHistoryDays, 29);
  assert.equal(partial.model.partialLastDay, true);
  assert.ok(partial.model.warnings.includes('partial-last-day-dropped-from-fit'));
  pass('forecastSeries sanitizes dirty input, truncates history, handles partialLastDay');
}

// ---------------------------------------------------------------- forecastUsage

{
  const rows = makeSeries(75, 7);
  const hourly = makeHourly();
  const now = { dow: 4, minutes: 21 * 60 + 50 };
  for (const metric of ['tokens', 'cost']) {
    const expectedFraction = completionFraction(hourly, now.dow, now.minutes, metric);
    assert.ok(expectedFraction !== null);
    for (const horizon of [1, 7, 30, 365]) {
      const usage = forecastUsage(rows, { metric, horizon, hourly, now });
      assertUsage(usage, rows, metric, horizon, `usage-${metric}-h${horizon}`);
      assert.equal(usage.todayFraction, expectedFraction, 'usage todayFraction matches completionFraction');
      assert.equal(usage.todayActual, rows[rows.length - 1][metric]);
      assert.ok(usage.todayFraction > 0.5, 'late-day fraction is high');
    }
  }
  pass('forecastUsage tokens/cost H=1/7/30/365 -> today once, totals = projected + future');
}

{
  const rows = makeSeries(75, 7);
  const hourly = makeHourly();
  const metric = 'tokens';
  for (const horizon of [1, 7, 30]) {
    const noProfile = forecastUsage(rows, { metric, horizon });
    assertUsage(noProfile, rows, metric, horizon, `usage-no-profile-h${horizon}`);
    assert.equal(noProfile.todayFraction, null);
    assert.equal(noProfile.todayProjected, Math.max(noProfile.todayActual, noProfile.todayBaseline));

    const hourlyOnly = forecastUsage(rows, { metric, horizon, hourly });
    assertUsage(hourlyOnly, rows, metric, horizon, `usage-hourly-only-h${horizon}`);
    assert.equal(hourlyOnly.todayFraction, null);

    const nowOnly = forecastUsage(rows, { metric, horizon, now: { dow: 4, minutes: 600 } });
    assertUsage(nowOnly, rows, metric, horizon, `usage-now-only-h${horizon}`);
    assert.equal(nowOnly.todayFraction, null);
    assert.equal(nowOnly.todayProjected, Math.max(nowOnly.todayActual, nowOnly.todayBaseline));
  }

  // Single row: only today. Projected = actual, future days zero, total = actual.
  const todayRow = { date: '2026-12-24', tokens: 1234, cost: 5 };
  const single = forecastUsage([todayRow], { metric: 'tokens', horizon: 7, hourly, now: { dow: 4, minutes: 600 } });
  assertUsage(single, [todayRow], 'tokens', 7, 'usage-single-row');
  assert.equal(single.todayActual, 1234);
  assert.equal(single.todayBaseline, 0);
  assert.equal(single.todayProjected, 1234);
  assert.equal(single.daily[0].forecast, 1234);
  assert.equal(single.daily[0].lo80, 1234);
  assert.equal(single.daily[0].hi80, 1234);
  for (let i = 1; i < 7; i++) {
    assert.equal(single.daily[i].forecast, 0, 'future day fallback is zero');
    assert.equal(single.cumulative[i].forecast, 1234, 'cumulative stays at today actual');
  }
  assert.equal(single.totals.forecast, 1234);

  // Empty: zeros starting local today.
  const empty = forecastUsage([], { metric: 'cost', horizon: 7 });
  assertSeriesCore(empty, 'usage-empty');
  assert.equal(empty.horizon, 7);
  assert.equal(empty.todayActual, 0);
  assert.equal(empty.todayBaseline, 0);
  assert.equal(empty.todayProjected, 0);
  assert.equal(empty.todayFraction, null);
  assert.equal(empty.lastObservedDate, null);
  assert.equal(empty.totals.forecast, 0);
  assert.match(empty.startDate, /^\d{4}-\d{2}-\d{2}$/);
  pass('forecastUsage single row / empty / no profile -> fallbacks and today once');
}

// ---------------------------------------------------------------- completionFraction

{
  const uniform = uniformHourly(0, 1, 2);
  assert.ok(near(completionFraction(uniform, 0, 12 * 60 + 30, 'tokens'), 12.5 / 24));
  assert.ok(near(completionFraction(uniform, 0, 12 * 60 + 30, 'cost'), 12.5 / 24));
  assert.equal(completionFraction(uniform, 0, 0, 'tokens'), 0.01);
  assert.equal(completionFraction(uniform, 0, 24 * 60 - 1, 'tokens'), 0.98);
  assert.ok(near(completionFraction(uniform, 0, 6 * 60, 'tokens'), 0.25));
  assert.ok(near(completionFraction(uniform, 42, 6 * 60, 'tokens'), 0.25), 'missing dow falls back to all weekday rows');

  // Per-metric weights.
  const split = [];
  for (let hour = 0; hour < 24; hour++) split.push({ dow: 0, hour, tokens: hour === 0 ? 1 : 0, cost: 1 });
  assert.ok(near(completionFraction(split, 0, 30, 'tokens'), 0.5));
  assert.ok(near(completionFraction(split, 0, 30, 'cost'), 0.5 / 24));

  // Fallback when the dow exists but sums to zero.
  const zeroDow = [
    ...uniformHourly(0, 1, 1),
    ...Array.from({ length: 24 }, (_, hour) => ({ dow: 5, hour, tokens: 0, cost: 0 })),
  ];
  assert.ok(near(completionFraction(zeroDow, 5, 6 * 60, 'tokens'), 0.25));
  assert.ok(near(completionFraction(zeroDow, 3, 6 * 60, 'tokens'), 0.25));

  // Dow-specific profile takes priority over the all-weekday sum.
  const priority = [];
  for (let hour = 0; hour < 6; hour++) priority.push({ dow: 0, hour, tokens: 1, cost: 1 });
  for (let hour = 0; hour < 24; hour++) priority.push({ dow: 1, hour, tokens: 1, cost: 1 });
  assert.ok(near(completionFraction(priority, 0, 3 * 60, 'tokens'), 0.5));
  assert.ok(near(completionFraction(priority, 1, 3 * 60, 'tokens'), 0.125));

  // Null cases.
  assert.equal(completionFraction(undefined, 0, 600, 'tokens'), null);
  assert.equal(completionFraction([], 0, 600, 'tokens'), null);
  assert.equal(completionFraction([{ dow: 0, hour: 0, tokens: 0, cost: 0 }], 0, 600, 'tokens'), null);
  assert.equal(completionFraction([{ dow: 0, hour: 0, tokens: 0, cost: 5 }], 0, 600, 'tokens'), null);
  assert.ok(completionFraction([{ dow: 0, hour: 0, tokens: 0, cost: 5 }], 0, 600, 'cost') !== null);
  assert.equal(completionFraction(uniform, 0, NaN, 'tokens'), null);

  // Monotonic and bounded across the whole day.
  const profile = makeHourly();
  for (const metric of ['tokens', 'cost']) {
    let prev = 0;
    for (let minutes = 0; minutes <= 1439; minutes++) {
      const f = completionFraction(profile, 4, minutes, metric);
      assert.ok(f !== null && f >= 0.01 && f <= 0.98, `fraction range ${metric} @${minutes}`);
      assert.ok(f >= prev, `fraction monotonic ${metric} @${minutes}`);
      prev = f;
    }
    assert.equal(completionFraction(profile, 4, 0, metric), 0.01);
    assert.equal(completionFraction(profile, 4, 1439, metric), 0.98);
  }
  pass('completionFraction -> formula, dow/all-weekday fallbacks, null cases, monotonic');
}

// ---------------------------------------------------------------- projectEndOfDay

{
  assert.equal(projectEndOfDay(0, 0, 0.5), 0);
  assert.equal(projectEndOfDay(50, 0, 0.5), 50);
  assert.equal(projectEndOfDay(50, 100, null), 100);
  assert.equal(projectEndOfDay(150, 100, null), 150);
  assert.equal(projectEndOfDay(50, 100, 1), 100);
  assert.equal(projectEndOfDay(150, 100, 0.999), 150);
  assert.ok(near(projectEndOfDay(50, 100, 0.5), 100));
  assert.ok(near(projectEndOfDay(100, 100, 0.5), 175));
  assert.ok(near(projectEndOfDay(0, 100, 0.5), 30));
  assert.ok(near(projectEndOfDay(1000, 100, 0.5), 1087.5));
  assert.ok(near(projectEndOfDay(100, 100, 0.9), 111));
  assert.equal(projectEndOfDay(NaN, 100, 0.5), 30);
  assert.equal(projectEndOfDay(50, NaN, 0.5), 50);
  assert.equal(projectEndOfDay(50, 100, NaN), 100);
  for (const actual of [0, 25, 100, 250, 1000]) {
    for (const fraction of [0.01, 0.1, 0.5, 0.8, 0.98, 0.999, 1, null]) {
      const p = projectEndOfDay(actual, 100, fraction);
      assert.ok(Number.isFinite(p) && p >= actual, `projected >= actual for ${actual}/${fraction}`);
    }
  }
  pass('projectEndOfDay -> exact formula cases and monotonic safety');
}

// ---------------------------------------------------------------- backtestSummary

{
  const rows = makeSeries(90, 21);
  const summary = backtestSummary(rows);
  assert.deepEqual(Object.keys(summary).sort(), ['cost', 'tokens']);
  const defaultMinTrain = Math.min(42, Math.max(7, Math.floor(90 * 0.35)));
  for (const metric of ['tokens', 'cost']) {
    const cells = summary[metric];
    assert.equal(cells.length, 3);
    assert.deepEqual(cells.map((c) => c.horizon), [1, 7, 30]);
    for (const cell of cells) {
      assert.deepEqual(Object.keys(cell).sort(), ['biasTotal', 'horizon', 'medianApeTotal', 'n', 'wapeDaily', 'wapeTotal']);
      assert.equal(cell.n, 90 - cell.horizon - defaultMinTrain + 1, `origin count ${metric} h${cell.horizon}`);
      assert.ok(cell.n > 0);
      assert.ok(Number.isFinite(cell.wapeTotal) && cell.wapeTotal >= 0);
      assert.ok(Number.isFinite(cell.medianApeTotal) && cell.medianApeTotal >= 0);
      assert.ok(Number.isFinite(cell.biasTotal));
      assert.ok(Number.isFinite(cell.wapeDaily) && cell.wapeDaily >= 0);
    }
  }
  const summary20 = backtestSummary(rows, { minTrain: 20 });
  assert.deepEqual(summary20.tokens.map((c) => c.n), [70, 64, 41]);
  assert.deepEqual(summary20.cost.map((c) => c.n), [70, 64, 41]);

  const emptySummary = backtestSummary([]);
  for (const metric of ['tokens', 'cost']) {
    for (const cell of emptySummary[metric]) {
      assert.equal(cell.n, 0);
      assert.equal(cell.wapeTotal, null);
      assert.equal(cell.medianApeTotal, null);
      assert.equal(cell.biasTotal, null);
      assert.equal(cell.wapeDaily, null);
    }
  }
  const shortSummary = backtestSummary(makeSeries(10, 2));
  assert.equal(shortSummary.tokens[0].n, 3);
  assert.equal(shortSummary.tokens[0].wapeTotal !== null, true);
  assert.equal(shortSummary.tokens[2].n, 0);
  assert.equal(shortSummary.tokens[2].wapeTotal, null);
  pass('backtestSummary -> horizons 1/7/30, shape, origin counts, null when empty');
}

// ---------------------------------------------------------------- serverLocalNow

{
  assert.deepEqual(serverLocalNow('2026-06-26T18:15:00Z', '2026-06-27', '2026-12-24T16:04:01.966Z'), { dow: 4, minutes: 1309 });
  assert.deepEqual(serverLocalNow('2026-06-26T18:15:00Z', undefined, '2026-12-24T21:50:00Z'), { dow: 4, minutes: 1310 });
  assert.deepEqual(serverLocalNow('2026-06-20T00:00:00Z', '2026-06-27', '2026-01-01T00:00:00Z'), { dow: 4, minutes: 840 });
  assert.deepEqual(serverLocalNow('2026-07-10T00:00:00Z', '2026-06-27', '2026-01-02T00:00:00Z'), { dow: 4, minutes: 600 });
  const fallback = serverLocalNow('not-a-date', undefined, 'not-a-date');
  assert.ok(Number.isInteger(fallback.dow) && fallback.dow >= 0 && fallback.dow <= 6);
  assert.ok(Number.isInteger(fallback.minutes) && fallback.minutes >= 0 && fallback.minutes <= 1439);
  pass('serverLocalNow -> offset derivation, +/-14h clamp, fallbacks');
}

// ---------------------------------------------------------------- historicalPredictions

{
  assert.deepEqual(historicalPredictions([], 'tokens'), []);
  assert.deepEqual(historicalPredictions([], 'cost'), []);

  const rows = makeSeries(83, 7);
  for (const metric of ['tokens', 'cost']) {
    const preds = historicalPredictions(rows, metric);
    assert.equal(preds.length, rows.length, `historicalPredictions ${metric}: length matches sanitized rows`);
    assert.equal(preds[0].date, rows[0].date);
    assert.equal(preds[0].actual, rows[0][metric]);
    assert.equal(preds[0].predicted, null, `historicalPredictions ${metric}: first predicted is null`);
    for (let i = 1; i < preds.length; i++) {
      assert.equal(preds[i].date, rows[i].date, `historicalPredictions ${metric}: date ${i}`);
      assert.equal(preds[i].date, addDays(preds[i - 1].date, 1), `historicalPredictions ${metric}: contiguous ${i}`);
      assert.equal(preds[i].actual, rows[i][metric], `historicalPredictions ${metric}: actual ${i}`);
      assert.ok(
        typeof preds[i].predicted === 'number' && Number.isFinite(preds[i].predicted) && preds[i].predicted >= 0,
        `historicalPredictions ${metric}: predicted ${i} finite nonnegative`
      );
    }
    for (const i of [1, 10, 35, preds.length - 1]) {
      const expected = forecastSeries(rows.slice(0, i), { horizon: 1, metric }).daily[0].forecast;
      assert.ok(
        near(preds[i].predicted, expected, 1e-12),
        `historicalPredictions ${metric}[${i}] = ${preds[i].predicted}, forecastSeries = ${expected}`
      );
    }
    // No leakage: altering rows beyond i leaves predictions for rows 0..i unchanged.
    const cut = 35;
    const altered = rows.map((r, idx) =>
      idx > cut ? { date: r.date, tokens: r.tokens * 7 + 123456, cost: r.cost * 7 + 99 } : r
    );
    const alteredPreds = historicalPredictions(altered, metric);
    assert.deepEqual(
      alteredPreds.slice(0, cut + 1),
      preds.slice(0, cut + 1),
      `historicalPredictions ${metric}: no leakage from future rows`
    );
  }

  // Gap-filled rows match sanitized, zero-filled output.
  const gapped = makeSeries(20, 3).filter((_, i) => i !== 5);
  const gapPreds = historicalPredictions(gapped, 'tokens');
  assert.equal(gapPreds.length, 20);
  assert.equal(gapPreds[5].date, addDays(gapPreds[4].date, 1));
  assert.equal(gapPreds[5].actual, 0);
  assert.ok(Number.isFinite(gapPreds[5].predicted) && gapPreds[5].predicted >= 0);
  pass('historicalPredictions -> one-step-ahead equals forecastSeries, null first, no leakage');
}

// ---------------------------------------------------------------- hourProfile

{
  const profile = makeHourly();
  for (const metric of ['tokens', 'cost']) {
    for (let dow = 0; dow < 7; dow++) {
      const shares = hourProfile(profile, dow, metric);
      assertShares(shares, `hourProfile dow ${dow} ${metric}`);
      const sums = new Array(24).fill(0);
      for (const row of profile) if (row.dow === dow) sums[row.hour] += row[metric];
      const total = sums.reduce((a, b) => a + b, 0);
      for (let hour = 0; hour < 24; hour++) {
        assert.ok(near(shares[hour], sums[hour] / total), `hourProfile dow ${dow} ${metric}: hour ${hour} normalized`);
      }
    }
    assert.ok(hourProfile(profile, 4, metric)[18] > hourProfile(profile, 4, metric)[3], 'peak hour outweighs overnight');
  }

  // Matching dow takes priority over all-dow sums.
  const priority = [];
  for (let hour = 0; hour < 6; hour++) priority.push({ dow: 0, hour, tokens: 1, cost: 1 });
  for (let hour = 0; hour < 24; hour++) priority.push({ dow: 1, hour, tokens: 1, cost: 1 });
  const dow0 = hourProfile(priority, 0, 'tokens');
  assertShares(dow0, 'hourProfile dow 0 priority');
  for (let hour = 0; hour < 24; hour++) assert.ok(near(dow0[hour], hour < 6 ? 1 / 6 : 0));
  const dow1 = hourProfile(priority, 1, 'tokens');
  assertShares(dow1, 'hourProfile dow 1 priority');
  for (let hour = 0; hour < 24; hour++) assert.ok(near(dow1[hour], 1 / 24));

  // Missing dow falls back to all-dow hourly sums.
  const dow3 = hourProfile(priority, 3, 'tokens');
  assertShares(dow3, 'hourProfile missing dow fallback');
  for (let hour = 0; hour < 24; hour++) assert.ok(near(dow3[hour], hour < 6 ? 2 / 30 : 1 / 30));

  // Present dow with zero total falls back to all-dow sums.
  const zeroDow = [
    ...uniformHourly(0, 1, 1),
    ...Array.from({ length: 24 }, (_, hour) => ({ dow: 5, hour, tokens: 0, cost: 0 })),
  ];
  const z5 = hourProfile(zeroDow, 5, 'tokens');
  assertShares(z5, 'hourProfile zero-dow fallback');
  for (const v of z5) assert.ok(near(v, 1 / 24));

  // Empty / undefined / all-zero -> uniform 1/24.
  const allZero = Array.from({ length: 24 }, (_, hour) => ({ dow: 0, hour, tokens: 0, cost: 0 }));
  for (const input of [undefined, [], allZero]) {
    for (const metric of ['tokens', 'cost']) {
      const shares = hourProfile(input, 2, metric);
      assertShares(shares, `hourProfile uniform ${metric}`);
      for (const v of shares) assert.ok(near(v, 1 / 24));
    }
  }

  // Per-metric weights, invalid rows ignored.
  const split = [];
  for (let hour = 0; hour < 24; hour++) split.push({ dow: 0, hour, tokens: hour === 0 ? 1 : 0, cost: 1 });
  const splitTok = hourProfile(split, 0, 'tokens');
  assertShares(splitTok, 'hourProfile metric tokens');
  assert.ok(near(splitTok[0], 1));
  for (let hour = 1; hour < 24; hour++) assert.equal(splitTok[hour], 0);
  const splitCost = hourProfile(split, 0, 'cost');
  assertShares(splitCost, 'hourProfile metric cost');
  for (const v of splitCost) assert.ok(near(v, 1 / 24));

  const dirty = [
    ...uniformHourly(0, 1, 1),
    { dow: 0, hour: 2, tokens: NaN, cost: -5 },
    { dow: 0, hour: 25, tokens: 100, cost: 100 },
    { dow: 0, hour: -1, tokens: 100, cost: 100 },
    { dow: 0, hour: 1.5, tokens: 100, cost: 100 },
    null,
  ];
  const dirtyShares = hourProfile(dirty, 0, 'tokens');
  assertShares(dirtyShares, 'hourProfile dirty rows ignored');
  for (const v of dirtyShares) assert.ok(near(v, 1 / 24));

  pass('hourProfile -> normalized shares, dow/all-dow/uniform fallbacks, invalid rows ignored');
}

// ---------------------------------------------------------------- forecastUsage cumulative floor

{
  // Volatile 150M/0/10M cycle with a small partial today: the EOD nowcast lands
  // below today's baseline, shifting cumulative bands down. Cumulative lower
  // bounds (and daily[0]) must never fall below what was already observed today.
  const cycle = [150_000_000, 0, 10_000_000];
  const costCycle = [15, 0, 1];
  const n = 75;
  const rows = [];
  for (let i = 0; i < n - 1; i++) {
    rows.push({ date: addDays('2026-12-24', -(n - 1 - i)), tokens: cycle[i % 3], cost: costCycle[i % 3] });
  }
  rows.push({ date: '2026-12-24', tokens: 1_000_000, cost: 0.5 });
  const hourly = uniformHourly(0);
  const now = { dow: 0, minutes: 12 * 60 };
  for (const metric of ['tokens', 'cost']) {
    const todayActual = rows[rows.length - 1][metric];
    assert.ok(todayActual > 0, `floor ${metric}: partial today actual is positive`);
    for (const horizon of [1, 7, 30]) {
      const label = `floor-${metric}-h${horizon}`;
      const usage = forecastUsage(rows, { metric, horizon, hourly, now });
      assertUsage(usage, rows, metric, horizon, label);
      assert.ok(usage.daily[0].lo80 >= todayActual, `${label}: daily[0].lo80 >= todayActual`);
      assert.ok(usage.daily[0].lo50 >= todayActual, `${label}: daily[0].lo50 >= todayActual`);
      for (let i = 0; i < usage.horizon; i++) {
        assertBand(usage.daily[i], `${label} daily[${i}]`);
        assertBand(usage.cumulative[i], `${label} cumulative[${i}]`);
        assert.ok(usage.cumulative[i].lo80 >= todayActual, `${label}: cumulative[${i}].lo80 >= todayActual`);
        assert.ok(usage.cumulative[i].lo50 >= todayActual, `${label}: cumulative[${i}].lo50 >= todayActual`);
      }
      assert.ok(usage.totals.lo80 >= todayActual, `${label}: totals.lo80 >= todayActual`);
      assert.ok(usage.totals.lo50 >= todayActual, `${label}: totals.lo50 >= todayActual`);
      assertBand(usage.totals, `${label} totals`);

      const noProfile = forecastUsage(rows, { metric, horizon });
      assertUsage(noProfile, rows, metric, horizon, `${label}-no-profile`);
      for (let i = 0; i < noProfile.horizon; i++) {
        assert.ok(noProfile.cumulative[i].lo80 >= todayActual, `${label}-no-profile: cumulative[${i}].lo80 >= todayActual`);
        assert.ok(noProfile.cumulative[i].lo50 >= todayActual, `${label}-no-profile: cumulative[${i}].lo50 >= todayActual`);
      }
    }
  }
  pass('forecastUsage cumulative lower bounds floored at todayActual on volatile partial day');
}

console.log(`forecast: ${checks} checks passed`);
