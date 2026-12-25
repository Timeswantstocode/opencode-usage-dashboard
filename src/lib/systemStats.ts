import { execFile } from 'node:child_process';
import { readdir, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** Where a CPU temperature reading came from. */
export type CpuTempSource = 'lhm' | 'acpi' | 'hwmon' | 'sysfs';

export type GpuStats = {
  name: string;
  /** GPU core utilisation, 0–100. */
  usage: number | null;
  /** Memory controller utilisation (NVIDIA counters only), 0–100. */
  memoryUsage: number | null;
  vramUsedMiB: number | null;
  vramTotalMiB: number | null;
  tempC: number | null;
  powerW: number | null;
};

/** Payload of `GET /api/system`: one live snapshot of the host running the dashboard. */
export type SystemSnapshot = {
  /** ISO timestamp when the snapshot was sampled. */
  generatedAt: string;
  cpu: {
    /** Busy share of CPU time across all logical cores, 0–100. */
    usage: number | null;
    tempC: number | null;
    tempSource: CpuTempSource | null;
    model: string;
    /** Physical cores when known; falls back to the logical count. */
    cores: number;
    threads: number;
  };
  memory: {
    usedBytes: number;
    totalBytes: number;
    /** Used share of total memory, 0–100. */
    usage: number;
  };
  /** `null` only when no adapter or GPU tool is detected at all. */
  gpu: GpuStats | null;
  system: {
    hostname: string;
    platform: string;
    arch: string;
    release: string;
    uptimeSec: number;
  };
};

/** One compact history point kept for the System page charts. */
export type SystemHistorySample = {
  /** ISO timestamp of the snapshot this point came from. */
  t: string;
  cpuUsage: number | null;
  cpuTemp: number | null;
  gpuUsage: number | null;
  gpuTemp: number | null;
  vramUsedMiB: number | null;
  vramTotalMiB: number | null;
  ramUsedBytes: number;
  ramTotalBytes: number;
};

/**
 * Shared by PC and phone pollers: one probe round per window at most, and a
 * second tab polling within the window reuses the snapshot instead of spawning
 * overlapping probes. Long enough that a 2.5s client poll gets fresh data.
 */
const SNAPSHOT_TTL_MS = 2500;
const CPU_FALLBACK_WINDOW_MS = 200;
const GPU_TIMEOUT_MS = 3000;
const POWERSHELL_TIMEOUT_MS = 5000;
/** Cold Windows GPU counters can take several seconds on first query. */
const WINDOWS_PROBE_TIMEOUT_MS = 12000;
const WINDOWS_PROBE_TTL_MS = 3000;
/** PowerShell startup dwarfs the other probes; thermals change slowly. */
const THERMAL_TTL_MS = 4000;
/** The elevated helper rewrites `.data/cpu-temp.json` about once a second. */
const HELPER_CPU_TEMP_FRESH_MS = 6000;
/** Adapter names and OS facts rarely change; retry failures sooner. */
const STATIC_TTL_MS = 10 * 60_000;
const STATIC_RETRY_MS = 60_000;
const CORES_RETRY_MS = 5 * 60_000;

const GPU_QUERY = [
  'name',
  'utilization.gpu',
  'utilization.memory',
  'memory.used',
  'memory.total',
  'temperature.gpu',
  'power.draw',
].join(',');

/**
 * One PowerShell round for Windows sensors: LibreHardwareMonitor /
 * OpenHardwareMonitor WMI if running, else the ACPI thermal zone counter; GPU
 * Engine and Adapter Memory counters only when nvidia-smi is not available.
 */
const WINDOWS_PROBE_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$sensors = $null
foreach ($ns in @('root/LibreHardwareMonitor','root/OpenHardwareMonitor')) {
  try { $sensors = Get-CimInstance -Namespace $ns -ClassName Sensor -ErrorAction Stop; break } catch {}
}
$cpuFound = $false
if ($sensors) {
  $temps = @($sensors | Where-Object { $_.SensorType -eq 'Temperature' -and $_.Value -gt 0 -and $_.Value -le 150 })
  $cpu = @($temps | Where-Object { $_.Identifier -match 'cpu' })
  if ($cpu.Count -gt 0) {
    $pick = @($cpu | Where-Object { $_.Name -match 'package|tctl|tdie' }) | Select-Object -First 1
    if (-not $pick) { $pick = $cpu | Sort-Object Value -Descending | Select-Object -First 1 }
    if ($pick -and $pick.Value -gt 0) { "LHMCPU|$([math]::Round([double]$pick.Value, 1))"; $cpuFound = $true }
  }
  $gpu = @($temps | Where-Object { $_.Identifier -match 'gpu' }) | Sort-Object Value -Descending | Select-Object -First 1
  if ($gpu -and $gpu.Value -gt 0) { "LHMGPU|$([math]::Round([double]$gpu.Value, 1))" }
}
if (-not $cpuFound) {
  try {
    foreach ($s in (Get-Counter '\\Thermal Zone Information(*)\\Temperature' -ErrorAction Stop).CounterSamples) { "ACPI|$($s.CookedValue)" }
  } catch {}
}
if (-not (Get-Command nvidia-smi -ErrorAction SilentlyContinue)) {
  try {
    foreach ($s in (Get-Counter '\\GPU Engine(*)\\Utilization Percentage' -ErrorAction Stop).CounterSamples) { "ENGINE|$($s.InstanceName)|$($s.CookedValue)" }
  } catch {}
  try {
    foreach ($s in (Get-Counter '\\GPU Adapter Memory(*)\\Dedicated Usage' -ErrorAction Stop).CounterSamples) { "VRAM|$($s.InstanceName)|$($s.CookedValue)" }
  } catch {}
}
`.trim();

/** Static adapter list (name, VRAM, PNP id) for Windows machines without nvidia-smi. */
const WINDOWS_ADAPTER_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$cls = 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}'
$keys = @(Get-ChildItem $cls -ErrorAction SilentlyContinue | Where-Object { $_.GetValue('DriverDesc') })
foreach ($c in @(Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue)) {
  $name = ($c.Name -replace '\\|', '/').Trim()
  $vram = [int64]$c.AdapterRAM
  $key = $keys | Where-Object { $_.GetValue('DriverDesc') -eq $name } | Select-Object -First 1
  if ($key) {
    $qw = $key.GetValue('HardwareInformation.qwMemorySize')
    if (($qw -is [int64]) -and ($qw -gt 0)) { $vram = [int64]$qw }
  }
  if ($vram -lt 0) { $vram = 0 }
  "ADAPTER|$name|$vram|$($c.PNPDeviceID)"
}
`.trim();

const CPU_CORES_SCRIPT = '(Get-CimInstance Win32_Processor | Select-Object -First 1).NumberOfCores';
const CPU_MODEL_SCRIPT = '(Get-CimInstance Win32_Processor | Select-Object -First 1).Name';

// --- process helpers -------------------------------------------------------

function run(file: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 256 * 1024 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}

/** Every PowerShell probe goes through here; missing or slow shells reject. */
function runPowerShell(script: string, timeoutMs = POWERSHELL_TIMEOUT_MS): Promise<string> {
  // -EncodedCommand keeps multi-line scripts free of shell quoting issues.
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], timeoutMs);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function optionalNumber(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const text = raw.trim();
  // nvidia-smi prints `[N/A]` / `[Not Supported]` for missing fields.
  if (text === '' || text.startsWith('[')) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function roundPercent(value: number | null): number | null {
  return value === null ? null : round1(Math.min(100, Math.max(0, value)));
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return null;
  }
}

