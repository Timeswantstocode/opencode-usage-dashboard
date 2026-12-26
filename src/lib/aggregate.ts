import { messageActivity, unionMs } from './activeTime';
import type { MessageActivity } from './activeTime';
import { resolveRate } from './pricing';
import type { RateCard } from './pricing';
import { buildCalendar, buildDaily, buildHourly, buildModels, buildProjects, buildProviders, buildSessions } from './rollup';
import { buildSessionBlocks } from './sessionBlocks';
import { DAY_MS, TZ_OFFSET_MS, localDayIndex, localDayKeyFromIndex, localDow, localHour } from './time';
import type {
  CalendarDay,
  DailyPoint,
  HourlyPoint,
  LifetimeStats,
  LiveStats,
  LongestSession,
  ModelStat,
  ProjectStat,
  ProviderStat,
  Rate,
  SessionBlocks,
  SessionStat,
  SessionRollups,
  StatsSeries,
  StatsTotals,
  Tokens,
} from './types';

export type RawRow = {
  ts: number;
  session_id: string;
  project: string;
  provider: string | null;
  model: string | null;
  variant: string | null;
  input: number;
  output: number;
  reasoning: number;
  cache_read: number;
  cache_write: number;
};

export type SessionMeta = {
  title: string | null;
  project: string | null;
  agent: string | null;
  model: string | null;
  parentId: string | null;
};

export type DayAgg = {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  tokens: number;
  cost: number;
  sessions: Set<string>;
};

export type ProjectAgg = {
  tokens: number;
  cost: number;
  messages: number;
  sessions: Set<string>;
  lastUsed: number;
};

export type ModelAgg = {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  tokens: number;
  cost: number;
  messages: number;
};

export type ProviderAgg = {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  tokens: number;
  messages: number;
  models: Set<string>;
  cost: number;
  estimated: number;
  metered: number;
};

export type SessionModelAgg = {
  provider: string;
  model: string;
  tokens: number;
};

export type SessionAgg = {
  tokens: number;
  cost: number;
  messages: number;
  startedAt: number;
  endedAt: number;
  /** Provider/model -> token total, for the session's dominant model label. */
  models: Map<string, SessionModelAgg>;
};

export type AggregateInput = {
  rows: RawRow[];
  card: RateCard;
  /** Card used for `providers[].estimated`, whatever the active card is. */
  estimatedCard: RateCard;
  /** Card used for `providers[].metered`, whatever the active card is. */
  meteredCard: RateCard;
  /** Lowercase provider id, or null for every provider. */
  provider: string | null;
  /** First ms of the selected range (local midnight). */
  rangeStart: number;
  /** True for `range=all`: the range time stats reuse the lifetime ones exactly. */
  rangeAll: boolean;
  /** First ms of the full history (local midnight of the oldest message). */
  historyStart: number;
  /** Local midnight today, ms. */
  todayStart: number;
  /** First ms of the 365-day calendar window. */
  calendarStart: number;
  now: number;
  projectNames: Record<string, string>;
  sessionMeta: Map<string, SessionMeta>;
  /**
   * Denominator for `projects[].share`: tokens of every project in scope.
   * With a project filter this is the unfiltered range total, which is larger
   * than the filtered `tokens.total`; defaults to `tokens.total`.
   */
  projectShareBase?: number;
};

export type Aggregate = {
  totals: StatsTotals;
  /** Range-independent lifetime summary. */
  lifetime: LifetimeStats;
  /** One row per provider in the range and project, ignoring the provider filter. */
  providers: ProviderStat[];
  daily: DailyPoint[];
  hourly: HourlyPoint[];
  calendar: CalendarDay[];
  /** Range-independent chart series, filtered only by project and provider. */
  series: StatsSeries;
  projects: ProjectStat[];
  models: ModelStat[];
  sessions: SessionStat[];
  blocks: SessionBlocks;
  sessionRollups: SessionRollups;
  live: LiveStats;
};

const round6 = (value: number): number => Math.round(value * 1e6) / 1e6;
const iso = (ms: number): string => new Date(ms).toISOString();

