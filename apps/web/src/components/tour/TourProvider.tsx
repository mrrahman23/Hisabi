import { createContext, type ReactNode, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSession, useUpdatePreferences } from '@/auth/session';
import { Button } from '@/components/ui';
import { cn } from '@/lib/utils';
import { enqueue, nextRequest, placeCard, type Placement, type Rect, type TourRequest } from './logic';

export interface TourStep {
  /** Value of a `data-tour="…"` attribute on the page. No target: a centred card. */
  target?: string;
  title: string;
  body: ReactNode;
  placement?: Placement;
}

interface Active { id: string; steps: TourStep[]; index: number }
interface TourCtx {
  seen: ReadonlySet<string>;
  register: (id: string, steps: { current: TourStep[] }) => () => void;
  request: (req: TourRequest) => void;
}
const Ctx = createContext<TourCtx | null>(null);

const WAIT_MS = 3000;
const PHONE = '(max-width: 639px)';
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The first element for a target that is actually on screen (several may match, e.g. desktop and phone variants). */
function findTarget(target: string): HTMLElement | null {
  for (const el of document.querySelectorAll<HTMLElement>(`[data-tour="${CSS.escape(target)}"]`)) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden') return el;
  }
  return null;
}

/** Wait (up to WAIT_MS) until the page shows at least one of the steps' targets, then keep the steps that can be shown. */
async function resolveSteps(steps: TourStep[]): Promise<TourStep[]> {
  const targets = steps.filter((s) => s.target);
  const deadline = Date.now() + WAIT_MS;
  while (targets.length && !targets.some((s) => findTarget(s.target!)) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
  }
  await new Promise((r) => requestAnimationFrame(r));
  return steps.filter((s) => !s.target || findTarget(s.target));
}

/**
 * Runs guided tours, one at a time. Mount once inside the session (AppShell). Pages declare tours
 * with `useTour`; which tours a user has finished or skipped is kept in their preferences
 * (`toursSeen`), so it follows them across devices.
 */
export function TourProvider({ children }: { children: ReactNode }) {
  const { me } = useSession();
  const savePrefs = useUpdatePreferences();
  const stored = me.preferences?.toursSeen;
  const seen = useMemo(() => new Set(Array.isArray(stored) ? stored.filter((x): x is string => typeof x === 'string') : []), [stored]);

  // steps are held by ref so a page's latest steps are used when its tour starts
  const registry = useRef(new Map<string, { steps: { current: TourStep[] }; count: number }>());
  const [queue, setQueue] = useState<TourRequest[]>([]);
  const [active, setActive] = useState<Active | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const starting = useRef(false);
  const [tick, setTick] = useState(0); // re-check the queue after a start attempt that showed nothing

  const register = useCallback((id: string, steps: { current: TourStep[] }) => {
    const r = registry.current.get(id);
    registry.current.set(id, { steps, count: (r?.count ?? 0) + 1 });
    return () => {
      const cur = registry.current.get(id);
      if (!cur) return;
      if (cur.count > 1) { cur.count--; return; }
      registry.current.delete(id);
      // the page is gone: forget its queued request, and stop its tour without marking it seen
      setQueue((q) => q.filter((x) => x.id !== id));
      setActive((a) => (a?.id === id ? null : a));
    };
  }, []);

  const request = useCallback((req: TourRequest) => setQueue((q) => enqueue(q, req, undefined)), []);

  // start the next eligible tour when idle
  useEffect(() => {
    if (active || starting.current) return;
    const { next, rest } = nextRequest(queue, seen);
    if (rest.length !== queue.length || next) setQueue(rest);
    if (!next) return;
    const entry = registry.current.get(next.id);
    if (!entry) return;
    starting.current = true;
    void resolveSteps(entry.steps.current).then((steps) => {
      starting.current = false;
      if (registry.current.has(next.id) && steps.length) setActive({ id: next.id, steps, index: 0 });
      else setTick((t) => t + 1);
    });
  }, [queue, seen, active, tick]);

  /** Finished or skipped: either way the tour counts as seen. */
  const { mutate: savePrefsMutate } = savePrefs;
  const finish = useCallback(() => {
    const a = activeRef.current;
    if (a && !seen.has(a.id)) savePrefsMutate({ toursSeen: [...seen, a.id] });
    setActive(null);
  }, [seen, savePrefsMutate]);

  const value = useMemo<TourCtx>(() => ({ seen, register, request }), [seen, register, request]);
  return (
    <Ctx.Provider value={value}>
      {children}
      {active && <TourOverlay key={active.id} active={active} onIndex={(index) => setActive((a) => (a ? { ...a, index } : a))} onClose={finish} />}
    </Ctx.Provider>
  );
}

/**
 * Declare a page's tour. With `auto` (default) it starts the first time the user opens the page,
 * after the welcome tour. `start()` replays it (e.g. from a "Take the tour" link).
 */
export function useTour(id: string, steps: TourStep[], opts: { auto?: boolean } = {}): { start: () => void; seen: boolean } {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useTour outside TourProvider');
  const { register, request, seen } = ctx;
  const auto = opts.auto ?? true;
  const stepsRef = useRef(steps);
  stepsRef.current = steps;

  useEffect(() => register(id, stepsRef), [id, register]);
  useEffect(() => { if (auto) request({ id, auto: true }); }, [id, auto, request]);

  const start = useCallback(() => request({ id, auto: false }), [id, request]);
  return { start, seen: seen.has(id) };
}