// --- CPU load from os.cpus() tick deltas -----------------------------------

type CpuTicks = { idle: number; total: number };

let previousTicks: CpuTicks | null = null;

function readCpuTicks(): CpuTicks {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    const times = cpu.times;
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, total };
}

function usageBetween(previous: CpuTicks, next: CpuTicks): number | null {
  const total = next.total - previous.total;
  if (!(total > 0)) return null;
  const idle = next.idle - previous.idle;
  return roundPercent((1 - idle / total) * 100);
}

/**
 * Busy CPU share since the previous snapshot, or over a short window when the
 * process has not sampled before (first request after boot/dev reload).
 */
async function sampleCpuUsage(): Promise<number | null> {
  const previous = previousTicks;
  if (previous === null) {
    const start = readCpuTicks();
    await sleep(CPU_FALLBACK_WINDOW_MS);
    const end = readCpuTicks();
    previousTicks = end;
    return usageBetween(start, end);
  }
  const next = readCpuTicks();
  previousTicks = next;
  return usageBetween(previous, next);
}

// --- CPU model and physical cores (static, fetched once) -------------------

/** `model name` (x86), or the generic `Hardware` / `Processor` fields on ARM. */
export function parseProcCpuinfo(text: string): { model: string | null; cores: number | null } {
  let model: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const match = /^(model name|Hardware|Processor)\s*:\s*(.+)$/i.exec(line);
    if (!match) continue;
    const value = match[2].trim();
    if (value === '') continue;
    if (match[1].toLowerCase() === 'model name') {
      model = value;
      break;
    }
    if (model === null) model = value;
  }

  const pairs = new Set<string>();
  let physicalId: string | null = null;
  let coreId: string | null = null;
  const flush = (): void => {
    if (physicalId !== null && coreId !== null) pairs.add(`${physicalId}:${coreId}`);
    physicalId = null;
    coreId = null;
  };
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') {
      flush();
      continue;
    }
    if (/^physical id\s*:/i.test(line)) physicalId = line.slice(line.indexOf(':') + 1).trim();
    else if (/^core id\s*:/i.test(line)) coreId = line.slice(line.indexOf(':') + 1).trim();
  }
  flush();

  return { model, cores: pairs.size > 0 ? pairs.size : null };
}

/** Unique `CORE,SOCKET` rows from `lscpu -p=CORE,SOCKET`, ignoring `#` comments. */
export function countLscpuCores(stdout: string): number | null {
  const pairs = new Set<string>();
  for (const line of stdout.split(/\r?\n/)) {
    const clean = line.trim();
    if (clean === '' || clean.startsWith('#')) continue;
    const cols = clean.split(',');
    if (cols.length >= 2) pairs.add(`${cols[0]}:${cols[1]}`);
  }
  return pairs.size > 0 ? pairs.size : null;
}