function tokensOf(row: {
  input?: number | null;
  output?: number | null;
  reasoning?: number | null;
  cacheRead?: number | null;
  cacheWrite?: number | null;
}): Tokens {
  const input = Math.round(row.input ?? 0);
  const output = Math.round(row.output ?? 0);
  const reasoning = Math.round(row.reasoning ?? 0);
  const cacheRead = Math.round(row.cacheRead ?? 0);
  const cacheWrite = Math.round(row.cacheWrite ?? 0);
  return { input, output, reasoning, cacheRead, cacheWrite, total: input + output + reasoning + cacheRead + cacheWrite };
}

function streakOf(active: Set<number>, todayIndex: number): number {
  let cursor = todayIndex;
  if (!active.has(cursor)) cursor -= 1;
  let streak = 0;
  while (active.has(cursor)) {
    streak += 1;
    cursor -= 1;
  }
  return streak;
}

/** Longest run of consecutive indices in an ascending list, and where it ends. */
function longestRun(days: number[]): { length: number; end: number | null } {
  let length = 0;
  let end: number | null = null;
  let current = 0;
  let previous: number | null = null;
  for (const index of days) {
    current = previous !== null && index === previous + 1 ? current + 1 : 1;
    if (current > length) {
      length = current;
      end = index;
    }
    previous = index;
  }
  return { length, end };
}

const HOUR_MS = 3_600_000;

/** Local Monday key ("YYYY-MM-DD") of a local day index. */
function mondayKeyOf(index: number): string {
  const key = localDayKeyFromIndex(index);
  const ms = Date.parse(`${key}T00:00:00.000Z`);
  return new Date(ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY_MS).toISOString().slice(0, 10);
}
/** A session span of days is not days of work: `longestCapped` counts at most 8 hours. */
const IDLE_CAP_MS = 8 * HOUR_MS;
const round1 = (value: number): number => Math.round(value * 10) / 10;

type TimeStats = Pick<StatsTotals, 'activeHours' | 'sessionMs'>;

/**
 * Time stats for one scope.
 *
 * Active hours union every message-gap interval (see `activeTime.ts`), trimmed
 * to the clip window first so a Today view cannot report lifetime time;
 * sessions running side by side (a parent and its subagents) overlap and count
 * once. `sessionMs` keeps each session's own message span (`max(ts) - min(ts)`),
 * also trimmed to the window, because it describes one conversation;
 * `longestCapped` clamps the longest span to 8 hours so a session left open
 * overnight does not set the record.
 */
function timeStats(activity: MessageActivity, clip?: { start: number; end: number }): TimeStats {
  const durations: number[] = [];
  let longest = 0;
  let longestCapped = 0;

  for (const span of activity.spans) {
    const start = clip ? Math.max(span.start, clip.start) : span.start;
    const end = clip ? Math.min(span.end, clip.end) : span.end;
    const duration = end - start;
    if (!(duration > 0)) continue; // a single-message session has no span to count
    const capped = Math.min(duration, IDLE_CAP_MS);
    durations.push(duration);
    if (duration > longest) longest = duration;
    if (capped > longestCapped) longestCapped = capped;
  }

  const activeHours = round1(unionMs(activity.intervals, clip) / HOUR_MS);
  if (durations.length === 0) {
    return { activeHours, sessionMs: { avg: 0, median: 0, p95: 0, longest: 0, longestCapped: 0 } };
  }

  durations.sort((a, b) => a - b);
  const count = durations.length;
  const middle = Math.floor(count / 2);
  const median =
    count % 2 === 1 ? durations[middle] : (durations[middle - 1] + durations[middle]) / 2;

  return {
    activeHours,
    sessionMs: {
      avg: Math.round(durations.reduce((sum, value) => sum + value, 0) / count),
      median: Math.round(median),
      p95: durations[Math.ceil(0.95 * count) - 1],
      longest,
      longestCapped,
    },
  };
}

