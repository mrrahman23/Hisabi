import { Decimal } from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { compile, ExprError, readPath, renderTemplate } from './expr.js';
import { fiscalMonths, fiscalYearLabel, monthsBetween, resolvePeriod } from './periods.js';
import { applyRule, RuleError } from './posting.js';
import { type AccountInfo, type Balances, evaluateReport, selectAccounts } from './report.js';
import { SYSTEM_REPORTS } from './system-reports.js';

const D = (v: string | number) => new Decimal(v);

describe('expressions', () => {
  const vars: Record<string, Decimal> = { a: D(10), b: D(4) };
  const ev = (s: string) => compile(s).evaluate((r) => vars[r] ?? null)?.toString() ?? null;
  it('does arithmetic with precedence', () => {
    expect(ev('a + b * 2')).toBe('18');
    expect(ev('(a + b) * 2')).toBe('28');
    expect(ev('-a + 3')).toBe('-7');
    expect(ev('0.1 + 0.2')).toBe('0.3'); // decimal, not float
  });
  it('returns null on division by zero or unknown refs', () => {
    expect(ev('a / 0')).toBeNull();
    expect(ev('a + missing')).toBeNull();
  });
  it('rejects anything that is not arithmetic', () => {
    expect(() => compile('a; process.exit()')).toThrow(ExprError);
    expect(() => compile('a +')).toThrow(ExprError);
    expect(() => compile('(a')).toThrow(ExprError);
    expect(() => compile('constructor.constructor("x")()')).toThrow(ExprError);
  });
  it('reads payload paths safely', () => {
    const p = { total: 5, items: [{ qty: 2 }], nested: { x: 'y' } };
    expect(readPath('$.items[0].qty', p)).toBe(2);
    expect(readPath('@.qty', p, { qty: 3 })).toBe(3);
    expect(readPath('$.nope.deeper', p)).toBeUndefined();
    expect(readPath('$.__proto__', p)).toBeUndefined();
    expect(renderTemplate('Sale {{$.nested.x}}-{{ @.qty }}', p, { qty: 1 })).toBe('Sale y-1');
  });
});