let cpuModelFallback: Promise<string> | null = null;

async function queryCpuModel(): Promise<string> {
  try {
    if (process.platform === 'linux') {
      const info = await readText('/proc/cpuinfo');
      return (info ? parseProcCpuinfo(info).model : null) ?? 'Unknown CPU';
    }
    if (process.platform === 'darwin') {
      for (const key of ['machdep.cpu.brand_string', 'hw.model']) {
        try {
          const value = (await run('sysctl', ['-n', key], 2000)).trim();
          if (value !== '') return value;
        } catch {
          // Try the next sysctl key.
        }
      }
      return 'Unknown CPU';
    }
    if (process.platform === 'win32') {
      const value = (await runPowerShell(CPU_MODEL_SCRIPT)).trim();
      return value !== '' ? value : 'Unknown CPU';
    }
  } catch {
    // Fall through to the generic label.
  }
  return 'Unknown CPU';
}

async function detectCpuModel(cpus: ReturnType<typeof os.cpus>): Promise<string> {
  const fromOs = (cpus[0]?.model ?? '').trim();
  if (fromOs !== '') return fromOs;
  if (cpuModelFallback === null) cpuModelFallback = queryCpuModel();
  return cpuModelFallback;
}

let physicalCores: number | null = null;
let physicalCoresFailedAt = 0;
let physicalCoresInflight: Promise<number | null> | null = null;

async function queryPhysicalCores(): Promise<number | null> {
  if (process.platform === 'win32') {
    const stdout = await runPowerShell(CPU_CORES_SCRIPT);
    const line = stdout.split(/\r?\n/).map((entry) => entry.trim()).find((entry) => entry !== '');
    const value = optionalNumber(line);
    return value !== null && value > 0 ? Math.round(value) : null;
  }
  if (process.platform === 'linux') {
    const info = await readText('/proc/cpuinfo');
    const fromProc = info ? parseProcCpuinfo(info).cores : null;
    if (fromProc !== null) return fromProc;
    return countLscpuCores(await run('lscpu', ['-p=CORE,SOCKET'], 2000));
  }
  if (process.platform === 'darwin') {
    const value = optionalNumber((await run('sysctl', ['-n', 'hw.physicalcpu'], 2000)).trim());
    return value !== null && value > 0 ? Math.round(value) : null;
  }
  return null;
}

async function getPhysicalCores(threads: number): Promise<number> {
  if (physicalCores !== null) return physicalCores;
  if (physicalCoresFailedAt !== 0 && Date.now() - physicalCoresFailedAt < CORES_RETRY_MS) {
    return threads;
  }
  if (physicalCoresInflight === null) {
    physicalCoresInflight = queryPhysicalCores()
      .catch(() => null)
      .finally(() => {
        physicalCoresInflight = null;
      });
  }
  const cores = await physicalCoresInflight;
  if (cores !== null && cores > 0 && cores <= threads) {
    physicalCores = cores;
    return cores;
  }
  physicalCoresFailedAt = Date.now();
  return threads;
}

// --- GPU: NVIDIA via nvidia-smi (Windows and Linux) ------------------------

export function parseNvidiaSmi(stdout: string): GpuStats | null {
  const line = stdout.split(/\r?\n/).find((entry) => entry.trim() !== '');
  if (!line) return null;
  const fields = line.split(',');
  if (fields.length !== 7) return null;
  const name = fields[0].trim();
  if (name === '') return null;
  const vramUsed = optionalNumber(fields[3]);
  const vramTotal = optionalNumber(fields[4]);
  const tempC = optionalNumber(fields[5]);
  const powerW = optionalNumber(fields[6]);
  return {
    name,
    usage: roundPercent(optionalNumber(fields[1])),
    memoryUsage: roundPercent(optionalNumber(fields[2])),
    vramUsedMiB: vramUsed === null ? null : Math.max(0, Math.round(vramUsed)),
    vramTotalMiB: vramTotal === null ? null : Math.max(0, Math.round(vramTotal)),
    tempC: tempC === null ? null : round1(tempC),
    powerW: powerW === null ? null : round1(powerW),
  };
}

async function sampleNvidiaGpu(): Promise<GpuStats | null> {
  try {
    const stdout = await run(
      'nvidia-smi',
      [`--query-gpu=${GPU_QUERY}`, '--format=csv,noheader,nounits'],
      GPU_TIMEOUT_MS,
    );
    return parseNvidiaSmi(stdout);
  } catch {
    // Tool absent, no driver or bad output: another detector may still work.
    return null;
  }
}

// --- GPU: Windows without nvidia-smi (any vendor) --------------------------

export type WindowsProbe = {
  cpuTempC: number | null;
  cpuTempSource: 'lhm' | 'acpi' | null;
  gpuTempC: number | null;
  gpuUsage: number | null;
  vramUsedMiB: number | null;
};

const EMPTY_WINDOWS_PROBE: WindowsProbe = {
  cpuTempC: null,
  cpuTempSource: null,
  gpuTempC: null,
  gpuUsage: null,
  vramUsedMiB: null,
};

