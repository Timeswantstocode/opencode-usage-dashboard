'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { DailyPoint } from '@/lib/types';
import { formatNumber, formatTokens } from '@/lib/format';
import s from './DailyChart.module.css';

const HEIGHT = 300;
const COMPACT_HEIGHT = 260;
const PAD = { top: 16, right: 58, bottom: 28, left: 54 };
const COMPACT_PAD = { top: 12, right: 44, bottom: 24, left: 44 };
const TIP_W = 216;
const STACK = [
  { key: 'cacheRead', label: 'Cache read', color: 'var(--line-strong)' },
  { key: 'input', label: 'Input', color: 'var(--blue)' },
  { key: 'output', label: 'Output', color: 'var(--accent)' },
  { key: 'reasoning', label: 'Reasoning', color: 'var(--yellow)' },
] as const;
const LEGEND = [
  ...STACK.map((series) => ({ label: series.label, color: series.color, line: false })),
  { label: 'Total tokens', color: 'var(--ivory)', line: true },
  { label: 'Cost', color: 'var(--accent)', line: true },
];
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const dayFormat = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const monthFormat = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' });

function parseDay(day: string): Date {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, date));
}

function niceMax(value: number): number {
  if (!(value > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const scaled = value / power;
  return (scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10) * power;
}

function usdTick(value: number): string {
  if (value >= 10) return `$${Math.round(value)}`;
  if (value >= 1) return `$${value.toFixed(1).replace(/\.0$/, '')}`;
  return value === 0 ? '$0' : `$${value.toFixed(2)}`;
}

/** Stacked daily tokens, a total-tokens line and a cost line on the right axis. */
export function DailyChart({ daily }: { daily: DailyPoint[] }) {
  const plotRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const clipBase = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    const el = plotRef.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // A touch tap leaves the tip open with no hover-out, so dismiss it on any
  // press or scroll outside the plot. In-chart scrubbing still passes through.
  useEffect(() => {
    if (active === null) return;
    const onPointerDown = (event: PointerEvent) => {
      const svg = svgRef.current;
      if (svg && event.target instanceof Node && svg.contains(event.target)) return;
      setActive(null);
    };
    const onScroll = () => setActive(null);
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [active]);

  // `data.daily`: zero-filled and already clipped by the global range selector.
  const stats = useMemo(() => {
    let tokens = 0, cost = 0, stack = 0, total = 0, peakCost = 0;
    for (const day of daily) {
      tokens += day.tokens;
      cost += day.cost;
      stack = Math.max(stack, day.input + day.output + day.reasoning + day.cacheRead);
      total = Math.max(total, day.tokens);
      peakCost = Math.max(peakCost, day.cost);
    }
    return { tokens, cost, stack, total, peakCost };
  }, [daily]);

  const count = daily.length;
  const compact = width > 0 && width < 480;
  const height = compact ? COMPACT_HEIGHT : HEIGHT;
  const pad = compact ? COMPACT_PAD : PAD;
  const hasData = stats.total > 0 || stats.peakCost > 0;
  const yMax = niceMax(Math.max(stats.stack, stats.total));
  const cMax = niceMax(stats.peakCost);

  const innerH = height - pad.top - pad.bottom;
  const geo = useMemo(() => {
    const innerW = Math.max(0, width - pad.left - pad.right);
    const step = count > 0 ? innerW / count : 0;
    // One day fills the plot: Today renders a single full-width bar.
    const barW = count === 1 ? innerW : Math.max(1, Math.min(48, step * 0.72));
    return { innerW, step, barW, baseY: pad.top + innerH };
  }, [count, innerH, pad.left, pad.right, pad.top, width]);

  const bars = useMemo(() => {
    if (!hasData || geo.step <= 0) return null;
    return daily.map((day, index) => {
      const parts = STACK.filter((series) => day[series.key] > 0);
      if (parts.length === 0) return null;
      const heights = parts.map((series) => Math.max(0.5, (day[series.key] / yMax) * innerH));
      const full = heights.reduce((sum, value) => sum + value, 0);
      const top = geo.baseY - full;
      const x = pad.left + index * geo.step + (geo.step - geo.barW) / 2;
      const right = x + geo.barW;
      // Round only the top corners: clip the stack to a rounded-top bar.
      const r = Math.min(4, geo.barW / 2, full);
      const clipId = `${clipBase}-${index}`;
      let y = geo.baseY;
      return (
        <g key={day.date}>
          <clipPath id={clipId}>
            <path
              d={`M${x},${geo.baseY} V${top + r} Q${x},${top} ${x + r},${top} H${right - r} Q${right},${top} ${right},${top + r} V${geo.baseY} Z`}
            />
          </clipPath>
          <g clipPath={`url(#${clipId})`}>
            {parts.map((series, partIndex) => {
              const segment = heights[partIndex];
              y -= segment;
              return <rect key={series.key} x={x} y={y} width={geo.barW} height={segment} fill={series.color} />;
            })}
          </g>
        </g>
      );
    });
  }, [clipBase, geo, hasData, daily, innerH, pad.left, yMax]);

  const lines = useMemo(() => {
    if (!hasData || geo.step <= 0) return null;
    const x = (index: number) => pad.left + (index + 0.5) * geo.step;
    const total = daily.map((day, i) => [x(i), geo.baseY - (day.tokens / yMax) * innerH] as const);
    const cost = cMax > 0
      ? daily.map((day, i) => [x(i), geo.baseY - (day.cost / cMax) * innerH] as const)
      : null;
    return {
      total: total.map(([px, py]) => `${px},${py}`).join(' '),
      cost: cost ? cost.map(([px, py]) => `${px},${py}`).join(' ') : null,
      totalPoint: total[0] ?? null,
      costPoint: cost?.[0] ?? null,
    };
  }, [cMax, geo, hasData, daily, innerH, pad.left, yMax]);

  const months = useMemo(() => {
    if (geo.step <= 0) return [];
    const minSpacing = compact ? 38 : 48;
    const ticks: { x: number; label: string; key: string }[] = [];
    let lastKey = '';
    let lastX = -100;
    for (let index = 0; index < daily.length; index += 1) {
      const day = daily[index];
      const key = day.date.slice(0, 7);
      if (key === lastKey) continue;
      lastKey = key;
      const x = pad.left + (index + 0.5) * geo.step;
      if (x - lastX < minSpacing) continue;
      const month = monthFormat.format(parseDay(day.date));
      ticks.push({ x, key, label: ticks.length === 0 || key.endsWith('-01') ? `${month} ${day.date.slice(2, 4)}` : month });
      lastX = x;
    }
    return ticks;
  }, [compact, geo.step, daily]);

  const activeDay = active !== null ? (daily[active] ?? null) : null;
  const activeX = active !== null ? pad.left + (active + 0.5) * geo.step : 0;
  const activeTotalY = activeDay ? geo.baseY - (activeDay.tokens / yMax) * innerH : 0;
  const activeCostY = activeDay && cMax > 0 ? geo.baseY - (activeDay.cost / cMax) * innerH : 0;
  const tipLeft = Math.min(Math.max(activeX + 14, 8), Math.max(8, width - TIP_W - 8));
  const tipRows = activeDay
    ? [
        { label: 'Total tokens', value: formatNumber(activeDay.tokens), strong: true },
        { label: 'Input', value: formatNumber(activeDay.input) },
        { label: 'Output', value: formatNumber(activeDay.output) },
        { label: 'Reasoning', value: formatNumber(activeDay.reasoning) },
        { label: 'Cache read', value: formatNumber(activeDay.cacheRead) },
        { label: 'Cost', value: usd.format(activeDay.cost), strong: true },
      ]
    : [];

  function pickDay(clientX: number, rect: DOMRect) {
    if (geo.step <= 0) return;
    const x = clientX - rect.left - pad.left;
    const next = Math.max(0, Math.min(count - 1, Math.floor(x / geo.step)));
    setActive((previous) => (previous === next ? previous : next));
  }

  function handleKeyDown(event: KeyboardEvent<SVGSVGElement>) {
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
    <section className={s.panel} aria-labelledby="daily-title">
      <header className={s.head}>
        <div className={s.headText}>
          <h2 className={s.title} id="daily-title">Daily usage</h2>
          <p className={s.summary}>
            {formatNumber(count)} {count === 1 ? 'day' : 'days'} · {formatTokens(stats.tokens)} tokens · {usd.format(stats.cost)}
          </p>
        </div>
        {hasData ? (
          <ul className={s.legend}>
            {LEGEND.map((item) => (
              <li className={s.legendItem} key={item.label}>
                <i className={item.line ? s.lineSwatch : s.swatch} style={{ background: item.color }} aria-hidden="true" />
                {item.label}
              </li>
            ))}
          </ul>
        ) : null}
      </header>

      <div className={s.canvas}>
        <div className={s.plot} ref={plotRef} style={{ height }}>
          {!hasData ? (
            <p className={s.empty}>No usage in this window.</p>
          ) : width > 0 ? (
            <>
              <svg
                ref={svgRef}
                className={s.chart}
                width={width}
                height={height}
                viewBox={`0 0 ${width} ${height}`}
                role="img"
                tabIndex={0}
                aria-label={`Daily token usage across ${count} ${count === 1 ? 'day' : 'days'}. Bars are tokens, the ivory line is total tokens, the accent line is cost. Use the arrow keys to inspect a day.`}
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
                  const showCost = cMax > 0 && (compact ? tick === 0 || tick === 4 : tick % 2 === 0);
                  return (
                    <g key={tick}>
                      <line x1={pad.left} x2={pad.left + geo.innerW} y1={y} y2={y} className={s.gridLine} />
                      <text x={pad.left - (compact ? 8 : 10)} y={y + 3} textAnchor="end" className={s.axis}>
                        {formatTokens(yMax * (1 - tick / 4))}
                      </text>
                      {showCost ? (
                        <text x={pad.left + geo.innerW + (compact ? 8 : 10)} y={y + 3} textAnchor="start" className={s.axis}>
                          {usdTick(cMax * (1 - tick / 4))}
                        </text>
                      ) : null}
                    </g>
                  );
                })}

                {bars}
                <line x1={pad.left} x2={pad.left + geo.innerW} y1={geo.baseY} y2={geo.baseY} className={s.baseline} />

                {lines ? (
                  count === 1 ? (
                    <g pointerEvents="none">
                      {lines.totalPoint ? (
                        <circle cx={lines.totalPoint[0]} cy={lines.totalPoint[1]} r={3} fill="var(--ivory)" stroke="var(--panel)" strokeWidth={2} />
                      ) : null}
                      {lines.costPoint ? (
                        <circle cx={lines.costPoint[0]} cy={lines.costPoint[1]} r={3.5} fill="var(--accent)" stroke="var(--panel)" strokeWidth={2} />
                      ) : null}
                    </g>
                  ) : (
                    <>
                      {lines.total ? (
                        <polyline points={lines.total} fill="none" stroke="var(--ivory)" strokeWidth={1}
                          strokeLinejoin="round" strokeLinecap="round" />
                      ) : null}
                      {lines.cost ? (
                        <polyline points={lines.cost} fill="none" stroke="var(--accent)" strokeWidth={2}
                          strokeLinejoin="round" strokeLinecap="round" />
                      ) : null}
                    </>
                  )
                ) : null}

                {count === 1 ? (
                  <text x={pad.left + geo.innerW / 2} y={height - 8} textAnchor="middle" className={s.axis}>
                    {dayFormat.format(parseDay(daily[0].date))}
                  </text>
                ) : (
                  months.map((tick) => (
                    <text key={tick.key} x={tick.x} y={height - 8} textAnchor="middle" className={s.axis}>
                      {tick.label}
                    </text>
                  ))
                )}

                {activeDay ? (
                  <g pointerEvents="none">
                    <line x1={activeX} x2={activeX} y1={pad.top} y2={geo.baseY} className={s.hoverRule} />
                    <circle cx={activeX} cy={activeTotalY} r={2.5} fill="var(--ivory)" stroke="var(--panel)" strokeWidth={2} />
                    {cMax > 0 ? (
                      <circle cx={activeX} cy={activeCostY} r={3} fill="var(--accent)" stroke="var(--panel)" strokeWidth={2} />
                    ) : null}
                  </g>
                ) : null}
              </svg>

              {activeDay ? (
                <div className={s.tip} style={{ left: tipLeft }}>
                  <div className={s.tipDate}>{dayFormat.format(parseDay(activeDay.date))}</div>
                  <dl className={s.tipRows}>
                    {tipRows.map((row) => (
                      <div className={`${s.tipRow} ${row.strong ? s.tipRowStrong : ''}`} key={row.label}>
                        <dt>{row.label}</dt>
                        <dd>{row.value}</dd>
                      </div>
                    ))}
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
