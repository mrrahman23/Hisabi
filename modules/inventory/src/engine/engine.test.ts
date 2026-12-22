import { Decimal } from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { allocate, expiryFromShelfLife, pickOrder } from './allocate.js';
import { ConversionError, toBase, unitFactors, type UnitInfo } from './units.js';

const U = (id: string, category: string, ratio: string | null): UnitInfo => ({ id, code: id, category, ratio });
const units = [U('kg', 'mass', '1'), U('g', 'mass', '0.001'), U('l', 'volume', '1'), U('ml', 'volume', '0.001'), U('pcs', 'count', '1'), U('dozen', 'count', '12'), U('bottle', 'pack', null), U('box', 'pack', null)];
const byId = (id: string) => units.find((u) => u.id === id)!;

describe('unitFactors', () => {
  it('converts within the base family by ratio', () => {
    const f = unitFactors(byId('kg'), [], units);
    expect(f.get('g')!.toString()).toBe('0.001');
    expect(f.has('ml')).toBe(false);
  });

  it('links another family and packs through it: stock in kg, out in ml or bottles', () => {
    const f = unitFactors(byId('kg'), [
      { unitId: 'l', perQty: '0.92', perUnitId: 'kg' },
      { unitId: 'bottle', perQty: '750', perUnitId: 'ml' },
    ], units);
    expect(f.get('l')!.toString()).toBe('0.92');
    expect(f.get('ml')!.toString()).toBe('0.00092');
    expect(f.get('bottle')!.toString()).toBe('0.69');
    expect(toBase('3', f.get('bottle')!).toString()).toBe('2.07');
  });

  it('packs of packs: 1 box = 12 bottles', () => {
    const f = unitFactors(byId('ml'), [{ unitId: 'bottle', perQty: '500', perUnitId: 'ml' }, { unitId: 'box', perQty: '12', perUnitId: 'bottle' }], units);
    expect(f.get('box')!.toString()).toBe('6000');
    expect(f.get('l')!.toString()).toBe('1000');
  });

  it('refuses a conversion from a unit that does not convert yet', () => {
    expect(() => unitFactors(byId('kg'), [{ unitId: 'bottle', perQty: '750', perUnitId: 'ml' }], units)).toThrow(ConversionError);
  });

  it('refuses a conflicting second conversion', () => {
    expect(() => unitFactors(byId('kg'), [{ unitId: 'g', perQty: '0.002', perUnitId: 'kg' }], units)).toThrow(/already converts/);
  });
});

describe('allocate', () => {
  const lot = (id: string, qtyLeft: string, unitCost: string, expiryDate: string | null, receivedDate: string) =>
    ({ id, qtyLeft, unitCost, expiryDate, receivedDate, createdAt: `${receivedDate}T00:00:00Z`, batchNo: null, serialNo: null });

  it('takes the earliest expiry first, then the oldest receipt', () => {
    const order = pickOrder([lot('a', '1', '1', null, '2026-01-01'), lot('b', '1', '1', '2027-03-01', '2026-02-01'), lot('c', '1', '1', '2026-12-31', '2026-03-01'), lot('d', '1', '1', null, '2025-12-01')]);
    expect(order.map((l) => l.id)).toEqual(['c', 'b', 'd', 'a']);
  });

  it('values each part at its lot cost and reports a shortfall', () => {
    const r = allocate([lot('a', '2', '10', null, '2026-01-01'), lot('b', '5', '12', null, '2026-02-01')], new Decimal('4'));
    expect(r.allocations.map((a) => [a.lotId, a.qty.toString(), a.value.toString()])).toEqual([['a', '2', '20'], ['b', '2', '24']]);
    expect(r.short.toString()).toBe('0');
    expect(allocate([lot('a', '2', '10', null, '2026-01-01')], new Decimal('3')).short.toString()).toBe('1');
  });

  it('works out expiry from shelf life', () => {
    expect(expiryFromShelfLife('2026-12-14', 30)).toBe('2027-01-13');
  });
});