/**
 * Parse the combined Windows probe. GPU Engine instances look like
 * `pid_123_luid_0x0_0xABCD_phys_0_eng_0_engtype_3D`: values are summed per
 * adapter LUID and engine type, and the busiest engine type is reported.
 * Adapter memory instances are per adapter, so the largest one wins.
 */
export function parseWindowsProbe(stdout: string): WindowsProbe {
  let lhmCpu: number | null = null;
  let acpiMax: number | null = null;
  let gpuTempC: number | null = null;
  const engines = new Map<string, number>();
  const vramByInstance = new Map<string, number>();

  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '') continue;
    const parts = line.split('|');
    const tag = parts[0];
    if (tag === 'LHMCPU' || tag === 'LHMGPU') {
      const value = optionalNumber(parts[1]);
      if (value === null || value < -20 || value > 150) continue;
      if (tag === 'LHMCPU') lhmCpu = round1(value);
      else gpuTempC = round1(value);
    } else if (tag === 'ACPI') {
      const kelvin = optionalNumber(parts[1]);
      if (kelvin === null) continue;
      const celsius = kelvin - 273.15;
      if (celsius < -20 || celsius > 150) continue;
      acpiMax = acpiMax === null ? celsius : Math.max(acpiMax, celsius);
    } else if (tag === 'ENGINE') {
      const instance = parts[1] ?? '';
      const value = optionalNumber(parts[2]);
      if (value === null) continue;
      const engineType = /engtype_([^_]+)/i.exec(instance)?.[1]?.toLowerCase() ?? 'other';
      const luid = /luid_[^_]+_[^_]+/i.exec(instance)?.[0]?.toLowerCase() ?? '';
      const key = `${luid}|${engineType}`;
      engines.set(key, (engines.get(key) ?? 0) + Math.max(0, value));
    } else if (tag === 'VRAM') {
      const instance = parts[1] ?? '';
      const value = optionalNumber(parts[2]);
      if (value === null) continue;
      vramByInstance.set(instance, (vramByInstance.get(instance) ?? 0) + Math.max(0, value));
    }
  }

  const busiestEngine = engines.size > 0 ? Math.max(...engines.values()) : null;
  const busiestVram = vramByInstance.size > 0 ? Math.max(...vramByInstance.values()) : null;
  const cpuTempC = lhmCpu ?? (acpiMax === null ? null : round1(acpiMax));

  return {
    cpuTempC,
    cpuTempSource: lhmCpu !== null ? 'lhm' : acpiMax !== null ? 'acpi' : null,
    gpuTempC,
    gpuUsage: busiestEngine === null ? null : roundPercent(busiestEngine),
    vramUsedMiB: busiestVram === null ? null : Math.max(0, Math.round(busiestVram / (1024 * 1024))),
  };
}

let windowsProbeCache: { at: number; value: WindowsProbe } | null = null;
let windowsProbeInflight: Promise<WindowsProbe> | null = null;

function getWindowsProbe(): Promise<WindowsProbe> {
  if (windowsProbeCache !== null && Date.now() - windowsProbeCache.at < WINDOWS_PROBE_TTL_MS) {
    return Promise.resolve(windowsProbeCache.value);
  }
  if (windowsProbeInflight === null) {
    windowsProbeInflight = runPowerShell(WINDOWS_PROBE_SCRIPT, WINDOWS_PROBE_TIMEOUT_MS)
      .then(parseWindowsProbe)
      .catch(() => EMPTY_WINDOWS_PROBE)
      .then((value) => {
        windowsProbeCache = { at: Date.now(), value };
        return value;
      })
      .finally(() => {
        windowsProbeInflight = null;
      });
  }
  return windowsProbeInflight;
}

export type WindowsAdapter = { name: string; vramBytes: number | null; pnpId: string };

const VIRTUAL_ADAPTER_RE =
  /basic display|microsoft basic|virtual|hyper-v|vmware|virtualbox|citrix|remote display|indirect display|parsec/i;
const DISCRETE_ADAPTER_RE = /\b(geforce|rtx|gtx|quadro|nvidia|radeon\s+(rx|pro|vii)|arc)\b/i;

export function parseWindowsAdapters(stdout: string): WindowsAdapter[] {
  const adapters: WindowsAdapter[] = [];
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith('ADAPTER|')) continue;
    const [, name = '', vramRaw = '', pnpId = ''] = line.split('|');
    const trimmed = name.trim();
    if (trimmed === '') continue;
    const vramValue = optionalNumber(vramRaw);
    // AdapterRAM saturates at 0xFFFFFFFF when the registry value is missing.
    const vramBytes =
      vramValue !== null && vramValue > 0 && vramValue !== 4294967295 ? Math.round(vramValue) : null;
    adapters.push({ name: trimmed, vramBytes, pnpId: pnpId.trim() });
  }
  return adapters;
}

/** Drop basic/virtual adapters, prefer a discrete one, then the larger VRAM. */
export function pickWindowsAdapter(adapters: WindowsAdapter[]): WindowsAdapter | null {
  const candidates = adapters.filter((adapter) => !VIRTUAL_ADAPTER_RE.test(adapter.name));
  if (candidates.length === 0) return null;
  const rank = (adapter: WindowsAdapter): number => (DISCRETE_ADAPTER_RE.test(adapter.name) ? 1 : 0);
  return (
    [...candidates].sort((a, b) => rank(b) - rank(a) || (b.vramBytes ?? 0) - (a.vramBytes ?? 0))[0] ?? null
  );
}

