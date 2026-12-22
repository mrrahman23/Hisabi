import { type RefObject, useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';

export const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

// typed as always present, but older browsers (Firefox before 144) lack it: check at runtime
const startVT = (cb: () => void): ViewTransition | null =>
  typeof document.startViewTransition === 'function' && !reducedMotion() ? document.startViewTransition(cb) : null;

/**
 * Run a React state change as a view transition (old and new page snapshots cross over).
 * Falls back to a plain update where the browser has no View Transitions or the user asks for less motion.
 */
export function viewTransition(update: () => void, opts: { className?: string; onReady?: () => void } = {}) {
  const root = document.documentElement;
  const vt = startVT(() => flushSync(update));
  if (!vt) { update(); return; }
  if (opts.className) root.classList.add(opts.className);
  vt.ready.then(() => opts.onReady?.()).catch(() => {});
  vt.finished.finally(() => opts.className && root.classList.remove(opts.className));
}

/** Theme change revealed as a circle growing out of the control that was pressed. */
export function circularReveal(update: () => void, from: Element | null | undefined) {
  if (!from) return viewTransition(update);
  const r = from.getBoundingClientRect();
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  viewTransition(update, {
    className: 'vt-theme',
    onReady: () => {
      document.documentElement.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        { duration: 600, easing: 'cubic-bezier(.65,0,.35,1)', pseudoElement: '::view-transition-new(root)' },
      );
    },
  });
}

/* ---------- sliding pill ---------- */

type Edges = { t: number; r: number; b: number; l: number };
const easeOut = (x: number) => 1 - (1 - x) ** 3;
const easeInOut = (x: number) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2);

/**
 * One highlight that slides between the items of a track instead of jumping.
 * The pill is a full-size layer inside the track, cut down to the active item with clip-path inset(),
 * so only its edges move. The edge heading toward the new item leads (fast); the one leaving trails (slower),
 * which gives the slight stretch. The active item is the descendant matching `selector`.
 * `key` changes when the active item may have moved (route, collapsed state, choice).
 */
export function useSlidingPill(track: RefObject<HTMLElement | null>, pill: RefObject<HTMLElement | null>, key: unknown, selector = '[aria-current="page"]') {
  const shown = useRef<Edges | null>(null); // where the pill is drawn right now
  const size = useRef(''); // the track's size when last placed
  const raf = useRef(0);

  useLayoutEffect(() => {
    const t = track.current, p = pill.current;
    if (!t || !p) return;
    const radius = getComputedStyle(p).getPropertyValue('--pill-radius') || '18px';
    const paint = (e: Edges) => { p.style.clipPath = `inset(${e.t}px ${e.r}px ${e.b}px ${e.l}px round ${radius})`; };
    const measure = (): Edges | null => {
      const a = t.querySelector<HTMLElement>(selector);
      if (!a || !a.offsetParent) return null;
      const tr = t.getBoundingClientRect(), ar = a.getBoundingClientRect();
      const top = ar.top - tr.top + t.scrollTop, left = ar.left - tr.left + t.scrollLeft;
      return { t: top, l: left, b: t.scrollHeight - top - ar.height, r: t.scrollWidth - left - ar.width };
    };
    const place = (animate: boolean) => {
      cancelAnimationFrame(raf.current);
      const to = measure();
      if (!to) { p.style.opacity = '0'; shown.current = null; return; }
      const from = shown.current;
      p.style.opacity = '1';
      if (!animate || !from || reducedMotion()) { shown.current = to; paint(to); return; }
      const vertical = Math.abs(to.t - from.t) > Math.abs(to.l - from.l);
      const forward = vertical ? to.t > from.t : to.l > from.l;
      // the edge that heads toward the target leads; the opposite edge trails; the cross axis settles between
      const lead: keyof Edges = vertical ? (forward ? 'b' : 't') : forward ? 'r' : 'l';
      const trail: keyof Edges = vertical ? (forward ? 't' : 'b') : forward ? 'l' : 'r';
      const dur: Record<keyof Edges, number> = { t: 450, r: 450, b: 450, l: 450 };
      dur[lead] = 340; dur[trail] = 540;
      const ease: Record<keyof Edges, (x: number) => number> = { t: easeInOut, r: easeInOut, b: easeInOut, l: easeInOut };
      ease[lead] = easeOut;
      const start = performance.now();
      const step = (now: number) => {
        const e = {} as Edges;
        let done = true;
        for (const k of ['t', 'r', 'b', 'l'] as const) {
          const x = Math.min(1, (now - start) / dur[k]);
          if (x < 1) done = false;
          e[k] = from[k] + (to[k] - from[k]) * ease[k](x);
        }
        shown.current = e;
        paint(e);
        if (!done) raf.current = requestAnimationFrame(step);
      };
      raf.current = requestAnimationFrame(step);
    };
    // slide when the choice changed; jump when the track itself changed size (e.g. the rail collapsing)
    const now = `${t.clientWidth}x${t.clientHeight}`;
    place(size.current === '' || size.current === now);
    size.current = now;
    // size changes (collapse, window resize, fonts arriving) re-place without animating
    // (an observer also reports once on start; skip that, or it would cut the slide that just began)
    let first = true;
    const ro = new ResizeObserver(() => {
      if (first) { first = false; return; }
      size.current = `${t.clientWidth}x${t.clientHeight}`;
      place(false);
    });
    ro.observe(t);
    return () => { ro.disconnect(); cancelAnimationFrame(raf.current); };
  }, [track, pill, key, selector]);
}

