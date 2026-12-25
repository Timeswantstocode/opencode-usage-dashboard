/**
 * Client-side forecast model for the Forecast page.
 *
 * Dependency-free port of the tested reference model (token two-timescale
 * level, cost hybrid, empirical scaled-log interval calibration, rolling-origin
 * backtest) plus an end-of-day nowcast that folds today's partial observation
 * in through the hourly usage profile. Pure and deterministic given its inputs.
 */

export type ForecastMetric = 'tokens' | 'cost';

export type ForecastInputPoint = {
  date: string; // YYYY-MM-DD
  tokens: number;
  cost: number;
};

export type HourlyProfilePoint = { dow: number; hour: number; tokens: number; cost: number };

export type ForecastDayPoint = {
  date: string;
  forecast: number;
  lo80: number;
  hi80: number;
  lo50: number;
  hi50: number;
};

export type ForecastTotals = { forecast: number; lo80: number; hi80: number; lo50: number; hi50: number };

export type ForecastConfidence = 'none' | 'low' | 'medium' | 'high';

export type ForecastCalibrationMeta = {
  kappa: number;
  maxCalibratedHorizon: number;
  originsEvaluated: number;
  residualsAtH1: { daily: number; cumulative: number };
  residualsAtHMax: { daily: number; cumulative: number };
  fallbackHorizons: number[];
  calibrateHorizonsBeyond: number;
};

export type ForecastModelInfo = {
  name: string;
  confidence: ForecastConfidence;
  effectiveHistoryDays: number;
  partialLastDay: boolean;
  zeroRateLast7: number;
  zeroRateLast28: number;
  trailingZeroRun: number;
  calibration: ForecastCalibrationMeta;
  warnings: string[];
};

export type ForecastSeries = {
  metric: ForecastMetric;
  horizon: number;
  startDate: string;
  endDate: string;
  lastObservedDate: string | null;
  partialLastDay: boolean;
  daily: ForecastDayPoint[];
  cumulative: ForecastDayPoint[];
  totals: ForecastTotals;
  model: ForecastModelInfo;
};

export type ForecastUsageOptions = {
  metric: ForecastMetric;
  horizon: number; // clamped integer 1..730
  /** Hour-of-week profile for end-of-day nowcast; pass data.series.hourly. */
  hourly?: ReadonlyArray<HourlyProfilePoint>;
  /** Server-local clock for "now": dow 0=Sun..6=Sat and minutes since local midnight (0..1439). */
  now?: { dow: number; minutes: number };
};

export type ForecastUsage = ForecastSeries & {
  /** Actual value observed so far today (last row of input; 0 if none). */
  todayActual: number;
  /** Fraction of today's usage profile completed at `now` (0.01..0.98), or null when no profile. */
  todayFraction: number | null;
  /** Model's unadjusted expected full-day value for today. */
  todayBaseline: number;
  /** Today's projected end-of-day value (after partial-day nowcast). */
  todayProjected: number;
};

export type BacktestCell = {
  horizon: number;
  n: number;
  wapeTotal: number | null;
  medianApeTotal: number | null;
  biasTotal: number | null;
  wapeDaily: number | null;
};

export type BacktestSummary = { tokens: BacktestCell[]; cost: BacktestCell[] };

export type HistoricalPrediction = {
  date: string;
  actual: number;
  /** One-step-ahead prediction made using only earlier rows; null for the first row. */
  predicted: number | null;
};

// ---------------------------------------------------------------- constants

const DAY_MS = 86_400_000;
const MAX_HORIZON = 730;
const MAX_FORECAST_VALUE = 1e15;
const MAX_HISTORY_DAYS = 731;
const MAX_TZ_OFFSET_MS = 14 * 60 * 60 * 1000;
const BACKTEST_HORIZONS = [1, 7, 30] as const;

type TokenParams = {
  readonly alpha: number;
  readonly slowWindow: number;
  readonly weekdayWindow: number;
  readonly weekdayShrink: number;
  readonly weekdayAmplitude: number;
  readonly minWeekdayDays: number;
  readonly fastWeight: number;
  readonly fastHalfLife: number;
  readonly zeroHalfLife: number;
  readonly capMultiple: number;
};

const TOKEN_PARAMS: TokenParams = Object.freeze({
  alpha: 0.6,
  slowWindow: 28,
  weekdayWindow: 56,
  weekdayShrink: 20,
  weekdayAmplitude: 0.3,
  minWeekdayDays: 14,
  fastWeight: 0.5,
  fastHalfLife: 7,
  zeroHalfLife: 2,
  capMultiple: 10,
});

type CostParams = {
  readonly ratioWindow: number;
  readonly directWindow: number;
  readonly indirectWeight: number;
  readonly capMultiple: number;
};

const COST_PARAMS: CostParams = Object.freeze({
  ratioWindow: 5,
  directWindow: 5,
  indirectWeight: 0.5,
  capMultiple: 10,
});

const INTERVAL_PARAMS = Object.freeze({
  kappa: 0.05,
  maxCalibratedHorizon: 30,
  calibrationOrigins: 90,
  minResiduals: 6,
  dailyCapLog: Math.log(20),
  cumulativeCapLog: Math.log(20),
  negativeCapLog: -Math.log(0.05 / 1.05), // scaled-log floor for a zero actual
  beyond30DailyExponent: 0.25,
  beyond30CumulativeExponent: 0.35,
  residualAbsCap: Math.log(1000),
});

// ---------------------------------------------------------------- date helpers

function toTs(d: string): number {
  return Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
}