/* ------------------------------------------------------------------ overlay */

function TourOverlay({ active, onIndex, onClose }: { active: Active; onIndex: (i: number) => void; onClose: () => void }) {
  const { steps, index } = active;
  const step = steps[index]!;
  const last = index === steps.length - 1;
  const [rect, setRect] = useState<Rect | null>(null);
  const [cardPos, setCardPos] = useState<{ top: number; left: number } | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const phone = window.matchMedia(PHONE).matches;

  const go = useCallback((i: number) => { if (i >= 0 && i < steps.length) onIndex(i); }, [steps.length, onIndex]);
  const next = useCallback(() => (last ? onClose() : go(index + 1)), [last, onClose, go, index]);
  const back = useCallback(() => go(index - 1), [go, index]);

  // find the target; if it disappeared since the tour started, skip it in the direction of travel
  const dir = useRef(1);
  useLayoutEffect(() => {
    if (!step.target) { setRect(null); return; }
    const el = findTarget(step.target);
    if (!el) { if (index + dir.current >= 0 && index + dir.current < steps.length) onIndex(index + dir.current); else onClose(); return; }
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const r = el.getBoundingClientRect();
        setRect({ top: r.top, left: r.left, width: r.width, height: r.height });
      });
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => { cancelAnimationFrame(frame); window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true); };
  }, [step.target, index, steps.length, onIndex, onClose]);

  // place the card once both it and the target are measured
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card || phone) { setCardPos(null); return; }
    const vp = { width: window.innerWidth, height: window.innerHeight };
    const size = { width: card.offsetWidth, height: card.offsetHeight };
    if (!rect) { setCardPos({ top: (vp.height - size.height) / 2, left: (vp.width - size.width) / 2 }); return; }
    const pad = 6;
    const p = placeCard({ top: rect.top - pad, left: rect.left - pad, width: rect.width + pad * 2, height: rect.height + pad * 2 }, size, vp, step.placement ?? 'bottom');
    setCardPos({ top: p.top, left: p.left });
  }, [rect, step.placement, phone, index]);

  useEffect(() => { nextRef.current?.focus({ preventScroll: true }); }, [index]);

  // keys: capture phase so page shortcuts don't also fire
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
      if (e.key === 'Escape') { stop(); onClose(); }
      else if (e.key === 'ArrowRight') { stop(); dir.current = 1; next(); }
      else if (e.key === 'ArrowLeft') { stop(); dir.current = -1; back(); }
      else if (e.key === 'Enter' && !(document.activeElement instanceof HTMLButtonElement)) { stop(); dir.current = 1; next(); }
      else if (e.key === 'Tab') {
        // keep focus inside the card
        const items = [...(cardRef.current?.querySelectorAll<HTMLElement>('button, a[href]') ?? [])];
        if (!items.length) return;
        const i = items.indexOf(document.activeElement as HTMLElement);
        stop();
        items[(i + (e.shiftKey ? -1 : 1) + items.length) % items.length]!.focus();
      } else if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        e.stopImmediatePropagation(); // e.g. "?" toggling the tray underneath
      } else stop();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [next, back, onClose]);

  const pad = 6;
  // phones: dock the card at the bottom, or the top when the target sits in the lower half
  const dockTop = phone && rect && rect.top + rect.height / 2 > window.innerHeight / 2;
  const titleId = `tour-${active.id}-title`;

  return createPortal(
    <div className="fixed inset-0 z-[70] print:hidden">
      {/* swallows clicks on the page while the tour runs */}
      <div className={cn('absolute inset-0', !rect && 'bg-black/50')} aria-hidden />
      {rect && (
        <div
          aria-hidden
          className="pointer-events-none absolute rounded-lg ring-2 ring-primary transition-all duration-200 motion-reduce:transition-none"
          style={{ top: rect.top - pad, left: rect.left - pad, width: rect.width + pad * 2, height: rect.height + pad * 2, boxShadow: '0 0 0 9999px rgb(0 0 0 / 0.5)' }}
        />
      )}
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={cn(
          'absolute flex w-[22rem] max-w-[calc(100vw-1.5rem)] flex-col gap-3 rounded-xl border bg-card p-4 text-card-foreground shadow-xl',
          phone ? cn('inset-x-3 w-auto max-w-none', dockTop ? 'top-3' : 'bottom-[max(0.75rem,env(safe-area-inset-bottom))]') : 'transition-[top,left] duration-200 motion-reduce:transition-none',
          !phone && !cardPos && 'invisible',
        )}
        style={phone ? undefined : cardPos ?? undefined}
      >
        <h2 id={titleId} className="text-base font-semibold">{step.title}</h2>
        <div className="text-sm text-muted-foreground">{step.body}</div>
        <div className="flex items-center gap-3 pt-1">
          <span className="whitespace-nowrap text-xs text-muted-foreground tabular">{index + 1} of {steps.length}</span>
          <div className="ml-auto flex items-center gap-2">
            {!last && <button onClick={onClose} className="whitespace-nowrap text-xs text-muted-foreground hover:text-foreground hover:underline">Skip tour</button>}
            {index > 0 && <Button variant="outline" size="sm" onClick={() => { dir.current = -1; back(); }}>Back</Button>}
            <Button ref={nextRef} size="sm" onClick={() => { dir.current = 1; next(); }}>{last ? 'Done' : 'Next'}</Button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
