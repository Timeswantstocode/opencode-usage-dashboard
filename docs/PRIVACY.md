# Privacy

The dashboard reads the local OpenCode data on the machine it runs on. It is
a single-user tool: no account, no upload, no telemetry.

## What the app reads

- The user's own OpenCode SQLite database, read-only. Nothing is ever written
  back to it.

## What is cached

- `.data/usage.db`, a sidecar SQLite cache derived from that database. It
  holds token counts and session metadata (project, model, timestamps, cost)
  so pages load without touching the source database on every request.
- `.data/cpu-temp.json`, plus `.data/lhm/`, `.data/cpu-temp-helper.log`, and
  `.data/cpu-temp-helper.pid`, when accurate CPU temperature is enabled on
  Windows: the downloaded LibreHardwareMonitor and PawnIO installer, the
  elevated helper's log, and its PID file.

## Network

The app makes no outbound request - no telemetry, analytics, fonts, or CDN.
The only exception is the accurate CPU temperature setup, which `start.cmd`
runs automatically by default when it starts a new server (skip it with
`start.cmd no-admin` or by declining the UAC prompt; you can also run
`enable-cpu-temp.cmd` or `start.cmd admin` yourself). On first setup it
downloads LibreHardwareMonitor v0.9.6 and the official signed PawnIO 2.2.0
driver installer once from GitHub releases, verifies the installer's
Authenticode signature and SHA-256 hash, and installs the PawnIO driver
locally. The helper must be set up again after each reboot and self-exits
after 24 hours, so the UAC prompt can reappear once per reboot / 24-hour
helper lifetime. Admin elevation is used only for that driver install and
the CPU sensor (MSR) reading; the dashboard server itself stays unprivileged.

When started with the start scripts, the dashboard listens on the local
network by default so a phone on the same Wi-Fi can reach it;
`start.cmd local` / `./start.sh local` binds to localhost (`127.0.0.1`)
only. Nothing is sent outbound in either mode.

## What stays local and is ignored by git

- `.env*` (except `.env.example`)
- `pricing.local.json` — local price overrides for the user's own models
- `.data/` — the usage cache, CPU temperature helper files and downloads
- `.shots/` — local screenshots
- `*.log`, `dev.log`, `logs/`
- `*.tsbuildinfo` — build information

## What is never collected

- Prompts, code, or message bodies
- Provider API keys or any other credential
- Invoices or billing documents

The cache stores counts and identifiers, never conversation text.

## What is safe to commit

- Source code and `docs/`
- `.env.example`
- `pricing.local.example.json`

## Running the guard

```
pnpm check:privacy
node scripts/check-personal.mjs --staged
```

The first command checks every tracked file. The second checks only what is
staged, for a pre-commit hook. On failure both exit non-zero and print every
offending path, with the line number when the finding is inside a file.