export function aggregate(input: AggregateInput): Aggregate {
  const {
    rows,
    card,
    estimatedCard,
    meteredCard,
    provider,
    rangeStart,
    rangeAll,
    historyStart,
    todayStart,
    calendarStart,
    now,
    projectNames,
    sessionMeta,
    projectShareBase,
  } = input;

  const rateCache = (source: RateCard): ((model: string) => Rate) => {
    const rates = new Map<string, Rate>();
    return (model) => {
      let rate = rates.get(model);
      if (!rate) {
        rate = resolveRate(source, model);
        rates.set(model, rate);
      }
      return rate;
    };
  };
  const rateFor = rateCache(card);
  const estimatedRateFor = rateCache(estimatedCard);
  const meteredRateFor = rateCache(meteredCard);

  const messageCost = (row: RawRow, rate: Rate): number =>
    (row.input * rate.input + (row.output + row.reasoning) * rate.output + row.cache_read * rate.cacheRead) / 1e6;

  const dayAgg = new Map<number, DayAgg>();
  // Today's actual usage per local hour (0..23), filtered only by project and
  // provider and priced with the active card; range-independent like `series`.
  const todayHourly = Array.from({ length: 24 }, (_, hour) => ({ hour, tokens: 0, cost: 0 }));
  // A short range still charts the whole history, so its hourly buckets need a
  // second map. When the range already starts at the first message
  // (`range=all`) the range map *is* the history map: do not pay twice.
  const historyHourAgg = rangeStart > historyStart ? new Map<number, { tokens: number; cost: number }>() : null;
  const hourAgg = new Map<number, { tokens: number; cost: number }>();
  const projectAgg = new Map<string, ProjectAgg>();
  const modelAgg = new Map<string, ModelAgg>();
  const providerAgg = new Map<string, ProviderAgg>();
  const sessionAgg = new Map<string, SessionAgg>();
  const allSessions = new Set<string>();
  const weekSessions = new Map<string, Set<string>>();
  const monthSessions = new Map<string, Set<string>>();
  const periodKeys = new Map<number, { week: string; month: string }>();
  // In-scope message timestamps per session, for the time stats: active
  // intervals come from gaps inside a session, so the rows must stay grouped.
  const sessionTimestamps = new Map<string, number[]>();
  // Lifetime counts the day buckets cannot answer. Filled in the same scan,
  // below the provider filter, so `range` never touches them.
  const lifetimeSessions = new Set<string>();
  let lifetimeMessages = 0;
  const totals = {
    messages: 0,
    input: 0,
    output: 0,
    reasoning: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cost: 0,
    estimated: 0,
    metered: 0,
  };
  const last24Start = now - DAY_MS;
  let last24Tokens = 0;
  let lastMessageAt = 0;

  for (const row of rows) {
    const tokens = row.input + row.output + row.reasoning + row.cache_read + row.cache_write;
    const model = row.model ?? 'unknown';
    const rate = rateFor(model);
    const cost = messageCost(row, rate);
    const providerKey = (row.provider ?? 'unknown').toLowerCase();

    // Provider totals ignore the provider filter: they always cover the whole
    // range and project, so the selector can list every provider.
    let estimatedCost = 0;
    let meteredCost = 0;
    if (row.ts >= rangeStart) {
      estimatedCost = messageCost(row, estimatedRateFor(model));
      meteredCost = messageCost(row, meteredRateFor(model));

      let entry = providerAgg.get(providerKey);
      if (!entry) {
        entry = {
          input: 0,
          output: 0,
          reasoning: 0,
          cacheRead: 0,
          cacheWrite: 0,
          tokens: 0,
          messages: 0,
          models: new Set<string>(),
          cost: 0,
          estimated: 0,
          metered: 0,
        };
        providerAgg.set(providerKey, entry);
      }
      entry.input += row.input;
      entry.output += row.output;
      entry.reasoning += row.reasoning;
      entry.cacheRead += row.cache_read;
      entry.cacheWrite += row.cache_write;
      entry.tokens += tokens;
      entry.messages += 1;
      entry.models.add(`${model}\u0000${row.variant ?? ''}`);
      entry.cost += cost;
      entry.estimated += estimatedCost;
      entry.metered += meteredCost;
    }

    if (provider && providerKey !== provider) continue;

    lifetimeMessages += 1;
    lifetimeSessions.add(row.session_id);
    const timestamps = sessionTimestamps.get(row.session_id);
    if (timestamps) timestamps.push(row.ts);
    else sessionTimestamps.set(row.session_id, [row.ts]);

    const hourKey = localDow(row.ts) * 24 + localHour(row.ts);
    if (historyHourAgg) {
      const historyHour = historyHourAgg.get(hourKey) ?? { tokens: 0, cost: 0 };
      historyHour.tokens += tokens;
      historyHour.cost += cost;
      historyHourAgg.set(hourKey, historyHour);
    }

    const index = localDayIndex(row.ts);
    let day = dayAgg.get(index);
    if (!day) {
      day = { input: 0, output: 0, reasoning: 0, cacheRead: 0, tokens: 0, cost: 0, sessions: new Set() };
      dayAgg.set(index, day);
    }
    day.input += row.input;
    day.output += row.output;
    day.reasoning += row.reasoning;
    day.cacheRead += row.cache_read;
    day.tokens += tokens;
    day.cost += cost;
    day.sessions.add(row.session_id);

    if (row.ts >= todayStart && row.ts < todayStart + DAY_MS) {
      const hourBucket = todayHourly[localHour(row.ts)];
      hourBucket.tokens += tokens;
      hourBucket.cost += cost;
    }

    if (row.ts > lastMessageAt) lastMessageAt = row.ts;
    if (row.ts >= last24Start) last24Tokens += tokens;

    if (row.ts < rangeStart) continue;

    totals.messages += 1;
    totals.input += row.input;
    totals.output += row.output;
    totals.reasoning += row.reasoning;
    totals.cacheRead += row.cache_read;
    totals.cacheWrite += row.cache_write;
    totals.cost += cost;
    totals.estimated += estimatedCost;
    totals.metered += meteredCost;
    allSessions.add(row.session_id);

    let keys = periodKeys.get(index);
    if (!keys) {
      keys = { week: mondayKeyOf(index), month: localDayKeyFromIndex(index).slice(0, 7) };
      periodKeys.set(index, keys);
    }
    const weekSet = weekSessions.get(keys.week) ?? new Set<string>();
    weekSet.add(row.session_id);
    weekSessions.set(keys.week, weekSet);
    const monthSet = monthSessions.get(keys.month) ?? new Set<string>();
    monthSet.add(row.session_id);
    monthSessions.set(keys.month, monthSet);

    const hour = hourAgg.get(hourKey) ?? { tokens: 0, cost: 0 };
    hour.tokens += tokens;
    hour.cost += cost;
    hourAgg.set(hourKey, hour);

    const project = projectAgg.get(row.project) ?? {
      tokens: 0,
      cost: 0,
      messages: 0,
      sessions: new Set<string>(),
      lastUsed: 0,
    };
    project.tokens += tokens;
    project.cost += cost;
    project.messages += 1;
    project.sessions.add(row.session_id);
    project.lastUsed = Math.max(project.lastUsed, row.ts);
    projectAgg.set(row.project, project);

    const modelKey = `${row.provider ?? 'unknown'}\u0000${row.model ?? 'unknown'}\u0000${row.variant ?? ''}`;
    const modelEntry = modelAgg.get(modelKey) ?? {
      input: 0,
      output: 0,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
      tokens: 0,
      cost: 0,
      messages: 0,
    };
    modelEntry.input += row.input;
    modelEntry.output += row.output;
    modelEntry.reasoning += row.reasoning;
    modelEntry.cacheRead += row.cache_read;
    modelEntry.cacheWrite += row.cache_write;
    modelEntry.tokens += tokens;
    modelEntry.cost += cost;
    modelEntry.messages += 1;
    modelAgg.set(modelKey, modelEntry);

    const session = sessionAgg.get(row.session_id) ?? {
      tokens: 0,
      cost: 0,
      messages: 0,
      startedAt: row.ts,
      endedAt: row.ts,
      models: new Map<string, SessionModelAgg>(),
    };
    session.tokens += tokens;
    session.cost += cost;
    session.messages += 1;
    session.startedAt = Math.min(session.startedAt, row.ts);
    session.endedAt = Math.max(session.endedAt, row.ts);
    const providerName = row.provider ?? 'unknown';
    const modelOwner = `${providerName}\u0000${model}`;
    const sessionModel = session.models.get(modelOwner) ?? { provider: providerName, model, tokens: 0 };
    sessionModel.tokens += tokens;
    session.models.set(modelOwner, sessionModel);
    sessionAgg.set(row.session_id, session);
  }

  let longestSession: LongestSession | null = null;
  for (const [id, value] of sessionAgg) {
    const start = rangeAll ? value.startedAt : Math.max(value.startedAt, rangeStart);
    const end = rangeAll ? value.endedAt : Math.min(value.endedAt, now);
    const duration = end - start;
    if (duration > 0 && (!longestSession || duration > longestSession.durationMs)) {
      longestSession = { id, title: sessionMeta.get(id)?.title ?? 'Untitled', durationMs: duration };
    }
  }
  const blocks = buildSessionBlocks(
    [...sessionAgg.values()].map((value) => ({ startedAt: value.startedAt, tokens: value.tokens, cost: value.cost })),
    TZ_OFFSET_MS,
  );
  const countSessions = (map: Map<string, Set<string>>): Record<string, number> =>
    Object.fromEntries([...map.entries()].map(([key, set]) => [key, set.size]));
  const sessionRollups: SessionRollups = { week: countSessions(weekSessions), month: countSessions(monthSessions) };

  const todayIndex = localDayIndex(todayStart);
  const rangeIndex = localDayIndex(rangeStart);
  // First local day with a message under the active filters: `series.daily`
  // starts here, whatever the selected range is.
  let historyIndex = todayIndex;
  for (const index of dayAgg.keys()) if (index < historyIndex) historyIndex = index;
  const tokens = tokensOf(totals);

  const activeDays = new Set<number>();
  const streakDays = new Set<number>();
  for (const [index, day] of dayAgg) {
    if (day.tokens === 0) continue;
    streakDays.add(index);
    if (index >= rangeIndex) activeDays.add(index);
  }

  // Lifetime summary. It reads the all-history `dayAgg` buckets that
  // `series.daily` is built from — never a second row scan — and the fetch
  // always starts at the oldest message day, so `range` cannot shrink it.
  let lifetimeInput = 0;
  let lifetimeOutput = 0;
  let lifetimeReasoning = 0;
  let lifetimeCacheRead = 0;
  let lifetimeTotal = 0;
  let lifetimeCost = 0;
  for (const day of dayAgg.values()) {
    lifetimeInput += day.input;
    lifetimeOutput += day.output;
    lifetimeReasoning += day.reasoning;
    lifetimeCacheRead += day.cacheRead;
    lifetimeTotal += day.tokens;
    lifetimeCost += day.cost;
  }
  // `DayAgg` keeps the four priced fields plus the total, so the cache-write
  // remainder is exact: every token in `day.tokens` is one of the five fields.
  const lifetimeCacheWrite =
    lifetimeTotal - (lifetimeInput + lifetimeOutput + lifetimeReasoning + lifetimeCacheRead);
  const lifetimeDays = [...streakDays].sort((a, b) => a - b);
  const lifetimeRun = longestRun(lifetimeDays);
  const lifetimeCacheBase = lifetimeInput + lifetimeCacheRead + lifetimeCacheWrite;
  // Time stats read the in-scope message timestamps from the scan above, not
  // the `sess` stamps: `rows` reaches back to the oldest message day, so a gap
  // crossing `rangeStart` still has its predecessor to form the interval. The
  // range clip happens here; `range=all` reuses the lifetime pass so the two
  // time figures agree exactly.
  const activity = messageActivity(sessionTimestamps.values());
  const lifetimeTime = timeStats(activity);
  const rangeTime = rangeAll ? lifetimeTime : timeStats(activity, { start: rangeStart, end: now });
  const lifetime: LifetimeStats = {
    tokens: tokensOf({
      input: lifetimeInput,
      output: lifetimeOutput,
      reasoning: lifetimeReasoning,
      cacheRead: lifetimeCacheRead,
      cacheWrite: lifetimeCacheWrite,
    }),
    cost: round6(lifetimeCost),
    sessions: lifetimeSessions.size,
    messages: lifetimeMessages,
    activeDays: lifetimeDays.length,
    longestStreak: lifetimeRun.length,
    longestStreakEnd: lifetimeRun.end === null ? null : localDayKeyFromIndex(lifetimeRun.end),
    cacheHitRate: lifetimeCacheBase > 0 ? round6(lifetimeCacheRead / lifetimeCacheBase) : 0,
    firstDay: localDayKeyFromIndex(lifetimeDays[0] ?? historyIndex),
    lastDay: localDayKeyFromIndex(lifetimeDays[lifetimeDays.length - 1] ?? todayIndex),
    activeHours: lifetimeTime.activeHours,
    sessionMs: lifetimeTime.sessionMs,
  };

  let subagents = 0;
  for (const id of allSessions) if (sessionMeta.get(id)?.parentId) subagents += 1;

  const today = dayAgg.get(todayIndex);
  const hoursElapsed = Math.max(1, (now - todayStart) / 3_600_000);
  const todayKey = localDayKeyFromIndex(todayIndex);
  const monthPrefix = todayKey.slice(0, 7);
  let monthCompletedCost = 0;
  for (const [index, day] of dayAgg) {
    if (index < todayIndex && localDayKeyFromIndex(index).startsWith(monthPrefix)) monthCompletedCost += day.cost;
  }
  const daysInMonth = new Date(Date.UTC(Number(todayKey.slice(0, 4)), Number(todayKey.slice(5, 7)), 0)).getUTCDate();
  const dayOfMonth = Number(todayKey.slice(8, 10));
  const projectedToday = ((today?.cost ?? 0) / hoursElapsed) * 24;
  const projectedMonth = monthCompletedCost + projectedToday * (daysInMonth - dayOfMonth + 1);
  const cacheBase = tokens.input + tokens.cacheRead + tokens.cacheWrite;
  const lagSeconds = lastMessageAt ? Math.max(0, Math.round((now - lastMessageAt) / 1000)) : null;
  let providerTokens = 0;
  for (const entry of providerAgg.values()) providerTokens += entry.tokens;
  const calendar = buildCalendar(dayAgg, calendarStart, todayIndex);

  const providers = buildProviders(providerAgg, providerTokens);

  return {
    totals: {
      messages: totals.messages,
      sessions: allSessions.size,
      subagents,
      activeDays: activeDays.size,
      streak: streakOf(streakDays, todayIndex),
      tokens,
      cost: round6(totals.cost),
      costByCard: {
        estimated: round6(totals.estimated),
        metered: round6(totals.metered),
      },
      cacheHitRate: cacheBase > 0 ? round6(tokens.cacheRead / cacheBase) : 0,
      ...rangeTime,
      longestSession,
    },
    lifetime,
    providers,
    daily: buildDaily(dayAgg, rangeIndex, todayIndex),
    hourly: buildHourly(hourAgg),
    calendar,
    series: {
      // Same buckets as `daily`, but always from the first message day.
      daily: buildDaily(dayAgg, historyIndex, todayIndex),
      hourly: buildHourly(historyHourAgg ?? hourAgg),
      todayHourly: todayHourly.map((bucket) => ({
        hour: bucket.hour,
        tokens: Math.round(bucket.tokens),
        cost: round6(bucket.cost),
      })),
      // The heatmap is already range-independent: same 365-day window, same card.
      calendar,
    },
    projects: buildProjects(projectAgg, projectNames, projectShareBase ?? tokens.total),
    models: buildModels(modelAgg, card, tokens.total),
    sessions: buildSessions(sessionAgg, sessionMeta),
    blocks,
    sessionRollups,
    live: {
      asOf: iso(now),
      lagSeconds,
      lastMessageAt: lastMessageAt ? iso(lastMessageAt) : null,
      todayTokens: Math.round(today?.tokens ?? 0),
      todayCost: round6(today?.cost ?? 0),
      burnPerHour: Math.round(last24Tokens / 24),
      projectedMonth: round6(projectedMonth),
    },
  };
}
