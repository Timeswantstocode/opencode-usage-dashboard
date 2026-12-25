'use client';

import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { formatTokens, formatUsd } from '@/lib/format';
import { cumulativeSeries, liveDaily } from '@/lib/trends';
import type { StatsResponse } from '@/lib/types';
import s from './CumulativeChart.module.css';

const HEIGHT = 300;
const COMPACT_HEIGHT = 240;
const COMPACT_WIDTH = 420;
const PAD = { top: 16, right: 58, bottom: 30, left: 54 };
const COMPACT_PAD = { top: 12, right: 50, bottom: 26, left: 42 };
const TICK_CHAR_W = 6.2;
const TICK_MARGIN = 16;

const dayFormat = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});
const monthFormat = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' });

function parseDay(day: string): Date {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, date));
}

function niceMax(value: number): number {
  if (!(value > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const scaled = value / power;
  const step = scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10;
  return step * power;
}

function usdTick(value: number): string {
  if (value === 0) return '$0';
  if (value >= 10) return `$${value.toFixed(0)}`;
  if (value >= 1) return `$${value.toFixed(1)}`;
  return `$${value.toFixed(2)}`;
}

/** "1 day" / "N days", for the panel subtitle and chart label. */
function dayCountLabel(count: number): string {
  return `${count} ${count === 1 ? 'day' : 'days'}`;
}

/** Cumulative tokens (area, left axis) and cost (line, right axis). */
export function CumulativeChart({ data }: { data: StatsResponse }) {
  const plotRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    const element = plotRef.current;
    if (!element) return;
    const measure = (): void => setWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const series = cumulativeSeries(liveDaily(data));
  const count = series.length;
  const singleDay = data.daily.length <= 1 ? series.at(-1) : undefined;
  const last = series.at(-1);
  const totalTokens = last?.tokens ?? 0;
  const totalCost = last?.cost ?? 0;
  const hasData = count >= 2 && (totalTokens > 0 || totalCost > 0);
  const maxTokens = niceMax(totalTokens);
  const maxCost = niceMax(totalCost);
  const compact = width > 0 && width < COMPACT_WIDTH;
  const chartHeight = compact ? COMPACT_HEIGHT : HEIGHT;
  const compactRight = Math.max(
    COMPACT_PAD.right,
    Math.ceil(usdTick(maxCost).length * TICK_CHAR_W) + TICK_MARGIN,
  );
  const pad = compact ? { ...COMPACT_PAD, right: compactRight } : PAD;
  const monthGap = compact ? 44 : 54;
  const innerW = Math.max(0, width - pad.left - pad.right);
  const innerH = chartHeight - pad.top - pad.bottom;
  const baseY = pad.top + innerH;
  const xOf = (index: number): number => pad.left + (count <= 1 ? 0 : (index / (count - 1)) * innerW);
  const yToken = (value: number): number => baseY - (value / maxTokens) * innerH;
  const yCost = (value: number): number => baseY - (value / maxCost) * innerH;

  const tokenLine = hasData
    ? series.map((point, index) => `${index === 0 ? 'M' : 'L'}${xOf(index).toFixed(2)},${yToken(point.tokens).toFixed(2)}`).join(' ')
    : '';
  const area = hasData ? `${tokenLine} L${xOf(count - 1).toFixed(2)},${baseY} L${pad.left},${baseY} Z` : '';
  const costLine = hasData
    ? series.map((point, index) => `${index === 0 ? 'M' : 'L'}${xOf(index).toFixed(2)},${yCost(point.cost).toFixed(2)}`).join(' ')
    : '';

  // One candidate per calendar month; show an even stride from the latest month
  // back so the right edge is always labelled and spacing stays uniform.
  const monthCandidates: { key: string; x: number; date: string }[] = [];
  if (count > 0) {
    let lastKey = '';
    for (let index = 0; index < count; index += 1) {
      const point = series[index];
      if (!point) continue;
      const key = point.date.slice(0, 7);
      if (key === lastKey) continue;
      lastKey = key;
      monthCandidates.push({ key, x: xOf(index), date: point.date });
    }
  }
  // Drop a partial leading month whose boundary crowds the next label.
  const firstMonth = monthCandidates[0];
  const secondMonth = monthCandidates[1];
  if (
    firstMonth &&
    secondMonth &&
    firstMonth.date.slice(8, 10) !== '01' &&
    secondMonth.x - firstMonth.x < monthGap
  ) {
    monthCandidates.shift();
  }
  const maxMonths = Math.max(2, Math.floor(innerW / monthGap) + 1);
  let monthStride = 1;
  while (Math.floor((monthCandidates.length - 1) / monthStride) + 1 > maxMonths) monthStride += 1;
  const shownMonths = monthCandidates
    .filter((_, index) => (monthCandidates.length - 1 - index) % monthStride === 0)
    .map((tick, shownIndex) => {
      const month = monthFormat.format(parseDay(tick.date));
      const label = shownIndex === 0 || tick.key.endsWith('-01') ? `${month} ’${tick.date.slice(2, 4)}` : month;
      return { key: tick.key, x: tick.x, label };
    });

  const activePoint = active !== null ? series[active] : undefined;
  const activeX = active !== null ? xOf(active) : 0;
  const tipWidth = Math.min(200, Math.max(0, width - 16));
  const tipLeft = Math.min(Math.max(activeX + 14, 8), Math.max(8, width - tipWidth - 12));

  function pickDay(clientX: number, rect: DOMRect): void {
    if (innerW <= 0 || count <= 0) return;
    const ratio = (clientX - rect.left - pad.left) / innerW;
    const next = Math.max(0, Math.min(count - 1, Math.round(ratio * (count - 1))));
    setActive((previous) => (previous === next ? previous : next));
  }

  // Dismiss a touch/mouse tooltip on an outside press, page scroll or Escape.
  const tipOpen = active !== null;
  useEffect(() => {
    if (!tipOpen) return;
    function onPointerDown(event: PointerEvent): void {
      const element = plotRef.current;
      if (element && event.target instanceof Node && element.contains(event.target)) return;
      setActive(null);
    }
    function dismiss(): void {
      setActive(null);
    }
    function onKeyDown(event: globalThis.KeyboardEvent): void {
      if (event.key === 'Escape') setActive(null);
    }
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [tipOpen]);

  function handleKeyDown(event: KeyboardEvent<SVGSVGElement>): void {
    if (count === 0) return;
    let next: number | null = null;
    if (event.key === 'ArrowLeft') next = (active ?? count) - 1;
    else if (event.key === 'ArrowRight') next = (active ?? -1) + 1;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = count - 1;
    else if (event.key === 'Escape') {
      setActive(null);
      return;
    } else return;
    event.preventDefault();
    setActive(Math.max(0, Math.min(count - 1, next)));
  }

  return (
    <section className={s.panel} aria-labelledby="trends-cumulative-title">
      <header className={s.head}>
        <div className={s.headText}>
          <h2 className={s.title} id="trends-cumulative-title">
            The running total
          </h2>
          <p className={s.meta}>{dayCountLabel(count)}</p>
        </div>
        {singleDay ? null : (
          <div className={s.legendWrap}>
            <ul className={s.legend}>
              <li className={s.legendItem}>
                <i className={s.tokenSwatch} aria-hidden="true" />
                Tokens
              </li>
              <li className={s.legendItem}>
                <i className={s.costSwatch} aria-hidden="true" />
                Cost
              </li>
            </ul>
            <p className={s.legendNote}>tokens left · cost right</p>
          </div>
        )}
      </header>

      <div className={s.canvas}>
        <div className={s.plot} ref={plotRef} style={width > 0 ? { height: chartHeight } : undefined}>
          {count < 2 ? (
            singleDay ? (
              <div className={s.single}>
                <div className={s.singleTop}>
                  <p className={s.singleDate}>{dayFormat.format(parseDay(singleDay.date))}</p>
                  <p className={s.singleState}>day complete</p>
                </div>

                <div className={s.singleFigures}>
                  <div className={s.singleFigure}>
                    <span className={s.singleLabel}>tokens</span>
                    <span className={s.singleTokens}>{formatTokens(singleDay.tokens)}</span>
                  </div>
                  <div className={`${s.singleFigure} ${s.singleFigureCost}`}>
                    <span className={s.singleLabel}>cost</span>
                    <span className={s.singleCost}>{formatUsd(singleDay.cost)}</span>
                  </div>
                </div>

                <div
                  className={s.progress}
                  role="img"
                  aria-label={`Day complete: 100% of ${formatTokens(singleDay.tokens)} tokens and ${formatUsd(singleDay.cost)}.`}
                >
                  <span className={s.progressTrack} aria-hidden="true">
                    <span className={s.progressFill} />
                  </span>
                  <span className={s.progressScale} aria-hidden="true">
                    <span>0%</span>
                    <span>100%</span>
                  </span>
                </div>

                <p className={s.singleNote}>
                  A cumulative curve needs at least two days. Showing today’s total instead.
                </p>
              </div>
            ) : (
              <p className={s.empty}>A cumulative curve needs at least two days of history.</p>
            )
          ) : !hasData ? (
            <p className={s.empty}>No token or cost activity in this range.</p>
          ) : width > 0 ? (
            <>
              <svg
                className={s.chart}
                width={width}
                height={chartHeight}
                viewBox={`0 0 ${width} ${chartHeight}`}
                role="img"
                tabIndex={0}
                aria-label={`Cumulative ${formatTokens(totalTokens)} tokens and ${formatUsd(totalCost)} over ${dayCountLabel(count)}. Use the arrow keys to inspect a day.`}
                onPointerDown={(event) => {
                  if (event.pointerType === 'mouse' && event.button !== 0) return;
                  pickDay(event.clientX, event.currentTarget.getBoundingClientRect());
                }}
                onPointerMove={(event) => {
                  pickDay(event.clientX, event.currentTarget.getBoundingClientRect());
                }}
                onPointerLeave={(event) => {
                  if (event.pointerType !== 'touch') setActive(null);
                }}
                onPointerCancel={() => setActive(null)}
                onKeyDown={handleKeyDown}
              >
                {[0, 1, 2, 3, 4].map((tick) => {
                  const y = pad.top + (innerH * tick) / 4;
                  return (
                    <g key={tick}>
                      <line x1={pad.left} x2={pad.left + innerW} y1={y} y2={y} className={s.gridLine} />
                      <text x={pad.left - 10} y={y + 3} textAnchor="end" className={s.axis}>
                        {formatTokens(maxTokens * (1 - tick / 4))}
                      </text>
                      <text x={pad.left + innerW + 10} y={y + 3} textAnchor="start" className={s.axis}>
                        {usdTick(maxCost * (1 - tick / 4))}
                      </text>
                    </g>
                  );
                })}

                <path d={area} className={s.area} />
                <path d={tokenLine} className={s.tokenLine} fill="none" />
                <path d={costLine} className={s.costLine} fill="none" />
                <line x1={pad.left} x2={pad.left + innerW} y1={baseY} y2={baseY} className={s.baseline} />

                {shownMonths.map((tick) => (
                  <text key={tick.key} x={tick.x} y={chartHeight - 8} textAnchor="middle" className={s.axis}>
                    {tick.label}
                  </text>
                ))}

                {activePoint ? (
                  <g pointerEvents="none">
                    <line x1={activeX} x2={activeX} y1={pad.top} y2={baseY} className={s.hoverRule} />
                    <circle cx={activeX} cy={yToken(activePoint.tokens)} r={4} className={s.tokenDot} />
                    <circle cx={activeX} cy={yCost(activePoint.cost)} r={4} className={s.costDot} />
                  </g>
                ) : null}
              </svg>

              {activePoint ? (
                <div className={s.tip} style={{ left: tipLeft }}>
                  <div className={s.tipDate}>{dayFormat.format(parseDay(activePoint.date))}</div>
                  <dl className={s.tipRows}>
                    <div className={s.tipRow}>
                      <dt>Cumulative tokens</dt>
                      <dd>{formatTokens(activePoint.tokens)}</dd>
                    </div>
                    <div className={s.tipRow}>
                      <dt>Cumulative cost</dt>
                      <dd>{formatUsd(activePoint.cost)}</dd>
                    </div>
                    <div className={`${s.tipRow} ${s.tipRowStrong}`}>
                      <dt>Day tokens</dt>
                      <dd>{formatTokens(activePoint.dayTokens)}</dd>
                    </div>
                  </dl>
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      </div>
    </section>
  );
}
