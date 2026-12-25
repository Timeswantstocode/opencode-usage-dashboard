'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { formatCost } from '@/components/tables/DataTable';
import { formatNumber, formatPercent, formatTokens, formatUsdExact } from '@/lib/format';
import { formatLocal } from '@/lib/time';
import type { CardId, Tokens } from '@/lib/types';
import styles from './SessionDrawer.module.css';

type Status = 'loading' | 'ready' | 'error';

type ModelTarget = {
  model: string;
  /** Common-model key; merges every spelling/provider/variant under it. */
  common?: string;
  /** Set when opened from a per-provider row; omitted for a common model. */
  provider?: string;
  /** Set when opened from a per-variant row; may be an empty string. */
  variant?: string;
};

/** Payload of `/api/model`, typed here so the component stays client-only. */
type ModelDetail = {
  model: string;
  providers: string[];
  variants: string[];
  sessions: number;
  messages: number;
  startedAt: string;
  endedAt: string;
  tokens: Tokens;
  cost: { estimated: number; metered: number };
  timeline: { hour: string; tokens: number }[];
  byProvider: { provider: string; tokens: Tokens; cost: number; messages: number; share: number }[];
  byVariant: { variant: string; tokens: Tokens; cost: number; messages: number; share: number }[];
  topSessions: {
    id: string;
    title: string;
    project: string;
    tokens: number;
    cost: number;
    startedAt: string;
    durationMs: number;
  }[];
};

type ModelDrawerProps = {
  target: ModelTarget;
  /** Rate card the detail totals are priced with. */
  card: CardId;
  /** Range bounds, passed through so the drawer matches the tab's window. */
  from: string;
  to: string;
  onClose: () => void;
};

function tokenCells(detail: ModelDetail) {
  return [
    { label: 'Input', value: detail.tokens.input },
    { label: 'Output', value: detail.tokens.output },
    { label: 'Reasoning', value: detail.tokens.reasoning },
    { label: 'Cache read', value: detail.tokens.cacheRead },
    { label: 'Cache write', value: detail.tokens.cacheWrite },
    { label: 'Total', value: detail.tokens.total },
  ];
}

/**
 * Right-side model drill-down. Same chrome and behaviour as SessionDrawer,
 * portalled to the body so the Models tab's inline-size container cannot trap
 * the fixed overlay. The header renders the row's own model immediately; the
 * detail sections fill in once the API answers.
 */