describe('fiscal periods (July-June year)', () => {
  it('labels and ranges', () => {
    expect(fiscalYearLabel(2026, 7)).toBe('2026-27');
    expect(fiscalYearLabel(2026, 1)).toBe('2026');
    const months = fiscalMonths(2026, 7);
    expect(months[0]).toMatchObject({ from: '2026-07-01', to: '2026-07-31' });
    expect(months[11]).toMatchObject({ from: '2027-06-01', to: '2027-06-30' });
  });
  it('resolves presets relative to a date', () => {
    const r = (preset: string) => resolvePeriod({ preset: preset as never }, '2026-12-14', 7);
    expect(r('this_month')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(r('last_month')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(r('this_quarter')).toEqual({ from: '2026-10-01', to: '2026-12-31' });
    expect(r('last_quarter')).toEqual({ from: '2026-07-01', to: '2026-09-30' });
    expect(r('fy_to_date')).toEqual({ from: '2026-07-01', to: '2026-12-14' });
    expect(r('last_fy_to_date')).toEqual({ from: '2025-07-01', to: '2025-12-14' });
    expect(r('this_fy')).toEqual({ from: '2026-07-01', to: '2027-06-30' });
    expect(r('last_fy')).toEqual({ from: '2025-07-01', to: '2026-06-30' });
    expect(r('all_to_date')).toEqual({ from: null, to: '2026-12-14' });
    expect(resolvePeriod({ preset: 'last_fy_to_date' }, '2028-02-29', 1)).toEqual({ from: '2027-01-01', to: '2027-02-28' });
  });
  it('splits ranges into months', () => {
    expect(monthsBetween('2026-07-15', '2026-09-10').map((m) => [m.from, m.to])).toEqual([
      ['2026-07-15', '2026-07-31'], ['2026-08-01', '2026-08-31'], ['2026-09-01', '2026-09-10'],
    ]);
  });
});

describe('posting rules', () => {
  const def = {
    journalType: 'sales' as const,
    memo: 'POS sale {{$.invoice_no}}',
    reference: '{{$.invoice_no}}',
    date: '$.date',
    lines: [
      { side: 'debit' as const, account: '{{$.payment_account}}', amount: '$.total' },
      { side: 'credit' as const, account: '{{@.revenue_account}}', amount: '@.qty * @.price', forEach: '$.items', description: '{{@.name}}' },
      { side: 'credit' as const, account: '2120', amount: '$.vat' },
      { side: 'debit' as const, account: '4200', amount: '$.discount' },
    ],
  };
  const payload = {
    invoice_no: 'INV-9', date: '2026-12-10', payment_account: '1110', total: 1050, vat: 150, discount: 0,
    items: [{ name: 'Rice', qty: 2, price: 300, revenue_account: '4100' }, { name: 'Tea', qty: 1, price: 300, revenue_account: '4110' }],
  };

  it('builds balanced journal lines from a payload', () => {
    const out = applyRule(def, payload, '2026-12-14');
    expect(out.date).toBe('2026-12-10');
    expect(out.memo).toBe('POS sale INV-9');
    expect(out.lines.map((l) => [l.side, l.accountCode, l.amount.toFixed(2), l.description])).toEqual([
      ['debit', '1110', '1050.00', null],
      ['credit', '4100', '600.00', 'Rice'],
      ['credit', '4110', '300.00', 'Tea'],
      ['credit', '2120', '150.00', null],
    ]); // zero discount line skipped
  });
  it('flips the side of negative amounts', () => {
    const out = applyRule(def, { ...payload, total: 1100, discount: -50 }, '2026-12-14');
    expect(out.lines.find((l) => l.accountCode === '4200')).toMatchObject({ side: 'credit' });
  });
  it('explains missing data and unbalanced results', () => {
    expect(() => applyRule(def, { ...payload, vat: 'abc' }, '2026-12-14')).toThrow(/missing or non-numeric: \$\.vat/);
    expect(() => applyRule(def, { ...payload, total: 999 }, '2026-12-14')).toThrow(RuleError);
    expect(() => applyRule(def, { ...payload, items: 'x' }, '2026-12-14')).toThrow(/not a list/);
  });
});

describe('report engine', () => {
  const acc = (id: string, code: string, type: string, path: string, isGroup = false, subtype: string | null = null): AccountInfo =>
    ({ id, code, name: `Acc ${code}`, type, subtype, parentId: null, isGroup, path, depth: path.split('/').filter(Boolean).length - 1 });
  const accounts = [
    acc('A', '1000', 'asset', '/A/', true), acc('CA', '1100', 'asset', '/A/CA/', true),
    acc('cash', '1110', 'asset', '/A/CA/cash/', false, 'cash'), acc('bank', '1121', 'asset', '/A/CA/bank/', false, 'bank'),
    acc('L', '2000', 'liability', '/L/', true), acc('vat', '2120', 'liability', '/L/vat/', false, 'tax_payable'),
    acc('E', '3000', 'equity', '/E/', true), acc('cap', '3100', 'equity', '/E/cap/'),
    acc('I', '4000', 'income', '/I/', true), acc('sales', '4100', 'income', '/I/sales/'),
    acc('X', '5000', 'expense', '/X/', true), acc('cogs', '5100', 'expense', '/X/cogs/', false, 'cost_of_sales'),
    acc('rent', '5220', 'expense', '/X/rent/'),
  ];
  const mv = (o: number, d: number, c: number) => ({ opening: D(o), debit: D(d), credit: D(c) });
  // capital 1000 in; sales 800 cash; vat 120; cogs 300 paid by bank; rent 100 cash
  const current: Balances = new Map([
    ['cash', mv(0, 1000 + 920, 100)], ['bank', mv(0, 0, 300)], ['cap', mv(0, 0, 1000)],
    ['sales', mv(0, 0, 800)], ['vat', mv(0, 0, 120)], ['cogs', mv(0, 300, 0)], ['rent', mv(0, 100, 0)],
  ]);
  const col = (key: string, balances: Balances) => ({ kind: 'period' as const, key, label: key, from: null, to: '2026-12-31', balances });

  it('selects posting accounts by type, subtype, code range and group', () => {
    expect(selectAccounts(accounts, { types: ['asset'] }).map((a) => a.id)).toEqual(['cash', 'bank']);
    expect(selectAccounts(accounts, { accountIds: ['CA'] }).map((a) => a.id)).toEqual(['cash', 'bank']);
    expect(selectAccounts(accounts, { types: ['expense'], excludeSubtypes: ['cost_of_sales'] }).map((a) => a.id)).toEqual(['rent']);
    expect(selectAccounts(accounts, { codeFrom: '2000', codeTo: '3999' }).map((a) => a.id)).toEqual(['vat', 'cap']);
  });

  it('produces an income statement', () => {
    const rows = evaluateReport(SYSTEM_REPORTS.income_statement!.definition, accounts, [
      col('current', current), col('previous', new Map()),
      { kind: 'formula', key: 'change', label: 'Change', formula: 'current - previous', format: 'amount' },
    ]);
    const get = (k: string) => rows.find((r) => r.key === k)!.values;
    expect(get('revenue')).toEqual({ current: '800.00', previous: '0.00', change: '800.00' });
    expect(get('gross_profit').current).toBe('500.00');
    expect(get('gross_margin').current).toBe('62.50');
    expect(get('gross_margin').previous).toBeNull(); // 0/0 is not applicable
    expect(get('net_profit').current).toBe('400.00');
    expect(rows.find((r) => r.key === 'revenue:sales')).toMatchObject({ level: 1, accountCode: '4100' });
  });

  it('produces a balance sheet that balances', () => {
    const rows = evaluateReport(SYSTEM_REPORTS.balance_sheet!.definition, accounts, [col('current', current), col('previous', new Map())]);
    const get = (k: string) => rows.find((r) => r.key === k)!.values.current;
    expect(get('assets')).toBe('1520.00');
    expect(get('liabilities')).toBe('120.00');
    expect(get('unclosed_profit')).toBe('400.00');
    expect(get('total_le')).toBe('1520.00');
    expect(get('difference')).toBe('0.00');
    // 'top' expansion: Current Assets group then its accounts
    expect(rows.filter((r) => r.key.startsWith('assets:')).map((r) => [r.accountCode, r.level])).toEqual([['1100', 1], ['1110', 2], ['1121', 2]]);
  });

  it('tells each row where clicking it leads', () => {
    const rows = evaluateReport(SYSTEM_REPORTS.balance_sheet!.definition, accounts, [col('current', current), col('previous', new Map())]);
    const drill = (key: string) => rows.find((r) => r.key === key)!.drill;
    // section total -> the accounts behind it
    expect(drill('assets')).toEqual({ type: 'accounts', select: { types: ['asset'] } });
    // group -> its accounts, still limited to the section's selection
    const group = rows.find((r) => r.accountCode === '1100')!;
    expect(group.drill).toEqual({ type: 'accounts', select: { types: ['asset'], accountIds: [group.accountId] } });
    // posting account -> its ledger
    const leaf = rows.find((r) => r.accountCode === '1110')!;
    expect(leaf.drill).toEqual({ type: 'ledger', accountId: leaf.accountId });
    // unclosed profit -> the income statement
    expect(drill('unclosed_profit')).toEqual({ type: 'report', code: 'income_statement' });
    // plain formulas have no target
    expect(drill('difference')).toBeUndefined();
  });

  it('rejects formulas that reference unknown or later rows', () => {
    expect(() => evaluateReport({
      title: 't', monthly: false, columns: [{ kind: 'period', key: 'c', period: { preset: 'this_month' } }],
      rows: [{ kind: 'formula', key: 'x', label: 'x', formula: 'y + 1', format: 'amount', emphasis: false }],
    }, accounts, [col('c', current)])).toThrow(/must be a row defined above/);
  });
});
