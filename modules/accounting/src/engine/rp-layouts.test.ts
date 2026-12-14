import { describe, expect, it } from 'vitest';
import { type ReceiptsPaymentsResult, rpContinuous, rpSplitTable } from '@erp/accounting-contracts';

const g = (code: string, name: string, accounts: [string, string, string][]) => ({
  id: code, code, name, total: '0', accounts: accounts.map(([id, c, amount]) => ({ id, code: c, name: `Acc ${c}`, amount })),
});

// cash 1110 (opening 100) and bank 1121 (opening 50); 30 from a customer into cash, 20 cash deposited
// in the bank, 10.50 rent paid from the bank
const r: ReceiptsPaymentsResult = {
  from: '2026-12-01', to: '2026-12-31',
  moneyAccounts: [
    { id: 'bank', code: '1121', name: 'Bank', subtype: 'bank', opening: '50.00', closing: '59.50' },
    { id: 'cash', code: '1110', name: 'Cash', subtype: 'cash', opening: '100.00', closing: '110.00' },
  ],
  openingTotal: '150.00', closingTotal: '169.50',
  receipts: [g('1100', 'Receivables', [['ar', '1130', '30.00']])],
  payments: [g('5200', 'Expenses', [['rent', '5220', '10.50']])],
  receiptsTotal: '30.00', paymentsTotal: '10.50', grandTotal: '180.00',
  split: [
    { moneyAccountId: 'cash', receipts: [g('1100', 'Receivables', [['ar', '1130', '30.00']])], payments: [g('1120', 'Bank accounts', [['bank', '1121', '20.00']])], receiptsTotal: '30.00', paymentsTotal: '20.00' },
    { moneyAccountId: 'bank', receipts: [g('1110', 'Cash', [['cash', '1110', '20.00']])], payments: [g('5200', 'Expenses', [['rent', '5220', '10.50']])], receiptsTotal: '20.00', paymentsTotal: '10.50' },
  ],
};

describe('receipts & payments layouts', () => {
  it('split: cash columns first, rows add across, each column reconciles', () => {
    const t = rpSplitTable(r);
    expect(t.columns.map((c) => c.id)).toEqual(['cash', 'bank']);
    expect(t.receipts.map((x) => [x.code, x.amounts, x.total])).toEqual([
      ['1110', { bank: '20.00' }, '20.00'],
      ['1130', { cash: '30.00' }, '30.00'],
    ]);
    expect(t.receiptsTotal).toBe('50.00');
    expect(t.paymentsTotal).toBe('30.50');
    for (const c of t.columns) {
      const lhs = Number(t.opening[c.id]) + Number(t.receiptsTotals[c.id]);
      expect(lhs.toFixed(2)).toBe((Number(t.paymentsTotals[c.id]) + Number(t.closing[c.id])).toFixed(2));
    }
  });

  it('continuous: the running balance ends at the closing total', () => {
    const rows = rpContinuous(r);
    expect(rows.map((x) => x.kind)).toEqual(['opening', 'opening', 'receipt', 'payment', 'closing', 'closing']);
    expect(rows.find((x) => x.kind === 'receipt')!.balance).toBe('180.00');
    expect(rows.find((x) => x.kind === 'payment')!.balance).toBe(r.closingTotal);
  });
});
