import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { ServiceWorkerRegister } from '@/components/ServiceWorkerRegister';
import { TooltipLayer } from '@/components/ui/TooltipLayer';
import { ViewportKeeper } from '@/components/ViewportKeeper';
import './globals.css';

export const metadata: Metadata = {
  title: 'opencode. — Usage Dashboard',
  description: 'Local usage, token and cost dashboard for OpenCode sessions.',
  applicationName: 'OpenCode Usage Dashboard',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'OpenCode',
  },
  icons: {
    icon: [{ url: '/icon.ico', type: 'image/x-icon' }],
    apple: '/apple-touch-icon.png',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: [
    { media: '(prefers-color-scheme: dark)', color: '#0a0a0a' },
    { media: '(prefers-color-scheme: light)', color: '#faf9f6' },
  ],
  colorScheme: 'dark light',
};

/**
 * Runs in <head> before the first paint: apply the saved theme, or follow the
 * OS preference on a first visit. `stone` is the server-rendered default.
 */
const THEME_SCRIPT = `(function(){try{var saved=localStorage.getItem('ocd-theme');var theme=saved==='paper'||saved==='stone'?saved:(window.matchMedia&&window.matchMedia('(prefers-color-scheme: light)').matches?'paper':'stone');document.documentElement.setAttribute('data-theme',theme)}catch(e){}})()`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="stone" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>{children}<ViewportKeeper /><TooltipLayer /><ServiceWorkerRegister /></body>
    </html>
  );
}
