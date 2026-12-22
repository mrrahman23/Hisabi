import { describe, expect, it } from 'vitest';
import { priceSale } from './index.js';

describe('priceSale', () => {
  it('takes VAT out of shelf prices', () => {
    const p = priceSale([{ qty: '2', price: '1150', vatCode: 'STD15', vatRate: '15' }], { pricesIncludeVat: true });
    expect([p.total, p.net, p.vat, p.due]).toEqual(['2300.00', '2000.00', '300.00', '2300.00']);
  });

  it('adds VAT on top when prices exclude it, with service charge taxed at the top rate', () => {
    const p = priceSale([{ qty: '1', price: '1000', vatRate: '15' }, { qty: '1', price: '200', vatRate: '5' }], { pricesIncludeVat: false, serviceChargePct: '10', serviceVatRate: '15' });
    expect(p.serviceCharge).toBe('120.00');
    // 150 + 10 on the lines, 18 on the service charge
    expect(p.vat).toBe('178.00');
    expect(p.net).toBe('1320.00');
    expect(p.total).toBe('1498.00');
  });

  it('spreads the bill discount by value; the last line takes what rounding leaves', () => {
    const p = priceSale([{ qty: '1', price: '100' }, { qty: '1', price: '100' }, { qty: '1', price: '100' }], { pricesIncludeVat: true, discount: '10' });
    expect(p.lines.map((l) => l.billDiscount)).toEqual(['3.33', '3.33', '3.34']);
    expect([p.gross, p.discount, p.total]).toEqual(['300.00', '10.00', '290.00']);
  });

  it('line discounts come first and the bill discount never exceeds what is left', () => {
    const p = priceSale([{ qty: '1', price: '50', discount: '20' }], { pricesIncludeVat: true, discount: '100' });
    expect([p.discount, p.total]).toEqual(['50.00', '0.00']);
  });

  it('rounds the amount due for cash and keeps the difference', () => {
    const p = priceSale([{ qty: '3', price: '33.45' }], { pricesIncludeVat: true, roundTo: '1' });
    expect([p.total, p.due, p.rounding]).toEqual(['100.35', '100.00', '-0.35']);
    const q = priceSale([{ qty: '1', price: '12.5' }], { pricesIncludeVat: true, roundTo: '5' });
    expect([q.due, q.rounding]).toEqual(['15.00', '2.50']);
  });
});
