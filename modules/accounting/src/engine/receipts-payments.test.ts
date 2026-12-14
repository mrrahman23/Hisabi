import { describe, expect, it } from 'vitest';
import { allocateCashMovements } from './receipts-payments.js';

const money = new Set(['cash', 'bank']);
const l = (journalId: string, accountId: string, debit: number, credit: number) => ({ journalId, accountId, debit, credit });
const s = (m: Map<string, { toFixed: (n: number) => string }>) => Object.fromEntries([...m].map(([k, v]) => [k, v.toFixed(2)]));

describe('receipts & payments allocation', () => {
  it('counts the cash, not the discount', () => {
    const r = allocateCashMovements([l('j1', 'cash', 9700, 0), l('j1', 'discount', 300, 0), l('j1', 'customer', 0, 10000)], money);
    expect(s(r.receipts)).toEqual({ customer: '9700.00' });
    expect(r.payments.size).toBe(0);
  });

  it('splits a payment over several accounts and reconciles to the cent', () => {
    const r = allocateCashMovements([l('j1', 'rent', 6000, 0), l('j1', 'power', 4000, 0), l('j1', 'cash', 0, 9700), l('j1', 'disc', 0, 300)], money);
    expect(s(r.payments)).toEqual({ rent: '5820.00', power: '3880.00' });
  });

  it('leaves out transfers between money accounts', () => {
    const r = allocateCashMovements([l('j1', 'bank', 5000, 0), l('j1', 'cash', 0, 5000)], money);
    expect(r.receipts.size + r.payments.size).toBe(0);
  });

  it('treats a transfer to a money account outside the selection as a payment', () => {
    const r = allocateCashMovements([l('j1', 'bank', 5000, 0), l('j1', 'cash', 0, 5000)], new Set(['cash']));
    expect(s(r.payments)).toEqual({ bank: '5000.00' });
  });

  it('rounds shares so they still add up', () => {
    const r = allocateCashMovements([l('j1', 'cash', 100, 0), l('j1', 'a', 0, 1), l('j1', 'b', 0, 1), l('j1', 'c', 0, 1)], money);
    const total = [...r.receipts.values()].reduce((a, b) => a.plus(b));
    expect(total.toFixed(4)).toBe('100.0000');
  });
});
