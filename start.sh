#!/bin/sh
set -eu

cd "$(dirname "$0")"

echo "=========================================="
echo "  OpenCode Usage Dashboard"
echo "=========================================="
echo

NETWORK=1

usage() {
  echo "Usage: ./start.sh [local]"
  echo "  No argument  Start on your local network (phone on the same Wi-Fi) (default)."
  echo "  local        Only allow this PC (localhost)."
  echo "  network      Same as the default (kept for compatibility)."
  echo "  Accurate CPU temperature setup is Windows-only (handled by start.cmd;"
  echo "  Linux reads hwmon, macOS has no CPU temperature source)."
}

if [ "$#" -gt 1 ]; then
  usage
  exit 1
fi
case "${1:-}" in
  "") ;;
  local|--local) NETWORK=0 ;;
  network|--network) NETWORK=1 ;;
  *)
    usage
    exit 1
    ;;
esac

if [ "$NETWORK" = "1" ]; then
  export DASHBOARD_NETWORK=1
else
  unset DASHBOARD_NETWORK
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js was not found on PATH."
  echo "Install Node 24 or newer from https://nodejs.org and run this script again."
  exit 1
fi

NODE_VERSION="$(node --version)"
NODE_MAJOR="$(printf '%s' "$NODE_VERSION" | sed 's/^v//' | cut -d. -f1)"
case "$NODE_MAJOR" in
  ''|*[!0-9]*) NODE_MAJOR=0 ;;
esac
if [ "$NODE_MAJOR" -lt 24 ]; then
  echo "Node 24 or newer is required. Found $NODE_VERSION."
  echo "Install a newer Node.js and run this script again."
  exit 1
fi
echo "Node $NODE_VERSION found."

if command -v pnpm >/dev/null 2>&1; then
  INSTALL="pnpm install --silent"
  RUN="pnpm exec next dev"
else
  echo "pnpm was not found on PATH. Falling back to npm."
  INSTALL="npm install --silent --no-package-lock"
  RUN="npx next dev"
fi

if [ ! -d node_modules ]; then
  echo "Installing dependencies. This can take a minute..."
  $INSTALL
  echo "Dependencies installed."
  echo
fi

# Returns 0 when lsof or nc is available to probe a port.
have_probe() {
  if command -v lsof >/dev/null 2>&1; then
    return 0
  fi
  if command -v nc >/dev/null 2>&1; then
    return 0
  fi
  return 1
}

# Returns 0 when something is listening on the given port, 1 when it is free
# or when no probe is available (the runtime error then drives the retry).
port_busy() {
  if command -v lsof >/dev/null 2>&1; then
    if lsof -i ":$1" -sTCP:LISTEN >/dev/null 2>&1; then
      return 0
    fi
    return 1
  fi
  if command -v nc >/dev/null 2>&1; then
    if nc -z localhost "$1" >/dev/null 2>&1; then
      return 0
    fi
    return 1
  fi
  return 1
}

# Asks once. Returns 0 to switch to 4322, 1 to cancel.
ask_for_alt_port() {
  echo
  echo "Port 4321 is already in use."
  printf 'Start on 4322 instead? [Y/N] '
  read -r answer || answer=""
  case "$answer" in
    [yY]) return 0 ;;
    *) echo "Cancelled."; return 1 ;;
  esac
}

# Prints the LAN URLs to open on a phone (network mode only).
print_lan_urls() {
  echo
  echo "On your phone on the same Wi-Fi, open one of these:"
  LAN_IPS="$(node -e 'const o=require("os");const v=/vEthernet|WSL|Docker|VirtualBox|VMware|Tailscale|Hyper-V|Loopback|Bluetooth|ZeroTier|WireGuard|^tun|^tap|Npcap/i;const a=[];for(const [n,ls] of Object.entries(o.networkInterfaces()))for(const l of ls||[])if(l.family==="IPv4"&&!l.internal&&!l.address.startsWith("169.254."))a.push([n,l.address]);const r=a.filter(x=>!v.test(x[0]));for(const [n,ip] of (r.length?r:a))console.log(n+"|"+ip)')"
  if [ -n "$LAN_IPS" ]; then
    printf '%s\n' "$LAN_IPS" | while IFS='|' read -r iface ip; do
      echo "  Network: http://$ip:$PORT  ($iface)"
    done
  else
    echo "  No LAN IPv4 address found. Check your Wi-Fi connection."
  fi
}

