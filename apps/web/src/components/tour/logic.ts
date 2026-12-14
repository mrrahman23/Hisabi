/** Pure parts of the guided tour: card placement and which queued tour runs next. */

export type Placement = 'top' | 'bottom' | 'left' | 'right';
export interface Rect { top: number; left: number; width: number; height: number }
export interface Size { width: number; height: number }

const OPPOSITE: Record<Placement, Placement> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(v, Math.max(min, max)));

/** Free space on each side of the target, inside the viewport margin. */
function space(t: Rect, vp: Size, margin: number): Record<Placement, number> {
  return {
    top: t.top - margin,
    bottom: vp.height - (t.top + t.height) - margin,
    left: t.left - margin,
    right: vp.width - (t.left + t.width) - margin,
  };
}

/**
 * Where to put the step card next to its target: the preferred side if the card fits, else the
 * opposite side, else the other two, else whichever side has the most room. The result is clamped
 * so the card never leaves the viewport.
 */
export function placeCard(
  target: Rect,
  card: Size,
  vp: Size,
  preferred: Placement = 'bottom',
  gap = 12,
  margin = 8,
): { top: number; left: number; placement: Placement } {
  const free = space(target, vp, margin);
  const need = (p: Placement) => (p === 'top' || p === 'bottom' ? card.height : card.width) + gap;
  const order: Placement[] = [preferred, OPPOSITE[preferred], ...(['bottom', 'top', 'right', 'left'] as const).filter((p) => p !== preferred && p !== OPPOSITE[preferred])];
  const placement = order.find((p) => free[p] >= need(p)) ?? order.reduce((best, p) => (free[p] > free[best] ? p : best), order[0]!);

  let top: number;
  let left: number;
  if (placement === 'top' || placement === 'bottom') {
    left = target.left + target.width / 2 - card.width / 2;
    top = placement === 'bottom' ? target.top + target.height + gap : target.top - gap - card.height;
  } else {
    top = target.top + target.height / 2 - card.height / 2;
    left = placement === 'right' ? target.left + target.width + gap : target.left - gap - card.width;
  }
  return {
    placement,
    left: clamp(left, margin, vp.width - card.width - margin),
    top: clamp(top, margin, vp.height - card.height - margin),
  };
}

export interface TourRequest { id: string; auto: boolean }

export const WELCOME_TOUR = 'welcome';

/**
 * The next tour to run, and the queue that remains. Auto requests for tours already seen are dropped.
 * A tour the user asked for (manual) goes first. Otherwise automatic page tours wait until the
 * welcome tour has been seen, so a new user meets the app before a single screen.
 */
export function nextRequest(queue: TourRequest[], seen: ReadonlySet<string>): { next?: TourRequest; rest: TourRequest[] } {
  const live = queue.filter((r) => !(r.auto && seen.has(r.id)));
  let i = live.findIndex((r) => !r.auto);
  if (i < 0) i = seen.has(WELCOME_TOUR) ? (live.length ? 0 : -1) : live.findIndex((r) => r.id === WELCOME_TOUR);
  if (i < 0) return { rest: live };
  return { next: live[i], rest: live.filter((_, j) => j !== i) };
}

/** Add a request unless that tour is already running or queued (a manual request upgrades an auto one). */
export function enqueue(queue: TourRequest[], req: TourRequest, activeId?: string): TourRequest[] {
  if (req.id === activeId) return queue;
  const existing = queue.find((r) => r.id === req.id);
  if (!existing) return [...queue, req];
  return !req.auto && existing.auto ? queue.map((r) => (r.id === req.id ? req : r)) : queue;
}
