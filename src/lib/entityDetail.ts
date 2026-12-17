/**
 * Server-only: project and model drill-down detail for the UI drawers.
 *
 * Both read the sidecar cache (`.data/usage.db`) and are scoped to one project
 * slug or one model plus an optional window, so every query is served by the
 * `msg` indexes instead of scanning the whole message table.
 */

import type { DatabaseSync } from 'node:sqlite';
import { commonModelKey, commonModelLabel } from './commonModel';
import { ensureCache, getCache } from './db';
import type {
  EntitySessionRow,
  EntityTimelinePoint,
  ModelDetail,
  ModelProviderRow,
  ModelVariantRow,
  ProjectDetail,
  ProjectModelRow,
} from './entityTypes';
import { applyPricing, costSql, getRateCard, isCardId } from './pricing';
import type { RateCard } from './pricing';
import { loadPricing } from './pricingFile';
import { readProjectNames } from './projects';
import { TZ_OFFSET_MS } from './time';
import type { CardId, Tokens } from './types';

type Bounds = { from: number | null; to: number | null };

type TokenRow = {
  input: number | null;
  output: number | null;
  reasoning: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  total: number | null;
};

type AggRow = TokenRow & {
  messages: number;
  sessions: number;
  estimated: number | null;
  metered: number | null;
  started: number;
  ended: number;
};

type ModelAggRow = TokenRow & {
  provider: string | null;
  model: string | null;
  variant: string | null;
  cost: number | null;
  messages: number;
};

type ProviderAggRow = TokenRow & {
  provider: string | null;
  cost: number | null;
  messages: number;
};

type VariantAggRow = TokenRow & {
  variant: string;
  cost: number | null;
  messages: number;
};

type SessionAggRow = {
  id: string;
  title: string | null;
  project: string | null;
  tokens: number;
  cost: number;
  started: number;
  ended: number;
};

/** Token sums; every query aliases `msg` as `m`. */
const TOKENS_SQL = `sum(m.input) as input,
  sum(m.output) as output,
  sum(m.reasoning) as reasoning,
  sum(m.cache_read) as cacheRead,
  sum(m.cache_write) as cacheWrite,
  sum(m.input + m.output + m.reasoning + m.cache_read + m.cache_write) as total`;

const round6 = (value: number): number => Math.round(value * 1e6) / 1e6;
const iso = (ms: number): string => new Date(ms).toISOString();
const int = (value: number | null | undefined): number => Math.round(value ?? 0);

function tokensOf(row: TokenRow): Tokens {
  return {
    input: int(row.input),
    output: int(row.output),
    reasoning: int(row.reasoning),
    cacheRead: int(row.cacheRead),
    cacheWrite: int(row.cacheWrite),
    total: int(row.total),
  };
}

/** Epoch ms from an ISO string or a numeric value; null when absent or invalid. */
function parseBound(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = value.trim();
  if (!text) return null;
  const numeric = Number(text);
  if (Number.isFinite(numeric)) return numeric;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : null;
}

/** `and m.ts >= ?` / `and m.ts <= ?` for the requested bounds. */
function boundSql(bounds: Bounds): { sql: string; args: number[] } {
  const clauses: string[] = [];
  const args: number[] = [];
  if (bounds.from !== null) {
    clauses.push('and m.ts >= ?');
    args.push(bounds.from);
  }
  if (bounds.to !== null) {
    clauses.push('and m.ts <= ?');
    args.push(bounds.to);
  }
  return { sql: clauses.join(' '), args };
}

/** The three rate cards for this request; `active` follows `?card=`. */
function cards(card: string | undefined): { active: RateCard; estimated: RateCard; metered: RateCard } {
  const pricing = loadPricing();
  const requested = card ?? 'estimated';
  const cardId: CardId = isCardId(requested) ? requested : 'estimated';
  return {
    active: applyPricing(getRateCard(cardId), pricing),
    estimated: applyPricing(getRateCard('estimated'), pricing),
    metered: applyPricing(getRateCard('metered'), pricing),
  };
}

/** Local hours, zero-filled so the sparkline always has 24 buckets. */
function readTimeline(db: DatabaseSync, where: string, args: (string | number)[]): EntityTimelinePoint[] {
  const rows = db
    .prepare(
      `select ((m.ts + ${TZ_OFFSET_MS}) / 3600000) % 24 as hour,
        sum(m.input + m.output + m.reasoning + m.cache_read + m.cache_write) as tokens
      from msg m where ${where}
      group by hour`,
    )
    .all(...args) as { hour: number; tokens: number | null }[];

  const hourly = new Map<number, number>();
  for (const row of rows) {
    if (typeof row.hour === 'number') hourly.set(row.hour, int(row.tokens));
  }
  return Array.from({ length: 24 }, (_, hour) => ({
    hour: String(hour).padStart(2, '0'),
    tokens: hourly.get(hour) ?? 0,
  }));
}

/**
 * One project's detail, or null when no message row matches the slug. The
 * cache is synced first so the aggregates never lag the live database.
 */
