'use client';

import { useEffect, useRef, useState } from 'react';
import styles from './TooltipLayer.module.css';

/** Distance between the anchor and the panel. */
const GAP = 8;
/** Keep the panel this far inside the viewport on every side. */
const MARGIN = 8;
/** Tapping inside these performs an action (opens a drawer, follows a link), so no tap tip. */
const INTERACTIVE =
  'button, a, [role="button"], [aria-haspopup="dialog"], tr[tabindex], [role="dialog"]';

type Tip = {
  element: HTMLElement;
  /** Optional serif heading line. */
  title: string | null;
  /** Plain body text; `\n` splits lines. */
  body: string;
};

type Position = { left: number; top: number };

/**
 * One hover layer for the whole dashboard, replacing the native `title`
 * tooltip. Any element carrying `data-tip` (plus optional `data-tip-title`)
 * shows the panel above itself, flipping below when the top would clip and
 * clamping horizontally to the viewport. Delegated listeners mean components
 * stay plain markup and the panel never steals focus or pointer events.
 */
export function TooltipLayer() {
  const [tip, setTip] = useState<Tip | null>(null);
  const [position, setPosition] = useState<Position | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active: HTMLElement | null = null;
    /** A click's own focus should not re-open the panel pointerdown just hid. */
    let pointerDownAt = 0;
    let pointerDownType = '';
    /** True while the current tip was opened by touch; it persists until dismissed. */
    let touchTip = false;
    /** A touch that scrolled is not a tap, so pointerup must not open a tip. */
    let touchScrolled = false;

    const resolve = (target: EventTarget | null): HTMLElement | null => {
      if (!(target instanceof Element)) return null;
      const element = target.closest<HTMLElement>('[data-tip]');
      return element && element.getAttribute('data-tip') ? element : null;
    };

    const show = (element: HTMLElement, byTouch = false): void => {
      touchTip = byTouch;
      if (active === element) return;
      active = element;
      setPosition(null);
      setTip({
        element,
        title: element.getAttribute('data-tip-title'),
        body: element.getAttribute('data-tip') ?? '',
      });
    };

    const hide = (): void => {
      touchTip = false;
      if (active === null) return;
      active = null;
      setTip(null);
      setPosition(null);
    };

    const onPointerOver = (event: PointerEvent): void => {
      if (event.pointerType === 'touch') return;
      const element = resolve(event.target);
      if (element) show(element);
    };

    const onPointerOut = (event: PointerEvent): void => {
      // Touch pointers leave the element right after pointerup; a tap-opened
      // tip stays until the next tap elsewhere, Escape or scroll.
      if (event.pointerType === 'touch') return;
      const element = resolve(event.target);
      if (!element || element !== active) return;
      // Moving between children of the same anchor keeps the panel up.
      if (resolve(event.relatedTarget) === element) return;
      hide();
    };

    /** Tapping `[data-tip]` shows its panel; tapping the same anchor keeps it. */
    const onPointerUp = (event: PointerEvent): void => {
      if (event.pointerType !== 'touch' || touchScrolled) return;
      const element = resolve(event.target);
      if (!element || element.closest(INTERACTIVE)) return;
      // A dialog already on screen owns the tap; never float a tip over it.
      if (document.querySelector('[role="dialog"]')) return;
      show(element, true);
    };

    const onFocusIn = (event: FocusEvent): void => {
      // A drawer or popover opening (and taking focus) dismisses any open tip.
      if (event.target instanceof Element && event.target.closest('[role="dialog"]')) {
        hide();
        return;
      }
      const fromPointer = Date.now() - pointerDownAt < 250;
      if (fromPointer && pointerDownType !== 'touch') return;
      const element = resolve(event.target);
      if (element) show(element, fromPointer && pointerDownType === 'touch');
    };

    const onFocusOut = (event: FocusEvent): void => {
      if (touchTip) return;
      const element = resolve(event.target);
      if (element && element === active) hide();
    };

    const onPointerDown = (event: PointerEvent): void => {
      pointerDownAt = Date.now();
      pointerDownType = event.pointerType;
      touchScrolled = false;
      // Tapping the anchor that already shows a touch tip keeps it open;
      // any other press dismisses it (and mouse presses hide as before).
      if (touchTip && active !== null && resolve(event.target) === active) return;
      hide();
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') hide();
    };

    const onScroll = (): void => {
      touchScrolled = true;
      hide();
    };
    const onResize = (): void => hide();
    // A tap can open a drawer after pointerup; drop the touch tip it left behind.
    const onClick = (): void => {
      if (touchTip && document.querySelector('[role="dialog"]')) hide();
    };

    document.addEventListener('pointerover', onPointerOver);
    document.addEventListener('pointerout', onPointerOut);
    document.addEventListener('pointerup', onPointerUp);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('click', onClick);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);

    return () => {
      document.removeEventListener('pointerover', onPointerOver);
      document.removeEventListener('pointerout', onPointerOut);
      document.removeEventListener('pointerup', onPointerUp);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('click', onClick);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  // Measuring needs the panel in the DOM, so the first paint is hidden at 0,0
  // and the placement lands on the next frame.
  useEffect(() => {
    if (!tip) return;
    if (!tip.element.isConnected) {
      setTip(null);
      return;
    }

    const anchor = tip.element.getBoundingClientRect();
    const panel = panelRef.current;
    if (!panel) return;

    const width = panel.offsetWidth;
    const height = panel.offsetHeight;
    const viewportWidth = document.documentElement.clientWidth;
    const viewportHeight = window.innerHeight;

    const maxLeft = Math.max(MARGIN, viewportWidth - width - MARGIN);
    const left = Math.min(Math.max(anchor.left + anchor.width / 2 - width / 2, MARGIN), maxLeft);

    let top = anchor.top - height - GAP;
    if (top < MARGIN) top = anchor.bottom + GAP;
    if (top + height > viewportHeight - MARGIN) {
      top = Math.max(MARGIN, viewportHeight - height - MARGIN);
    }

    setPosition({ left, top });
  }, [tip]);

  if (!tip) return null;

  return (
    <div
      ref={panelRef}
      className={styles.panel}
      role="tooltip"
      style={{
        left: position ? `${position.left}px` : 0,
        top: position ? `${position.top}px` : 0,
        visibility: position ? 'visible' : 'hidden',
      }}
    >
      {tip.title ? <div className={styles.title}>{tip.title}</div> : null}
      <div className={styles.body}>{tip.body}</div>
    </div>
  );
}
