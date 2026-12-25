'use client';

import { useId, useMemo, useState } from 'react';
import { commonModelKey, commonModelLabel } from '@/lib/commonModel';
import { formatNumber, formatPercent, formatUsdExact } from '@/lib/format';
import type { ModelStat, ProviderStat, StatsResponse, Tokens } from '@/lib/types';
import { ModelDrawer } from '@/components/ModelDrawer';
import { EmptyRow, formatCost, formatTokensShort } from '@/components/tables/DataTable';
import styles from './ModelsTab.module.css';

type SortKey = 'tokens' | 'cost' | 'share';
type SortDir = 'asc' | 'desc';
type SortState = { key: SortKey; dir: SortDir };
type GroupMode = 'model' | 'common' | 'provider';

/** What a row opens in the model drawer; common merges, provider/variant pin. */
type ModelTarget = {
  model: string;
  common?: string;
  provider?: string;
  variant?: string;
};

/** One model id merged across every provider and variant spelling. */
type CommonModelStat = {
  key: string;
  model: string;
  providers: number;
  variants: number;
  /** True when any provider in the group bills outside `opencode`. */
  metered: boolean;
  tokens: Tokens;
  cost: number;
  messages: number;
  /** 0-1 share of the selection's tokens. */
  share: number;
};

const COLUMN_COUNT = 11;
const PROVIDER_COLUMN_COUNT = 7;

type SortHeaderProps = {
  label: string;
  sortKey: SortKey;
  sort: SortState;
  onSort: (key: SortKey) => void;
  className: string;
};

function SortHeader({ label, sortKey, sort, onSort, className }: SortHeaderProps) {
  const active = sort.key === sortKey;
  return (
    <th
      scope="col"
      className={`${styles.sortable} ${className}`}
      aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      <button type="button" className={styles.sortButton} onClick={() => onSort(sortKey)}>
        <span>{label}</span>
        <span
          className={active ? `${styles.sortArrow} ${styles.sortArrowOn}` : styles.sortArrow}
          aria-hidden="true"
        >
          {active ? (sort.dir === 'asc' ? '▲' : '▼') : '↕'}
        </span>
      </button>
    </th>
  );
}

/** Effective blended rate: cost divided by tokens, shown per million. */
function ratePerMillion(row: { tokens: Tokens; cost: number }): string {
  if (row.tokens.total <= 0 || row.cost <= 0) return '-';
  const rate = (row.cost / row.tokens.total) * 1e6;
  return rate > 0 ? `$${rate.toFixed(2)}` : '-';
}

/** Input/output/cache/reasoning breakdown under a phone card's key figures. */
function tokenBreakdown(tokens: Tokens): string {
  const parts = [`In ${formatTokensShort(tokens.input)}`, `Out ${formatTokensShort(tokens.output)}`];
  if (tokens.cacheRead > 0) parts.push(`Cache ${formatTokensShort(tokens.cacheRead)}`);
  if (tokens.reasoning > 0) parts.push(`Reasoning ${formatTokensShort(tokens.reasoning)}`);
  return parts.join(' · ');
}

/** Tokens, share and cost in a three-column phone card grid. */
function CardStats({ tokens, share, cost }: { tokens: number; share: number; cost: number }) {
  return (
    <dl className={styles.cardStats}>
      <div className={styles.cardStat}>
        <dt>Tokens</dt>
        <dd>{formatTokensShort(tokens)}</dd>
      </div>
      <div className={styles.cardStat}>
        <dt>Share</dt>
        <dd>{formatPercent(share)}</dd>
      </div>
      <div className={styles.cardStat}>
        <dt>Cost</dt>
        <dd>{formatCost(cost)}</dd>
      </div>
    </dl>
  );
}