function fmtDate(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

function addDays(d: string, k: number): string {
  return fmtDate(toTs(d) + k * DAY_MS);
}

function dowOf(d: string): number {
  return new Date(toTs(d)).getUTCDay();
}

function parseDate(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (!m) return null;
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  const ts = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  if (!Number.isFinite(ts) || new Date(ts).toISOString().slice(0, 10) !== date) return null;
  return date;
}

function localDateString(dayOffset: number): string {
  const d = new Date(Date.now() + dayOffset * DAY_MS);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function localTomorrow(): string {
  return localDateString(1);
}

function localToday(): string {
  return localDateString(0);
}

function futureDows(lastDate: string, H: number): number[] {
  const base = toTs(lastDate);
  const out = new Array<number>(H);
  for (let h = 0; h < H; h++) out[h] = new Date(base + (h + 1) * DAY_MS).getUTCDay();
  return out;
}

// ---------------------------------------------------------------- tiny stats

function sum(a: ReadonlyArray<number>): number {
  let s = 0;
  for (const v of a) s += v;
  return s;
}

function mean(a: ReadonlyArray<number>): number {
  return a.length ? sum(a) / a.length : 0;
}

function median(a: ReadonlyArray<number>): number {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function quantile(a: ReadonlyArray<number>, p: number): number {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  const pos = (s.length - 1) * Math.min(1, Math.max(0, p));
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

function trimK(n: number, trim: number): number {
  return trim > 0 ? Math.max(n >= 5 ? 1 : 0, Math.floor(n * trim)) : 0;
}

function winsorizedMean(a: ReadonlyArray<number>, trim = 0.1): number {
  if (!a.length) return 0;
  const n = a.length;
  const k = trimK(n, trim);
  if (!k) return mean(a);
  const s = [...a].sort((x, y) => x - y);
  const lo = s[k];
  const hi = s[n - 1 - k];
  let t = 0;
  for (const v of s) t += Math.min(hi, Math.max(lo, v));
  return t / n;
}

// ---------------------------------------------------------------- input cleaning

type DailyRow = { date: string; tokens: number; cost: number };

function cleanNumber(v: unknown, flag: { bad: boolean }): number {
  if (v === undefined || v === null) return 0;
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) {
    flag.bad = true;
    return 0;
  }
  if (n < 0) {
    flag.bad = true;
    return 0;
  }
  return n;
}

function sanitizeDaily(input: unknown): { rows: DailyRow[]; warnings: Set<string> } {
  const warnings = new Set<string>();
  if (!Array.isArray(input)) {
    warnings.add('invalid-input');
    return { rows: [], warnings };
  }
  const byDate = new Map<string, DailyRow>();
  const flag = { bad: false };
  let dropped = 0;
  for (const raw of input as unknown[]) {
    if (!raw || typeof raw !== 'object') {
      dropped++;
      continue;
    }
    const rec = raw as Record<string, unknown>;
    const date = parseDate(rec.date);
    if (!date) {
      dropped++;
      continue;
    }
    const tokens = cleanNumber(rec.tokens, flag);
    const cost = cleanNumber(rec.cost, flag);
    byDate.set(date, { date, tokens, cost }); // duplicate date: last one wins
  }
  if (flag.bad) warnings.add('values-clamped-or-defaulted');
  if (dropped) warnings.add('invalid-rows-ignored');
  if (!byDate.size) return { rows: [], warnings };

  const sorted = [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const lastDate = sorted[sorted.length - 1].date;
  const firstAllowed = addDays(lastDate, -(MAX_HISTORY_DAYS - 1));
  let kept = sorted;
  if (sorted[0].date < firstAllowed) {
    kept = sorted.filter((r) => r.date >= firstAllowed);
    warnings.add('history-truncated-to-731-days');
  }
  const rows: DailyRow[] = [];
  let ts = toTs(kept[0].date);
  const end = toTs(lastDate);
  let gaps = false;
  const map = new Map(kept.map((r) => [r.date, r]));
  for (; ts <= end; ts += DAY_MS) {
    const date = fmtDate(ts);
    const r = map.get(date);
    if (r) rows.push(r);
    else {
      rows.push({ date, tokens: 0, cost: 0 });
      gaps = true;
    }
  }
  if (gaps) warnings.add('calendar-gaps-zero-filled');
  return { rows, warnings };
}

// ---------------------------------------------------------------- point model

function weekdayFactors(y: number[], dates: string[], endIdx: number, params: TokenParams = TOKEN_PARAMS): number[] {
  const n = endIdx + 1;
  if (n < params.minWeekdayDays) return new Array<number>(7).fill(1);
  const start = Math.max(0, endIdx - params.weekdayWindow + 1);
  const level = winsorizedMean(y.slice(start, endIdx + 1), 0.1);
  if (!(level > 0)) return new Array<number>(7).fill(1);

  const buckets: number[][] = Array.from({ length: 7 }, () => []);
  for (let i = start; i <= endIdx; i++) buckets[dowOf(dates[i])].push(y[i]);
  let f = buckets.map((vals) => {
    const c = vals.length;
    if (!c) return 1;
    const raw = winsorizedMean(vals, 0.1) / level;
    const shrunk = 1 + (raw - 1) * (c / (c + params.weekdayShrink));
    return Math.min(4, Math.max(0.25, shrunk));
  });
  const m = mean(f);
  if (!(m > 0) || !Number.isFinite(m)) return new Array<number>(7).fill(1);
  f = f.map((v) => v / m);
  return f.map((v) => 1 + params.weekdayAmplitude * (v - 1));
}

function tokenForecastTo(y: number[], dates: string[], fitEndIdx: number, dows: number[], params: TokenParams = TOKEN_PARAMS): number[] {
  const H = dows.length;
  if (H <= 0) return [];
  if (fitEndIdx < 0 || !y || !y.length) return new Array<number>(H).fill(0);
  fitEndIdx = Math.min(fitEndIdx, y.length - 1);
  const n = fitEndIdx + 1;
  const f = weekdayFactors(y, dates, fitEndIdx, params);

  const z = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const fi = f[dowOf(dates[i])];
    z[i] = Number.isFinite(fi) && fi > 0 ? y[i] / fi : y[i];
  }
  const init = z.slice(0, Math.min(7, n));
  let fast = mean(init);
  for (let i = 0; i < n; i++) fast = params.alpha * z[i] + (1 - params.alpha) * fast;

  const slowMean = mean(z.slice(Math.max(0, n - params.slowWindow), n));
  let zeroRun = 0;
  for (let i = fitEndIdx; i >= 0 && !(y[i] > 0); i--) zeroRun++;
  const zeroDecay = zeroRun > 0 ? Math.pow(0.5, zeroRun / params.zeroHalfLife) : 1;
  const slow = slowMean * zeroDecay;

  let recentMax = 0;
  for (let i = Math.max(0, n - 28); i < n; i++) if (y[i] > recentMax) recentMax = y[i];
  const cap = recentMax > 0 ? Math.min(MAX_FORECAST_VALUE, params.capMultiple * recentMax) : 0;

  const out = new Array<number>(H);
  for (let j = 0; j < H; j++) {
    const h = j + 1;
    const wf = params.fastWeight * Math.pow(0.5, (h - 1) / params.fastHalfLife);
    const level = wf * fast + (1 - wf) * slow;
    const v = level * f[dows[j]];
    out[j] = Number.isFinite(v) && v > 0 && cap > 0 ? Math.min(v, cap) : 0;
  }
  return out;
}

function ratioEstimate(yTokens: number[], yCost: number[], fitEndIdx: number, params: CostParams = COST_PARAMS): number {
  if (fitEndIdx < 0) return 0;
  const start = Math.max(0, fitEndIdx - params.ratioWindow + 1);
  const ratios: number[] = [];
  for (let i = start; i <= fitEndIdx; i++) if (yTokens[i] > 0) ratios.push(yCost[i] / yTokens[i]);
  if (!ratios.length) {
    for (let i = 0; i <= fitEndIdx; i++) if (yTokens[i] > 0) ratios.push(yCost[i] / yTokens[i]);
  }
  return ratios.length ? median(ratios) : 0;
}

function costForecastTo(yTokens: number[], yCost: number[], dates: string[], fitEndIdx: number, dows: number[]): number[] {
  const H = dows.length;
  if (H <= 0) return [];
  if (fitEndIdx < 0) return new Array<number>(H).fill(0);
  fitEndIdx = Math.min(fitEndIdx, yTokens.length - 1, yCost.length - 1);
  const n = fitEndIdx + 1;

  const tok = tokenForecastTo(yTokens, dates, fitEndIdx, dows);
  const ratio = ratioEstimate(yTokens, yCost, fitEndIdx);
  const dStart = Math.max(0, n - COST_PARAMS.directWindow);
  const direct = median(yCost.slice(dStart, n));
  let anyTokens = false;
  for (let i = 0; i < n; i++) {
    if (yTokens[i] > 0) {
      anyTokens = true;
      break;
    }
  }

  let recentMax = 0;
  for (let i = Math.max(0, n - 28); i < n; i++) if (yCost[i] > recentMax) recentMax = yCost[i];
  const cap = recentMax > 0 ? Math.min(MAX_FORECAST_VALUE, COST_PARAMS.capMultiple * recentMax) : 0;

  const W = anyTokens ? COST_PARAMS.indirectWeight : 0;
  const out = new Array<number>(H);
  for (let j = 0; j < H; j++) {
    let v = anyTokens ? W * tok[j] * ratio + (1 - W) * direct : direct;
    if (!Number.isFinite(v) || v <= 0 || cap <= 0) v = 0;
    else v = Math.min(v, cap);
    out[j] = v;
  }
  return out;
}

function pointForecastRows(
  rows: ReadonlyArray<ForecastInputPoint>,
  metric: ForecastMetric,
  dows: number[],
  fitEndIdx: number
): number[] {
  const H = dows.length;
  if (H <= 0) return [];
  if (!rows.length || fitEndIdx < 0) return new Array<number>(H).fill(0);
  fitEndIdx = Math.min(fitEndIdx, rows.length - 1);
  const dates = new Array<string>(fitEndIdx + 1);
  const yT = new Array<number>(fitEndIdx + 1);
  const yC = new Array<number>(fitEndIdx + 1);
  for (let i = 0; i <= fitEndIdx; i++) {
    dates[i] = rows[i].date;
    yT[i] = rows[i].tokens;
    yC[i] = rows[i].cost;
  }
  return metric === 'cost' ? costForecastTo(yT, yC, dates, fitEndIdx, dows) : tokenForecastTo(yT, dates, fitEndIdx, dows);
}

// ---------------------------------------------------------------- interval calibration

type Spreads = { n80: number; p80: number; n50: number; p50: number };

type CalCounts = { daily: number; cumulative: number; origins: number };

type CalMeta = {
  kappa: number;
  maxCalibratedHorizon: number;
  calibrationOriginsCap: number;
  originsEvaluated: number;
  residualsAtH1: CalCounts;
  residualsAtHMax: CalCounts;
  fallbackHorizons: number[];
};

type CalibrationResult = { dailySpreads: Spreads[]; cumSpreads: Spreads[]; meta: CalMeta };

function scaledLogResidual(actual: number, forecast: number, kappa = INTERVAL_PARAMS.kappa): number {
  const f = Number.isFinite(forecast) && forecast > 0 ? forecast : 0;
  const a = Number.isFinite(actual) && actual > 0 ? actual : 0;
  if (f === 0) return a === 0 ? 0 : INTERVAL_PARAMS.residualAbsCap;
  const c = kappa * f;
  const r = Math.log((a + c) / (f + c));
  if (!Number.isFinite(r)) return a > f ? INTERVAL_PARAMS.residualAbsCap : -INTERVAL_PARAMS.residualAbsCap;
  return Math.max(-INTERVAL_PARAMS.residualAbsCap, Math.min(INTERVAL_PARAMS.residualAbsCap, r));
}

function spreadsFromResiduals(arr: number[]): Spreads | null {
  if (!arr.length) return null;
  const q10 = quantile(arr, 0.1);
  const q25 = quantile(arr, 0.25);
  const q75 = quantile(arr, 0.75);
  const q90 = quantile(arr, 0.9);
  const n80 = Math.max(0, -q10);
  const p80 = Math.max(0, q90);
  let n50 = Math.max(0, -q25);
  let p50 = Math.max(0, q75);
  n50 = Math.min(n50, n80);
  p50 = Math.min(p50, p80);
  return { n80, p80, n50, p50 };
}

function collectFallbackSpreads(
  rows: ReadonlyArray<ForecastInputPoint>,
  metric: ForecastMetric,
  fitEndIdx: number,
  offset: number
): Spreads | null {
  const N = fitEndIdx + 1;
  const y = rows.slice(0, N).map((r) => (metric === 'cost' ? r.cost : r.tokens));
  const fbMinTrain = Math.max(1, Math.min(7, Math.floor(N / 2)));
  const vals: number[] = [];
  const k = offset + 1;
  for (let o = fbMinTrain - 1; o <= fitEndIdx - k; o++) {
    const target = o + k;
    if (target > fitEndIdx) break;
    const dows = futureDows(rows[o].date, k);
    const fc = pointForecastRows(rows, metric, dows, o);
    vals.push(scaledLogResidual(y[target], fc[k - 1]));
  }
  const recent = vals.slice(-INTERVAL_PARAMS.calibrationOrigins);
  return spreadsFromResiduals(recent);
}

function calibrateSpreads(
  rows: ReadonlyArray<ForecastInputPoint>,
  metric: ForecastMetric,
  fitEndIdx: number,
  offset: number,
  H: number
): CalibrationResult {
  const N = fitEndIdx + 1;
  const Hcal = Math.min(H, INTERVAL_PARAMS.maxCalibratedHorizon);
  const y = rows.slice(0, N).map((r) => (metric === 'cost' ? r.cost : r.tokens));
  const calMinTrain = Math.min(42, Math.max(2, Math.floor(N * 0.35)));
  const dailyRes: number[][] = Array.from({ length: Hcal + 1 }, () => []);
  const cumRes: number[][] = Array.from({ length: Hcal + 1 }, () => []);
  let originsUsed = 0;

  for (let o = calMinTrain - 1; o <= fitEndIdx - offset - 1; o++) {
    const maxK = Math.min(offset + Hcal, fitEndIdx - o);
    if (maxK < offset + 1) continue;
    const dows = futureDows(rows[o].date, maxK);
    const fc = pointForecastRows(rows, metric, dows, o);
    originsUsed++;
    let ca = 0;
    let cf = 0;
    for (let k = 1; k <= maxK; k++) {
      const a = y[o + k];
      const f = fc[k - 1];
      if (k > offset) {
        ca += a;
        cf += f;
        const h = k - offset;
        if (h <= Hcal) {
          dailyRes[h].push(scaledLogResidual(a, f));
          cumRes[h].push(scaledLogResidual(ca, cf));
        }
      }
    }
  }

  let fallback: Spreads | null = null;
  let fallbackTried = false;
  const empty: Spreads = { n80: 0, p80: 0, n50: 0, p50: 0 };
  const daily: Spreads[] = Array.from({ length: Hcal + 1 }, () => ({ ...empty }));
  const cum: Spreads[] = Array.from({ length: Hcal + 1 }, () => ({ ...empty }));
  const fallbackHorizons: number[] = [];
  const counts: Array<CalCounts | undefined> = new Array(Hcal + 1);
  for (let h = 1; h <= Hcal; h++) {
    const dArr = dailyRes[h].slice(-INTERVAL_PARAMS.calibrationOrigins);
    const cArr = cumRes[h].slice(-INTERVAL_PARAMS.calibrationOrigins);
    counts[h] = { daily: dArr.length, cumulative: cArr.length, origins: originsUsed };
    let ds = dArr.length >= INTERVAL_PARAMS.minResiduals ? spreadsFromResiduals(dArr) : null;
    let cs = cArr.length >= INTERVAL_PARAMS.minResiduals ? spreadsFromResiduals(cArr) : null;
    if (!ds || !cs) {
      if (!fallbackTried) {
        fallback = collectFallbackSpreads(rows, metric, fitEndIdx, offset);
        fallbackTried = true;
      }
      fallbackHorizons.push(h);
      const fb = fallback ?? empty;
      const sd = Math.pow(h, 0.5);
      const sc = Math.pow(h, 0.5);
      if (!ds) ds = { n80: fb.n80 * sd, p80: fb.p80 * sd, n50: fb.n50 * sd, p50: fb.p50 * sd };
      if (!cs) cs = { n80: fb.n80 * sc, p80: fb.p80 * sc, n50: fb.n50 * sc, p50: fb.p50 * sc };
    }
    daily[h] = ds;
    cum[h] = cs;
  }

  const capD = INTERVAL_PARAMS.dailyCapLog;
  const capC = INTERVAL_PARAMS.cumulativeCapLog;
  const makeSeries = (raw: Spreads[], capPos: number, capNeg: number, baseExponent: number): Spreads[] => {
    const out = new Array<Spreads>(H + 1);
    out[0] = { ...empty };
    for (let h = 1; h <= H; h++) {
      let s: Spreads;
      if (h <= Hcal) {
        s = raw[h];
      } else {
        const base = raw[Hcal];
        const scale = Math.pow(h / Hcal, baseExponent);
        s = { n80: base.n80 * scale, p80: base.p80 * scale, n50: base.n50 * scale, p50: base.p50 * scale };
      }
      // Clamp to caps; negative spread may reach the zero floor so a zero actual is covered.
      let n80 = Math.min(capNeg, Math.max(0, Number.isFinite(s.n80) ? s.n80 : 0));
      let p80 = Math.min(capPos, Math.max(0, Number.isFinite(s.p80) ? s.p80 : 0));
      let n50 = Math.min(capNeg, Math.max(0, Number.isFinite(s.n50) ? s.n50 : 0));
      let p50 = Math.min(capPos, Math.max(0, Number.isFinite(s.p50) ? s.p50 : 0));
      n50 = Math.min(n50, n80);
      p50 = Math.min(p50, p80);
      out[h] = { n80, p80, n50, p50 };
    }
    return out;
  };
  return {
    dailySpreads: makeSeries(daily, capD, INTERVAL_PARAMS.negativeCapLog, INTERVAL_PARAMS.beyond30DailyExponent),
    cumSpreads: makeSeries(cum, capC, INTERVAL_PARAMS.negativeCapLog, INTERVAL_PARAMS.beyond30CumulativeExponent),
    meta: {
      kappa: INTERVAL_PARAMS.kappa,
      maxCalibratedHorizon: Hcal,
      calibrationOriginsCap: INTERVAL_PARAMS.calibrationOrigins,
      originsEvaluated: originsUsed,
      residualsAtH1: counts[1] ?? { daily: 0, cumulative: 0, origins: originsUsed },
      residualsAtHMax: counts[Hcal] ?? { daily: 0, cumulative: 0, origins: originsUsed },
      fallbackHorizons,
    },
  };
}

function boundsFromSpread(f: number, s: Spreads, kappa = INTERVAL_PARAMS.kappa): { lo80: number; hi80: number; lo50: number; hi50: number } {
  if (!(f > 0) || !Number.isFinite(f)) return { lo80: 0, hi80: 0, lo50: 0, hi50: 0 };
  const fLo = (spread: number): number => Math.max(0, (1 + kappa) * Math.exp(-spread) - kappa);
  const fHi = (spread: number): number => Math.max(0, (1 + kappa) * Math.exp(spread) - kappa);
  let lo80 = f * fLo(s.n80);
  let hi80 = f * fHi(s.p80);
  let lo50 = f * fLo(s.n50);
  let hi50 = f * fHi(s.p50);
  lo80 = Math.min(lo80, f);
  hi80 = Math.max(hi80, f);
  lo50 = Math.max(lo80, Math.min(lo50, f));
  hi50 = Math.min(hi80, Math.max(hi50, f));
  if (!Number.isFinite(lo80) || !Number.isFinite(hi80) || !Number.isFinite(lo50) || !Number.isFinite(hi50)) {
    return { lo80: f, hi80: f, lo50: f, hi50: f };
  }
  const capVal = Math.max(MAX_FORECAST_VALUE, f);
  lo80 = Math.min(capVal, Math.max(0, lo80));
  hi80 = Math.min(capVal, Math.max(f, hi80));
  lo50 = Math.min(capVal, Math.max(0, lo50));
  hi50 = Math.min(capVal, Math.max(f, hi50));
  lo50 = Math.min(lo50, f);
  hi50 = Math.max(lo50, hi50); // keep nested and containing point
  lo50 = Math.max(lo80, Math.min(lo50, f));
  hi50 = Math.min(hi80, Math.max(hi50, f));
  return { lo80, hi80, lo50, hi50 };
}

// ---------------------------------------------------------------- confidence

function confidenceFor(
  metric: ForecastMetric,
  rows: ReadonlyArray<ForecastInputPoint>,
  fitEndIdx: number,
  calMeta: CalMeta | null
): ForecastConfidence {
  const n = fitEndIdx + 1;
  if (n <= 0) return 'none';
  const vals: number[] = [];
  for (let i = 0; i < n; i++) vals.push(metric === 'cost' ? rows[i].cost : rows[i].tokens);
  let anyPositive = false;
  for (const v of vals) {
    if (v > 0) {
      anyPositive = true;
      break;
    }
  }
  if (!anyPositive) return 'none';
  const z7 = vals.slice(-7).filter((v) => v === 0).length / Math.min(7, n);
  const z28 = vals.slice(-28).filter((v) => v === 0).length / Math.min(28, n);
  const h1Count = calMeta?.residualsAtH1?.cumulative ?? 0;
  if (n < 21 || z7 >= 0.5 || h1Count < 4) return 'low';
  if (metric === 'cost' && !rows.slice(0, n).some((r) => r.tokens > 0)) return 'low';
  if (n < 60 || z28 > 0.2) return 'medium';
  if (metric === 'cost') return 'medium'; // cost-per-token regime can shift abruptly
  return 'high';
}

// ---------------------------------------------------------------- public: forecastSeries

function clampHorizon(value: unknown): number {
  let H = Number(value);
  if (!Number.isFinite(H)) H = 1;
  return Math.max(1, Math.min(MAX_HORIZON, Math.floor(H)));
}

function emptyCalMeta(originsUsed = 0): CalMeta {
  return {
    kappa: INTERVAL_PARAMS.kappa,
    maxCalibratedHorizon: 0,
    calibrationOriginsCap: INTERVAL_PARAMS.calibrationOrigins,
    originsEvaluated: originsUsed,
    residualsAtH1: { daily: 0, cumulative: 0, origins: originsUsed },
    residualsAtHMax: { daily: 0, cumulative: 0, origins: originsUsed },
    fallbackHorizons: [],
  };
}

function toCalibrationMeta(meta: CalMeta, H: number): ForecastCalibrationMeta {
  return {
    kappa: meta.kappa,
    maxCalibratedHorizon: meta.maxCalibratedHorizon,
    originsEvaluated: meta.originsEvaluated,
    residualsAtH1: { daily: meta.residualsAtH1.daily, cumulative: meta.residualsAtH1.cumulative },
    residualsAtHMax: { daily: meta.residualsAtHMax.daily, cumulative: meta.residualsAtHMax.cumulative },
    fallbackHorizons: [...meta.fallbackHorizons],
    calibrateHorizonsBeyond: Math.max(0, H - INTERVAL_PARAMS.maxCalibratedHorizon),
  };
}

/**
 * Core model on completed history: forecasts start the day AFTER the last row of `daily`.
 * `partialLastDay` (optional) keeps the reference model's partial-day exclusion behavior.
 */
export function forecastSeries(
  daily: ReadonlyArray<ForecastInputPoint>,
  options: {
    horizon?: number;
    metric?: ForecastMetric;
    startDate?: string;
    intervals?: boolean;
    partialLastDay?: boolean;
  } = {}
): ForecastSeries {
  const metric: ForecastMetric = options.metric === 'cost' ? 'cost' : 'tokens';
  const H = clampHorizon(options.horizon);
  const { rows, warnings: inputWarnings } = sanitizeDaily(daily);
  const warnings = new Set<string>(inputWarnings);
  const n = rows.length;

  if (n === 0) {
    let startDate = parseDate(options.startDate);
    if (!startDate) startDate = localTomorrow();
    const zeroDaily: ForecastDayPoint[] = [];
    const zeroCum: ForecastDayPoint[] = [];
    const zeroMeta: ForecastModelInfo = {
      name: metric === 'cost' ? 'cost-hybrid' : 'token-two-timescale',
      confidence: 'none',
      effectiveHistoryDays: 0,
      partialLastDay: false,
      zeroRateLast7: 0,
      zeroRateLast28: 0,
      trailingZeroRun: 0,
      calibration: toCalibrationMeta(emptyCalMeta(), H),
      warnings: [...warnings, 'no-data'],
    };
    for (let h = 0; h < H; h++) {
      const date = addDays(startDate, h);
      zeroDaily.push({ date, forecast: 0, lo80: 0, hi80: 0, lo50: 0, hi50: 0 });
      zeroCum.push({ date, forecast: 0, lo80: 0, hi80: 0, lo50: 0, hi50: 0 });
    }
    return {
      metric,
      horizon: H,
      startDate,
      endDate: addDays(startDate, H - 1),
      lastObservedDate: null,
      partialLastDay: false,
      daily: zeroDaily,
      cumulative: zeroCum,
      totals: { forecast: 0, lo80: 0, hi80: 0, lo50: 0, hi50: 0 },
      model: zeroMeta,
    };
  }

  const lastObservedDate = rows[n - 1].date;
  const startDate = addDays(lastObservedDate, 1);
  const endDate = addDays(startDate, H - 1);
  let fitRows: DailyRow[] = rows;
  let partialUsed = false;
  let offset = 0;
  if (options.partialLastDay === true) {
    if (n >= 2) {
      fitRows = rows.slice(0, n - 1);
      partialUsed = true;
      offset = 1;
      warnings.add('partial-last-day-dropped-from-fit');
    } else {
      warnings.add('partial-last-day-ignored-single-row');
    }
  }
  const fitEndIdx = fitRows.length - 1;
  const dows = futureDows(lastObservedDate, H);
  const point = pointForecastRows(fitRows, metric, dows, fitEndIdx);

  const metricVals = fitRows.map((r) => (metric === 'cost' ? r.cost : r.tokens));
  const allZero = !metricVals.some((v) => v > 0);
  const wantIntervals = options.intervals !== false;

  let cal: CalibrationResult | null = null;
  if (wantIntervals && !allZero) {
    cal = calibrateSpreads(fitRows, metric, fitEndIdx, offset, H);
  }

  const dailyOut = new Array<ForecastDayPoint>(H);
  const cumOut = new Array<ForecastDayPoint>(H);
  let cumF = 0;
  for (let h = 1; h <= H; h++) {
    const date = addDays(startDate, h - 1);
    const f = point[h - 1];
    cumF += f;
    let bD: { lo80: number; hi80: number; lo50: number; hi50: number };
    let bC: { lo80: number; hi80: number; lo50: number; hi50: number };
    if (cal) {
      bD = boundsFromSpread(f, cal.dailySpreads[h]);
      bC = boundsFromSpread(cumF, cal.cumSpreads[h]);
    } else {
      bD = { lo80: f, hi80: f, lo50: f, hi50: f };
      bC = { lo80: cumF, hi80: cumF, lo50: cumF, hi50: cumF };
    }
    dailyOut[h - 1] = { date, forecast: f, lo80: bD.lo80, hi80: bD.hi80, lo50: bD.lo50, hi50: bD.hi50 };
    cumOut[h - 1] = { date, forecast: cumF, lo80: bC.lo80, hi80: bC.hi80, lo50: bC.lo50, hi50: bC.hi50 };
  }
  const lastCum = cumOut[H - 1];
  const totals: ForecastTotals = {
    forecast: lastCum.forecast,
    lo80: lastCum.lo80,
    hi80: lastCum.hi80,
    lo50: lastCum.lo50,
    hi50: lastCum.hi50,
  };

  const nFit = fitEndIdx + 1;
  const z7 = metricVals.slice(-7).filter((v) => v === 0).length / Math.min(7, nFit);
  const z28 = metricVals.slice(-28).filter((v) => v === 0).length / Math.min(28, nFit);
  const zeroRun = (() => {
    let r = 0;
    for (let i = fitEndIdx; i >= 0 && !(metricVals[i] > 0); i--) r++;
    return r;
  })();
  const calMeta = cal?.meta ?? emptyCalMeta();
  const confidence: ForecastConfidence = allZero ? 'none' : confidenceFor(metric, fitRows, fitEndIdx, calMeta);
  if (H > 30) warnings.add('horizons-beyond-30-days-are-extrapolated');
  if (zeroRun >= 7) warnings.add('trailing-zero-days');
  if (nFit < 21) warnings.add('short-history');
  if (allZero) warnings.add('all-zero-history');
  if ((calMeta.residualsAtH1?.cumulative ?? 0) < INTERVAL_PARAMS.minResiduals && !allZero) {
    warnings.add('intervals-fallback-or-degenerate');
  }

  const model: ForecastModelInfo = {
    name:
      metric === 'cost'
        ? 'cost hybrid: 0.5*(tokenForecast * median recent cost/token) + 0.5*(median recent daily cost)'
        : 'token two-timescale: weekday-adjusted EWMA(0.6) + 28d mean, horizon-decayed fast weight, trailing-zero decay',
    confidence,
    effectiveHistoryDays: nFit,
    partialLastDay: partialUsed,
    zeroRateLast7: z7,
    zeroRateLast28: z28,
    trailingZeroRun: zeroRun,
    calibration: toCalibrationMeta(calMeta, H),
    warnings: [...warnings],
  };

  return {
    metric,
    horizon: H,
    startDate,
    endDate,
    lastObservedDate,
    partialLastDay: partialUsed,
    daily: dailyOut,
    cumulative: cumOut,
    totals,
    model,
  };
}

/**
 * One-step-ahead predictions for every sanitized, zero-filled daily row.
 * For row i >= 1, fit only on rows [0..i-1] and predict row i's own date/weekday
 * (tokens or cost, same point model as forecastSeries, no EOD nowcast, no intervals).
 * Row 0 has predicted: null. Returns [] for empty input.
 */
export function historicalPredictions(
  daily: ReadonlyArray<ForecastInputPoint>,
  metric: ForecastMetric
): HistoricalPrediction[] {
  const { rows } = sanitizeDaily(daily);
  const out = new Array<HistoricalPrediction>(rows.length);
  for (let i = 0; i < rows.length; i++) {
    const actual = metric === 'cost' ? rows[i].cost : rows[i].tokens;
    if (i === 0) {
      out[i] = { date: rows[i].date, actual, predicted: null };
      continue;
    }
    const fc = pointForecastRows(rows, metric, [dowOf(rows[i].date)], i - 1)[0];
    out[i] = {
      date: rows[i].date,
      actual,
      predicted: Number.isFinite(fc) && fc >= 0 ? fc : 0,
    };
  }
  return out;
}

// ---------------------------------------------------------------- terms: hourly profile + end-of-day nowcast

function hourlyWeights(
  hourly: ReadonlyArray<HourlyProfilePoint> | undefined,
  dow: number,
  metric: ForecastMetric
): { weights: number[]; total: number } {
  const weightsForDow = new Array<number>(24).fill(0);
  const weightsForAll = new Array<number>(24).fill(0);
  if (hourly) {
    for (const row of hourly) {
      if (!row || typeof row !== 'object') continue;
      const hour = row.hour;
      if (!Number.isInteger(hour) || hour < 0 || hour > 23) continue;
      const raw: unknown = metric === 'cost' ? row.cost : row.tokens;
      if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) continue;
      weightsForAll[hour] += raw;
      if (row.dow === dow) weightsForDow[hour] += raw;
    }
  }
  let weights = weightsForDow;
  let total = sum(weights);
  if (!(total > 0) || !Number.isFinite(total)) {
    weights = weightsForAll;
    total = sum(weights);
  }
  return { weights, total };
}

/**
 * 24 normalized shares (sum to 1, finite, nonnegative) of expected usage by local hour
 * for `dow` (0=Sun..6=Sat), using `hourly` rows for that dow and `metric`.
 * Fallback: if that dow's total is <= 0, aggregate across all dows; if still <= 0,
 * return 24 uniform shares (1/24 each).
 */
export function hourProfile(
  hourly: ReadonlyArray<HourlyProfilePoint> | undefined,
  dow: number,
  metric: ForecastMetric
): number[] {
  const { weights, total } = hourlyWeights(hourly, dow, metric);
  if (!(total > 0) || !Number.isFinite(total)) return new Array<number>(24).fill(1 / 24);
  return weights.map((v) => v / total);
}

/**
 * Fraction (0.01..0.98) of today's usage completed by server-local `minutes`,
 * using hourly rows for `dow`, falling back to all-weekday hourly totals, then null.
 */
export function completionFraction(
  hourly: ReadonlyArray<HourlyProfilePoint> | undefined,
  dow: number,
  minutes: number,
  metric: ForecastMetric
): number | null {
  if (!hourly || !hourly.length || !Number.isFinite(minutes)) return null;
  const { weights, total } = hourlyWeights(hourly, dow, metric);
  if (!(total > 0) || !Number.isFinite(total)) return null;
  const h = minutes / 60;
  const whole = Math.floor(h);
  const fracPart = h - whole;
  let acc = 0;
  for (let hour = 0; hour < 24; hour++) {
    if (hour < whole) acc += weights[hour];
    else if (hour === whole) acc += fracPart * weights[hour];
    else break;
  }
  const frac = acc / total;
  if (!Number.isFinite(frac)) return null;
  return Math.max(0.01, Math.min(0.98, frac));
}

/** Pure end-of-day nowcast: actual observed so far + expected remaining, shrunk toward baseline when early in the day. */
export function projectEndOfDay(actual: number, baseline: number, fraction: number | null): number {
  const a = Number.isFinite(actual) ? Math.max(0, actual) : 0;
  const b = Number.isFinite(baseline) ? Math.max(0, baseline) : 0;
  if (b <= 0) return a;
  const f = fraction == null || !Number.isFinite(fraction) ? 1 : Math.max(0, Math.min(1, fraction));
  if (f >= 0.999) return Math.max(a, b);
  const expected = b * f;
  const ratio = Math.max(0.2, Math.min(2.5, a / Math.max(expected, 1e-9)));
  const remaining = b * (1 - f) * Math.max(0, 1 + (ratio - 1) * f);
  const out = Math.max(a, a + remaining);
  return Number.isFinite(out) ? out : Math.max(a, b);
}

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

function shiftForecastPoint(point: ForecastDayPoint, delta: number, floorLo: number, exactForecast?: number): ForecastDayPoint {
  const forecast =
    exactForecast !== undefined
      ? Math.max(0, finiteOr(exactForecast, point.forecast))
      : Math.max(0, finiteOr(point.forecast + delta, point.forecast));
  let lo80 = Math.max(floorLo, 0, finiteOr(point.lo80 + delta, 0));
  let hi80 = Math.max(0, finiteOr(point.hi80 + delta, point.hi80));
  let lo50 = Math.max(floorLo, 0, finiteOr(point.lo50 + delta, 0));
  let hi50 = Math.max(0, finiteOr(point.hi50 + delta, point.hi50));
  lo80 = Math.min(lo80, forecast);
  hi80 = Math.max(hi80, forecast);
  lo50 = Math.max(lo80, Math.min(lo50, forecast));
  hi50 = Math.min(hi80, Math.max(hi50, forecast));
  return { date: point.date, forecast, lo80, hi80, lo50, hi50 };
}

/**
 * Page-facing forecast. Input `daily` is the API's zero-filled series ending TODAY
 * (last row = today, possibly partial). Fit on all rows EXCEPT today, project horizons
 * starting TODAY (day 0 = today, ... day H-1 = today+H-1), then nowcast today's end-of-day
 * with the hourly profile + actual-so-far and shift day-0/cumulative values by that delta
 * so totals = projected today + future days.
 */
export function forecastUsage(daily: ReadonlyArray<ForecastInputPoint>, options: ForecastUsageOptions): ForecastUsage {
  const metric: ForecastMetric = options.metric === 'cost' ? 'cost' : 'tokens';
  const horizon = clampHorizon(options.horizon);
  const { rows, warnings: inputWarnings } = sanitizeDaily(daily);
  const todayRow = rows.length ? rows[rows.length - 1] : null;
  const completed = rows.length ? rows.slice(0, -1) : [];
  const todayDate = todayRow ? todayRow.date : localToday();
  const core = forecastSeries(completed, { metric, horizon, startDate: todayDate });

  const todayActual = todayRow ? (metric === 'cost' ? todayRow.cost : todayRow.tokens) : 0;
  const todayBaseline = core.daily.length ? core.daily[0].forecast : 0;
  const todayFraction =
    options.hourly && options.now
      ? completionFraction(options.hourly, options.now.dow, options.now.minutes, metric)
      : null;
  const todayProjected = projectEndOfDay(todayActual, todayBaseline, todayFraction);
  const delta = todayProjected - todayBaseline;

  const dailyOut = core.daily.map((p, i) =>
    i === 0 ? shiftForecastPoint(p, delta, todayActual, todayProjected) : p
  );
  // Cumulative rows include usage already observed today, so floor their lower bounds at todayActual.
  const cumulativeOut = core.cumulative.map((p, i) =>
    shiftForecastPoint(p, delta, todayActual, i === 0 ? todayProjected : undefined)
  );
  const last = cumulativeOut[cumulativeOut.length - 1];
  const totals: ForecastTotals = last
    ? { forecast: last.forecast, lo80: last.lo80, hi80: last.hi80, lo50: last.lo50, hi50: last.hi50 }
    : { forecast: 0, lo80: 0, hi80: 0, lo50: 0, hi50: 0 };

  const warnings = new Set<string>([...inputWarnings, ...core.model.warnings]);
  if (completed.length > 0) warnings.add('partial-last-day-dropped-from-fit');
  const partialLastDay = rows.length > 0;
  const model: ForecastModelInfo = {
    ...core.model,
    effectiveHistoryDays: completed.length,
    partialLastDay,
    warnings: [...warnings],
  };

  return {
    ...core,
    horizon,
    partialLastDay,
    daily: dailyOut,
    cumulative: cumulativeOut,
    totals,
    model,
    todayActual,
    todayFraction,
    todayBaseline,
    todayProjected,
  };
}

// ---------------------------------------------------------------- backtest

type BacktestOrigin = {
  originDate: string;
  originIndex: number;
  forecast: number[];
  actual: number[];
  forecastTotal: number;
  actualTotal: number;
};

type RollingBacktestOptions = {
  metric?: ForecastMetric;
  horizon?: number;
  minTrain?: number;
  startDate?: string;
  endDate?: string;
};

function rollingBacktest(daily: ReadonlyArray<ForecastInputPoint>, options: RollingBacktestOptions = {}): BacktestOrigin[] {
  const { rows } = sanitizeDaily(daily);
  const metric: ForecastMetric = options.metric === 'cost' ? 'cost' : 'tokens';
  const H = clampHorizon(options.horizon ?? 1);
  const n = rows.length;
  let minTrain = Number(options.minTrain);
  if (!Number.isFinite(minTrain)) minTrain = Math.min(42, Math.max(7, Math.floor(n * 0.35)));
  minTrain = Math.max(1, Math.floor(minTrain));
  const out: BacktestOrigin[] = [];
  for (let o = minTrain - 1; o + H <= n - 1; o++) {
    const originDate = rows[o].date;
    if (options.startDate && originDate < options.startDate) continue;
    if (options.endDate && originDate > options.endDate) continue;
    const dows = futureDows(originDate, H);
    const fc = pointForecastRows(rows, metric, dows, o);
    const actual = rows.slice(o + 1, o + 1 + H).map((r) => (metric === 'cost' ? r.cost : r.tokens));
    out.push({ originDate, originIndex: o, forecast: fc, actual, forecastTotal: sum(fc), actualTotal: sum(actual) });
  }
  return out;
}

type AccuracyMetrics = {
  n: number;
  wapeTotal: number | null;
  medianApeTotal: number | null;
  biasTotal: number | null;
  wapeDaily: number | null;
  medianApeDaily: number | null;
  actualSum: number;
  forecastSum: number;
};

function accuracyMetrics(rows: ReadonlyArray<BacktestOrigin>, horizon: number): AccuracyMetrics {
  const n = rows.length;
  let aeTot = 0;
  let sumA = 0;
  let sumF = 0;
  let sumAbsD = 0;
  let sumD = 0;
  const ape: number[] = [];
  const apesD: number[] = [];
  for (const r of rows) {
    aeTot += Math.abs(r.forecastTotal - r.actualTotal);
    sumA += r.actualTotal;
    sumF += r.forecastTotal;
    if (r.actualTotal > 0) ape.push(Math.abs(r.forecastTotal - r.actualTotal) / r.actualTotal);
    for (let j = 0; j < horizon; j++) {
      const a = r.actual[j];
      const f = r.forecast[j];
      sumAbsD += Math.abs(f - a);
      sumD += a;
      if (a > 0) apesD.push(Math.abs(f - a) / a);
    }
  }
  return {
    n,
    wapeTotal: sumA > 0 ? aeTot / sumA : null,
    medianApeTotal: ape.length ? median(ape) : null,
    biasTotal: sumA > 0 ? (sumF - sumA) / sumA : null,
    wapeDaily: sumD > 0 ? sumAbsD / sumD : null,
    medianApeDaily: apesD.length ? median(apesD) : null,
    actualSum: sumA,
    forecastSum: sumF,
  };
}

/** Rolling-origin accuracy for horizons 1, 7, 30 (WAPE of horizon totals etc.) on the supplied daily rows. */
export function backtestSummary(daily: ReadonlyArray<ForecastInputPoint>, options: { minTrain?: number } = {}): BacktestSummary {
  const { rows } = sanitizeDaily(daily);
  const build = (metric: ForecastMetric): BacktestCell[] =>
    BACKTEST_HORIZONS.map((horizon) => {
      const origins = rollingBacktest(rows, { metric, horizon, minTrain: options.minTrain });
      const m = accuracyMetrics(origins, horizon);
      return {
        horizon,
        n: m.n,
        wapeTotal: m.wapeTotal,
        medianApeTotal: m.medianApeTotal,
        biasTotal: m.biasTotal,
        wapeDaily: m.wapeDaily,
      };
    });
  return { tokens: build('tokens'), cost: build('cost') };
}

/** Server local-clock helper: derive offset from `range.from` ISO and the range's first daily date (`data.daily[0].date`), clamping to +/-14h; returns server-local { dow, minutes } for generatedAt/asOf. */
export function serverLocalNow(rangeFrom: string, firstRangeDay: string | undefined, asOfIso: string): { dow: number; minutes: number } {
  let offsetMs = 0;
  const fromMs = Date.parse(rangeFrom);
  const firstDay = parseDate(firstRangeDay);
  if (Number.isFinite(fromMs) && firstDay) {
    const firstStart = Date.UTC(+firstDay.slice(0, 4), +firstDay.slice(5, 7) - 1, +firstDay.slice(8, 10));
    // Place range.from at local midnight of the first daily date; that shift is the server offset estimate.
    offsetMs = Math.max(-MAX_TZ_OFFSET_MS, Math.min(MAX_TZ_OFFSET_MS, firstStart - fromMs));
  }
  let asOfMs = Date.parse(asOfIso);
  if (!Number.isFinite(asOfMs)) asOfMs = Date.now();
  const shifted = new Date(asOfMs + offsetMs);
  return { dow: shifted.getUTCDay(), minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes() };
}