let windowsAdapterCache: { at: number; value: WindowsAdapter | null } | null = null;
let windowsAdapterInflight: Promise<WindowsAdapter | null> | null = null;

async function fetchWindowsAdapter(): Promise<WindowsAdapter | null> {
  try {
    return pickWindowsAdapter(parseWindowsAdapters(await runPowerShell(WINDOWS_ADAPTER_SCRIPT)));
  } catch {
    return null;
  }
}

function getWindowsAdapter(): Promise<WindowsAdapter | null> {
  if (windowsAdapterCache !== null) {
    const ttl = windowsAdapterCache.value !== null ? STATIC_TTL_MS : STATIC_RETRY_MS;
    if (Date.now() - windowsAdapterCache.at < ttl) return Promise.resolve(windowsAdapterCache.value);
  }
  if (windowsAdapterInflight === null) {
    windowsAdapterInflight = fetchWindowsAdapter()
      .then((value) => {
        windowsAdapterCache = { at: Date.now(), value };
        return value;
      })
      .finally(() => {
        windowsAdapterInflight = null;
      });
  }
  return windowsAdapterInflight;
}

async function sampleWindowsGpu(): Promise<GpuStats | null> {
  const adapter = await getWindowsAdapter();
  if (adapter === null) return null;
  const probe = await getWindowsProbe();
  return {
    name: adapter.name,
    usage: probe.gpuUsage,
    memoryUsage: null,
    vramUsedMiB: probe.vramUsedMiB,
    vramTotalMiB: adapter.vramBytes === null ? null : Math.max(0, Math.round(adapter.vramBytes / (1024 * 1024))),
    tempC: probe.gpuTempC,
    powerW: null,
  };
}

// --- GPU: Linux DRM sysfs (AMD, Intel and other kernel drivers) ------------

async function readHwmonChipTemp(chipDir: string): Promise<number | null> {
  let entries: string[];
  try {
    entries = await readdir(chipDir);
  } catch {
    return null;
  }
  let best: number | null = null;
  let preferred: number | null = null;
  for (const entry of entries) {
    if (!/^temp\d+_input$/.test(entry)) continue;
    const raw = await readText(`${chipDir}/${entry}`);
    const value = raw === null ? null : optionalNumber(raw);
    if (value === null) continue;
    const celsius = value / 1000;
    if (celsius < -20 || celsius > 150) continue;
    const label = await readText(`${chipDir}/${entry.replace('_input', '_label')}`);
    if (label && /package|tdie|tctl|edge|junction/i.test(label)) {
      preferred = preferred === null ? celsius : Math.max(preferred, celsius);
    }
    best = best === null ? celsius : Math.max(best, celsius);
  }
  const result = preferred ?? best;
  return result === null ? null : round1(result);
}

/** CPU package temperature from hwmon (coretemp, k10temp, zenpower, cpu_thermal). */
export async function readLinuxCpuTemp(hwmonRoot = '/sys/class/hwmon'): Promise<number | null> {
  let entries: string[];
  try {
    entries = await readdir(/*turbopackIgnore: true*/ hwmonRoot);
  } catch {
    return null;
  }
  const cpuChips = new Set(['coretemp', 'k10temp', 'zenpower', 'cpu_thermal', 'cpu-thermal', 'x86_pkg_temp']);
  for (const entry of entries) {
    if (!entry.startsWith('hwmon')) continue;
    const dir = `${hwmonRoot}/${entry}`;
    const chip = (await readText(`${dir}/name`))?.trim().toLowerCase();
    if (!chip || !cpuChips.has(chip)) continue;
    const temp = await readHwmonChipTemp(dir);
    if (temp !== null) return temp;
  }
  return null;
}

/** Hottest thermal zone (millidegree C files), the fallback when no hwmon CPU chip exists. */
export async function readLinuxThermalZoneTemp(thermalRoot = '/sys/class/thermal'): Promise<number | null> {
  let entries: string[];
  try {
    entries = await readdir(/*turbopackIgnore: true*/ thermalRoot);
  } catch {
    return null;
  }
  let hottest: number | null = null;
  for (const entry of entries) {
    if (!entry.startsWith('thermal_zone')) continue;
    const raw = await readText(`${thermalRoot}/${entry}/temp`);
    const value = raw === null ? null : optionalNumber(raw);
    if (value === null) continue;
    const celsius = value / 1000;
    if (celsius < -20 || celsius > 150) continue;
    hottest = hottest === null ? celsius : Math.max(hottest, celsius);
  }
  return hottest === null ? null : round1(hottest);
}

async function readLinuxGpuTemp(device: string): Promise<number | null> {
  let entries: string[];
  try {
    entries = await readdir(`${device}/hwmon`);
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.startsWith('hwmon')) continue;
    const temp = await readHwmonChipTemp(`${device}/hwmon/${entry}`);
    if (temp !== null) return temp;
  }
  return null;
}

