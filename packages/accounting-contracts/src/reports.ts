import { z } from 'zod';
import { ACCOUNT_SUBTYPES, ACCOUNT_TYPES, IsoDate } from './common.js';

/**
 * Dynamic report definitions: rows x columns, evaluated by the report engine.
 * The built-in Balance Sheet and Income Statement are themselves definitions, so users can
 * copy and customise them, and build their own management reports.
 */
export const PERIOD_PRESETS = [
  'this_month', 'last_month', 'this_quarter', 'last_quarter', 'fy_to_date', 'last_fy_to_date',
  'this_fy', 'last_fy', 'all_to_date', 'custom',
] as const;

export const PeriodSpec = z.object({
  preset: z.enum(PERIOD_PRESETS),
  from: IsoDate.optional(),
  to: IsoDate.optional(),
});
export type PeriodSpec = z.infer<typeof PeriodSpec>;

export const MEASURES = ['opening', 'debit', 'credit', 'movement', 'closing'] as const;

const ReportCode = z.string().regex(/^[a-z][a-z0-9_-]{1,59}$/);
const Key = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'lowercase key, e.g. gross_profit');

export const AccountSelector = z.object({
  types: z.array(z.enum(ACCOUNT_TYPES)).optional(),
  subtypes: z.array(z.enum(ACCOUNT_SUBTYPES)).optional(),
  excludeSubtypes: z.array(z.enum(ACCOUNT_SUBTYPES)).optional(),
  accountIds: z.array(z.string().uuid()).optional(),
  codeFrom: z.string().max(20).optional(),
  codeTo: z.string().max(20).optional(),
});
export type AccountSelector = z.infer<typeof AccountSelector>;

export const ReportRow = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('header'), key: Key, label: z.string().max(150) }),
  z.object({
    kind: z.literal('accounts'),
    key: Key,
    label: z.string().max(150),
    select: AccountSelector,
    measure: z.enum(MEASURES),
    /** 'credit' shows credit-normal amounts as positive (income, liabilities, equity). */
    sign: z.enum(['debit', 'credit']).default('debit'),
    /** Show the accounts behind the total: none, the top-level selected accounts, or every posting account. */
    expand: z.enum(['none', 'top', 'leaf']).default('none'),
    hideZero: z.boolean().default(true),
    /** Clicking the row opens this report (by code) instead of the accounts behind it. */
    drillTo: ReportCode.optional(),
  }),
  z.object({
    kind: z.literal('formula'),
    key: Key,
    label: z.string().max(150),
    /** Row keys with + - * / and parentheses, e.g. "revenue - cogs". */
    formula: z.string().max(300),
    format: z.enum(['amount', 'percent']).default('amount'),
    emphasis: z.boolean().default(false),
    drillTo: ReportCode.optional(),
  }),
]);
export type ReportRow = z.infer<typeof ReportRow>;

export const ReportColumn = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('period'), key: Key, label: z.string().max(80).optional(), period: PeriodSpec }),
  /** Column keys with arithmetic, e.g. "this_year - last_year". */
  z.object({ kind: z.literal('formula'), key: Key, label: z.string().max(80), formula: z.string().max(300), format: z.enum(['amount', 'percent']).default('amount') }),
]);
export type ReportColumn = z.infer<typeof ReportColumn>;

export const ReportDefinition = z.object({
  title: z.string().max(150),
  rows: z.array(ReportRow).min(1).max(200),
  columns: z.array(ReportColumn).min(1).max(24),
  /** Optional: split one period column into one column per month of that period. */
  monthly: z.boolean().default(false),
});
export type ReportDefinition = z.infer<typeof ReportDefinition>;

export const RunReportParams = z.object({
  bookId: z.string().uuid().optional(),
  asOf: IsoDate.optional(),
  branchId: z.string().uuid().optional(),
  costCenterId: z.string().uuid().optional(),
  format: z.enum(['json', 'csv']).default('json'),
});
export type RunReportParams = z.infer<typeof RunReportParams>;

export const RunAdHocReportInput = RunReportParams.omit({ format: true }).extend({ definition: ReportDefinition });

export const SaveReportInput = z.object({
  bookId: z.string().uuid().optional(),
  code: z.string().regex(/^[a-z][a-z0-9_-]{1,59}$/),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).default(''),
  definition: ReportDefinition,
});
export type SaveReportInput = z.infer<typeof SaveReportInput>;

/** Comma-separated list in a query string -> array. */
const csv = <T extends z.ZodType<string, string>>(item: T) =>
  z.string().optional().transform((v) => (v ? v.split(',').filter(Boolean) : undefined)).pipe(z.array(item).max(200).optional());

