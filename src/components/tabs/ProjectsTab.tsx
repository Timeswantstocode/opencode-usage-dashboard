'use client';

import { useState } from 'react';
import { formatAgo, formatDay, formatNumber, formatPercent } from '@/lib/format';
import { formatLocal } from '@/lib/time';
import type { StatsResponse } from '@/lib/types';
import { ProjectDrawer } from '@/components/ProjectDrawer';
import { EmptyRow, formatCost, formatTokensShort } from '@/components/tables/DataTable';
import styles from './ProjectsTab.module.css';

const COLUMN_COUNT = 8;

type ProjectsTabProps = {
  data: StatsResponse;
  activeProject: string;
  onSelectProject: (project: string) => void;
};

export function ProjectsTab({ data, activeProject, onSelectProject }: ProjectsTabProps) {
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);

  // `generatedAt` keeps relative labels identical between server and client.
  const generatedAt = Date.parse(data.generatedAt);
  const clock = Number.isNaN(generatedAt) ? Date.now() : generatedAt;

  const ranked = data.projects.filter((project) => project.slug !== 'root');
  const root = data.projects.find((project) => project.slug === 'root') ?? null;
  const rows = root ? [...ranked, root] : ranked;
  const top = ranked[0] ?? null;
  const topThreeShare = ranked.slice(0, 3).reduce((sum, project) => sum + project.share, 0);

  // The page filters every payload by `activeProject`, so the panel renders the
  // single project row; `data.daily` and `data.models` arrive already clipped to
  // that project. An empty daily or model list means nothing happened in range.
  const showDetail = activeProject !== 'all';
  const selected = showDetail
    ? data.projects.find((project) => project.slug === activeProject) ?? null
    : null;
  const detailName = selected?.name ?? activeProject;
  const daily = data.daily.slice(-30);
  const topModels = data.models.slice(0, 3);
  const hasActivity = daily.length > 0 && topModels.length > 0;
  const detailTokens = hasActivity ? selected?.tokens ?? data.totals.tokens.total : 0;
  const detailCost = hasActivity ? selected?.cost ?? data.totals.cost : 0;
  const detailShare = hasActivity ? selected?.share ?? 0 : 0;
  const detailSessions = hasActivity ? selected?.sessions ?? data.totals.sessions : 0;
  const detailMessages = hasActivity ? selected?.messages ?? data.totals.messages : 0;
  const dailyMax = daily.reduce((max, point) => Math.max(max, point.tokens), 0);
  const drawerProject =
    selectedSlug === null
      ? null
      : data.projects.find((project) => project.slug === selectedSlug) ?? null;

  return (
    <section className={styles.tab} aria-label="Project token usage">
      {showDetail ? (
        <section className={styles.detail} aria-label={`${detailName} project detail`}>
          <div className={styles.detailHead}>
            <div className={styles.detailTitle}>
              <p className={styles.detailEyebrow}>Project</p>
              <h2 className={styles.detailName}>{detailName}</h2>
            </div>
            <button
              type="button"
              className={styles.clearButton}
              onClick={() => onSelectProject('all')}
            >
              Clear filter
            </button>
          </div>

          <dl className={styles.detailStats}>
            <div className={styles.statCell}>
              <dt className={styles.statLabel}>Tokens</dt>
              <dd
                className={styles.statValue}
                data-tip={`${formatNumber(detailTokens)} tokens`}
              >
                {formatTokensShort(detailTokens)}
              </dd>
            </div>
            <div className={styles.statCell}>
              <dt className={styles.statLabel}>Cost</dt>
              <dd className={styles.statValue}>{formatCost(detailCost)}</dd>
            </div>
            <div className={styles.statCell}>
              <dt className={styles.statLabel}>Share of all tokens</dt>
              <dd className={styles.statValue}>{formatPercent(detailShare)}</dd>
            </div>
            <div className={styles.statCell}>
              <dt className={styles.statLabel}>Sessions</dt>
              <dd className={styles.statValue}>{formatNumber(detailSessions)}</dd>
            </div>
            <div className={styles.statCell}>
              <dt className={styles.statLabel}>Messages</dt>
              <dd className={styles.statValue}>{formatNumber(detailMessages)}</dd>
            </div>
          </dl>

          {hasActivity ? (
            <div className={styles.detailBody}>
              <div className={styles.stripBox}>
                <p className={styles.boxLabel}>Daily tokens</p>
                <div
                  className={styles.stripChart}
                  role="img"
                  aria-label={`Daily tokens for ${detailName} over the last ${daily.length} days.`}
                >
                  {daily.map((point) => {
                    const height =
                      point.tokens > 0 && dailyMax > 0
                        ? Math.max(2, Math.round((point.tokens / dailyMax) * 48))
                        : 1;
                    return (
                      <span
                        key={point.date}
                        className={
                          point.tokens > 0 ? styles.stripBar : `${styles.stripBar} ${styles.stripBarEmpty}`
                        }
                        style={{ height: `${height}px` }}
                        data-tip={`${formatDay(point.date)} · ${formatNumber(point.tokens)} tokens`}
                      />
                    );
                  })}
                </div>
                <div className={styles.stripDates}>
                  <span>{formatDay(daily[0].date)}</span>
                  <span>{formatDay(daily[daily.length - 1].date)}</span>
                </div>
              </div>

              <div className={styles.modelsBox}>
                <p className={styles.boxLabel}>Top models</p>
                <ol className={styles.modelList}>
                  {topModels.map((model) => (
                    <li
                      key={`${model.provider}/${model.model}/${model.variant}`}
                      className={styles.modelRow}
                    >
                      <span
                        className={styles.modelName}
                        data-tip={`${model.provider}/${model.model}`}
                      >
                        {model.model}
                      </span>
                      <span className={styles.modelShare}>{formatPercent(model.share)}</span>
                      <span className={styles.modelCost}>{formatCost(model.cost)}</span>
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          ) : (
            <p className={styles.emptyNote}>No activity in this range.</p>
          )}
        </section>
      ) : null}

      <div className={styles.panel}>
        <header className={styles.header}>
          <p className={styles.explainer}>By file path in tool calls.</p>

          <dl className={styles.strip}>
            <div className={styles.stripItem}>
              <dt className={styles.stripLabel}>Projects</dt>
              <dd className={styles.stripValue}>
                {showDetail ? data.projects.length : ranked.length}
              </dd>
            </div>
            <div className={styles.stripItem}>
              <dt className={styles.stripLabel}>{showDetail ? 'Project' : 'Top project'}</dt>
              <dd className={styles.stripValue}>
                {top ? (
                  <>
                    <span className={styles.stripName}>{top.name}</span>
                    <span className={styles.stripShare}>{formatPercent(top.share)}</span>
                  </>
                ) : (
                  '-'
                )}
              </dd>
            </div>
            <div className={styles.stripItem}>
              <dt className={styles.stripLabel}>Top 3 share</dt>
              <dd className={styles.stripValue}>
                {!showDetail && ranked.length > 0 ? formatPercent(topThreeShare) : '-'}
              </dd>
            </div>
          </dl>
        </header>

        <table className={styles.table}>
          <caption className="sr-only">
            Project token usage ranked by tokens, with unattributed GitHub root sessions last.
          </caption>
          <thead>
            <tr>
              <th scope="col" className={`${styles.right} ${styles.rankCol}`} aria-label="Rank">
                #
              </th>
              <th scope="col" className={styles.colProject}>
                Project
              </th>
              <th scope="col" className={`${styles.right} ${styles.colTokens}`}>
                Tokens
              </th>
              <th scope="col" className={`${styles.right} ${styles.colCost}`}>
                Cost
              </th>
              <th scope="col" className={`${styles.right} ${styles.hideSm} ${styles.colSessions}`}>
                Sessions
              </th>
              <th scope="col" className={`${styles.right} ${styles.hideMd} ${styles.colMessages}`}>
                Messages
              </th>
              <th scope="col" className={`${styles.right} ${styles.colShare}`}>
                Share
              </th>
              <th scope="col" className={`${styles.right} ${styles.hideSm} ${styles.colLastUsed}`}>
                Last used
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <EmptyRow colSpan={COLUMN_COUNT}>No project activity in this range.</EmptyRow>
            ) : (
              rows.map((project, index) => {
                const isRoot = project.slug === 'root';
                const isActive = project.slug === activeProject;
                const rowClass = [styles.row, isRoot && styles.root, isActive && styles.active]
                  .filter(Boolean)
                  .join(' ');

                return (
                  <tr
                    key={project.slug}
                    className={rowClass}
                    onClick={() => setSelectedSlug(project.slug)}
                  >
                    <td className={styles.rank}>{isRoot ? '-' : index + 1}</td>
                    <td className={styles.projectCell}>
                      <button
                        type="button"
                        className={styles.projectButton}
                        aria-haspopup="dialog"
                        onClick={(event) => {
                          event.stopPropagation();
                          setSelectedSlug(project.slug);
                        }}
                      >
                        <span className={styles.projectName}>{project.name}</span>
                        <span className={styles.bar} aria-hidden="true">
                          <span
                            className={styles.barFill}
                            style={{ width: `${project.share * 100}%` }}
                          />
                        </span>
                      </button>
                    </td>
                    <td className={styles.num} data-tip={`${formatNumber(project.tokens)} tokens`}>
                      {formatTokensShort(project.tokens)}
                    </td>
                    <td className={styles.num}>{formatCost(project.cost)}</td>
                    <td className={`${styles.num} ${styles.hideSm}`}>
                      {formatNumber(project.sessions)}
                    </td>
                    <td className={`${styles.num} ${styles.hideMd}`}>
                      {formatNumber(project.messages)}
                    </td>
                    <td className={styles.num}>{formatPercent(project.share)}</td>
                    <td
                      className={`${styles.num} ${styles.hideSm}`}
                      data-tip={formatLocal(Date.parse(project.lastUsed))}
                    >
                      {formatAgo(project.lastUsed, clock)}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>

        <ul className={styles.cardList} aria-label="Projects ranked by tokens">
          {rows.length === 0 ? (
            <li className={styles.cardEmpty}>No project activity in this range.</li>
          ) : (
            rows.map((project, index) => {
              const isRoot = project.slug === 'root';
              const isActive = project.slug === activeProject;
              const cardClass = [styles.card, isRoot && styles.root, isActive && styles.active]
                .filter(Boolean)
                .join(' ');

              return (
                <li key={project.slug}>
                  <button
                    type="button"
                    className={cardClass}
                    aria-haspopup="dialog"
                    aria-current={isActive ? 'true' : undefined}
                    onClick={() => setSelectedSlug(project.slug)}
                  >
                    <span className={styles.cardHead}>
                      <span className={styles.cardRank}>{isRoot ? '-' : index + 1}</span>
                      <span className={styles.cardName}>{project.name}</span>
                      {isActive ? <span className={styles.cardBadge}>Active</span> : null}
                    </span>
                    <span className={styles.cardStats}>
                      <span className={styles.cardStat}>
                        <span className={styles.cardLabel}>Tokens</span>
                        <span
                          className={styles.cardValue}
                          data-tip={`${formatNumber(project.tokens)} tokens`}
                        >
                          {formatTokensShort(project.tokens)}
                        </span>
                      </span>
                      <span className={styles.cardStat}>
                        <span className={styles.cardLabel}>Cost</span>
                        <span className={styles.cardValue}>{formatCost(project.cost)}</span>
                      </span>
                      <span className={styles.cardStat}>
                        <span className={styles.cardLabel}>Share</span>
                        <span className={styles.cardValue}>{formatPercent(project.share)}</span>
                      </span>
                    </span>
                    <span className={styles.cardBar} aria-hidden="true">
                      <span
                        className={styles.cardBarFill}
                        style={{ width: `${project.share * 100}%` }}
                      />
                    </span>
                    <span className={styles.cardMeta}>
                      <span>{formatNumber(project.sessions)} sessions</span>
                      <span aria-hidden="true"> · </span>
                      <span data-tip={formatLocal(Date.parse(project.lastUsed))}>
                        {formatAgo(project.lastUsed, clock)}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })
          )}
        </ul>
      </div>

      {drawerProject ? (
        <ProjectDrawer
          key={drawerProject.slug}
          project={{ slug: drawerProject.slug, name: drawerProject.name }}
          card={data.card}
          from={data.range.from}
          to={data.range.to}
          onFilter={() => {
            onSelectProject(drawerProject.slug);
            setSelectedSlug(null);
          }}
          onClose={() => setSelectedSlug(null)}
        />
      ) : null}
    </section>
  );
}