export async function getProjectDetail(
  slug: string,
  opts: { card?: string; from?: string | number | null; to?: string | number | null } = {},
): Promise<ProjectDetail | null> {
  if (!slug) return null;
  await ensureCache();

  const db = getCache();
  const rateCards = cards(opts.card);
  const bound = boundSql({ from: parseBound(opts.from), to: parseBound(opts.to) });
  const where = `lower(m.project) = lower(?)${bound.sql ? ` ${bound.sql}` : ''}`;
  const args: (string | number)[] = [slug, ...bound.args];

  const agg = db
    .prepare(
      `select count(*) as messages,
        count(distinct m.session_id) as sessions,
        ${TOKENS_SQL},
        sum(${costSql(rateCards.estimated, 'm.')}) as estimated,
        sum(${costSql(rateCards.metered, 'm.')}) as metered,
        min(m.ts) as started,
        max(m.ts) as ended
      from msg m where ${where}`,
    )
    .get(...args) as AggRow | undefined;
  if (!agg || int(agg.messages) === 0) return null;

  const models: ProjectModelRow[] = (
    db
      .prepare(
        `select m.provider as provider, m.model as model, m.variant as variant,
          ${TOKENS_SQL},
          sum(${costSql(rateCards.active, 'm.')}) as cost,
          count(*) as messages
        from msg m where ${where}
        group by m.provider, m.model, m.variant
        order by total desc`,
      )
      .all(...args) as ModelAggRow[]
  ).map((row) => ({
    provider: row.provider ?? 'unknown',
    model: row.model ?? 'unknown',
    variant: row.variant ?? '',
    tokens: tokensOf(row),
    cost: round6(row.cost ?? 0),
    messages: int(row.messages),
  }));

  const sessionRows = db
    .prepare(
      `select m.session_id as id,
        s.title as title,
        coalesce(sum(m.input + m.output + m.reasoning + m.cache_read + m.cache_write), 0) as tokens,
        coalesce(sum(${costSql(rateCards.active, 'm.')}), 0) as cost,
        min(m.ts) as started,
        max(m.ts) as ended
      from msg m
      left join sess s on s.id = m.session_id
      where ${where}
      group by m.session_id
      order by tokens desc
      limit 8`,
    )
    .all(...args) as SessionAggRow[];

  const topSessions: EntitySessionRow[] = sessionRows.map((row) => ({
    id: row.id,
    title: row.title || 'Untitled',
    tokens: int(row.tokens),
    cost: round6(row.cost ?? 0),
    startedAt: iso(row.started),
    durationMs: Math.max(0, row.ended - row.started),
  }));

  return {
    slug,
    name: readProjectNames(db)[slug.toLowerCase()] ?? slug,
    sessions: int(agg.sessions),
    messages: int(agg.messages),
    lastUsed: iso(agg.ended),
    tokens: tokensOf(agg),
    cost: {
      estimated: round6(agg.estimated ?? 0),
      metered: round6(agg.metered ?? 0),
    },
    timeline: readTimeline(db, where, args),
    models,
    topSessions,
  };
}

/**
 * One model's detail, or null when no message row matches. A non-empty
 * `common` merges every cached raw model id that normalizes to that key and
 * replaces `model` (+ `provider`/`variant`); otherwise `provider` and
 * `variant` narrow the single-model match (`variant: ''` selects no variant).
 */
