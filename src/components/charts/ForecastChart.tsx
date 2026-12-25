'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { ForecastMetric } from '@/lib/forecast';
import { formatTokens, formatUsd } from '@/lib/format';
import s from './ForecastChart.module.css';

const HEIGHT = 260;
const COMPACT_HEIGHT = 230;
const COMPACT_WIDTH = 480;
const PAD = { top: 18, right: 14, bottom: 28, left: 56 };
const COMPACT_PAD = { top: 14, right: 8, bottom: 24, left: 44 };
const TODAY_LABEL_EDGE = 40;
const HOVER_MARGIN = 12;

function finiteNonNeg(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function niceMax(value: number): number {
  if (!(value > 0) || !Number.isFinite(value)) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const scaled = value / power;
  const step = scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 2.5 ? 2.5 : scaled <= 5 ? 5 : 10;
  return step * power;
}

function trimNum(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/** Compact cost axis ticks: $0, $0.50, $750, $2.5k, $10k, $1.2M. */
function usdTick(value: number): string {
  if (!(value > 0)) return '$0';
  if (value >= 1e6) return `$${trimNum(value / 1e6)}M`;
  if (value >= 1e3) return `$${trimNum(value / 1e3)}k`;
  if (value >= 1) return `$${trimNum(value)}`;
  return `$${value.toFixed(2)}`;
}

export type ForecastChartPoint = {
  key: string;
  /** Short label used for x ticks (e.g. '1', 'Mon', 'Jan', '8a'). */
  axisLabel: string;
  /** Full tooltip title (e.g. 'Fri, Dec 25, 2026', '2 PM to 3 PM'). */
  tipTitle: string;
  /** Cumulative actual up to and including this slot (elapsed/now slots). */
  actualCum: number | null;
  /** Single predicted cumulative line: scaled one-step predictions then the forecast. */
  predictedCum: number | null;
  /** Actual usage in this slot. */
  actualDelta: number | null;
  /** Predicted usage in this slot (predicted day/hour, or today's projection at now). */
  predictedDelta: number | null;
  isNow: boolean;
};

export type ForecastChartProps = {
  metric: ForecastMetric;
  title: string;
  subtitle: string;
  points: ForecastChartPoint[];
  tickIndices: number[];
  isHourly: boolean;
  nowLabel: string;
  /** Period/today total used only for the y-axis scale. */
  projectedTotal: number;
  /** For the aria label, e.g. 'this month, Dec 1 to Dec 31'. */
  rangeDescription: string;
  /** Empty-state text when there is nothing to draw (defaults to 'No forecast data'). */
  emptyMessage?: string;
};

type TipRow = { label: string; value: string; strong?: boolean };

function buildTipRows(
  point: ForecastChartPoint,
  metric: ForecastMetric,
  isHourly: boolean,
): TipRow[] {
  const fmt = metric === 'cost' ? formatUsd : formatTokens;
  const deltaLabel = isHourly ? 'That hour' : 'That day';
  const predictedDeltaLabel = isHourly ? 'Predicted that hour' : 'Predicted that day';
  if (point.isNow) {
    if (isHourly) {
      const rows: TipRow[] = [
        { label: 'Used today', value: fmt(point.actualCum ?? 0), strong: true },
        { label: 'Predicted by now', value: fmt(point.predictedCum ?? 0) },
      ];
      if (point.actualDelta !== null) rows.push({ label: 'This hour', value: fmt(point.actualDelta) });
      return rows;
    }
    const rows: TipRow[] = [
      { label: 'Used today', value: fmt(point.actualDelta ?? 0), strong: true },
    ];
    if (point.predictedDelta !== null) {
      rows.push({ label: 'Today’s projection', value: fmt(point.predictedDelta) });
    }
    rows.push(
      { label: 'Used so far', value: fmt(point.actualCum ?? 0) },
      { label: 'Predicted by end of today', value: fmt(point.predictedCum ?? 0) },
    );
    return rows;
  }
  if (point.actualCum !== null) {
    const rows: TipRow[] = [{ label: 'Used by then', value: fmt(point.actualCum), strong: true }];
    if (point.actualDelta !== null) rows.push({ label: deltaLabel, value: fmt(point.actualDelta) });
    if (point.predictedCum !== null) rows.push({ label: 'Predicted by then', value: fmt(point.predictedCum) });
    if (point.predictedDelta !== null) rows.push({ label: predictedDeltaLabel, value: fmt(point.predictedDelta) });
    return rows;
  }
  const rows: TipRow[] = [{ label: 'Predicted by then', value: fmt(point.predictedCum ?? 0), strong: true }];
  if (point.predictedDelta !== null) rows.push({ label: predictedDeltaLabel, value: fmt(point.predictedDelta) });
  return rows;
}

/**
 * Cumulative period chart with two series: cumulative actual usage (ivory) and
 * one continuous predicted line (accent) combining elapsed one-step predictions
 * with the forecast to period end.
 */
export function ForecastChart({
  metric,
  title,
  subtitle,
  points,
  tickIndices,
  isHourly,
  nowLabel,
  projectedTotal,
  rangeDescription,
  emptyMessage = 'No forecast data',
}: ForecastChartProps) {
  const plotRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(0);
  // Track the inspected slot by its stable key so a live data refresh keeps the
  // same date/hour selected instead of closing the tooltip.
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const rawId = useId();
  const clipId = `fc-clip-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  useEffect(() => {
    const el = plotRef.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Touch taps leave the tip open with no hover-out, so dismiss it on any
  // press or scroll outside the plot. Mouse and pen leaving the plot clear it
  // directly in the pointer handlers.
  useEffect(() => {
    if (activeKey === null) return;
    const onPointerDown = (event: PointerEvent) => {
      const svg = svgRef.current;
      if (svg && event.target instanceof Node && svg.contains(event.target)) return;
      setActiveKey(null);
    };
    const onScroll = () => setActiveKey(null);
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [activeKey]);

  // A live refresh keeps the same key selected; drop it only when the period or
  // window changes enough that the inspected slot no longer exists.
  useEffect(() => {
    if (activeKey !== null && !points.some((point) => point.key === activeKey)) setActiveKey(null);
  }, [activeKey, points]);

  const count = points.length;
  const compact = width > 0 && width < COMPACT_WIDTH;
  const pad = compact ? COMPACT_PAD : PAD;
  const height = compact ? COMPACT_HEIGHT : HEIGHT;
  const innerW = Math.max(0, width - pad.left - pad.right);
  const innerH = Math.max(0, height - pad.top - pad.bottom);
  const baseY = pad.top + innerH;
  const canDraw = width > 0 && innerW > 0 && innerH > 0;

  const maxValue = useMemo(() => {
    let max = finiteNonNeg(projectedTotal);
    for (const point of points) {
      max = Math.max(max, finiteNonNeg(point.actualCum), finiteNonNeg(point.predictedCum));
    }
    return max;
  }, [points, projectedTotal]);

  const hasData = count > 0 && maxValue > 0;

  const nice = niceMax(maxValue);
  const domain = nice * 1.05;
  const yOf = (value: number): number => {
    if (innerH <= 0) return baseY;
    return baseY - Math.min(1, Math.max(0, value) / domain) * innerH;
  };

  const yTicks: { value: number; label: string; y: number }[] = [];
  for (let i = 0; i <= 4; i += 1) {
    const value = nice * (1 - i / 4);
    yTicks.push({ value, label: metric === 'cost' ? usdTick(value) : formatTokens(value), y: yOf(value) });
  }

  const step = count > 1 ? innerW / (count - 1) : 0;
  const xOf = (index: number): number => (count > 1 ? pad.left + index * step : pad.left + innerW / 2);

  const nowIndex = useMemo(() => points.findIndex((point) => point.isNow), [points]);
  const nowX = nowIndex >= 0 ? xOf(nowIndex) : null;
  const nowAnchor: 'start' | 'middle' | 'end' =
    nowX === null
      ? 'middle'
      : nowX > pad.left + innerW - TODAY_LABEL_EDGE
        ? 'end'
        : nowX < pad.left + TODAY_LABEL_EDGE
          ? 'start'
          : 'middle';
  const nowLabelX =
    nowX === null ? 0 : nowAnchor === 'end' ? nowX + 4 : nowAnchor === 'start' ? nowX - 4 : nowX;

  const actualPts: { x: number; y: number; index: number }[] = [];
  const predictedPts: { x: number; y: number; index: number }[] = [];
  if (canDraw && hasData) {
    points.forEach((point, index) => {
      const x = xOf(index);
      if (point.actualCum !== null) actualPts.push({ x, y: yOf(point.actualCum), index });
      if (point.predictedCum !== null) predictedPts.push({ x, y: yOf(point.predictedCum), index });
    });
  }
  const toPoints = (pts: ReadonlyArray<{ x: number; y: number }>): string =>
    pts.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' ');

  const xTickIdx = useMemo(() => {
    if (count === 0) return [];
    const raw = tickIndices.length > 0 ? tickIndices : count > 1 ? [0, count - 1] : [0];
    const out: number[] = [];
    for (const idx of raw) {
      if (!Number.isInteger(idx) || idx < 0 || idx >= count || out.includes(idx)) continue;
      out.push(idx);
    }
    if (out.length === 0) return count > 1 ? [0, count - 1] : [0];
    return out;
  }, [count, tickIndices]);

  const activeIndex = activeKey !== null ? points.findIndex((point) => point.key === activeKey) : -1;
  const activePoint = activeIndex >= 0 ? points[activeIndex] : null;
  const activeX = activeIndex >= 0 ? xOf(activeIndex) : 0;
  const tipRows = activePoint ? buildTipRows(activePoint, metric, isHourly) : null;

  const nowPoint = nowIndex >= 0 ? points[nowIndex] : null;
  const nowActualY = nowPoint !== null && nowPoint.actualCum !== null && nowX !== null ? yOf(nowPoint.actualCum) : null;
  const nowPredictedY =
    nowPoint !== null && nowPoint.predictedCum !== null && nowX !== null ? yOf(nowPoint.predictedCum) : null;
  const lastIndex = count - 1;
  const lastPoint = count > 0 ? points[lastIndex] : null;
  const showEndDot = lastPoint !== null && lastPoint.predictedCum !== null && lastIndex !== nowIndex;

  const ariaLabel =
    nowIndex >= 0
      ? `${title} cumulative forecast for ${rangeDescription}. Solid ivory line is actual cumulative usage; solid accent line is the single predicted path: one-step predictions scaled over elapsed time then the forecast to period end. Use left and right arrow keys to inspect.`
      : `${title} cumulative usage for ${rangeDescription}. Solid ivory line is actual cumulative usage; solid accent line is the single predicted path of one-step predictions scaled to the final actual total. Use left and right arrow keys to inspect.`;

  function inHoverArea(clientX: number, clientY: number, rect: DOMRect): boolean {
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    return (
      x >= pad.left - HOVER_MARGIN &&
      x <= pad.left + innerW + HOVER_MARGIN &&
      y >= pad.top - HOVER_MARGIN &&
      y <= baseY + HOVER_MARGIN
    );
  }

  function pickSlot(clientX: number, rect: DOMRect) {
    if (count === 0 || step <= 0) return;
    if (count === 1) {
      setActiveKey(points[0].key);
      return;
    }
    const x = clientX - rect.left - pad.left;
    const next = Math.max(0, Math.min(count - 1, Math.round(x / step)));
    setActiveKey(points[next].key);
  }

  function handleKeyDown(event: KeyboardEvent<SVGSVGElement>) {
    if (count === 0) return;
    const current = activeIndex >= 0 ? activeIndex : null;
    let next: number | null = null;
    if (event.key === 'ArrowLeft') next = (current ?? count) - 1;
    else if (event.key === 'ArrowRight') next = (current ?? -1) + 1;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = count - 1;
    else if (event.key === 'Escape') {
      setActiveKey(null);
      return;
    } else return;
    event.preventDefault();
    const clamped = Math.max(0, Math.min(count - 1, next));
    setActiveKey(points[clamped].key);
  }

  return (
    <section className={s.wrap} aria-label={`${title} forecast`}>
      <header className={s.head}>
        <div>
          <h3 className={s.title}>{title}</h3>
          <p className={s.meta}>{subtitle}</p>
        </div>
        <ul className={s.legend}>
          <li className={s.legendItem}>
            <i className={s.swActual} aria-hidden="true" />
            Actual
          </li>
          <li className={s.legendItem}>
            <i className={s.swPredicted} aria-hidden="true" />
            Predicted
          </li>
          {nowIndex >= 0 ? (
            <li className={s.legendItem}>
              <i className={s.swNow} aria-hidden="true" />
              {isHourly ? 'Now' : 'Today'}
            </li>
          ) : null}
        </ul>
      </header>

      <div ref={plotRef} className={s.plot} style={{ height }}>
        {!hasData ? (
          <p className={s.empty}>{emptyMessage}</p>
        ) : canDraw ? (
          <>
            <svg
              ref={svgRef}
              className={s.svg}
              width={width}
              height={height}
              viewBox={`0 0 ${width} ${height}`}
              role="img"
              tabIndex={0}
              aria-label={ariaLabel}
              onPointerDown={(event) => {
                if (event.pointerType === 'mouse' && event.button !== 0) return;
                const rect = event.currentTarget.getBoundingClientRect();
                if (
                  event.pointerType === 'mouse' &&
                  !inHoverArea(event.clientX, event.clientY, rect)
                ) {
                  setActiveKey(null);
                  return;
                }
                pickSlot(event.clientX, rect);
              }}
              onPointerMove={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                if (
                  event.pointerType !== 'touch' &&
                  !inHoverArea(event.clientX, event.clientY, rect)
                ) {
                  setActiveKey(null);
                  return;
                }
                pickSlot(event.clientX, rect);
              }}
              onPointerLeave={(event) => {
                if (event.pointerType !== 'touch') setActiveKey(null);
              }}
              onPointerCancel={() => setActiveKey(null)}
              onKeyDown={handleKeyDown}
            >
              <defs>
                <clipPath id={clipId}>
                  <rect x={pad.left} y={pad.top} width={innerW} height={innerH} />
                </clipPath>
              </defs>

              {yTicks.map((tick) => (
                <g key={`y-${tick.value}`}>
                  <line
                    x1={pad.left}
                    x2={pad.left + innerW}
                    y1={tick.y}
                    y2={tick.y}
                    className={tick.value === 0 ? s.baseline : s.gridLine}
                  />
                  <text x={pad.left - (compact ? 5 : 8)} y={tick.y + 3} textAnchor="end" className={s.axis}>
                    {tick.label}
                  </text>
                </g>
              ))}

              <g clipPath={`url(#${clipId})`}>
                {actualPts.length >= 2 ? <polyline points={toPoints(actualPts)} className={s.actualLine} /> : null}
                {actualPts.length === 1 ? (
                  <circle cx={actualPts[0].x} cy={actualPts[0].y} r={2.2} className={s.dotActual} />
                ) : null}
                {count <= 32 && actualPts.length >= 2
                  ? actualPts.map((point) => (
                      <circle key={`a-${point.index}`} cx={point.x} cy={point.y} r={1.8} className={s.dotActual} />
                    ))
                  : null}

                {predictedPts.length >= 2 ? (
                  <polyline points={toPoints(predictedPts)} className={s.predictedLine} />
                ) : null}
                {predictedPts.length === 1 ? (
                  <circle
                    cx={predictedPts[0].x}
                    cy={predictedPts[0].y}
                    r={2.8}
                    className={s.dotPredicted}
                  />
                ) : null}
                {count <= 32 && predictedPts.length >= 2
                  ? predictedPts.map((point) => (
                      <circle
                        key={`p-${point.index}`}
                        cx={point.x}
                        cy={point.y}
                        r={2}
                        className={s.dotPredicted}
                      />
                    ))
                  : null}

                {nowX !== null ? <line x1={nowX} x2={nowX} y1={pad.top} y2={baseY} className={s.nowLine} /> : null}

                {nowX !== null && nowPoint !== null ? (
                  <>
                    {nowActualY !== null ? (
                      <circle cx={nowX} cy={nowActualY} r={2.6} className={s.dotActual} />
                    ) : null}
                    {nowPredictedY !== null ? (
                      <circle cx={nowX} cy={nowPredictedY} r={3.2} className={s.dotPredicted} />
                    ) : null}
                  </>
                ) : null}

                {showEndDot && lastPoint !== null && lastPoint.predictedCum !== null ? (
                  <circle cx={xOf(lastIndex)} cy={yOf(lastPoint.predictedCum)} r={2.8} className={s.dotPredicted} />
                ) : null}

                {activePoint ? (
                  <g pointerEvents="none">
                    <line x1={activeX} x2={activeX} y1={pad.top} y2={baseY} className={s.hoverRule} />
                    {activePoint.actualCum !== null ? (
                      <circle cx={activeX} cy={yOf(activePoint.actualCum)} r={3.2} className={s.dotActual} />
                    ) : null}
                    {activePoint.predictedCum !== null ? (
                      <circle cx={activeX} cy={yOf(activePoint.predictedCum)} r={3.2} className={s.dotPredicted} />
                    ) : null}
                  </g>
                ) : null}
              </g>

              {nowX !== null ? (
                <text x={nowLabelX} y={pad.top - 5} textAnchor={nowAnchor} className={s.nowLabel}>
                  {nowLabel}
                </text>
              ) : null}

              {xTickIdx.map((idx) => {
                const point = points[idx];
                const anchor = count === 1 ? 'middle' : idx === 0 ? 'start' : idx === count - 1 ? 'end' : 'middle';
                return (
                  <text key={`x-${idx}`} x={xOf(idx)} y={height - 8} textAnchor={anchor} className={s.axis}>
                    {point.axisLabel}
                  </text>
                );
              })}
            </svg>
          </>
        ) : null}
      </div>

      <div className={s.tipSlot}>
        {activePoint && tipRows ? (
          <div className={s.tip}>
            <div className={s.tipDateRow}>
              <span className={s.tipDate}>{activePoint.tipTitle}</span>
              {activePoint.isNow ? <span className={s.tipBadge}>{isHourly ? 'Now' : 'Today'}</span> : null}
            </div>
            <dl className={s.tipRows}>
              {tipRows.map((row) => (
                <div key={row.label} className={row.strong ? `${s.tipRow} ${s.tipRowStrong}` : s.tipRow}>
                  <dt>{row.label}</dt>
                  <dd>{row.value}</dd>
                </div>
              ))}
            </dl>
          </div>
        ) : (
          <p className={s.tipHint}>Hover or tap the chart to inspect {isHourly ? 'an hour' : 'a day'}.</p>
        )}
      </div>
    </section>
  );
}