/** `lspci -mm` line -> `vendor device`, or null when the line has no names. */
export function parseLspciLine(stdout: string): string | null {
  const first = stdout.split(/\r?\n/).find((line) => line.trim() !== '');
  if (!first) return null;
  const quoted = [...first.matchAll(/"([^"]*)"/g)]
    .map((match) => match[1].trim())
    .filter((part) => part !== '');
  // quoted[0] is the device class, then vendor and device names.
  if (quoted.length < 3) return null;
  return `${quoted[1]} ${quoted[2]}`;
}

const linuxGpuNameCache = new Map<string, string>();

function parseUevent(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const index = line.indexOf('=');
    if (index <= 0) continue;
    values[line.slice(0, index).trim()] = line.slice(index + 1).trim();
  }
  return values;
}

async function linuxGpuName(card: string, device: string, uevent: Record<string, string>): Promise<string> {
  const cached = linuxGpuNameCache.get(device);
  if (cached !== undefined) return cached;
  let name: string | null = null;
  const slot = uevent.PCI_SLOT_NAME;
  if (slot) {
    try {
      name = parseLspciLine(await run('lspci', ['-mm', '-s', slot], 2000));
    } catch {
      // lspci is optional; uevent ids still identify the adapter.
    }
  }
  if (name === null) {
    const driver = uevent.DRIVER;
    const pciId = uevent.PCI_ID;
    if (driver && pciId) name = `${driver} ${pciId}`;
    else if (pciId) name = `GPU ${pciId}`;
    else if (driver) name = driver;
    else name = `DRM ${card}`;
  }
  linuxGpuNameCache.set(device, name);
  return name;
}

function mibFromBytes(raw: string | null): number | null {
  const value = raw === null ? null : optionalNumber(raw);
  return value === null || value < 0 ? null : Math.round(value / (1024 * 1024));
}

type LinuxGpuCandidate = {
  gpu: GpuStats;
  hasMetrics: boolean;
  /** Discrete adapter name match or a discrete-only PCI vendor (NVIDIA). */
  discrete: boolean;
  order: number;
};

function isDiscreteLinuxGpu(name: string, uevent: Record<string, string>): boolean {
  const vendor = (uevent.PCI_ID ?? '').split(':')[0]?.trim().toLowerCase() ?? '';
  return DISCRETE_ADAPTER_RE.test(name) || vendor === '10de';
}

/**
 * Scan `/sys/class/drm/card*` for live GPU metrics (gpu_busy_percent, VRAM,
 * hwmon). On hybrid laptops the discrete adapter usually sits on card1, so
 * live candidates are ranked: discrete first, then larger dedicated VRAM, then
 * card order. Card metrics read-only; the first card is the no-metrics fallback.
 */
export async function readLinuxGpu(drmRoot = '/sys/class/drm'): Promise<GpuStats | null> {
  let entries: string[];
  try {
    entries = await readdir(/*turbopackIgnore: true*/ drmRoot);
  } catch {
    return null;
  }
  const cards = entries
    .filter((entry) => /^card\d+$/.test(entry))
    .sort((a, b) => Number(a.slice(4)) - Number(b.slice(4)));
  if (cards.length === 0) return null;

  const candidates: LinuxGpuCandidate[] = [];
  for (const card of cards) {
    const device = `${drmRoot}/${card}/device`;
    const ueventText = await readText(`${device}/uevent`);
    const uevent = ueventText ? parseUevent(ueventText) : {};
    const usageRaw = await readText(`${device}/gpu_busy_percent`);
    const usageValue = usageRaw === null ? null : optionalNumber(usageRaw);
    const usage = usageValue === null ? null : roundPercent(usageValue);
    const vramUsedMiB = mibFromBytes(await readText(`${device}/mem_info_vram_used`));
    const vramTotalMiB = mibFromBytes(await readText(`${device}/mem_info_vram_total`));
    const tempC = await readLinuxGpuTemp(device);
    const name = await linuxGpuName(card, device, uevent);
    candidates.push({
      gpu: {
        name,
        usage,
        memoryUsage: null,
        vramUsedMiB,
        vramTotalMiB,
        tempC,
        powerW: null,
      },
      hasMetrics: usage !== null || vramUsedMiB !== null || vramTotalMiB !== null || tempC !== null,
      discrete: isDiscreteLinuxGpu(name, uevent),
      order: candidates.length,
    });
  }

  const live = candidates.filter((candidate) => candidate.hasMetrics);
  if (live.length === 0) return candidates[0]?.gpu ?? null;
  live.sort(
    (a, b) =>
      Number(b.discrete) - Number(a.discrete) ||
      (b.gpu.vramTotalMiB ?? -1) - (a.gpu.vramTotalMiB ?? -1) ||
      a.order - b.order,
  );
  return live[0].gpu;
}

// --- GPU: macOS via system_profiler (static, best effort) ------------------

function macVramMiB(record: Record<string, unknown>): number | null {
  for (const key of ['sppci_vram', 'spdisplays_vram']) {
    const value = record[key];
    if (typeof value !== 'string') continue;
    const match = /(\d+(?:\.\d+)?)\s*(GB|MB)/i.exec(value);
    if (!match) continue;
    const amount = Number(match[1]);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    return Math.round(match[2].toLowerCase() === 'gb' ? amount * 1024 : amount);
  }
  for (const key of ['sppci_vram_GB', 'spdisplays_vram_gb']) {
    const raw = record[key];
    if (typeof raw !== 'string' && typeof raw !== 'number') continue;
    const value = optionalNumber(String(raw));
    if (value !== null && value > 0) return Math.round(value * 1024);
  }
  return null;
}

