'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type * as React from 'react';

export type SectionId =
  | 'overview'
  | 'trends'
  | 'forecast'
  | 'projects'
  | 'models'
  | 'sessions'
  | 'tools'
  | 'records'
  | 'system';

export type Theme = 'stone' | 'paper';

/** Nav order doubles as the 1–9 keyboard shortcut order. */
export const SECTIONS: ReadonlyArray<{ id: SectionId; label: string; href: string }> = [
  { id: 'overview', label: 'Overview', href: '/' },
  { id: 'trends', label: 'Trends', href: '/trends' },
  { id: 'forecast', label: 'Forecast', href: '/forecast' },
  { id: 'projects', label: 'Projects', href: '/projects' },
  { id: 'models', label: 'Models', href: '/models' },
  { id: 'sessions', label: 'Sessions', href: '/sessions' },
  { id: 'tools', label: 'Tools', href: '/tools' },
  { id: 'records', label: 'Records', href: '/records' },
  { id: 'system', label: 'System', href: '/system' },
];

type ShellProps = {
  section: SectionId;
  theme: Theme;
  onSelectTheme: (theme: Theme) => void;
  title: string;
  subtitle: string;
  /** Range tabs, rate card select and live badge. Omit for sections without controls. */
  controls?: React.ReactNode;
  children: React.ReactNode;
};

/** Fixed sidebar + sticky top bar chrome. Presentational; state lives in DashboardView. */
export function Shell({
  section,
  theme,
  onSelectTheme,
  title,
  subtitle,
  controls,
  children,
}: ShellProps) {
  const navRef = useRef<HTMLElement>(null);
  const asideRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  // Close the mobile dropdown on Escape / outside press while it is open.
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (asideRef.current && !asideRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setMenuOpen(false);
      toggleRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  // Keyboard shortcut navigation changes section without a link click.
  useEffect(() => {
    setMenuOpen(false);
  }, [section]);

  // On the mobile scrollable nav row, keep the active section visible.
  useEffect(() => {
    const nav = navRef.current;
    const current = nav?.querySelector<HTMLElement>('.nav-item.is-active');
    if (!nav || !current || nav.scrollWidth <= nav.clientWidth) return;
    const navRect = nav.getBoundingClientRect();
    const itemRect = current.getBoundingClientRect();
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    nav.scrollTo({
      left: nav.scrollLeft + itemRect.left - navRect.left - (navRect.width - itemRect.width) / 2,
      behavior: reduce ? 'auto' : 'smooth',
    });
  }, [section]);

  return (
    <div className="app">
      <aside className="sidebar" ref={asideRef}>
        <div className="brand">
          <div className="brand-name">
            <img
              className="brand-mark"
              src="/icons/icon-192.png"
              alt=""
              aria-hidden="true"
              width={28}
              height={28}
            />
            OCD
          </div>
          <p className="brand-sub">Usage</p>
        </div>

        <button
          type="button"
          className="menu-toggle"
          ref={toggleRef}
          aria-label={menuOpen ? 'Close menu' : 'Open menu'}
          aria-expanded={menuOpen}
          aria-controls="mobile-menu"
          onClick={() => setMenuOpen((open) => !open)}
        >
          <span className="menu-icon" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
        </button>

        <div id="mobile-menu" className={menuOpen ? 'sidebar-menu is-open' : 'sidebar-menu'}>
          <nav className="nav" aria-label="Sections" ref={navRef}>
            {SECTIONS.map((item) => {
              const active = item.id === section;
              return (
                <Link
                  key={item.id}
                  className={active ? 'nav-item is-active' : 'nav-item'}
                  href={item.href}
                  prefetch={false}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => setMenuOpen(false)}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>

          <div className="sidebar-foot">
            <div className="sidebar-tools">
              <div className="theme-switch" role="group" aria-label="Theme">
                <button
                  type="button"
                  className="theme-opt theme-opt-stone"
                  aria-pressed={theme === 'stone'}
                  onClick={() => onSelectTheme('stone')}
                >
                  Stone
                </button>
                <button
                  type="button"
                  className="theme-opt theme-opt-paper"
                  aria-pressed={theme === 'paper'}
                  onClick={() => onSelectTheme('paper')}
                >
                  Paper
                </button>
              </div>
            </div>
            <a
              className="made-by"
              href="https://github.com/Timeswantstocode"
              target="_blank"
              rel="noreferrer noopener"
            >
              Made by @Timeswantstocode
            </a>
          </div>
        </div>
      </aside>

      <div className="app-main">
        <header className="topbar">
          <div className="topbar-title">
            <h1 className="page-title">{title}</h1>
            <p className="page-sub">{subtitle}</p>
          </div>
          {controls ? <div className="topbar-controls">{controls}</div> : null}
        </header>

        <main className="content">{children}</main>
      </div>
    </div>
  );
}