/**
 * The same account selection a report row uses, as query parameters, so a report row can drill
 * into "the accounts behind this number" (the group-wise ledger view).
 */
export const AccountSelectorQuery = z.object({
  types: csv(z.enum(ACCOUNT_TYPES)),
  subtypes: csv(z.enum(ACCOUNT_SUBTYPES)),
  excludeSubtypes: csv(z.enum(ACCOUNT_SUBTYPES)),
  accountIds: csv(z.string().uuid()),
  codeFrom: z.string().max(20).optional(),
  codeTo: z.string().max(20).optional(),
});

export const TrialBalanceQuery = RunReportParams.extend(AccountSelectorQuery.shape).extend({
  from: IsoDate.optional(),
  to: IsoDate.optional(),
  /** Include group accounts with rolled-up totals. */
  hierarchy: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
});

export const LedgerQuery = RunReportParams.extend({
  accountId: z.string().uuid(),
  from: IsoDate.optional(),
  to: IsoDate.optional(),
  limit: z.coerce.number().int().min(1).max(5000).default(1000),
});

/** Result shape of a report run. Amounts are decimal strings; null means "not applicable". */
export interface ReportResult {
  title: string;
  bookId: string;
  currency: string;
  asOf: string;
  columns: { key: string; label: string; from?: string; to?: string; format: 'amount' | 'percent' }[];
  rows: ReportResultRow[];
}
export interface ReportResultRow {
  key: string;
  label: string;
  kind: 'header' | 'accounts' | 'formula' | 'account';
  level: number;
  accountId?: string;
  accountCode?: string;
  format: 'amount' | 'percent';
  emphasis?: boolean;
  values: Record<string, string | null>;
  /** Where clicking this row (or one of its amounts) leads. */
  drill?: ReportDrill;
}

export type ReportDrill =
  | { type: 'ledger'; accountId: string }
  | { type: 'accounts'; select: AccountSelector }
  | { type: 'report'; code: string };

/* ---------------------------------------------------------------- receipts & payments */

/**
 * merged: one statement for all the chosen cash/bank accounts, receipts beside payments.
 * split: one column per cash/bank account (transfers between them show in each column).
 * continuous: one list, opening then receipts then payments, with a running balance.
 */
export const RP_VIEWS = ['merged', 'split', 'continuous'] as const;
export type RpView = (typeof RP_VIEWS)[number];

export const ReceiptsPaymentsQuery = z.object({
  bookId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  from: IsoDate,
  to: IsoDate,
  /** Which money accounts count as "cash": all cash and bank accounts, only cash, only bank, or picked ones. */
  mode: z.enum(['all', 'cash', 'bank']).default('all'),
  accountIds: csv(z.string().uuid()),
  /** Only money-account lines tagged with this cost centre (the other side of each entry is not filtered). */
  costCenterId: z.string().uuid().optional(),
  /** Layout of the CSV download; JSON always carries everything every layout needs. */
  view: z.enum(RP_VIEWS).default('merged'),
  format: z.enum(['json', 'csv']).default('json'),
}).refine((q) => q.from <= q.to, { message: '`from` must be on or before `to`', path: ['from'] });
export type ReceiptsPaymentsQuery = z.infer<typeof ReceiptsPaymentsQuery>;

export interface RpAccount { id: string; code: string; name: string; amount: string }
/** Accounts under their ledger group (the account's parent). */
export interface RpGroup { id: string | null; code: string; name: string; total: string; accounts: RpAccount[] }
export interface RpMoneyAccount { id: string; code: string; name: string; subtype: string; opening: string; closing: string }

/**
 * Receipt & Payment statement: money in and out of the chosen cash/bank accounts, by the other side
 * of each entry. opening + receipts = payments + closing. Transfers among the chosen accounts are
 * left out (they cancel); a voucher's discount is not money, so it does not appear.
 */
export interface ReceiptsPaymentsResult {
  from: string;
  to: string;
  moneyAccounts: RpMoneyAccount[];
  openingTotal: string;
  closingTotal: string;
  receipts: RpGroup[];
  payments: RpGroup[];
  receiptsTotal: string;
  paymentsTotal: string;
  /** opening + receipts, which equals payments + closing. */
  grandTotal: string;
  /**
   * The same statement for each cash/bank account on its own: there the other chosen money accounts
   * are ordinary accounts, so a transfer shows as a payment in one column and a receipt in another.
   */
  split: RpSplit[];
}

export interface RpSplit {
  moneyAccountId: string;
  receipts: RpGroup[];
  payments: RpGroup[];
  receiptsTotal: string;
  paymentsTotal: string;
}

