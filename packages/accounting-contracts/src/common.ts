import { z } from 'zod';

/** Amounts travel as decimal strings ("1250.50") to avoid floating-point errors. Numbers are accepted on input. */
export const Amount = z
  .union([z.string(), z.number()])
  .transform((v) => (typeof v === 'number' ? v.toString() : v.trim()))
  .refine((v) => /^\d{1,15}(\.\d{1,4})?$/.test(v), 'Amount must be a positive number with up to 4 decimals');

export const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
export const Code = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,19}$/, 'Letters, digits, dot or dash (max 20)');
export const CurrencyCode = z.string().regex(/^[A-Z]{3}$/, 'ISO currency code, e.g. BDT');

export const ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'income', 'expense'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export const ACCOUNT_SUBTYPES = [
  'cash', 'bank', 'receivable', 'payable', 'inventory', 'fixed_asset', 'accumulated_depreciation',
  'tax_receivable', 'tax_payable', 'retained_earnings', 'cost_of_sales', 'depreciation', 'income_tax', 'inter_branch', 'other',
] as const;
export type AccountSubtype = (typeof ACCOUNT_SUBTYPES)[number];

export const JOURNAL_TYPES = ['general', 'sales', 'purchase', 'receipt', 'payment', 'contra', 'opening', 'adjustment'] as const;
export type JournalType = (typeof JOURNAL_TYPES)[number];

export const JOURNAL_STATUSES = ['draft', 'pending_approval', 'posted', 'reversed'] as const;
export type JournalStatus = (typeof JOURNAL_STATUSES)[number];

/** Debit-normal types increase with debits; the others with credits. */
export const DEBIT_NORMAL: readonly AccountType[] = ['asset', 'expense'];

export const BookQuery = z.object({ bookId: z.string().uuid().optional() });
/** A book, narrowed to one branch of its company (omitted: every branch the user may see). */
export const BranchQuery = BookQuery.extend({ branchId: z.string().uuid().optional() });

/** Description of the lines the server adds on the inter-branch account to keep each branch of an entry balanced. */
export const INTER_BRANCH_NOTE = 'Inter-branch';