/** Adapter name and VRAM from `system_profiler SPDisplaysDataType -json`; no live metrics. */
export function parseMacDisplays(stdout: string): GpuStats | null {
  let data: unknown;
  try {
    data = JSON.parse(stdout);
  } catch {
    return null;
  }
  const list = (data as { SPDisplaysDataType?: unknown }).SPDisplaysDataType;
  if (!Array.isArray(list)) return null;
  const adapters: { name: string; vramMiB: number | null }[] = [];
  for (const item of list) {
    if (typeof item !== 'object' || item === null) continue;
    const record = item as Record<string, unknown>;
    const nameRaw = record.sppci_model ?? record._name;
    const name = typeof nameRaw === 'string' ? nameRaw.trim() : '';
    if (name === '') continue;
    adapters.push({ name, vramMiB: macVramMiB(record) });
  }
  if (adapters.length === 0) return null;
  const picked = [...adapters].sort((a, b) => (b.vramMiB ?? 0) - (a.vramMiB ?? 0))[0];
  return {
    name: picked.name,
    usage: null,
    memoryUsage: null,
    vramUsedMiB: null,
    vramTotalMiB: picked.vramMiB,
    tempC: null,
    powerW: null,
  };
}

let macGpuCache: { at: number; value: GpuStats | null } | null = null;
let macGpuInflight: Promise<GpuStats | null> | null = null;

async function fetchMacGpu(): Promise<GpuStats | null> {
  try {
    return parseMacDisplays(await run('system_profiler', ['SPDisplaysDataType', '-json'], 6000));
  } catch {
    return null;
  }
}

function getMacGpu(): Promise<GpuStats | null> {
  if (macGpuCache !== null) {
    const ttl = macGpuCache.value !== null ? STATIC_TTL_MS : STATIC_RETRY_MS;
    if (Date.now() - macGpuCache.at < ttl) return Promise.resolve(macGpuCache.value);
  }
  if (macGpuInflight === null) {
    macGpuInflight = fetchMacGpu()
      .then((value) => {
        macGpuCache = { at: Date.now(), value };
        return value;
      })
      .finally(() => {
        macGpuInflight = null;
      });
  }
  return macGpuInflight;
}

// --- GPU dispatch ----------------------------------------------------------

async function sampleGpu(): Promise<GpuStats | null> {
  if (process.platform !== 'darwin') {
    const nvidia = await sampleNvidiaGpu();
    if (nvidia !== null) return nvidia;
  }
  if (process.platform === 'win32') return sampleWindowsGpu();
  if (process.platform === 'linux') return readLinuxGpu();
  if (process.platform === 'darwin') return getMacGpu();
  return null;
}

// --- CPU temperature dispatch ----------------------------------------------

type ThermalReading = { tempC: number | null; tempSource: CpuTempSource | null; gpuTempC: number | null };

/**
 * Real CPU package temperature written atomically by the elevated helper to
 * `.data/cpu-temp.json`. Returns null when the file is missing, malformed,
 * out of range or stale, so callers fall back to the OS probes.
 */