export async function getModelDetail(opts: {
  model?: string | null;
  common?: string | null;
  provider?: string | null;
  variant?: string | null;
  card?: string;
  from?: string | number | null;
  to?: string | number | null;
}): Promise<ModelDetail | null> {
  const model = (opts.model ?? '').trim();
  const commonKey = opts.common ? commonModelKey(opts.common.trim()) : '';
  if (!model && !commonKey) return null;
  await ensureCache();

  const db = getCache();
  const rateCards = cards(opts.card);
  const bound = boundSql({ from: parseBound(opts.from), to: parseBound(opts.to) });

  const clauses: string[] = [];
  const args: (string | number)[] = [];
  if (commonKey) {
    // Every cached raw id normalizing to the key, matched case-insensitively.
    const ids = [
      ...new Set(
        (
          db.prepare('select distinct model from msg where model is not null').all() as {
            model: string | null;
          }[]
        )
          .map((row) => row.model ?? '')
          .filter((id) => id !== '' && commonModelKey(id) === commonKey)
          .map((id) => id.toLowerCase()),
      ),
    ];
    if (ids.length === 0) return null;
    clauses.push(`lower(m.model) in (${ids.map(() => '?').join(', ')})`);
    args.push(...ids);
  } else {
    clauses.push('lower(m.model) = lower(?)');
    args.push(model);
    if (opts.provider) {
      clauses.push('lower(m.provider) = lower(?)');
      args.push(opts.provider);
    }
    if (opts.variant !== null && opts.variant !== undefined) {
      clauses.push("coalesce(m.variant, '') = ?");
      args.push(opts.variant);
    }
  }
  const where = `${clauses.join(' and ')}${bound.sql ? ` ${bound.sql}` : ''}`;
  args.push(...bound.args);

  const agg = db
    .prepare(
      `select count(*) as messages,
        count(distinct m.session_id) as sessions,
        ${TOKENS_SQL},
        sum(${costSql(rateCards.estimated, 'm.')}) as estimated,
        sum(${costSql(rateCards.metered, 'm.')}) as metered,
        min(m.ts) as started,
        max(m.ts) as ended
      from msg m where ${where}`,
    )
    .get(...args) as AggRow | undefined;
  if (!agg || int(agg.messages) === 0) return null;

  const tokens = tokensOf(agg);

  // Common queries title the drawer with the tab's token-weighted label;
  // single-model queries keep the spelling the busiest rows were stored with.
  let displayModel = model;
  if (commonKey) {
    const modelRows = db
      .prepare(
        `select m.model as model,
          sum(m.input + m.output + m.reasoning + m.cache_read + m.cache_write) as total
        from msg m where ${where}
        group by m.model`,
      )
      .all(...args) as { model: string | null; total: number | null }[];
    displayModel = commonModelLabel(
      modelRows.map((row) => [row.model ?? '', Number(row.total ?? 0)] as const),
    );
  } else {
    const canonical = db
      .prepare(
        `select m.model as model,
          sum(m.input + m.output + m.reasoning + m.cache_read + m.cache_write) as total
        from msg m where ${where}
        group by m.model
        order by total desc
        limit 1`,
      )
      .get(...args) as { model: string | null; total: number | null } | undefined;
    displayModel = canonical?.model ?? model;
  }

  const providerRows = db
    .prepare(
      `select lower(m.provider) as provider,
        sum(m.input + m.output + m.reasoning + m.cache_read + m.cache_write) as total
      from msg m where ${where}
      group by lower(m.provider)
      order by total desc`,
    )
    .all(...args) as { provider: string | null; total: number | null }[];

  const variantRows = db
    .prepare(
      `select coalesce(m.variant, '') as variant,
        sum(m.input + m.output + m.reasoning + m.cache_read + m.cache_write) as total
      from msg m where ${where}
      group by coalesce(m.variant, '')
      order by total desc`,
    )
    .all(...args) as { variant: string; total: number | null }[];

  const byProvider: ModelProviderRow[] = (
    db
      .prepare(
        `select lower(m.provider) as provider,
          ${TOKENS_SQL},
          sum(${costSql(rateCards.active, 'm.')}) as cost,
          count(*) as messages
        from msg m where ${where}
        group by lower(m.provider)
        order by total desc`,
      )
      .all(...args) as ProviderAggRow[]
  ).map((row) => {
    const rowTokens = tokensOf(row);
    return {
      provider: row.provider ?? 'unknown',
      tokens: rowTokens,
      cost: round6(row.cost ?? 0),
      messages: int(row.messages),
      share: tokens.total > 0 ? round6(rowTokens.total / tokens.total) : 0,
    };
  });

  const byVariant: ModelVariantRow[] = (
    db
      .prepare(
        `select coalesce(m.variant, '') as variant,
          ${TOKENS_SQL},
          sum(${costSql(rateCards.active, 'm.')}) as cost,
          count(*) as messages
        from msg m where ${where}
        group by coalesce(m.variant, '')
        order by total desc`,
      )
      .all(...args) as VariantAggRow[]
  ).map((row) => {
    const rowTokens = tokensOf(row);
    return {
      variant: row.variant,
      tokens: rowTokens,
      cost: round6(row.cost ?? 0),
      messages: int(row.messages),
      share: tokens.total > 0 ? round6(rowTokens.total / tokens.total) : 0,
    };
  });

  const sessionRows = db
    .prepare(
      `select m.session_id as id,
        s.title as title,
        coalesce(max(m.project), 'root') as project,
        coalesce(sum(m.input + m.output + m.reasoning + m.cache_read + m.cache_write), 0) as tokens,
        coalesce(sum(${costSql(rateCards.active, 'm.')}), 0) as cost,
        min(m.ts) as started,
        max(m.ts) as ended
      from msg m
      left join sess s on s.id = m.session_id
      where ${where}
      group by m.session_id
      order by tokens desc
      limit 8`,
    )
    .all(...args) as SessionAggRow[];

  return {
    model: displayModel,
    providers: providerRows
      .map((row) => row.provider)
      .filter((provider): provider is string => typeof provider === 'string'),
    variants: variantRows.map((row) => row.variant),
    sessions: int(agg.sessions),
    messages: int(agg.messages),
    startedAt: iso(agg.started),
    endedAt: iso(agg.ended),
    tokens,
    cost: {
      estimated: round6(agg.estimated ?? 0),
      metered: round6(agg.metered ?? 0),
    },
    timeline: readTimeline(db, where, args),
    byProvider,
    byVariant,
    topSessions: sessionRows.map((row) => ({
      id: row.id,
      title: row.title || 'Untitled',
      project: row.project || 'root',
      tokens: int(row.tokens),
      cost: round6(row.cost ?? 0),
      startedAt: iso(row.started),
      durationMs: Math.max(0, row.ended - row.started),
    })),
  };
}
