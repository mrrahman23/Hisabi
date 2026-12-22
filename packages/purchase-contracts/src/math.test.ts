import { Decimal } from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { BillInput, lineNet, lineTax, spread } from './index.js';

describe('purchase arithmetic', () => {
  it('nets a line after its discount, to the paisa', () => {
    expect(lineNet(4, 625, 20).toFixed(2)).toBe('2000.00');
    expect(lineNet(3, '33.335').toFixed(2)).toBe('100.01');
  });

  it('withholds VDS on the value but never more than the VAT', () => {
    const t = lineTax(1000, 15, { rate: 5, base: 'net' }, { rate: 5, base: 'net' });
    expect([t.vat, t.vds, t.tds].map((d) => d.toFixed(2))).toEqual(['150.00', '50.00', '50.00']);
    expect(lineTax(1000, 5, { rate: 10, base: 'net' }).vds.toFixed(2)).toBe('50.00');
    expect(lineTax(1000, 15, { rate: 100, base: 'vat' }).vds.toFixed(2)).toBe('150.00');
    expect(lineTax(1000, 15, null, { rate: 10, base: 'gross' }).tds.toFixed(2)).toBe('115.00');
  });

  it('spreads a charge by weight; the last share takes the rounding', () => {
    const s = spread(100, [{ key: 'a', weight: 1 }, { key: 'b', weight: 1 }, { key: 'c', weight: 1 }]);
    expect([...s.values()].map((d) => d.toFixed(4))).toEqual(['33.3333', '33.3333', '33.3334']);
    expect([...s.values()].reduce((t, d) => t.plus(d), new Decimal(0)).toFixed(4)).toBe('100.0000');
    expect(spread(50, [{ key: 'a', weight: 0 }]).size).toBe(0);
  });

  it('a bill takes bill lines, a debit note its own; debit notes withhold nothing', () => {
    const goods = { kind: 'goods', receiptLineId: crypto.randomUUID(), qty: 1, rate: 10 } as const;
    expect(BillInput.safeParse({ supplierId: crypto.randomUUID(), date: '2026-12-01', lines: [goods] }).success).toBe(true);
    expect(BillInput.safeParse({ kind: 'debit_note', supplierId: crypto.randomUUID(), date: '2026-12-01', lines: [goods] }).success).toBe(false);
    const ret = { kind: 'return', receiptLineId: crypto.randomUUID(), qty: 1, rate: 10, vdsCode: 'VDS5' } as const;
    expect(BillInput.safeParse({ kind: 'debit_note', supplierId: crypto.randomUUID(), date: '2026-12-01', lines: [ret] }).success).toBe(false);
    expect(BillInput.safeParse({ supplierId: crypto.randomUUID(), date: '2026-12-01', lines: [{ kind: 'landed', amount: 5 }] }).success).toBe(false);
  });
});
