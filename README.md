<div align="center">

<h1>opencode-usage-dashboard</h1>

*Your OpenCode usage, tokens and cost — on your machine, from your own SQLite.*

<img src="docs/assets/hero.png" alt="OCD usage dashboard - tokens, cost and sessions from your own SQLite" width="100%" />

![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)
![Node: ≥24](https://img.shields.io/badge/node-%E2%89%A524-brightgreen.svg)
![Next.js 16](https://img.shields.io/badge/Next.js-16-black.svg)
![SQLite: local](https://img.shields.io/badge/sqlite-local-003B57.svg)
![Data: never leaves your machine](https://img.shields.io/badge/data-never%20leaves%20your%20machine-2ea44f.svg)
![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)

[Quick start](#quick-start) · [Screenshots](#screenshots) · [Agent setup](#agent-setup) · [Features](#features) · [Design](#design) · [How it works](#how-it-works) · [Privacy](#privacy)

</div>

OCD (OpenCode Usage Dashboard) is a local, read-only dashboard for [OpenCode](https://opencode.ai). It reads the SQLite database OpenCode already keeps on your machine and turns assistant-message token counts into nine pages of live usage and estimated cost: Overview, Trends, Forecast, Projects, Models, Sessions, Tools, Records, and System.

Everything runs on your machine. The start scripts default to network mode, which also lets devices on your Wi-Fi (such as your phone) reach it; pass `local` to keep it on localhost only. Nothing is uploaded, there is no account and no telemetry, and the source database is never written to. A small sidecar cache keeps the pages fast without touching the original file on every request.

<a name="agent-setup"></a>
## 🤖 Set it up with your agent

<details>
<summary><strong>Copy this prompt into OpenCode — it sets the whole thing up for you</strong></summary>

Paste the block below into OpenCode. The agent finds your database, sets your timezone, installs and builds, researches the prices of the models you actually used, asks you to confirm them, writes `pricing.local.json`, and asks you to verify both totals.

```text
You are setting up OCD (OpenCode Usage Dashboard) in this repository. Work on
this machine only and follow the steps in order. Ask a question and wait
whenever a step says to ask. Never guess a value.

0. Get the project. If the current directory is not already the dashboard,
   clone it and enter it:
     git clone https://github.com/Timeswantstocode/opencode-usage-dashboard.git
     cd opencode-usage-dashboard
   If you are already inside a checkout, stay there. Confirm `package.json`
   has `"name": "opencode-usage-dashboard"` before continuing.

1. Check the toolchain. Confirm `node -v` is 24 or newer (`node:sqlite` is
   required), then confirm `pnpm -v`. Install dependencies with `pnpm install`;
   if pnpm is unavailable, use `npm install` and `npm run` for every script
   below. Stop and explain if either check fails.

2. Find the OpenCode SQLite database.
   - macOS/Linux: `~/.local/share/opencode/opencode.db`
   - Windows: `%USERPROFILE%\.local\share\opencode\opencode.db`, or
     `%LOCALAPPDATA%\opencode\opencode.db` when the first path does not exist.
   If neither file exists, stop and ask the user where OpenCode stores its
   database. Do not create, migrate, or repair a database.

3. Detect this machine's UTC offset in whole minutes (for example,
   `node -e "console.log(-new Date().getTimezoneOffset())"`) and a short zone
   label (for example `EST` or `CET`). Create `.env.local` with
   `TZ_OFFSET_MINUTES=<minutes>` and `TZ_LABEL=<label>`. Add
   `OPENCODE_DB=<absolute path>` only when the database is not in a location
   the app resolves by itself. If `.env.local` already exists, show the exact
   diff first and wait for approval before overwriting it.

4. Verify the app. Run `pnpm typecheck`, then `pnpm build`, then `pnpm dev`.
   Open <http://localhost:4321> and load
   <http://localhost:4321/api/stats?range=all>. Confirm `totals.tokens.total`
   and `totals.messages` are greater than zero, and confirm
   <http://localhost:4321/api/system> answers. Confirm the Overview renders in
   both Paper (light) and Stone (dark) using the theme switch in the sidebar.
   If either total is zero, stop and ask before continuing. Fix nothing else.

5. List the real usage. From the same `/api/stats?range=all` response, read
   `models` (provider, model, variant, tokens, messages) and `providers`.
   Build a table of every model with its input, output, cache-read, and total
   token counts. Do not skip a model you do not recognise.

6. Research prices for exactly those models from public sources: models.dev
   first, then the provider's own pricing page. For each model record the
   input, output, and cached-read price per 1M tokens in USD, the source URL,
   and the date checked. Note the currency and unit on the page before
   converting anything. If no public price exists, mark the model unpriced.

7. Ask the user, then wait for answers:
   a. Do you pay for any of these providers, or are they free or part of a
      subscription?
   b. For each `*-free` model, which paid model should it be priced as in
      Estimated mode?
   c. Is your provider's pricing peak/off-peak or tiered by volume?

8. Write `pricing.local.json` in the repository root, using only rates the
   user confirmed. Follow the shape in `pricing.local.example.json`: a
   `fallback` object plus a `models` map keyed by provider/model, each entry
   with `input`, `output`, and `cacheRead`. Never invent a number. Leave
   unconfirmed models out and list them as unpriced, then ask.

9. Stop and restart the dev server so every request reads the current
   `.env.local` and price file. Open the Records tab, then Pricing. Report the
   Estimated total, the Metered total, and every unpriced model. Ask the user
   to compare both totals with their provider dashboard.

10. Report a short summary: the database path, the timezone, models priced,
    models still unpriced, both totals, and what the user should check next.

Hard rules:
- The OpenCode database is read-only. Never run INSERT, UPDATE, DELETE, or a
  schema change against it.
- Never upload, paste, or print transcript text, prompts, or tool output.
  Model ids, token counts, and totals are enough.
- Do not commit `.env*`, `pricing.local.json`, `.data/`, or `.shots/`. Check
  `git status` before you finish.
- Every price you record needs a URL and a date checked. No source, no rate.
- Ask before guessing. When unsure, stop and leave the value unset.
```

</details>

Prefer to do it yourself? [Quick start](#quick-start).

## Screenshots

Captured from the dashboard running on a synthetic demo database - no real usage.

<img src="docs/assets/overview.png" alt="Overview page in the Paper theme: live totals, daily chart, hour and weekday patterns, and a 365-day activity calendar" width="100%" />

*Overview in Paper: live totals, daily chart, hour and weekday patterns, activity calendar.*

<img src="docs/assets/overview-dark.png" alt="The same Overview page in the Stone dark theme" width="100%" />

*The same Overview page in Stone.*

<img src="docs/assets/forecast.png" alt="Forecast page: cumulative actual versus predicted tokens and cost, with projected totals" width="100%" />

*Forecast: cumulative actual versus predicted tokens and cost, with projected totals.*

<img src="docs/assets/records.png" alt="Records page: share card, streaks, and the provider ledger" width="100%" />

*Records: share card, streaks, provider ledger.*

<img src="docs/assets/projects.png" alt="Projects page: per-project tokens, cost and a ranked project table" width="100%" />

*Projects: per-project cost and token attribution.*

<p align="center">
  <img src="docs/assets/mobile.png" alt="Overview page in the Paper theme on a phone" width="38%" />
</p>

*Mobile: Overview in Paper on a phone.*

## About

**opencode-usage-dashboard** — a read-only local dashboard for OpenCode usage: tokens, sessions, projects, and estimated cost from your own SQLite database.

`opencode, opencode-ai, usage, tokens, cost, dashboard, nextjs, sqlite, local-first, analytics`

**What you get**

- Lifetime and per-range totals for tokens, messages, sessions, and estimated cost, with daily trends and a 365-day activity calendar.
- Token mix across input, output, reasoning, cache read, and cache write, with cache hit rate and estimated savings.
- Breakdowns by project, provider, model, and tool — including the rate used for each model.
- Session and trend views: the heaviest sessions, hour-of-day and weekday patterns, period comparisons, rollups, streaks, records, and anomaly flags.
- Two pricing views (estimated list rates and metered only), local rate overrides, and a share card built from lifetime totals.
- An Apple-clean interface in two themes, Stone (dark) and Paper (light), with system sans type, one orange accent, keyboard navigation, hover detail on every chart, and reduced-motion support.

## Quick start

Requires **Node.js 24+** (the dashboard uses the built-in `node:sqlite`) and pnpm; npm works as a fallback.

On Windows, double-click `start.cmd` (or run it from a terminal). With no arguments it is the one-click "set up and start everything" entry point:

- checks Node and installs dependencies when `node_modules` is missing;
- if the dashboard is not already running, checks whether accurate CPU temperature is active and, if not, runs the helper setup with a UAC prompt (approve it when asked; setup is needed again after each reboot and when the helper's 24-hour lifetime ends — see below);
- starts the dashboard on your local network (`-H 0.0.0.0`, `DASHBOARD_NETWORK=1`), prints the `http://<ip>:4321` URLs to open on your phone, and opens `http://localhost:4321` in your browser.

Run `create-desktop-shortcut.cmd` once to create the **OpenCode Dashboard** desktop shortcut (uses `assets/opencode-dashboard.ico`); it runs `start.cmd` with no arguments.

`start.cmd` accepts up to two keywords in any order, case-insensitive:

| Command | Effect |
| --- | --- |
| `start.cmd` | Full setup and network start (default): LAN + phone URLs + accurate CPU temperature helper. |
| `start.cmd local` | Only allow this PC (localhost, binds `127.0.0.1`); no LAN URLs. Still runs the CPU temperature helper unless you also pass `no-admin`. |
| `start.cmd no-admin` | Skip the automatic CPU temperature helper (rough ACPI fallback, no UAC prompt). |
| `start.cmd admin` | Force the CPU temperature helper call when starting a new server, even if a fresh reading already exists (`cpu-temp` is an alias). |
| `start.cmd network` | Kept for compatibility; same as the default. |

On macOS or Linux, run `./start.sh`. Like `start.cmd` it checks Node, installs dependencies when `node_modules` is missing, and starts in network mode by default; `./start.sh local` (or `--local`) restricts it to localhost (`-H 127.0.0.1`), and `network` / `--network` are still accepted. Accurate CPU temperature setup is Windows-only (handled by `start.cmd`): Linux reads hwmon/sysfs, macOS has no CPU temperature source.

If the dashboard is already running on port 4321, both scripts detect it (via `/manifest.webmanifest`, falling back to the page title), skip the CPU temperature setup, print the URLs (`start.cmd` prints the LAN URLs in network mode), open the browser, and exit instead of starting a second server. In network mode they also check that the running server answers on a LAN IP; if it was started local-only, they print a warning to stop it and run `start.cmd` again for phone access.

Network mode is the default in both start scripts. The script binds to all interfaces (`-H 0.0.0.0`, `DASHBOARD_NETWORK=1`), prints the LAN URLs to open on your phone, and still opens `http://localhost:4321` on this machine. `local` binds `127.0.0.1` explicitly so only this PC can connect. The printed list skips likely-virtual adapters (Hyper-V/vEthernet, WSL, Docker, VirtualBox, VMware, Tailscale, ZeroTier, WireGuard, TUN/TAP, Bluetooth, Npcap) and falls back to listing every adapter when none remain. The **System** page shows the PC's live CPU, GPU, RAM and temperature stats on desktop and, in network mode, on your phone too. `pnpm dev` is localhost-only (`next dev -H 127.0.0.1 -p 4321`). Manual network equivalent: `DASHBOARD_NETWORK=1 pnpm exec next dev -p 4321 -H 0.0.0.0` (PowerShell: `$env:DASHBOARD_NETWORK=1; pnpm exec next dev -p 4321 -H 0.0.0.0`); manual local: `pnpm dev`.

**Accurate CPU temperature (Windows):** the **System** page shows live CPU temperature. On Windows the accurate reading comes from a hidden elevated LibreHardwareMonitor helper that writes `.data/cpu-temp.json`; when that file is missing or stale, Windows falls back to the coarse ACPI thermal-zone reading (roughly a board sensor, not CPU package temperature — often around 27–28°C), and the page footnote shows a hint. When starting a new server, `start.cmd` (and `start.cmd local`, unless you pass `no-admin`) sets this up automatically: it checks `.data/cpu-temp.json` for a fresh valid reading (updated within the last few seconds, rejecting timestamps far in the future). When the helper is active, `start.cmd` prints `CPU temperature helper active: <temp> C (LibreHardwareMonitor)` and does not prompt. Otherwise it runs `enable-cpu-temp.cmd --no-pause`, which asks for administrator access (UAC) — approve the prompt. If the dashboard is already running on port 4321, the start scripts skip this setup. The first setup downloads the official LibreHardwareMonitor v0.9.6 release (~6.6 MB) into `.data/lhm/` (git-ignored) and the official signed PawnIO 2.2.0 kernel driver installer (~3.4 MB), verifies the installer's Authenticode signature and SHA-256 hash, and installs it silently (`-install -silent`; LibreHardwareMonitor 0.9.6 needs the PawnIO driver for CPU sensor access). If the installer returns 3010, restart Windows and run `start.cmd` (or `enable-cpu-temp.cmd`) again. The setup waits up to ~60 seconds for a valid reading and fails if sensors still return no values (exit 1 with the log tail shown in the terminal); `.data/cpu-temp-helper.log` has full diagnostics. If setup fails or you decline UAC, `start.cmd` prints a warning and the dashboard continues on the rough ACPI reading. The helper then runs hidden and writes `.data/cpu-temp.json` with about 1-second updates; `start.cmd` passes `--no-pause` to `enable-cpu-temp.cmd` internally, so you do not need to pass it yourself, and running `enable-cpu-temp.cmd` directly prints progress and the resulting temperature in the terminal. Administrator rights are needed only for the CPU sensor (MSR) reading and driver install; the dashboard server itself stays unprivileged. The helper must be re-enabled after a reboot and self-exits after 24 hours — the next `start.cmd` launch (without `no-admin`) sees the stale file and runs the helper setup again, so a UAC prompt can appear once per reboot / 24-hour helper lifetime; run `enable-cpu-temp.cmd` or `start.cmd admin` to set it up without restarting the dashboard. Use `start.cmd no-admin` to skip the automatic setup entirely (no UAC prompt; the dashboard stays on the rough ACPI reading). On Linux, CPU temperature comes from hwmon/sysfs without elevation; on macOS it is unavailable.

Open <http://localhost:4321>. The first request backfills the sidecar cache — about 4 seconds on a typical history — and later requests read only new rows.

Manual setup without the start scripts:

```bash
pnpm install
pnpm dev
```

Using npm instead: `npm install` and `npm run dev`.

## Add to home screen / offline

Open the dashboard on your phone (plain `start.cmd` prints the LAN URL) and pick **Add to Home screen** (or **Install app**) from the browser menu. The page ships a web app manifest (`/manifest.webmanifest`) and icons under `/icons/` (plus an `apple-touch-icon`), so the home-screen shortcut uses the app name and icon and opens in standalone display where the browser supports it.

A service worker (`/sw.js`) provides an offline fallback page (`/offline.html`). The offline fallback works only on `localhost` or HTTPS, where the page is a secure context: when the PC server is off, the service worker shows the friendly offline page — start the dashboard again (`start.cmd` or the desktop shortcut) and retry. Plain `http://<LAN-IP>:4321` is **not** a secure context in mobile browsers, so the service worker and its offline fallback do not activate there; the home-screen shortcut still opens the dashboard whenever the server is running, and when it is off the browser shows its own network error page.

<a name="features"></a>
## Features

| Page | What it shows | Why it matters |
| --- | --- | --- |
| **Overview** | Live totals, daily charts, a 365-day calendar, and by hour of day and by weekday charts. | See where you stand right now without opening a spreadsheet. |
| **Trends** | Period comparisons, weekly and monthly rollups, anomalies, session-duration distribution, cumulative curves, and generated insights. | Spot a change in pace before it becomes a surprise on the invoice. |
| **Forecast** | Cumulative actual-vs-predicted token and cost charts (one predicted line: elapsed one-step predictions scaled to today’s forecast, then each future day/hour projected to period end) for today (hourly), this week, this month, this year, or a custom From/To date range — entirely in the past or up to 730 days including today, e.g. a full year. Projected totals with 80% ranges, end-of-period cards, and rolling-origin backtest accuracy. Charts begin at the first recorded day (or hour today); learns from full history and respects the project/provider and rate-card filters; long horizons and cost regime shifts are uncertain. | See where your token use and spend are heading, and how far to trust it. |
| **Projects** | Tokens, cost, share, sessions, messages, and last use per project; selecting one filters every page. | Find which repository is responsible for the bill. |
| **Models** | Provider, model, and variant breakdown with token mix, messages, rate used, and cost. | Compare models on real usage, not list prices. |
| **Sessions** | The 300 heaviest sessions in the range, with span, messages, cost, project, agent, and a subagent marker. Open one for its own token and tool detail. | Audit the most expensive conversations without reading their transcripts. |
| **Tools** | Tool-call counts by tool, error rate, and the token volume of the messages that issued them; code output stats for the selected range. | See which tools are noisy, failing, or producing the most code. |
| **Records** | High-water marks, streaks, peak hours, distributions, the full metric ledger, and the share card. | Find your best days and export a summary worth posting. |
| **System** | Live host monitor for the machine running the dashboard: CPU usage and temperature, GPU usage/temperature/VRAM/power, RAM usage, host details, and short history charts (about 10 minutes kept in server memory, no disk writes). Auto-detects NVIDIA, AMD and Intel GPUs on Windows, Linux and macOS, and degrades gracefully when a sensor or GPU is unavailable. | Watch the PC's live stats from your phone or desktop. |

Charts and figures carry hover tooltips with the exact numbers. The Records page downloads a **1200×630 PNG share card** and a **1080×1350 (4:5) Instagram card**.

## Design

The app is called **OCD** (OpenCode Usage Dashboard). Its interface is **Apple-inspired and clean**: system sans typography (SF Pro, Segoe UI Variable, or the system UI font), tabular figures, a single orange accent, rounded panels with soft shadows in Paper and stepped surfaces with hairline borders in Stone, and calm motion that respects `prefers-reduced-motion`.

Two themes ship: **Stone** (dark) and **Paper** (light), switchable in the sidebar and remembered across pages. The screenshots above show both.

## How it works

```text
OpenCode SQLite (read-only)        sidecar cache              dashboard
~/.local/share/opencode/opencode.db ──> .data/usage.db ──> localhost:4321
                                   incremental rowid cursor
```

- **No network (one optional setup download).** The app makes no outbound request — no telemetry, analytics, fonts, or CDN. The only exception is accurate CPU temperature: the first setup downloads LibreHardwareMonitor v0.9.6 and the signed PawnIO 2.2.0 installer once from GitHub releases and installs the PawnIO driver locally. `start.cmd` runs that setup automatically when starting a new server; skip it with `start.cmd no-admin` or by declining the UAC prompt.
- **Live CPU temperature.** The System page reads `.data/cpu-temp.json` when present (written about once a second by the hidden elevated LibreHardwareMonitor helper, which needs the signed PawnIO driver installed automatically by `start.cmd` or manually by `enable-cpu-temp.cmd`); otherwise Windows falls back to the coarse ACPI thermal-zone reading and the page footnote shows the hint. The helper stops itself after 24 hours; the next `start.cmd` run (without `no-admin`) sets it up again, so the UAC prompt can reappear once per reboot / 24-hour helper lifetime. Linux reads hwmon/sysfs; macOS has no CPU temperature source.
- **2-second live polling.** The browser refreshes `/api/stats` while the tab is visible.
- **In-memory System history.** The System page keeps about 10 minutes of chart history (240 samples at the 2.5-second poll, about 60 KB) in server memory only. Nothing is written to disk, it resets when the server restarts, and it grows only while the System page is being polled.
- **4-second first backfill.** The initial scan of a typical history takes about 4 seconds; after that, an incremental rowid cursor reads only new rows.

## Pricing

Rates are USD per 1M tokens, and reasoning tokens are billed at the output rate. Two cards show the same usage two ways:

| Mode | Behavior |
| --- | --- |
| **Estimated** | The default. Built-in rates price known models; unmatched models use the configurable fallback rate. |
| **Metered** | Prices only models a provider actually bills; everything else is `$0`. Useful for checking free-tier usage against an invoice. |

Built-in rates cover the models the dashboard knows about. To correct or add a rate, copy `pricing.local.example.json` to `pricing.local.json` (git-ignored):

```json
{
  "fallback": { "label": "My provider", "input": 0.5, "output": 1.5, "cacheRead": 0.05 },
  "models": {
    "provider/model-id": { "input": 1, "output": 2, "cacheRead": 0.1 }
  }
}
```

`models` entries win over built-in rules and match model ids case-insensitively; `fallback` replaces the Estimated card's unmatched-model rate and label. The file is re-read when it changes, so no restart is needed.

**Every figure is an estimate, not an invoice.** OpenCode persists only completed assistant messages, so retries, title generation, compaction, and aborted streams never reach the dashboard. Provider invoices, plan terms, and taxes are authoritative.

<a name="privacy"></a>
## Privacy

Everything stays on your machine — and is reachable from your local Wi-Fi by default, because the start scripts run in network mode (`start.cmd local` / `./start.sh local` limits it to this PC). The source database is opened read-only (`pragma query_only = 1`), and the cache stores token counts and session metadata — never prompts, message text, code, or tool output. There is no telemetry and no outbound request, except the initial LibreHardwareMonitor and PawnIO installer downloads from GitHub releases (downloaded and installed once) and the local PawnIO driver install when `start.cmd` sets up accurate CPU temperature (by default when starting a new server, unless skipped with `no-admin` or declined). Read the full note in [docs/PRIVACY.md](docs/PRIVACY.md).

Local and git-ignored:

- `.data/` — the sidecar usage cache, plus `.data/cpu-temp.json`, `.data/cpu-temp-helper.log`, `.data/cpu-temp-helper.pid`, and `.data/lhm/` (the LibreHardwareMonitor helper and PawnIO installer) when accurate CPU temperature is enabled.
- `pricing.local.json` — your own rates.
- `.env*` (except `.env.example`), `.shots/`, logs, and `*.tsbuildinfo`.

## Configuration

The database is auto-detected at `~/.local/share/opencode/opencode.db`, or `%LOCALAPPDATA%\opencode\opencode.db` on Windows when that path is missing. Copy `.env.example` to `.env.local` to override anything; Next.js loads that file automatically.

| Variable | Default | Purpose |
| --- | --- | --- |
| `OPENCODE_DB` | Auto-detected | Absolute path to OpenCode's SQLite database. |
| `TZ_OFFSET_MINUTES` | Machine offset | Minutes east of UTC used to bucket days and hours. |
| `TZ_LABEL` | `LOCAL` | Short label displayed beside the clock. |
| `NEXT_DEV_INDICATORS` | off | Set to 1 to show the Next.js dev-tools bubble. |
| `DASHBOARD_NETWORK` | off (manual `pnpm dev`) | Set to 1 to allow LAN origins in dev; a manual network run also needs `-H 0.0.0.0`. The start scripts set it automatically in network mode (their default); cleared by `start.cmd local` / `./start.sh local`. `pnpm dev` is localhost-only. |
| Port | `4321` | `pnpm exec next dev -p 4322 -H 127.0.0.1` (or `pnpm dev -- -p 4322`) to use another port; add `-H 0.0.0.0` with `DASHBOARD_NETWORK=1` for LAN access. |
| `.data/cpu-temp.json` | Windows ACPI fallback | Accurate CPU package temperature source, written ~1/s by the elevated helper that `start.cmd` sets up automatically via `enable-cpu-temp.cmd` when starting a new server (skip with `start.cmd no-admin`; uses `.data/lhm/` and the signed PawnIO driver; log/PID in `.data/cpu-temp-helper.log`/`.data/cpu-temp-helper.pid`); missing or stale after reboot or the helper's 24-hour exit until `start.cmd` or `enable-cpu-temp.cmd` runs again. |

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| CPU temp shows ~27°C / ACPI thermal zone, or is null | Windows is using the coarse ACPI thermal-zone reading (or has no reading yet). Plain `start.cmd` (and `start.cmd local`) sets accurate CPU temperature up automatically when starting a new server and asks for UAC when the helper is not active (once per reboot / 24-hour helper lifetime) — approve the prompt. If the dashboard is already running, the start scripts skip the helper setup; run `enable-cpu-temp.cmd` or `start.cmd admin` to enable it without restarting (add `local` if you also want localhost only); if you started with `start.cmd no-admin`, the helper was skipped. The System page footnote shows this hint automatically. If setup exits 1 with no sensor values after ~60 seconds, check the log tail it prints and `.data/cpu-temp-helper.log` for download, signature/hash, or driver errors. If the PawnIO installer returns 3010 and asks for a reboot, restart the PC, then run `start.cmd` or `enable-cpu-temp.cmd` again. The helper must be re-enabled after every reboot and self-exits after 24 hours; the next `start.cmd` run (without `no-admin`) sets it up again. |
| Database not found | Confirm OpenCode has created `opencode.db`, or set `OPENCODE_DB` to its absolute path. The dashboard never creates, migrates, or repairs it. |
| Port 4321 is busy | If 4321 is already serving this dashboard, `start.cmd` and `./start.sh` print the URLs, open the browser, and exit instead of starting a second copy. In network mode, if that running copy only answers on localhost, they print a warning — stop it and run `start.cmd` again for phone access. If another app holds 4321, they offer to start on 4322 — answer `Y` and open <http://localhost:4322>. For a manual run, use `pnpm exec next dev -p 4322 -H 127.0.0.1`. |
| Phone cannot connect | Check that you started in network mode (plain `start.cmd` / `./start.sh` defaults to it; `local` disables it), that the phone is on the same Wi-Fi, that Windows Firewall (or your OS firewall) allows Node on a **Private** network, and that your router/AP does not isolate clients. Open the exact `http://<ip>:<port>` URL the script printed, including the port (4322 when 4321 was busy). The printed list skips likely-virtual adapters (Hyper-V/WSL/Docker/VPN); if it skips the adapter you need, start with `DASHBOARD_NETWORK=1 pnpm exec next dev -p 4321 -H 0.0.0.0` and open `http://<ip>:<port>` yourself. If the dashboard was already running from a `local` start, stop it and run `start.cmd` again. |
| Data looks stale or the cache is corrupt | Stop the server, delete `.data/usage.db` and its `-wal`/`-shm` siblings, then start again or run `pnpm backfill`. |
| `node:sqlite` is unavailable | Node is older than 24 or built without SQLite. Install Node 24+, then check with `node -e "require('node:sqlite')"`. |
| Unknown models show `$0` | In Metered mode that is expected. Add a `models` entry in `pricing.local.json`, or switch to Estimated so unmatched models use the fallback rate. |
| First load is slow or totals are zero | The first request is backfilling; wait a few seconds and reload. If totals stay zero, check the database path and that the file holds completed assistant messages. |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Bug reports and pull requests are welcome — run `pnpm typecheck` and `pnpm build` before opening a PR. Please do not include personal data, prompts, session titles, or real spend figures in issues, screenshots, or commits.

## License

[MIT](LICENSE) © 2026 OCD (OpenCode Usage Dashboard) contributors.
