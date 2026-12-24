import type { NextConfig } from 'next';
import * as os from 'node:os';

const showDevIndicators = process.env.NEXT_DEV_INDICATORS === '1';
const networkMode = process.env.DASHBOARD_NETWORK === '1';

// Next's dev server only trusts localhost and the hostname it started with.
// In network mode, allow the LAN IPs and this machine's hostnames too.
function getDevOrigins(): string[] | undefined {
  if (!networkMode) return undefined;
  const origins = new Set<string>();
  for (const list of Object.values(os.networkInterfaces())) {
    for (const addr of list ?? []) {
      if (addr.family === 'IPv4' && !addr.internal) origins.add(addr.address);
    }
  }
  const hostname = os.hostname().toLowerCase();
  origins.add(hostname);
  origins.add(`${hostname}.local`);
  return [...origins];
}

const nextConfig: NextConfig = {
  // The dashboard is a local-only tool: one Node process, one SQLite file.
  // Nothing here is meant to be deployed.
  //
  // Hidden by default; set NEXT_DEV_INDICATORS=1 to show the Next.js dev tools.
  devIndicators: showDevIndicators ? { position: 'bottom-left' } : false,
  allowedDevOrigins: getDevOrigins(),
  outputFileTracingRoot: process.cwd(),
  turbopack: {
    root: process.cwd(),
  },
};

export default nextConfig;
