'use client';

import { useEffect } from 'react';

/**
 * Registers the service worker that serves /offline.html when the dashboard
 * server cannot be reached. Registration only works on secure contexts
 * (localhost or HTTPS); on a plain-HTTP LAN address the browser skips it and
 * the dashboard works unchanged without it.
 */
export function ServiceWorkerRegister() {
  useEffect(() => {
    if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
    try {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
    } catch {
      // Registration is best-effort: never let it break the dashboard.
    }
  }, []);

  return null;
}
