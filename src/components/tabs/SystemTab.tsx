'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { SystemHistorySample, SystemSnapshot } from '@/lib/systemStats';
import s from './SystemTab.module.css';

const POLL_MS = 2500;
const MAX_POINTS = 240;
/** No successful sample in this long turns the status from Live to stale. */
const STALE_MS = 10_000;
/** One slow poll or a hidden tab leaves a gap instead of a fake straight line. */
const GAP_MS = POLL_MS + 10_000;
const CHART_H = 150;
const PAD = { top: 10, right: 8, bottom: 20, left: 30 };

type Status = 'loading' | 'ready' | 'error';

type HistorySample = {
  at: number;
  cpuUsage: number | null;
  cpuTemp: number | null;
  gpuUsage: number | null;
  gpuTemp: number | null;
  vramUsage: number | null;
  ramUsage: number | null;
};

type Tone = 'accent' | 'yellow' | 'blue';

type ChartSeries = {
  key: string;
  label: string;
  /** Current reading shown next to the legend swatch. */
  reading: string;
  tone: Tone;
  pick: (sample: HistorySample) => number | null;
};

function isNumber(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function fmtNumber(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function fmtPercent(value: number | null | undefined): string {
  return isNumber(value) ? `${fmtNumber(value)}%` : '—';
}

function fmtTemp(value: number | null | undefined): string {
  return isNumber(value) ? `${fmtNumber(value)}°C` : '—';
}

function fmtBytesGiB(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function fmtMiBGiB(mib: number): string {
  return `${(mib / 1024).toFixed(1)} GB`;
}

/** `4h 54m`, `2d 3h`, `12m` — uptime only needs two units. */
function fmtUptime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  return `${minutes}m`;
}

function fmtClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

/** `45s ago`, `10m ago`, `1h ago`, `1.5h ago` for the chart's left axis label. */
function fmtAgo(ms: number): string {
  const seconds = ms / 1000;
  if (seconds < 60) return `${Math.round(seconds)}s ago`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
  const hours = (seconds / 3600).toFixed(1).replace(/\.0$/, '');
  return `${hours}h ago`;
}

function vramPercent(gpu: SystemSnapshot['gpu']): number | null {
  if (!gpu || !isNumber(gpu.vramUsedMiB) || !isNumber(gpu.vramTotalMiB) || gpu.vramTotalMiB <= 0) {
    return null;
  }
  return Math.min(100, Math.max(0, (gpu.vramUsedMiB / gpu.vramTotalMiB) * 100));
}

function toSample(snapshot: SystemSnapshot): HistorySample | null {
  const at = Date.parse(snapshot.generatedAt);
  if (!Number.isFinite(at)) return null;
  return {
    at,
    cpuUsage: snapshot.cpu.usage,
    cpuTemp: snapshot.cpu.tempC,
    gpuUsage: snapshot.gpu?.usage ?? null,
    gpuTemp: snapshot.gpu?.tempC ?? null,
    vramUsage: vramPercent(snapshot.gpu),
    ramUsage: snapshot.memory.usage,
  };
}

/** Server ring sample in the chart's point shape; null when the timestamp is bad. */
function fromHistorySample(entry: SystemHistorySample): HistorySample | null {
  const at = Date.parse(entry.t);
  if (!Number.isFinite(at)) return null;
  const vramUsage =
    isNumber(entry.vramUsedMiB) && isNumber(entry.vramTotalMiB) && entry.vramTotalMiB > 0
      ? Math.min(100, Math.max(0, (entry.vramUsedMiB / entry.vramTotalMiB) * 100))
      : null;
  const ramUsage =
    entry.ramTotalBytes > 0 ? (entry.ramUsedBytes / entry.ramTotalBytes) * 100 : null;
  return {
    at,
    cpuUsage: entry.cpuUsage,
    cpuTemp: entry.cpuTemp,
    gpuUsage: entry.gpuUsage,
    gpuTemp: entry.gpuTemp,
    vramUsage,
    ramUsage,
  };
}

/** Dedupe by timestamp, order oldest first, cap at the chart window. */
function mergeHistory(previous: HistorySample[], incoming: HistorySample[]): HistorySample[] {
  const byTime = new Map<number, HistorySample>();
  for (const sample of previous) byTime.set(sample.at, sample);
  for (const sample of incoming) byTime.set(sample.at, sample);
  return [...byTime.values()].sort((a, b) => a.at - b.at).slice(-MAX_POINTS);
}

const TONE_CLASS: Record<Tone, string> = {
  accent: s.toneAccent,
  yellow: s.toneYellow,
  blue: s.toneBlue,
};

const TEMP_SOURCE_LABEL: Record<NonNullable<SystemSnapshot['cpu']['tempSource']>, string> = {
  lhm: 'CPU package/core · LibreHardwareMonitor',
  acpi: 'ACPI thermal zone · approximate',
  hwmon: 'hwmon sensor',
  sysfs: 'sysfs thermal zone',
};

const NOTE_CODE = /^(?:enable-cpu-temp\.cmd|start\.cmd admin)$/;

/** Command names in the temp hint get the mono face; the copy is unchanged. */
function withCode(text: string) {
  return text
    .split(/(enable-cpu-temp\.cmd|start\.cmd admin)/g)
    .map((part, index) => (NOTE_CODE.test(part) ? <code key={index}>{part}</code> : part));
}

type HistoryChartProps = {
  title: string;
  series: ChartSeries[];
  samples: HistorySample[];
  /** Shown until two samples exist (a line needs two points). */
  idleMessage: string;
  /** Shown when samples exist but every series is null (no GPU, no sensor). */
  noSeriesMessage: string;
};

/**
 * Inline SVG line chart over a fixed 0–100 vertical scale (percent or °C).
 * Width is measured so labels stay the same size at every breakpoint; the svg
 * never forces a pixel width of its own.
 */
function HistoryChart({ title, series, samples, idleMessage, noSeriesMessage }: HistoryChartProps) {
  const plotRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const el = plotRef.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const first = samples[0];
  const last = samples[samples.length - 1];
  const spanMs =
    first && last ? Math.min((MAX_POINTS - 1) * POLL_MS, Math.max(0, last.at - first.at)) : 0;
  const startAt = last ? last.at - spanMs : 0;
  const visible = last ? samples.filter((sample) => sample.at >= startAt) : [];

  const plotW = Math.max(0, width - PAD.left - PAD.right);
  const plotH = CHART_H - PAD.top - PAD.bottom;
  const baseY = PAD.top + plotH;
  const yOf = (value: number) => baseY - (Math.min(100, Math.max(0, value)) / 100) * plotH;
  const xOf = (at: number) =>
    spanMs > 0 ? PAD.left + ((at - startAt) / spanMs) * plotW : PAD.left + plotW;

  const segmentsFor = (pick: (sample: HistorySample) => number | null) => {
    const segments: { x: number; y: number }[][] = [];
    let current: { x: number; y: number }[] = [];
    let previousAt: number | null = null;
    for (const sample of visible) {
      const raw = pick(sample);
      if (!isNumber(raw)) {
        if (current.length > 0) {
          segments.push(current);
          current = [];
        }
        previousAt = null;
        continue;
      }
      if (previousAt !== null && sample.at - previousAt > GAP_MS && current.length > 0) {
        segments.push(current);
        current = [];
      }
      current.push({ x: xOf(sample.at), y: yOf(raw) });
      previousAt = sample.at;
    }
    if (current.length > 0) segments.push(current);
    return segments;
  };

  const hasAnyValue = visible.some((sample) => series.some((item) => isNumber(item.pick(sample))));
  const message =
    samples.length < 2 ? idleMessage : !hasAnyValue ? noSeriesMessage : null;
  // A panel-coloured plate hides the 50% gridline behind the placeholder text.
  const messageWidth = message ? Math.min(plotW, message.length * 6.4 + 18) : 0;

  const ariaLabel = `${title} history. ${series
    .map((item) => `${item.label} ${item.reading}`)
    .join(', ')}.`;

  return (
    <section className={s.chartPanel} aria-label={`${title} history`}>
      <header className={s.chartHead}>
        <h3 className={s.chartTitle}>{title}</h3>
        <ul className={s.legend}>
          {series.map((item) => (
            <li className={s.legendItem} key={item.key}>
              <i className={`${s.swatch} ${TONE_CLASS[item.tone]}`} aria-hidden="true" />
              <span>{item.label}</span>
              <span className={s.legendValue}>{item.reading}</span>
            </li>
          ))}
        </ul>
      </header>

      <div className={s.chartBody}>
        <div className={s.plot} ref={plotRef}>
          {width > 0 ? (
            <svg
              className={s.chart}
              width={width}
              height={CHART_H}
              viewBox={`0 0 ${width} ${CHART_H}`}
              preserveAspectRatio="xMidYMid meet"
              role="img"
              aria-label={ariaLabel}
            >
              {[0, 25, 50, 75, 100].map((tick) => {
                const y = yOf(tick);
                return (
                  <g key={tick}>
                    <line
                      x1={PAD.left}
                      x2={PAD.left + plotW}
                      y1={y}
                      y2={y}
                      className={tick === 0 ? s.baseline : s.gridLine}
                    />
                    {tick === 0 || tick === 50 || tick === 100 ? (
                      <text x={PAD.left - 6} y={y + 3} textAnchor="end" className={s.axisLabel}>
                        {tick}
                      </text>
                    ) : null}
                  </g>
                );
              })}

              {series.map((item) => {
                const lastValue = last ? item.pick(last) : null;
                return (
                  <g key={item.key} className={TONE_CLASS[item.tone]}>
                    {segmentsFor(item.pick).map((segment, index) =>
                      segment.length === 1 ? (
                        <circle
                          key={index}
                          cx={segment[0].x}
                          cy={segment[0].y}
                          r={2.25}
                          className={s.dot}
                        />
                      ) : (
                        <path
                          key={index}
                          d={segment
                            .map((point, i) => `${i === 0 ? 'M' : 'L'}${point.x.toFixed(1)} ${point.y.toFixed(1)}`)
                            .join(' ')}
                          className={s.line}
                        />
                      ),
                    )}
                    {last && isNumber(lastValue) ? (
                      <circle cx={xOf(last.at)} cy={yOf(lastValue)} r={2.5} className={s.dot} />
                    ) : null}
                  </g>
                );
              })}

              {spanMs > 0 ? (
                <>
                  <text x={PAD.left} y={CHART_H - 6} textAnchor="start" className={s.axisLabel}>
                    {fmtAgo(spanMs)}
                  </text>
                  <text x={PAD.left + plotW} y={CHART_H - 6} textAnchor="end" className={s.axisLabel}>
                    now
                  </text>
                </>
              ) : null}

              {message ? (
                <g>
                  <rect
                    x={PAD.left + (plotW - messageWidth) / 2}
                    y={PAD.top + plotH / 2 - 9}
                    width={messageWidth}
                    height={18}
                    className={s.chartMessageBg}
                  />
                  <text
                    x={PAD.left + plotW / 2}
                    y={PAD.top + plotH / 2 + 3}
                    textAnchor="middle"
                    className={s.chartMessage}
                  >
                    {message}
                  </text>
                </g>
              ) : null}
            </svg>
          ) : null}
        </div>
      </div>
    </section>
  );
}

/**
 * Live host monitor: CPU, GPU, memory and thermals of the machine serving the
 * dashboard. Fetches its own endpoint and keeps a short client-side history for
 * the charts. Polling pauses while the tab is hidden and resumes on return.
 */
export function SystemTab() {
  const [data, setData] = useState<SystemSnapshot | null>(null);
  const [history, setHistory] = useState<HistorySample[]>([]);
  const [status, setStatus] = useState<Status>('loading');
  // Flips when no sample has landed for STALE_MS, so a slow or hung request
  // cannot leave the header reading "Live".
  const [stale, setStale] = useState(false);

  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const controllerRef = useRef<AbortController | null>(null);
  const staleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The first successful request of this mount also asks for the server's ring.
  const historyLoadedRef = useRef(false);

  const armStaleTimer = useCallback((): void => {
    if (staleTimerRef.current !== null) clearTimeout(staleTimerRef.current);
    staleTimerRef.current = setTimeout(() => {
      staleTimerRef.current = null;
      if (mountedRef.current) setStale(true);
    }, STALE_MS);
  }, []);

  const load = useCallback(async (): Promise<void> => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    // Never aborted per tick: a slow probe must be allowed to land. Only
    // unmount aborts this controller.
    const controller = new AbortController();
    controllerRef.current = controller;

    try {
      const url = historyLoadedRef.current ? '/api/system' : '/api/system?history=1';
      const response = await fetch(url, {
        cache: 'no-store',
        signal: controller.signal,
        headers: { accept: 'application/json' },
      });
      if (!response.ok) throw new Error(`system request failed: ${response.status}`);
      const payload = (await response.json()) as SystemSnapshot & {
        history?: SystemHistorySample[];
      };
      if (!mountedRef.current) return;
      const { history: rawHistory, ...next } = payload;
      setData(next);
      setStatus('ready');
      setStale(false);
      armStaleTimer();
      historyLoadedRef.current = true;
      const sample = toSample(next);
      const seed = Array.isArray(rawHistory)
        ? rawHistory
            .map(fromHistorySample)
            .filter((entry): entry is HistorySample => entry !== null)
        : [];
      if (sample || seed.length > 0) {
        setHistory((previous) => {
          const merged = seed.length > 0 ? mergeHistory(previous, seed) : previous;
          if (!sample) return merged;
          const lastSample = merged[merged.length - 1];
          // A repeated generatedAt (cached snapshot) replaces the point instead of duplicating it.
          const base =
            lastSample && lastSample.at === sample.at ? merged.slice(0, -1) : merged;
          return [...base, sample].slice(-MAX_POINTS);
        });
      }
    } catch {
      if (controller.signal.aborted || !mountedRef.current) return;
      // Keep the last good snapshot: one failed poll should not blank the tab.
      setStatus('error');
    } finally {
      // Only the controller that owns the slot may clear it (StrictMode
      // remounts abort the previous controller before a new load starts).
      if (controllerRef.current === controller) {
        controllerRef.current = null;
        inFlightRef.current = false;
      }
    }
  }, [armStaleTimer]);

  useEffect(() => {
    mountedRef.current = true;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const clearTimer = (): void => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    // The next poll is scheduled POLL_MS after the previous request settles,
    // never on a fixed interval: slow requests are awaited, not overlapped.
    function schedule(): void {
      clearTimer();
      if (cancelled || document.hidden) return;
      timer = setTimeout(() => {
        timer = null;
        void run();
      }, POLL_MS);
    }

    async function run(): Promise<void> {
      if (cancelled || document.hidden) return;
      await load();
      schedule();
    }

    const onVisibility = (): void => {
      if (cancelled) return;
      if (document.hidden) {
        clearTimer();
      } else if (timer === null && !inFlightRef.current) {
        // Resume right away; a request still in flight schedules its own next poll.
        void run();
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    void run();

    return () => {
      cancelled = true;
      mountedRef.current = false;
      clearTimer();
      document.removeEventListener('visibilitychange', onVisibility);
      controllerRef.current?.abort();
      controllerRef.current = null;
      inFlightRef.current = false;
      if (staleTimerRef.current !== null) {
        clearTimeout(staleTimerRef.current);
        staleTimerRef.current = null;
      }
    };
  }, [load]);

  const cpu = data?.cpu ?? null;
  const gpu = data?.gpu ?? null;
  const memory = data?.memory ?? null;
  const system = data?.system ?? null;
  const vramUsage = vramPercent(gpu);

  const degraded = status === 'error' || stale;
  const tone = degraded ? 'error' : data ? 'live' : 'muted';
  const liveLabel = degraded
    ? status === 'error'
      ? 'reconnecting'
      : 'stale'
    : data
      ? 'Live'
      : 'connecting';

  const kpis: { label: string; value: string; sub: string }[] = [
    {
      label: 'CPU usage',
      value: fmtPercent(cpu?.usage ?? null),
      sub: cpu ? `${cpu.cores} cores / ${cpu.threads} threads` : 'waiting for sample',
    },
    {
      label: 'CPU temp',
      value: fmtTemp(cpu?.tempC ?? null),
      sub: cpu
        ? isNumber(cpu.tempC)
          ? cpu.tempSource
            ? TEMP_SOURCE_LABEL[cpu.tempSource]
            : 'thermal sensor'
          : 'thermal sensor unavailable'
        : 'waiting for sample',
    },
    {
      label: 'GPU usage',
      value: fmtPercent(gpu?.usage ?? null),
      sub: gpu
        ? isNumber(gpu.memoryUsage)
          ? `memory controller ${fmtPercent(gpu.memoryUsage)}`
          : isNumber(gpu.usage)
            ? 'live GPU counter'
            : 'usage sensor unavailable'
        : data
          ? 'no GPU detected'
          : 'waiting for sample',
    },
    {
      label: 'GPU temp',
      value: fmtTemp(gpu?.tempC ?? null),
      sub: gpu
        ? isNumber(gpu.powerW)
          ? `${fmtNumber(gpu.powerW)} W power draw`
          : isNumber(gpu.tempC)
            ? 'GPU temperature sensor'
            : 'sensor unavailable'
        : data
          ? 'no GPU detected'
          : 'waiting for sample',
    },
    {
      label: 'VRAM used',
      value: gpu && isNumber(gpu.vramUsedMiB) ? fmtMiBGiB(gpu.vramUsedMiB) : '—',
      sub: gpu
        ? isNumber(gpu.vramUsedMiB)
          ? isNumber(gpu.vramTotalMiB) && gpu.vramTotalMiB > 0
            ? `of ${fmtMiBGiB(gpu.vramTotalMiB)} · ${fmtPercent(vramUsage)}`
            : 'total VRAM unknown'
          : 'VRAM unavailable'
        : data
          ? 'no GPU detected'
          : 'waiting for sample',
    },
    {
      label: 'RAM used',
      value: memory ? fmtBytesGiB(memory.usedBytes) : '—',
      sub: memory
        ? `of ${fmtBytesGiB(memory.totalBytes)} · ${fmtPercent(memory.usage)}`
        : 'waiting for sample',
    },
  ];

  const cpuSeries: ChartSeries[] = [
    {
      key: 'cpu-usage',
      label: 'usage',
      reading: fmtPercent(cpu?.usage ?? null),
      tone: 'accent',
      pick: (sample) => sample.cpuUsage,
    },
    {
      key: 'cpu-temp',
      label: 'temp',
      reading: fmtTemp(cpu?.tempC ?? null),
      tone: 'yellow',
      pick: (sample) => sample.cpuTemp,
    },
  ];

  const gpuSeries: ChartSeries[] = [
    {
      key: 'gpu-usage',
      label: 'usage',
      reading: fmtPercent(gpu?.usage ?? null),
      tone: 'accent',
      pick: (sample) => sample.gpuUsage,
    },
    {
      key: 'gpu-temp',
      label: 'temp',
      reading: fmtTemp(gpu?.tempC ?? null),
      tone: 'yellow',
      pick: (sample) => sample.gpuTemp,
    },
  ];

  const memorySeries: ChartSeries[] = [
    {
      key: 'vram',
      label: 'VRAM',
      reading:
        gpu && isNumber(gpu.vramUsedMiB)
          ? isNumber(vramUsage)
            ? `${fmtPercent(vramUsage)} · ${fmtMiBGiB(gpu.vramUsedMiB)}`
            : fmtMiBGiB(gpu.vramUsedMiB)
          : '—',
      tone: 'accent',
      pick: (sample) => sample.vramUsage,
    },
    {
      key: 'ram',
      label: 'RAM',
      reading: memory ? `${fmtPercent(memory.usage)} · ${fmtBytesGiB(memory.usedBytes)}` : '—',
      tone: 'blue',
      pick: (sample) => sample.ramUsage,
    },
  ];

  const adminHint =
    'Run enable-cpu-temp.cmd (or start.cmd admin) in a terminal and approve the UAC prompt to enable accurate CPU package temps.';
  let tempNote: { text: string; notice: boolean } | null = null;
  if (data) {
    const source = cpu?.tempSource ?? null;
    if (source === 'lhm') {
      tempNote = {
        text: 'CPU temperature is the real CPU package (or hottest core) sensor via LibreHardwareMonitor.',
        notice: false,
      };
    } else if (source === 'acpi') {
      tempNote = {
        text: `CPU temperature is the coarse ACPI thermal-zone reading, not the real CPU package temperature. ${adminHint}`,
        notice: true,
      };
    } else if (source === 'hwmon') {
      tempNote = {
        text: 'CPU temperature comes from the Linux hwmon sensor.',
        notice: false,
      };
    } else if (source === 'sysfs') {
      tempNote = {
        text: 'CPU temperature is the hottest Linux thermal zone from /sys/class/thermal.',
        notice: false,
      };
    } else {
      tempNote = {
        text:
          system?.platform === 'win32'
            ? `No CPU thermal sensor available on this host. ${adminHint}`
            : 'No CPU thermal sensor available on this host.',
        notice: system?.platform === 'win32',
      };
    }
  }

  const deviceItems: { label: string; value: string; wide?: boolean }[] = [
    { label: 'CPU model', value: cpu?.model ?? '—', wide: true },
    { label: 'GPU', value: gpu ? gpu.name : data ? 'No GPU detected' : '—', wide: true },
    { label: 'Cores / threads', value: cpu ? `${cpu.cores} cores · ${cpu.threads} threads` : '—' },
    {
      label: 'GPU power draw',
      value: gpu && isNumber(gpu.powerW) ? `${fmtNumber(gpu.powerW)} W` : '—',
    },
    { label: 'Hostname', value: system?.hostname ?? '—' },
    { label: 'Platform', value: system ? `${system.platform} · ${system.arch}` : '—' },
    { label: 'OS release', value: system?.release ?? '—' },
    { label: 'Uptime', value: system ? fmtUptime(system.uptimeSec) : '—' },
  ];

  return (
    <div className={s.stack} aria-busy={status === 'loading'}>
      <section className={s.panel} aria-label="Live system overview">
        <header className={`${s.head} ${s.headStatus}`}>
          <div className={s.status}>
            <span
              className={`live-dot${tone === 'live' ? '' : ` is-${tone}`}`}
              aria-hidden="true"
            />
            <span className={degraded ? `${s.liveLabel} ${s.liveError}` : s.liveLabel}>
              {liveLabel}
            </span>
            {data ? (
              <>
                <span className={s.clock}>updated {fmtClock(data.generatedAt)}</span>
                <span className={s.uptime}>up {fmtUptime(data.system.uptimeSec)}</span>
              </>
            ) : null}
            <span className="sr-only" aria-live="polite">
              {degraded
                ? status === 'error'
                  ? 'System monitor reconnecting'
                  : 'System monitor stale'
                : data
                  ? 'System monitor live'
                  : 'Connecting to system monitor'}
            </span>
          </div>
        </header>

        <dl className={s.kpis}>
          {kpis.map((kpi) => (
            <div className={s.kpi} key={kpi.label}>
              <dt className={s.kpiLabel}>{kpi.label}</dt>
              <dd className={s.kpiValue}>{kpi.value}</dd>
              <dd className={s.kpiSub}>{kpi.sub}</dd>
            </div>
          ))}
        </dl>
      </section>

      <div className={s.charts}>
        <HistoryChart
          title="CPU"
          series={cpuSeries}
          samples={history}
          idleMessage={data ? 'collecting samples…' : 'waiting for first sample'}
          noSeriesMessage="no CPU usage data"
        />
        <HistoryChart
          title="GPU"
          series={gpuSeries}
          samples={history}
          idleMessage={
            data && !gpu ? 'no GPU detected' : data ? 'collecting samples…' : 'waiting for first sample'
          }
          noSeriesMessage={gpu ? 'no live GPU metrics' : 'no GPU detected'}
        />
        <HistoryChart
          title="Memory"
          series={memorySeries}
          samples={history}
          idleMessage={data ? 'collecting samples…' : 'waiting for first sample'}
          noSeriesMessage="no memory data"
        />
      </div>

      {tempNote ? (
        <p className={tempNote.notice ? s.tempNotice : s.footnote}>{withCode(tempNote.text)}</p>
      ) : null}

      <section className={s.panel} aria-label="Device information">
        <header className={s.head}>
          <div className={s.headText}>
            <h2 className={`${s.title} ${s.deviceTitle}`}>Device</h2>
            <p className={s.explainer}>Host and hardware.</p>
          </div>
        </header>
        <dl className={s.info}>
          {deviceItems.map((item) => (
            <div
              className={item.wide ? `${s.infoItem} ${s.infoWide}` : s.infoItem}
              key={item.label}
            >
              <dt className={s.infoLabel}>{item.label}</dt>
              <dd className={s.infoValue}>{item.value}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
