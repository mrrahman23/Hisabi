import { describe, expect, it } from 'vitest';
import { enqueue, nextRequest, placeCard } from './logic';

const vp = { width: 1000, height: 800 };
const card = { width: 300, height: 150 };

describe('placeCard', () => {
  it('uses the preferred side when the card fits, centred on the target', () => {
    const p = placeCard({ top: 100, left: 400, width: 200, height: 40 }, card, vp, 'bottom');
    expect(p).toEqual({ placement: 'bottom', top: 152, left: 350 });
  });

  it('flips to the opposite side when there is no room', () => {
    const p = placeCard({ top: 700, left: 400, width: 200, height: 40 }, card, vp, 'bottom');
    expect(p.placement).toBe('top');
    expect(p.top).toBe(700 - 12 - 150);
  });

  it('clamps inside the viewport near an edge', () => {
    const p = placeCard({ top: 10, left: 960, width: 30, height: 30 }, card, vp, 'bottom');
    expect(p.left).toBe(1000 - 300 - 8);
    const q = placeCard({ top: 300, left: 0, width: 200, height: 600 }, card, vp, 'right');
    expect(q.placement).toBe('right');
    expect(q.top + 150).toBeLessThanOrEqual(800 - 8);
  });

  it('takes the roomiest side when nothing fits', () => {
    const p = placeCard({ top: 50, left: 50, width: 900, height: 700 }, card, vp, 'top');
    expect(['top', 'bottom', 'left', 'right']).toContain(p.placement);
    expect(p.top).toBeGreaterThanOrEqual(8);
    expect(p.left).toBeGreaterThanOrEqual(8);
  });
});

describe('tour queue', () => {
  it('holds page tours until the welcome tour is seen', () => {
    const q = [{ id: 'voucher', auto: true }, { id: 'welcome', auto: true }];
    expect(nextRequest(q, new Set()).next?.id).toBe('welcome');
    expect(nextRequest([{ id: 'voucher', auto: true }], new Set()).next).toBeUndefined();
    expect(nextRequest([{ id: 'voucher', auto: true }], new Set(['welcome'])).next?.id).toBe('voucher');
  });

  it('runs a tour the user asked for first, and drops auto tours already seen', () => {
    const q = [{ id: 'welcome', auto: true }, { id: 'journal', auto: false }];
    expect(nextRequest(q, new Set()).next?.id).toBe('journal');
    const r = nextRequest([{ id: 'voucher', auto: true }], new Set(['welcome', 'voucher']));
    expect(r).toEqual({ next: undefined, rest: [] });
  });

  it('does not queue duplicates; a manual request upgrades an auto one', () => {
    let q = enqueue([], { id: 'a', auto: true });
    q = enqueue(q, { id: 'a', auto: true });
    expect(q).toHaveLength(1);
    q = enqueue(q, { id: 'a', auto: false });
    expect(q).toEqual([{ id: 'a', auto: false }]);
    expect(enqueue(q, { id: 'b', auto: true }, 'b')).toEqual(q);
  });
});
