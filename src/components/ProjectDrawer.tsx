'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { formatCost } from '@/components/tables/DataTable';
import { formatNumber, formatTokens, formatUsdExact } from '@/lib/format';
import { formatLocal } from '@/lib/time';
import type { CardId, Tokens } from '@/lib/types';
import styles from './SessionDrawer.module.css';

type Status = 'loading' | 'ready' | 'error';

/** Shape answered by `GET /api/project/[slug]`. */
type ProjectDetail = {
  slug: string;
  name: string;
  sessions: number;
  messages: number;
  /** ISO timestamp of the newest message in range. */
  lastUsed: string;
  tokens: Tokens;
  cost: { estimated: number; metered: number };
  /** 24 entries, `'00'`..`'23'`, in local hours. */
  timeline: { hour: string; tokens: number }[];
  /** Sorted by tokens descending. */
  models: {
    provider: string;
    model: string;
    variant: string;
    tokens: Tokens;
    cost: number;
    messages: number;
  }[];
  topSessions: {
    id: string;
    title: string;
    tokens: number;
    cost: number;
    startedAt: string;
    durationMs: number;
  }[];
};

type ProjectDrawerProps = {
  project: { slug: string; name: string };
  /** Rate card for the per-model and per-session costs. */
  card: CardId;
  /** ISO bounds of the active range. */
  from: string;
  to: string;
  /** Applies the dashboard's project filter; omitted when filtering is unavailable. */
  onFilter?: () => void;
  onClose: () => void;
};

function tokenCells(tokens: Tokens) {
  return [
    { label: 'Input', value: tokens.input },
    { label: 'Output', value: tokens.output },
    { label: 'Reasoning', value: tokens.reasoning },
    { label: 'Cache read', value: tokens.cacheRead },
    { label: 'Cache write', value: tokens.cacheWrite },
    { label: 'Total', value: tokens.total },
  ];
}

/**
 * Right-side project drill-down. Portalled to the body and styled by the
 * SessionDrawer stylesheet so both drawers stay identical. The header renders
 * the row's own name immediately; detail sections fill in once the API answers.
 */
export function ProjectDrawer({ project, card, from, to, onFilter, onClose }: ProjectDrawerProps) {
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [status, setStatus] = useState<Status>('loading');

  const titleId = useId();
  const panelRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  // Freeze range bounds at open: the stats poll bumps `to` every 2s, which
  // would otherwise re-run the fetch effect and flash the loading skeleton.
  const boundsRef = useRef({ from, to });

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
        const query = `?card=${encodeURIComponent(card)}&from=${encodeURIComponent(boundsRef.current.from)}&to=${encodeURIComponent(boundsRef.current.to)}`;
        const response = await fetch(`/api/project/${encodeURIComponent(project.slug)}${query}`, {
          cache: 'no-store',
          signal: controller.signal,
          headers: { accept: 'application/json' },
        });
        if (!response.ok) throw new Error(`project request failed: ${response.status}`);
        const next = (await response.json()) as ProjectDetail;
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
  }, [project.slug, card]);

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
            <p className={styles.eyebrow}>Project</p>
            <h2 className={styles.title} id={titleId}>
              {project.name}
            </h2>
            {detail ? (
              <p className={styles.meta}>
                <span>{formatNumber(detail.sessions)} sessions</span>
                <span aria-hidden="true"> · </span>
                <span>{formatNumber(detail.messages)} messages</span>
                <span aria-hidden="true"> · </span>
                <span>last used {formatLocal(Date.parse(detail.lastUsed))}</span>
              </p>
            ) : null}
          </div>
          <button
            ref={closeRef}
            type="button"
            className={styles.close}
            onClick={onClose}
            aria-label="Close project detail"
          >
            ✕
          </button>
        </header>

        <div className={styles.body}>
          {status === 'loading' ? (
            <div className={styles.skeleton} aria-busy="true" aria-label="Loading project detail">
              <span className={styles.skeletonLine} />
              <span className={styles.skeletonLine} />
              <span className={styles.skeletonLine} />
            </div>
          ) : null}

          {status === 'error' ? (
            <p className={styles.error} role="status">
              Project detail unavailable. The API did not answer for this project.
            </p>
          ) : null}

          {status === 'ready' && detail ? (
            <>
              {onFilter ? (
                <section className={styles.section} aria-label="Dashboard filter">
                  <button type="button" className="button" onClick={onFilter}>
                    Filter dashboard to this project
                  </button>
                </section>
              ) : null}

              <section className={styles.section} aria-label="Token totals">
                <div className={styles.cells}>
                  {tokenCells(detail.tokens).map((cell) => (
                    <div className={styles.cell} key={cell.label}>
                      <span className={styles.cellLabel}>{cell.label}</span>
                      <span
                        className={styles.cellValue}
                        tabIndex={0}
                        data-tip={`${formatNumber(cell.value)} tokens`}
                      >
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

              <section className={styles.section} aria-label="Models used">
                <h3 className={styles.sectionTitle}>Models</h3>
                {detail.models.length === 0 ? (
                  <p className={styles.empty}>No model usage recorded.</p>
                ) : (
                  <div className={styles.scroll}>
                    <table className={styles.table}>
                      <thead>
                        <tr>
                          <th scope="col">Model</th>
                          <th scope="col" className={styles.num}>
                            Tokens
                          </th>
                          <th scope="col" className={styles.num}>
                            Cost
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.models.map((model) => (
                          <tr key={`${model.provider}\u0000${model.model}\u0000${model.variant}`}>
                            <td>
                              <span className={styles.modelName} data-tip={model.model}>
                                {model.model}
                              </span>
                              <span className={styles.modelMeta}>
                                {model.provider}
                                {model.variant ? ` · ${model.variant}` : ''}
                              </span>
                            </td>
                            <td className={styles.num} data-tip={`${formatNumber(model.tokens.total)} tokens`}>
                              {formatTokens(model.tokens.total)}
                            </td>
                            <td className={styles.num} data-tip={formatUsdExact(model.cost)}>
                              {formatCost(model.cost)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <section className={styles.section} aria-label="Top sessions">
                <h3 className={styles.sectionTitle}>Top sessions</h3>
                {detail.topSessions.length === 0 ? (
                  <p className={styles.empty}>No sessions recorded in this range.</p>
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
                            <td className={styles.toolName} data-tip={session.title || 'Untitled'}>
                              {session.title || 'Untitled'}
                            </td>
                            <td className={styles.num} data-tip={`${formatNumber(session.tokens)} tokens`}>
                              {formatTokens(session.tokens)}
                            </td>
                            <td className={styles.num} data-tip={formatUsdExact(session.cost)}>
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