/* ---------- page entrance ---------- */

/** How each kind of element rises in: distance, start scale, duration, gap between siblings (ms). */
const RISE = {
  card: { y: 26, s: 0.985, d: 780, gap: 70 },
  item: { y: 12, s: 1, d: 520, gap: 45 },
  row: { y: 8, s: 1, d: 420, gap: 26 },
} as const;
type RiseKind = keyof typeof RISE;
const ROW_CAP = 14; // rows past this just appear: a long table should not take seconds to settle

/**
 * Choreographs a page as it opens: every element marked data-enter="card" | "item" | "row" fades up, staggered.
 * Works for content that arrives late (data loading) too, as long as it lands within two seconds of navigating;
 * later changes (filters, paging) appear without fuss. Nothing runs with reduced motion.
 */
export function useEntrance(root: RefObject<HTMLElement | null>, key: unknown) {
  const until = useRef(0);
  useLayoutEffect(() => { until.current = performance.now() + 2000; }, [key]);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const collect = (n: Node): HTMLElement[] =>
      n instanceof HTMLElement ? [...(n.matches('[data-enter]') ? [n] : []), ...n.querySelectorAll<HTMLElement>('[data-enter]')] : [];
    const run = (nodes: HTMLElement[]) => {
      if (!nodes.length || reducedMotion() || performance.now() > until.current) return;
      const count: Record<RiseKind, number> = { card: 0, item: 0, row: 0 };
      for (const n of nodes) {
        const kind = n.dataset.enter as RiseKind;
        const c = RISE[kind];
        if (!c || n.closest('[data-enter-done]')) continue;
        const i = count[kind]++;
        if (kind === 'row' && i >= ROW_CAP) continue;
        n.animate(
          [{ opacity: 0, transform: `translateY(${c.y}px) scale(${c.s})` }, { opacity: 1, transform: 'none' }],
          { duration: c.d, delay: Math.min(i * c.gap, 420), easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' },
        );
      }
    };
    const mo = new MutationObserver((recs) => run(recs.flatMap((r) => [...r.addedNodes].flatMap(collect))));
    mo.observe(el, { childList: true, subtree: true });
    run(collect(el)); // what is already there on first load
    return () => mo.disconnect();
  }, [root]);
}

/* ---------- counting numbers ---------- */

/**
 * Animate a formatted number from `from` to the value in `text`, keeping its look: grouping style
 * (1,234,567 or lakh-crore 12,34,567), decimals and sign. Writes straight to the element, then
 * leaves exactly `text` behind. Returns false when `text` isn't a plain number (nothing to do).
 */
export function countTo(el: HTMLElement, text: string, from = 0, duration = 1100): (() => void) | false {
  const m = /^(-?)([\d,]+)(?:\.(\d+))?$/.exec(text.trim());
  if (!m || reducedMotion()) return false;
  const [, sign, int, frac = ''] = m;
  const target = Number(`${int!.replace(/,/g, '')}${frac ? `.${frac}` : ''}`);
  if (!Number.isFinite(target) || target === from) return false;
  const groups = int!.split(',');
  const lakh = groups.length > 2 && groups.slice(1, -1).every((g) => g.length === 2);
  const nf = new Intl.NumberFormat(lakh ? 'en-IN' : 'en-US', { minimumFractionDigits: frac.length, maximumFractionDigits: frac.length, useGrouping: groups.length > 1 || target >= 1000 });
  const start = performance.now();
  let raf = 0;
  const step = (now: number) => {
    const x = Math.min(1, (now - start) / duration);
    const v = from + (target - from) * easeOut(x);
    el.textContent = x < 1 ? `${sign}${nf.format(v)}` : text;
    if (x < 1) raf = requestAnimationFrame(step);
  };
  raf = requestAnimationFrame(step);
  return () => { cancelAnimationFrame(raf); el.textContent = text; };
}