export function ModelDrawer({ target, card, from, to, onClose }: ModelDrawerProps) {
  const [detail, setDetail] = useState<ModelDetail | null>(null);
  const [status, setStatus] = useState<Status>('loading');

  const titleId = useId();
  const panelRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  // Freeze range bounds at open: the stats poll bumps `to` every 2s, which
  // would otherwise re-run the fetch effect and flash the loading skeleton.
  const boundsRef = useRef({ from, to });

  const { model, common, provider, variant } = target;

  // Capture the opener, move focus inside, and stop the page scrolling behind.
  useEffect(() => {
    restoreRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    const previousOverflow = document.body.style.overflow;
    const previousRootOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
      document.documentElement.style.overflow = previousRootOverflow;
      const restore = restoreRef.current;
      if (restore?.isConnected) restore.focus();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setStatus('loading');
    setDetail(null);

    const load = async (): Promise<void> => {
      try {
        const query = new URLSearchParams({ card, from: boundsRef.current.from, to: boundsRef.current.to });
        if (common) {
          query.set('common', common);
        } else {
          query.set('model', model);
          if (provider !== undefined) query.set('provider', provider);
          if (variant !== undefined) query.set('variant', variant);
        }
        const response = await fetch(`/api/model?${query.toString()}`, {
          cache: 'no-store',
          signal: controller.signal,
          headers: { accept: 'application/json' },
        });
        if (!response.ok) throw new Error(`model request failed: ${response.status}`);
        const next = (await response.json()) as ModelDetail;
        if (controller.signal.aborted) return;
        setDetail(next);
        setStatus('ready');
      } catch {
        if (controller.signal.aborted) return;
        setStatus('error');
      }
    };

    void load();
    return () => controller.abort();
  }, [model, common, provider, variant, card]);

  // Escape closes; Tab is trapped inside the dialog.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;

      const panel = panelRef.current;
      if (!panel) return;
      const focusable = panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !panel.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !panel.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const providersLabel = detail
    ? detail.providers.length > 3
      ? `${detail.providers.length} providers`
      : detail.providers.join(', ')
    : (provider ?? '');
  const variantsLabel = detail ? detail.variants.filter(Boolean).join(', ') : (variant ?? '');
  const eyebrow = ['Model', providersLabel, variantsLabel].filter(Boolean).join(' · ');

  const peak = detail ? detail.timeline.reduce((max, point) => Math.max(max, point.tokens), 0) : 0;
  const peakHour = detail?.timeline.find((point) => point.tokens === peak)?.hour ?? '00';

  return createPortal(
    <div className={styles.root}>
      <div className={styles.backdrop} onClick={onClose} aria-hidden="true" />

      <section
        ref={panelRef}
        className={styles.panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <header className={styles.head}>
          <div className={styles.headMain}>
            <p className={styles.eyebrow}>{eyebrow}</p>
            <h2 className={styles.title} id={titleId}>
              {detail?.model ?? model}
            </h2>
            {detail ? (
              <p className={styles.meta}>
                <span>{formatNumber(detail.messages)} {detail.messages === 1 ? 'message' : 'messages'}</span>
                <span aria-hidden="true"> · </span>
                <span>{formatNumber(detail.sessions)} {detail.sessions === 1 ? 'session' : 'sessions'}</span>
                <span aria-hidden="true"> · </span>
                <span>{formatLocal(Date.parse(detail.endedAt))}</span>
              </p>
            ) : null}
          </div>
          <button
            ref={closeRef}
            type="button"
            className={styles.close}
            onClick={onClose}
            aria-label="Close model detail"
          >
            ✕
          </button>
        </header>

        <div className={styles.body}>
          {status === 'loading' ? (
            <div className={styles.skeleton} aria-busy="true" aria-label="Loading model detail">
              <span className={styles.skeletonLine} />
              <span className={styles.skeletonLine} />
              <span className={styles.skeletonLine} />
            </div>
          ) : null}

          {status === 'error' ? (
            <p className={styles.error} role="status">
              Model detail unavailable.
            </p>
          ) : null}

          {status === 'ready' && detail ? (
            <>
              <section className={styles.section} aria-label="Token totals">
                <div className={styles.cells}>
                  {tokenCells(detail).map((cell) => (
                    <div className={styles.cell} key={cell.label}>
                      <span className={styles.cellLabel}>{cell.label}</span>
                      <span className={styles.cellValue} tabIndex={0} data-tip={`${formatNumber(cell.value)} tokens`}>
                        {formatTokens(cell.value)}
                      </span>
                    </div>
                  ))}
                </div>
              </section>

              <section className={styles.section} aria-label="Tokens by local hour">
                <h3 className={styles.sectionTitle}>Local hours</h3>
                <div
                  className={styles.timeline}
                  role="img"
                  aria-label={`Tokens by local hour; peak ${formatNumber(peak)} at ${peakHour}:00`}
                >
                  {detail.timeline.map((point) => {
                    const height = peak > 0 ? Math.max(3, Math.round((point.tokens / peak) * 100)) : 0;
                    return (
                      <span
                        key={point.hour}
                        className={point.tokens > 0 ? styles.bar : styles.barEmpty}
                        style={point.tokens > 0 ? { height: `${height}%` } : undefined}
                        data-tip={`${point.hour}:00 · ${formatNumber(point.tokens)} tokens`}
                        aria-hidden="true"
                      />
                    );
                  })}
                </div>
                <div className={styles.axis} aria-hidden="true">
                  <span>00</span>
                  <span>06</span>
                  <span>12</span>
                  <span>18</span>
                  <span>23</span>
                </div>
              </section>

              <section className={styles.section} aria-label="Providers">
                <h3 className={styles.sectionTitle}>Providers</h3>
                {detail.byProvider.length === 0 ? (
                  <p className={styles.empty}>No provider usage recorded.</p>
                ) : (
                  <div className={styles.scroll}>
                    <table className={styles.table}>
                      <thead>
                        <tr>
                          <th scope="col">Provider</th>
                          <th scope="col" className={styles.num}>
                            Tokens
                          </th>
                          <th scope="col" className={styles.num}>
                            Messages
                          </th>
                          <th scope="col" className={styles.num}>
                            Cost
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.byProvider.map((row) => (
                          <tr key={row.provider}>
                            <td
                              className={styles.toolName}
                              data-tip={`${row.provider} · ${formatPercent(row.share)} of tokens`}
                            >
                              {row.provider}
                            </td>
                            <td className={styles.num} data-tip={`${formatNumber(row.tokens.total)} tokens`}>
                              {formatTokens(row.tokens.total)}
                            </td>
                            <td className={styles.num}>{formatNumber(row.messages)}</td>
                            <td className={`${styles.num} ${styles.cost}`} data-tip={formatUsdExact(row.cost)}>
                              {formatCost(row.cost)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <section className={styles.section} aria-label="Variants">
                <h3 className={styles.sectionTitle}>Variants</h3>
                {detail.byVariant.length === 0 ? (
                  <p className={styles.empty}>No variant usage recorded.</p>
                ) : (
                  <div className={styles.scroll}>
                    <table className={styles.table}>
                      <thead>
                        <tr>
                          <th scope="col">Variant</th>
                          <th scope="col" className={styles.num}>
                            Tokens
                          </th>
                          <th scope="col" className={styles.num}>
                            Messages
                          </th>
                          <th scope="col" className={styles.num}>
                            Cost
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.byVariant.map((row) => (
                          <tr key={row.variant || '\u0000'}>
                            <td
                              className={styles.toolName}
                              data-tip={row.variant ? `${row.variant} · ${formatPercent(row.share)} of tokens` : undefined}
                            >
                              {row.variant || '-'}
                            </td>
                            <td className={styles.num} data-tip={`${formatNumber(row.tokens.total)} tokens`}>
                              {formatTokens(row.tokens.total)}
                            </td>
                            <td className={styles.num}>{formatNumber(row.messages)}</td>
                            <td className={`${styles.num} ${styles.cost}`} data-tip={formatUsdExact(row.cost)}>
                              {formatCost(row.cost)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <section className={styles.section} aria-label="Sessions">
                <h3 className={styles.sectionTitle}>Sessions</h3>
                {detail.topSessions.length === 0 ? (
                  <p className={styles.empty}>No sessions recorded for this model.</p>
                ) : (
                  <div className={styles.scroll}>
                    <table className={styles.table}>
                      <thead>
                        <tr>
                          <th scope="col">Session</th>
                          <th scope="col" className={styles.num}>
                            Tokens
                          </th>
                          <th scope="col" className={styles.num}>
                            Cost
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.topSessions.map((session) => (
                          <tr key={session.id}>
                            <td>
                              <span className={styles.modelName} data-tip={session.title || 'Untitled'}>
                                {session.title || 'Untitled'}
                              </span>
                              <span className={styles.modelMeta}>{session.project}</span>
                            </td>
                            <td className={styles.num} data-tip={`${formatNumber(session.tokens)} tokens`}>
                              {formatTokens(session.tokens)}
                            </td>
                            <td className={`${styles.num} ${styles.cost}`} data-tip={formatUsdExact(session.cost)}>
                              {formatCost(session.cost)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          ) : null}
        </div>
      </section>
    </div>,
    document.body,
  );
}