# Opens $1 in the default browser when a launcher is available.
open_browser() {
  if command -v open >/dev/null 2>&1; then
    open "$1"
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$1"
  elif command -v start >/dev/null 2>&1; then
    start "$1"
  fi
}

# Returns 0 when port 4321 is serving this dashboard.
is_dashboard_running() {
  node -e '(async()=>{try{const r=await fetch("http://127.0.0.1:4321/manifest.webmanifest",{signal:AbortSignal.timeout(6000)});if(r.ok){const j=await r.json();if(j&&j.name==="OpenCode Usage Dashboard")process.exit(0)}}catch(e){}try{const r=await fetch("http://127.0.0.1:4321/",{signal:AbortSignal.timeout(6000)});if(r.ok){const t=await r.text();if(/opencode\. \u2014 Usage Dashboard/.test(t))process.exit(0)}}catch(e){}process.exit(1)})()' >/dev/null 2>&1
}

# Returns 0 when the dashboard answers on the first LAN IPv4 (or no LAN IPv4 exists), 1 otherwise.
lan_reachable() {
  node -e 'const o=require("os");const v=/vEthernet|WSL|Docker|VirtualBox|VMware|Tailscale|Hyper-V|Loopback|Bluetooth|ZeroTier|WireGuard|^tun|^tap|Npcap/i;const a=[];for(const [n,ls] of Object.entries(o.networkInterfaces()))for(const l of ls||[])if(l.family==="IPv4"&&!l.internal&&!l.address.startsWith("169.254."))a.push([n,l.address]);const r=a.filter(x=>!v.test(x[0]));const ip=(r.length?r:a)[0];if(!ip)process.exit(0);fetch("http://"+ip[1]+":4321/manifest.webmanifest",{signal:AbortSignal.timeout(2500)}).then(res=>res.json().then(j=>process.exit(res.ok&&j&&j.name==="OpenCode Usage Dashboard"?0:1))).catch(()=>process.exit(1))' >/dev/null 2>&1
}

# Starts the dev server on $PORT and opens the browser a few seconds later.
serve() {
  echo "Starting the dashboard on http://localhost:$PORT"
  if [ "$NETWORK" = "1" ]; then
    print_lan_urls
  fi
  echo "The browser opens in a few seconds. Press Ctrl+C to stop."
  echo
  (
    sleep 3
    open_browser "http://localhost:$PORT"
  ) >/dev/null 2>&1 &
  if [ "$NETWORK" = "1" ]; then
    $RUN -p "$PORT" -H 0.0.0.0
  else
    $RUN -p "$PORT" -H 127.0.0.1
  fi
}

PORT=4321

if is_dashboard_running; then
  echo "Dashboard is already running."
  if [ "$NETWORK" = "1" ]; then
    print_lan_urls
    if ! lan_reachable; then
      echo "Warning: the running dashboard only answers on localhost (it may have been started with local or an older script). Stop it, then run ./start.sh again for phone access."
    fi
  fi
  echo "Opening http://localhost:$PORT in your browser."
  open_browser "http://localhost:$PORT" >/dev/null 2>&1 || true
  exit 0
fi

if port_busy "$PORT"; then
  if ask_for_alt_port; then
    PORT=4322
  else
    exit 0
  fi
fi

if serve; then
  exit 0
fi

# A busy port can also surface only after next dev returns; offer 4322 once.
if [ "$PORT" = "4321" ] && { ! have_probe || port_busy 4321; }; then
  if ask_for_alt_port; then
    PORT=4322
  else
    exit 0
  fi
  if serve; then
    exit 0
  fi
fi

echo
echo "The dev server stopped with an error."
echo "If port 4321 is busy, run: pnpm exec next dev -p 4322 -H 127.0.0.1"
exit 1