export function ModelsTab({ data }: { data: StatsResponse }) {
  const [sort, setSort] = useState<SortState>({ key: 'cost', dir: 'desc' });
  const [group, setGroup] = useState<GroupMode>('model');
  const [selected, setSelected] = useState<ModelTarget | null>(null);
  const sortId = useId();

  const handleSort = (key: SortKey) => {
    setSort((current) =>
      current.key === key
        ? { key, dir: current.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: 'desc' },
    );
  };

  const sorted = useMemo(() => {
    const valueOf = (model: ModelStat): number =>
      sort.key === 'tokens' ? model.tokens.total : sort.key === 'cost' ? model.cost : model.share;
    return [...data.models].sort((a, b) => {
      const primary = sort.dir === 'asc' ? valueOf(a) - valueOf(b) : valueOf(b) - valueOf(a);
      return primary !== 0 ? primary : a.model.localeCompare(b.model);
    });
  }, [data.models, sort]);

  const sortedProviders = useMemo(() => {
    const valueOf = (provider: ProviderStat): number =>
      sort.key === 'tokens' ? provider.tokens.total : sort.key === 'cost' ? provider.cost : provider.share;
    return [...(data.providers ?? [])].sort((a, b) => {
      const primary = sort.dir === 'asc' ? valueOf(a) - valueOf(b) : valueOf(b) - valueOf(a);
      return primary !== 0 ? primary : a.provider.localeCompare(b.provider);
    });
  }, [data.providers, sort]);

  // One row per common model key: case, vendor prefixes, free/quant/snapshot
  // suffixes and `.`/`-` spelling collapse into the id, but distinct families
  // and versions (gpt-6.1-sol vs gpt-6.2-sol) stay apart.
  const commonRows = useMemo(() => {
    const groups = new Map<
      string,
      {
        tokens: Tokens;
        cost: number;
        messages: number;
        providers: Set<string>;
        variants: Set<string>;
        spellings: Map<string, number>;
        metered: boolean;
      }
    >();

    for (const entry of data.models) {
      const key = commonModelKey(entry.model);
      let group = groups.get(key);
      if (!group) {
        group = {
          tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          cost: 0,
          messages: 0,
          providers: new Set(),
          variants: new Set(),
          spellings: new Map(),
          metered: false,
        };
        groups.set(key, group);
      }
      group.tokens.input += entry.tokens.input;
      group.tokens.output += entry.tokens.output;
      group.tokens.reasoning += entry.tokens.reasoning;
      group.tokens.cacheRead += entry.tokens.cacheRead;
      group.tokens.cacheWrite += entry.tokens.cacheWrite;
      group.tokens.total += entry.tokens.total;
      group.cost += entry.cost;
      group.messages += entry.messages;
      group.providers.add(entry.provider);
      group.variants.add(entry.variant);
      group.spellings.set(entry.model, (group.spellings.get(entry.model) ?? 0) + entry.tokens.total);
      if (entry.provider !== 'opencode') group.metered = true;
    }

    const total = data.totals.tokens.total;
    const rows: CommonModelStat[] = [];
    for (const [key, group] of groups) {
      // Label the group with the normalized spelling that carried the most tokens.
      const model = commonModelLabel(group.spellings) || key;
      rows.push({
        key,
        model,
        providers: group.providers.size,
        variants: group.variants.size,
        metered: group.metered,
        tokens: group.tokens,
        cost: group.cost,
        messages: group.messages,
        share: total > 0 ? group.tokens.total / total : 0,
      });
    }
    return rows;
  }, [data.models, data.totals.tokens.total]);

  const sortedCommon = useMemo(() => {
    const valueOf = (row: CommonModelStat): number =>
      sort.key === 'tokens' ? row.tokens.total : sort.key === 'cost' ? row.cost : row.share;
    return [...commonRows].sort((a, b) => {
      const primary = sort.dir === 'asc' ? valueOf(a) - valueOf(b) : valueOf(b) - valueOf(a);
      return primary !== 0 ? primary : a.model.localeCompare(b.model);
    });
  }, [commonRows, sort]);

  return (
    <section className={styles.tab} aria-label="Model usage">
      <header className={styles.header}>
        <div className={styles.headerRow}>
          <div className={styles.toggle} role="group" aria-label="Group by">
            <button
              type="button"
              className={group === 'model' ? `${styles.tabButton} ${styles.tabOn}` : styles.tabButton}
              aria-pressed={group === 'model'}
              onClick={() => setGroup('model')}
            >
              Model
            </button>
            <button
              type="button"
              className={group === 'common' ? `${styles.tabButton} ${styles.tabOn}` : styles.tabButton}
              aria-pressed={group === 'common'}
              onClick={() => setGroup('common')}
            >
              Common
            </button>
            <button
              type="button"
              className={group === 'provider' ? `${styles.tabButton} ${styles.tabOn}` : styles.tabButton}
              aria-pressed={group === 'provider'}
              onClick={() => setGroup('provider')}
            >
              Provider
            </button>
          </div>
          <p className={styles.explainer}>
            {group === 'model'
              ? 'Every model and variant.'
              : group === 'common'
                ? 'Merged across providers and variants.'
                : 'Totals by provider.'}
          </p>
          <div className={styles.sortControl} role="group" aria-label="Sort rows">
            <label className={styles.sortLabel} htmlFor={sortId}>
              Sort
            </label>
            <select
              id={sortId}
              className={styles.sortSelect}
              value={sort.key}
              onChange={(event) => setSort({ key: event.target.value as SortKey, dir: 'desc' })}
            >
              <option value="cost">Cost</option>
              <option value="tokens">Tokens</option>
              <option value="share">Share</option>
            </select>
            <button
              type="button"
              className={styles.sortDir}
              onClick={() =>
                setSort((current) => ({ ...current, dir: current.dir === 'asc' ? 'desc' : 'asc' }))
              }
            >
              {sort.dir === 'desc' ? '▼ High to low' : '▲ Low to high'}
            </button>
          </div>
        </div>
      </header>

      <div className={styles.panel}>

      {group === 'model' ? (
        <table className={`${styles.table} ${styles.modelTable} ${styles.desktopOnly}`}>
          <caption className="sr-only">
            Token and cost totals per provider, model and variant.
          </caption>
          <thead>
            <tr>
              <th scope="col" className={`${styles.colProvider} ${styles.hideNarrow}`}>
                Provider
              </th>
              <th scope="col" className={styles.colModel}>
                Model
              </th>
              <th scope="col" className={`${styles.colVariant} ${styles.hideNarrow}`}>
                Variant
              </th>
              <th scope="col" className={`${styles.right} ${styles.colInput} ${styles.hideXs}`}>
                Input
              </th>
              <th scope="col" className={`${styles.right} ${styles.colOutput} ${styles.hideXs}`}>
                Output
              </th>
              <th
                scope="col"
                aria-label="Reasoning"
                className={`${styles.right} ${styles.colReasoning} ${styles.hideMd}`}
              >
                <span className={styles.wideLabel}>Reasoning</span>
                <span className={styles.shortLabel} aria-hidden="true">
                  Reas.
                </span>
              </th>
              <th
                scope="col"
                aria-label="Cache read"
                className={`${styles.right} ${styles.colCache} ${styles.hideXs}`}
              >
                <span className={styles.wideLabel}>Cache read</span>
                <span className={styles.shortLabel} aria-hidden="true">
                  Cache
                </span>
              </th>
              <SortHeader
                label="Tokens"
                sortKey="tokens"
                sort={sort}
                onSort={handleSort}
                className={`${styles.right} ${styles.colTokens}`}
              />
              <SortHeader
                label="Share"
                sortKey="share"
                sort={sort}
                onSort={handleSort}
                className={`${styles.right} ${styles.colShare}`}
              />
              <SortHeader
                label="Cost"
                sortKey="cost"
                sort={sort}
                onSort={handleSort}
                className={`${styles.right} ${styles.colCost}`}
              />
              <th scope="col" className={`${styles.right} ${styles.colRate}`}>
                $/M
              </th>
            </tr>
          </thead>
          <tbody>
            {sorted.length === 0 ? (
              <EmptyRow colSpan={COLUMN_COUNT}>No model usage in this range.</EmptyRow>
            ) : (
              sorted.map((model) => (
                <tr
                  key={`${model.provider}/${model.model}/${model.variant}`}
                  className={`${styles.row} ${styles.clickable}`}
                  tabIndex={0}
                  aria-haspopup="dialog"
                  onClick={() =>
                    setSelected({ model: model.model, provider: model.provider, variant: model.variant })
                  }
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key !== 'Enter' && event.key !== ' ') return;
                    event.preventDefault();
                    setSelected({ model: model.model, provider: model.provider, variant: model.variant });
                  }}
                >
                  <td className={`${styles.provider} ${styles.hideNarrow}`} data-tip={model.provider}>
                    {model.provider}
                  </td>
                  <td className={styles.modelCell}>
                    <span className={styles.modelLine}>
                      {model.provider !== 'opencode' ? (
                        <span className={styles.meteredBar} aria-hidden="true" />
                      ) : null}
                      <span
                        className={styles.modelName}
                        data-tip={`${model.provider}/${model.model}`}
                      >
                        {model.model}
                      </span>
                    </span>
                    <span className={styles.modelSub}>
                      {model.provider}
                      {model.variant ? ` · ${model.variant}` : ''}
                    </span>
                  </td>
                  <td className={`${styles.variantCell} ${styles.hideNarrow}`}>
                    {model.variant ? (
                      <span className={styles.badge}>{model.variant}</span>
                    ) : (
                      <span className={styles.dash}>-</span>
                    )}
                  </td>
                  <td className={`${styles.num} ${styles.hideXs}`}>
                    {formatTokensShort(model.tokens.input)}
                  </td>
                  <td className={`${styles.num} ${styles.hideXs}`}>
                    {formatTokensShort(model.tokens.output)}
                  </td>
                  <td className={`${styles.num} ${styles.hideMd}`}>
                    {formatTokensShort(model.tokens.reasoning)}
                  </td>
                  <td className={`${styles.num} ${styles.hideXs}`}>
                    {formatTokensShort(model.tokens.cacheRead)}
                  </td>
                  <td
                    className={`${styles.num} ${styles.emph}`}
                    data-tip={`${formatNumber(model.tokens.total)} tokens`}
                  >
                    {formatTokensShort(model.tokens.total)}
                  </td>
                  <td className={styles.num}>{formatPercent(model.share)}</td>
                  <td className={`${styles.num} ${styles.emph}`} data-tip={formatUsdExact(model.cost)}>
                    {formatCost(model.cost)}
                  </td>
                  <td className={`${styles.num} ${styles.rate}`}>{ratePerMillion(model)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      ) : group === 'common' ? (
        <table className={`${styles.table} ${styles.commonTable} ${styles.desktopOnly}`}>
          <caption className="sr-only">
            Token and cost totals per common model, merged across providers and variants.
          </caption>
          <thead>
            <tr>
              <th scope="col" className={styles.colModel}>
                Model
              </th>
              <th
                scope="col"
                aria-label="Providers"
                className={`${styles.right} ${styles.colProviders}`}
              >
                <span className={styles.wideLabel}>Providers</span>
                <span className={styles.shortLabel} aria-hidden="true">
                  Prov.
                </span>
              </th>
              <th scope="col" className={`${styles.right} ${styles.colVariant} ${styles.hideNarrow}`}>
                Variants
              </th>
              <th scope="col" className={`${styles.right} ${styles.colInput} ${styles.hideXs}`}>
                Input
              </th>
              <th scope="col" className={`${styles.right} ${styles.colOutput} ${styles.hideXs}`}>
                Output
              </th>
              <th
                scope="col"
                aria-label="Reasoning"
                className={`${styles.right} ${styles.colReasoning} ${styles.hideMd}`}
              >
                <span className={styles.wideLabel}>Reasoning</span>
                <span className={styles.shortLabel} aria-hidden="true">
                  Reas.
                </span>
              </th>
              <th
                scope="col"
                aria-label="Cache read"
                className={`${styles.right} ${styles.colCache} ${styles.hideXs}`}
              >
                <span className={styles.wideLabel}>Cache read</span>
                <span className={styles.shortLabel} aria-hidden="true">
                  Cache
                </span>
              </th>
              <SortHeader
                label="Tokens"
                sortKey="tokens"
                sort={sort}
                onSort={handleSort}
                className={`${styles.right} ${styles.colTokens}`}
              />
              <SortHeader
                label="Share"
                sortKey="share"
                sort={sort}
                onSort={handleSort}
                className={`${styles.right} ${styles.colShare}`}
              />
              <SortHeader
                label="Cost"
                sortKey="cost"
                sort={sort}
                onSort={handleSort}
                className={`${styles.right} ${styles.colCost}`}
              />
              <th scope="col" className={`${styles.right} ${styles.colRate}`}>
                $/M
              </th>
            </tr>
          </thead>
          <tbody>
            {sortedCommon.length === 0 ? (
              <EmptyRow colSpan={COLUMN_COUNT}>No model usage in this range.</EmptyRow>
            ) : (
              sortedCommon.map((row) => (
                <tr
                  key={row.key}
                  className={`${styles.row} ${styles.clickable}`}
                  tabIndex={0}
                  aria-haspopup="dialog"
                  onClick={() => setSelected({ model: row.model, common: row.key })}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key !== 'Enter' && event.key !== ' ') return;
                    event.preventDefault();
                    setSelected({ model: row.model, common: row.key });
                  }}
                >
                  <td className={styles.modelCell}>
                    <span className={styles.modelLine}>
                      {row.metered ? (
                        <span className={styles.meteredBar} aria-hidden="true" />
                      ) : null}
                      <span className={styles.modelName} data-tip={row.model}>
                        {row.model}
                      </span>
                    </span>
                    <span className={styles.modelSub}>
                      {formatNumber(row.variants)} {row.variants === 1 ? 'variant' : 'variants'}
                    </span>
                  </td>
                  <td className={styles.num}>{formatNumber(row.providers)}</td>
                  <td className={`${styles.num} ${styles.hideNarrow}`}>{formatNumber(row.variants)}</td>
                  <td className={`${styles.num} ${styles.hideXs}`}>
                    {formatTokensShort(row.tokens.input)}
                  </td>
                  <td className={`${styles.num} ${styles.hideXs}`}>
                    {formatTokensShort(row.tokens.output)}
                  </td>
                  <td className={`${styles.num} ${styles.hideMd}`}>
                    {formatTokensShort(row.tokens.reasoning)}
                  </td>
                  <td className={`${styles.num} ${styles.hideXs}`}>
                    {formatTokensShort(row.tokens.cacheRead)}
                  </td>
                  <td
                    className={`${styles.num} ${styles.emph}`}
                    data-tip={`${formatNumber(row.tokens.total)} tokens`}
                  >
                    {formatTokensShort(row.tokens.total)}
                  </td>
                  <td className={styles.num}>{formatPercent(row.share)}</td>
                  <td className={`${styles.num} ${styles.emph}`} data-tip={formatUsdExact(row.cost)}>
                    {formatCost(row.cost)}
                  </td>
                  <td className={`${styles.num} ${styles.rate}`}>{ratePerMillion(row)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      ) : (
        <table className={`${styles.table} ${styles.providerTable} ${styles.desktopOnly}`}>
          <caption className="sr-only">Token, message and cost totals per provider.</caption>
          <thead>
            <tr>
              <th scope="col" className={styles.colProvName}>
                Provider
              </th>
              <SortHeader
                label="Tokens"
                sortKey="tokens"
                sort={sort}
                onSort={handleSort}
                className={`${styles.right} ${styles.colProvTokens}`}
              />
              <th
                scope="col"
                className={`${styles.right} ${styles.colProvMessages} ${styles.hideXs}`}
              >
                Messages
              </th>
              <th scope="col" className={`${styles.right} ${styles.colProvModels} ${styles.hideXs}`}>
                Models
              </th>
              <SortHeader
                label="Share"
                sortKey="share"
                sort={sort}
                onSort={handleSort}
                className={`${styles.right} ${styles.colProvShare}`}
              />
              <SortHeader
                label="Cost"
                sortKey="cost"
                sort={sort}
                onSort={handleSort}
                className={`${styles.right} ${styles.colProvCost}`}
              />
              <th scope="col" className={`${styles.right} ${styles.colProvRate}`}>
                $/M
              </th>
            </tr>
          </thead>
          <tbody>
            {sortedProviders.length === 0 ? (
              <EmptyRow colSpan={PROVIDER_COLUMN_COUNT}>No provider usage in this range.</EmptyRow>
            ) : (
              sortedProviders.map((provider) => (
                <tr key={provider.provider} className={styles.row}>
                  <td className={styles.providerCell}>{provider.provider}</td>
                  <td
                    className={`${styles.num} ${styles.emph}`}
                    data-tip={`${formatNumber(provider.tokens.total)} tokens`}
                  >
                    {formatTokensShort(provider.tokens.total)}
                  </td>
                  <td className={`${styles.num} ${styles.hideXs}`}>{formatNumber(provider.messages)}</td>
                  <td className={`${styles.num} ${styles.hideXs}`}>{formatNumber(provider.models)}</td>
                  <td className={styles.num}>{formatPercent(provider.share)}</td>
                  <td className={`${styles.num} ${styles.emph}`} data-tip={formatUsdExact(provider.cost)}>
                    {formatCost(provider.cost)}
                  </td>
                  <td className={`${styles.num} ${styles.rate}`}>{ratePerMillion(provider)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      )}

      <div className={styles.cards}>
        {group === 'model' ? (
          sorted.length === 0 ? (
            <p className={styles.cardsEmpty}>No model usage in this range.</p>
          ) : (
            sorted.map((model) => {
              const target: ModelTarget = {
                model: model.model,
                provider: model.provider,
                variant: model.variant,
              };
              return (
                <article
                  key={`${model.provider}/${model.model}/${model.variant}`}
                  className={styles.card}
                >
                  <button
                    type="button"
                    className={`${styles.cardHead} ${styles.cardButton}`}
                    aria-haspopup="dialog"
                    onClick={() => setSelected(target)}
                  >
                    <span className={styles.cardTitle}>
                      {model.provider !== 'opencode' ? (
                        <span className={styles.meteredBar} aria-hidden="true" />
                      ) : null}
                      <span className={styles.cardName}>{model.model}</span>
                      <span className={styles.cardChevron} aria-hidden="true">
                        ›
                      </span>
                    </span>
                    <span className={styles.cardMeta}>
                      <span>{model.provider}</span>
                      {model.variant ? <span className={styles.badge}>{model.variant}</span> : null}
                      {model.provider !== 'opencode' ? (
                        <span className={styles.meteredTag}>Metered</span>
                      ) : null}
                    </span>
                  </button>
                  <div className={styles.cardBody}>
                    <CardStats tokens={model.tokens.total} share={model.share} cost={model.cost} />
                    <p className={styles.cardSub}>
                      <span>{tokenBreakdown(model.tokens)}</span>
                      <span className={styles.cardRate}>$/M {ratePerMillion(model)}</span>
                    </p>
                  </div>
                </article>
              );
            })
          )
        ) : group === 'common' ? (
          sortedCommon.length === 0 ? (
            <p className={styles.cardsEmpty}>No model usage in this range.</p>
          ) : (
            sortedCommon.map((row) => {
              const target: ModelTarget = { model: row.model, common: row.key };
              return (
                <article key={row.key} className={styles.card}>
                  <button
                    type="button"
                    className={`${styles.cardHead} ${styles.cardButton}`}
                    aria-haspopup="dialog"
                    onClick={() => setSelected(target)}
                  >
                    <span className={styles.cardTitle}>
                      {row.metered ? <span className={styles.meteredBar} aria-hidden="true" /> : null}
                      <span className={styles.cardName}>{row.model}</span>
                      <span className={styles.cardChevron} aria-hidden="true">
                        ›
                      </span>
                    </span>
                    <span className={styles.cardMeta}>
                      <span>
                        {formatNumber(row.providers)} {row.providers === 1 ? 'provider' : 'providers'}
                      </span>
                      <span>
                        {formatNumber(row.variants)} {row.variants === 1 ? 'variant' : 'variants'}
                      </span>
                      {row.metered ? <span className={styles.meteredTag}>Metered</span> : null}
                    </span>
                  </button>
                  <div className={styles.cardBody}>
                    <CardStats tokens={row.tokens.total} share={row.share} cost={row.cost} />
                    <p className={styles.cardSub}>
                      <span>{tokenBreakdown(row.tokens)}</span>
                      <span className={styles.cardRate}>$/M {ratePerMillion(row)}</span>
                    </p>
                  </div>
                </article>
              );
            })
          )
        ) : sortedProviders.length === 0 ? (
          <p className={styles.cardsEmpty}>No provider usage in this range.</p>
        ) : (
          sortedProviders.map((provider) => (
            <article key={provider.provider} className={styles.card}>
              <div className={styles.cardHead}>
                <p className={styles.cardTitle}>
                  {provider.provider !== 'opencode' ? (
                    <span className={styles.meteredBar} aria-hidden="true" />
                  ) : null}
                  <span className={styles.cardName}>{provider.provider}</span>
                </p>
                <p className={styles.cardMeta}>
                  <span>
                    {formatNumber(provider.models)} {provider.models === 1 ? 'model' : 'models'}
                  </span>
                  <span>
                    {formatNumber(provider.messages)} {provider.messages === 1 ? 'message' : 'messages'}
                  </span>
                  {provider.provider !== 'opencode' ? (
                    <span className={styles.meteredTag}>Metered</span>
                  ) : null}
                </p>
              </div>
              <div className={styles.cardBody}>
                <CardStats tokens={provider.tokens.total} share={provider.share} cost={provider.cost} />
                <p className={styles.cardSub}>
                  <span className={styles.cardRate}>$/M {ratePerMillion(provider)}</span>
                </p>
              </div>
            </article>
          ))
        )}
      </div>
      </div>

      {selected ? (
        <ModelDrawer
          key={`${selected.model}\u0000${selected.common ?? ''}\u0000${selected.provider ?? ''}\u0000${selected.variant ?? ''}`}
          target={selected}
          card={data.card}
          from={data.range.from}
          to={data.range.to}
          onClose={() => setSelected(null)}
        />
      ) : null}
    </section>
  );
}