async function readHelperCpuTemp(): Promise<number | null> {
  const file = path.join(process.cwd(), '.data', 'cpu-temp.json');
  const text = await readText(file);
  if (text === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  const validTemp = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 150;
  // CPUs that only expose core sensors have no package reading; use the hottest core then.
  const tempC = validTemp(record.packageC)
    ? record.packageC
    : validTemp(record.maxCoreC)
      ? record.maxCoreC
      : null;
  if (tempC === null) return null;
  const updatedAt = typeof record.updatedAt === 'string' ? Date.parse(record.updatedAt) : Number.NaN;
  if (Number.isFinite(updatedAt)) {
    if (Math.abs(Date.now() - updatedAt) > HELPER_CPU_TEMP_FRESH_MS) return null;
  } else {
    try {
      const info = await stat(file);
      if (Date.now() - info.mtimeMs > HELPER_CPU_TEMP_FRESH_MS) return null;
    } catch {
      return null;
    }
  }
  return round1(tempC);
}

async function readThermal(): Promise<ThermalReading> {
  if (process.platform === 'win32') {
    const probe = await getWindowsProbe();
    return { tempC: probe.cpuTempC, tempSource: probe.cpuTempSource, gpuTempC: probe.gpuTempC };
  }
  if (process.platform === 'linux') {
    const hwmon = await readLinuxCpuTemp();
    if (hwmon !== null) return { tempC: hwmon, tempSource: 'hwmon', gpuTempC: null };
    const zone = await readLinuxThermalZoneTemp();
    return { tempC: zone, tempSource: zone === null ? null : 'sysfs', gpuTempC: null };
  }
  return { tempC: null, tempSource: null, gpuTempC: null };
}

let thermalCache: { at: number; value: ThermalReading } | null = null;
let thermalInflight: Promise<ThermalReading> | null = null;

function refreshThermal(): Promise<ThermalReading> {
  if (thermalInflight === null) {
    thermalInflight = readThermal()
      .then((value) => {
        thermalCache = { at: Date.now(), value };
        return value;
      })
      .finally(() => {
        thermalInflight = null;
      });
  }
  return thermalInflight;
}

function getThermal(): Promise<ThermalReading> {
  // A fresh helper reading wins over both caches: it is the real CPU package
  // sensor and needs no PowerShell/WMI round. It is deliberately not stored in
  // thermalCache, so the OS fallback chain stays intact once the helper stops.
  return readHelperCpuTemp().then((helperTemp) => {
    if (helperTemp !== null) {
      return { tempC: helperTemp, tempSource: 'lhm' as const, gpuTempC: null };
    }
    if (thermalCache !== null && Date.now() - thermalCache.at < THERMAL_TTL_MS) {
      return thermalCache.value;
    }
    if (thermalCache !== null) {
      // Stale-while-revalidate: a snapshot returns the last reading immediately
      // and refreshes the sensor probe in the background, so a slow PowerShell
      // round (or Windows GPU counters) never blocks fresh CPU/GPU/RAM samples.
      void refreshThermal();
      return thermalCache.value;
    }
    // The very first snapshot waits for a reading so the tab starts with a temp.
    return refreshThermal();
  });
}

// --- snapshot + cache ------------------------------------------------------

async function collectSnapshot(): Promise<SystemSnapshot> {
  const cpus = os.cpus();
  const threads = cpus.length;
  const [cpuUsage, thermal, cores, model, gpu] = await Promise.all([
    sampleCpuUsage(),
    getThermal(),
    getPhysicalCores(threads),
    detectCpuModel(cpus),
    sampleGpu(),
  ]);

  const totalBytes = os.totalmem();
  const usedBytes = Math.max(0, totalBytes - os.freemem());

  return {
    generatedAt: new Date().toISOString(),
    cpu: {
      usage: cpuUsage,
      tempC: thermal.tempC,
      tempSource: thermal.tempSource,
      model,
      cores,
      threads,
    },
    memory: {
      usedBytes,
      totalBytes,
      usage: totalBytes > 0 ? round1((usedBytes / totalBytes) * 100) : 0,
    },
    gpu,
    system: {
      hostname: os.hostname(),
      platform: os.platform(),
      arch: os.arch(),
      release: os.release(),
      uptimeSec: Math.floor(os.uptime()),
    },
  };
}

let snapshotCache: { at: number; value: SystemSnapshot } | null = null;
let snapshotInflight: Promise<SystemSnapshot> | null = null;

/** 240 samples is roughly 10 minutes at the 2.5s poll cadence (~60 KB). */
const HISTORY_LIMIT = 240;
// In-memory only so nothing touches disk; resets on server restart.
const historyRing: (SystemHistorySample | undefined)[] = new Array(HISTORY_LIMIT);
let historyStart = 0;
let historyCount = 0;

function appendHistory(snapshot: SystemSnapshot): void {
  const gpu = snapshot.gpu;
  const sample: SystemHistorySample = {
    t: snapshot.generatedAt,
    cpuUsage: snapshot.cpu.usage,
    cpuTemp: snapshot.cpu.tempC,
    gpuUsage: gpu?.usage ?? null,
    gpuTemp: gpu?.tempC ?? null,
    vramUsedMiB: gpu?.vramUsedMiB ?? null,
    vramTotalMiB: gpu?.vramTotalMiB ?? null,
    ramUsedBytes: snapshot.memory.usedBytes,
    ramTotalBytes: snapshot.memory.totalBytes,
  };
  if (historyCount > 0) {
    const lastIndex = (historyStart + historyCount - 1) % HISTORY_LIMIT;
    if (historyRing[lastIndex]?.t === sample.t) {
      historyRing[lastIndex] = sample;
      return;
    }
  }
  if (historyCount < HISTORY_LIMIT) {
    historyRing[(historyStart + historyCount) % HISTORY_LIMIT] = sample;
    historyCount += 1;
    return;
  }
  historyRing[historyStart] = sample;
  historyStart = (historyStart + 1) % HISTORY_LIMIT;
}

/** Shallow copy of the buffered samples, oldest first. */
export function getSystemHistory(): SystemHistorySample[] {
  const result: SystemHistorySample[] = [];
  for (let i = 0; i < historyCount; i += 1) {
    const sample = historyRing[(historyStart + i) % HISTORY_LIMIT];
    if (sample !== undefined) result.push(sample);
  }
  return result;
}

/** Cached, coalesced host snapshot shared by every open dashboard tab. */
export async function getSystemSnapshot(): Promise<SystemSnapshot> {
  if (snapshotCache !== null && Date.now() - snapshotCache.at < SNAPSHOT_TTL_MS) {
    return snapshotCache.value;
  }
  if (snapshotInflight === null) {
    snapshotInflight = collectSnapshot()
      .then((value) => {
        snapshotCache = { at: Date.now(), value };
        // Sample only when a fresh snapshot is collected, so history pauses with polling.
        appendHistory(value);
        return value;
      })
      .finally(() => {
        snapshotInflight = null;
      });
  }
  return snapshotInflight;
}