/* ------------------------------------------------- receipts & payments: split / continuous layouts */

/** Exact sums of 2-decimal amount strings, without floating point. */
function cents(v: string): bigint {
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(v.trim());
  if (!m) return 0n;
  const c = BigInt(m[2]!) * 100n + BigInt((m[3] ?? '').padEnd(2, '0'));
  return m[1] ? -c : c;
}
function fromCents(c: bigint): string {
  const neg = c < 0n;
  const a = neg ? -c : c;
  return `${neg ? '-' : ''}${a / 100n}.${String(a % 100n).padStart(2, '0')}`;
}

export interface RpSplitRow { id: string; code: string; name: string; group: string; amounts: Record<string, string>; total: string }
export interface RpSplitTable {
  /** Column order: cash accounts first, then bank. */
  columns: RpMoneyAccount[];
  receipts: RpSplitRow[];
  payments: RpSplitRow[];
  opening: Record<string, string>; openingTotal: string;
  receiptsTotals: Record<string, string>; receiptsTotal: string;
  paymentsTotals: Record<string, string>; paymentsTotal: string;
  closing: Record<string, string>; closingTotal: string;
}

/** One row per counter-account and one column per cash/bank account; the total column adds across. */
export function rpSplitTable(r: ReceiptsPaymentsResult): RpSplitTable {
  const columns = [...r.moneyAccounts].sort((a, b) => (a.subtype === b.subtype ? a.code.localeCompare(b.code) : a.subtype === 'cash' ? -1 : 1));
  const rows = (side: 'receipts' | 'payments') => {
    const m = new Map<string, RpSplitRow & { sum: bigint }>();
    for (const s of r.split) {
      for (const g of s[side]) for (const a of g.accounts) {
        const row = m.get(a.id) ?? { id: a.id, code: a.code, name: a.name, group: g.name, amounts: {}, total: '0.00', sum: 0n };
        row.amounts[s.moneyAccountId] = a.amount;
        row.sum += cents(a.amount);
        m.set(a.id, row);
      }
    }
    return [...m.values()].sort((a, b) => a.code.localeCompare(b.code)).map(({ sum, ...row }) => ({ ...row, total: fromCents(sum) }));
  };
  const per = (pick: (s: RpSplit) => string) => Object.fromEntries(r.split.map((s) => [s.moneyAccountId, pick(s)]));
  const total = (rec: Record<string, string>) => fromCents(Object.values(rec).reduce((t, v) => t + cents(v), 0n));
  const receiptsTotals = per((s) => s.receiptsTotal);
  const paymentsTotals = per((s) => s.paymentsTotal);
  const opening = Object.fromEntries(r.moneyAccounts.map((a) => [a.id, a.opening]));
  const closing = Object.fromEntries(r.moneyAccounts.map((a) => [a.id, a.closing]));
  return {
    columns,
    receipts: rows('receipts'),
    payments: rows('payments'),
    opening, openingTotal: r.openingTotal,
    receiptsTotals, receiptsTotal: total(receiptsTotals),
    paymentsTotals, paymentsTotal: total(paymentsTotals),
    closing, closingTotal: r.closingTotal,
  };
}

export interface RpContinuousRow { kind: 'opening' | 'receipt' | 'payment' | 'closing'; id: string; code: string; name: string; group: string; amount: string; balance: string | null }
/** Opening balances, then receipts adding to and payments taking from one running balance, then closing balances. */
export function rpContinuous(r: ReceiptsPaymentsResult): RpContinuousRow[] {
  const out: RpContinuousRow[] = [];
  for (const a of r.moneyAccounts) out.push({ kind: 'opening', id: a.id, code: a.code, name: a.name, group: a.subtype === 'cash' ? 'Cash' : 'Bank', amount: a.opening, balance: null });
  let bal = cents(r.openingTotal);
  for (const g of r.receipts) for (const a of g.accounts) { bal += cents(a.amount); out.push({ kind: 'receipt', id: a.id, code: a.code, name: a.name, group: g.name, amount: a.amount, balance: fromCents(bal) }); }
  for (const g of r.payments) for (const a of g.accounts) { bal -= cents(a.amount); out.push({ kind: 'payment', id: a.id, code: a.code, name: a.name, group: g.name, amount: a.amount, balance: fromCents(bal) }); }
  for (const a of r.moneyAccounts) out.push({ kind: 'closing', id: a.id, code: a.code, name: a.name, group: a.subtype === 'cash' ? 'Cash' : 'Bank', amount: a.closing, balance: null });
  return out;
}
