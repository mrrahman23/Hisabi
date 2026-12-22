import { z } from 'zod';
import { type AccountSubtype, type AccountType, JOURNAL_TYPES, type JournalType } from './common.js';

/**
 * What an account is used for, as a bookkeeper thinks of it. Every posting account has exactly one
 * kind (from its subtype, else its type). Journal-type rules are written in kinds.
 */
export const ACCOUNT_KINDS = [
  'cash', 'bank', 'receivable', 'payable', 'inventory', 'fixed_asset', 'tax',
  'other_asset', 'other_liability', 'equity', 'income', 'expense',
] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];

export const ACCOUNT_KIND_LABELS: Record<AccountKind, string> = {
  cash: 'Cash', bank: 'Bank', receivable: 'Receivables (customers)', payable: 'Payables (suppliers)',
  inventory: 'Inventory', fixed_asset: 'Fixed assets', tax: 'VAT & taxes', other_asset: 'Other assets',
  other_liability: 'Other liabilities', equity: 'Capital & equity', income: 'Income', expense: 'Expenses',
};

export function accountKind(a: { type: AccountType | string; subtype?: AccountSubtype | string | null }): AccountKind {
  switch (a.subtype) {
    case 'cash': case 'bank': case 'receivable': case 'payable': case 'inventory': return a.subtype;
    case 'fixed_asset': case 'accumulated_depreciation': return 'fixed_asset';
    case 'tax_receivable': case 'tax_payable': return 'tax';
  }
  switch (a.type) {
    case 'asset': return 'other_asset';
    case 'liability': return 'other_liability';
    case 'equity': return 'equity';
    case 'income': return 'income';
    default: return 'expense';
  }
}

/** Kinds allowed on one side; null = any account. */
export const SideRule = z.array(z.enum(ACCOUNT_KINDS)).max(ACCOUNT_KINDS.length).nullable();
export type SideRule = z.infer<typeof SideRule>;
export const JournalTypeRule = z.object({ debit: SideRule, credit: SideRule });
export type JournalTypeRule = z.infer<typeof JournalTypeRule>;

const except = (...k: AccountKind[]) => ACCOUNT_KINDS.filter((x) => !k.includes(x));

/**
 * Recommended rules, Tally style: a payment debits whoever was paid and credits cash/bank (or a
 * discount received); a contra only moves money between cash and bank; and so on.
 */
export const DEFAULT_ACCOUNT_RULES: Record<JournalType, JournalTypeRule> = {
  payment: { debit: except('cash', 'bank'), credit: ['cash', 'bank', 'income'] },
  receipt: { debit: ['cash', 'bank', 'expense'], credit: except('cash', 'bank') },
  contra: { debit: ['cash', 'bank'], credit: ['cash', 'bank'] },
  sales: { debit: ['cash', 'bank', 'receivable', 'expense'], credit: ['income', 'tax'] },
  // other_liability: a supplier's bill clears goods received not invoiced (or an accrual)
  purchase: { debit: ['inventory', 'expense', 'fixed_asset', 'tax', 'other_asset', 'other_liability'], credit: ['payable', 'cash', 'bank', 'income', 'tax'] },
  general: { debit: null, credit: null },
  adjustment: { debit: null, credit: null },
  opening: { debit: null, credit: null },
};

export const NEGATIVE_CASH = ['allow', 'warn', 'block'] as const;

const AccountRef = z.string().uuid().nullable().default(null);
const Text = (max: number) => z.string().trim().max(max).default('');

export const BookSettings = z.object({
  /** Show ledger balances when an account is picked in vouchers and journals. */
  showBalances: z.boolean().default(true),
  /** Voucher and journal numbers: one series for the book (CP-2026-000001) or one per branch (CP-CTG-2026-000001). */
  numbering: z.enum(['book', 'branch']).default('book'),
  /** What happens when a manual entry would take a cash or bank account below zero. */
  negativeCash: z.enum(NEGATIVE_CASH).default('warn'),
  /** Prefilled on vouchers. */
  defaults: z.object({
    cashAccountId: AccountRef,
    bankAccountId: AccountRef,
    discountReceivedAccountId: AccountRef,
    discountAllowedAccountId: AccountRef,
    /** Balances entries between branches; created when first needed. */
    interBranchAccountId: AccountRef.default(null),
  }).default({ cashAccountId: null, bankAccountId: null, discountReceivedAccountId: null, discountAllowedAccountId: null, interBranchAccountId: null }),
  /** Letterhead on printed vouchers and reports. Blank fields are left off; a blank name prints the book's name. */
  company: z.object({
    name: Text(120),
    address: Text(300),
    phone: Text(60),
    email: Text(120),
    taxId: Text(60),
  }).default({ name: '', address: '', phone: '', email: '', taxId: '' }),
  /** Which accounts each journal type may debit and credit (manual entries only; integrations are not limited). */
  accountRules: z.partialRecord(z.enum(JOURNAL_TYPES), JournalTypeRule).default({}),
});
/** Settings as returned by the API: every journal type has a rule. */
export type BookSettings = Omit<z.infer<typeof BookSettings>, 'accountRules'> & { accountRules: Record<JournalType, JournalTypeRule> };
export const UpdateBookSettingsInput = BookSettings;
export type UpdateBookSettingsInput = z.input<typeof UpdateBookSettingsInput>;

/** Stored settings with defaults filled in; anything unreadable falls back to the defaults. */
export function resolveSettings(raw: unknown): BookSettings {
  const parsed = BookSettings.safeParse(raw ?? {});
  const s = parsed.success ? parsed.data : BookSettings.parse({});
  // missing types take the recommended rule
  return { ...s, accountRules: { ...DEFAULT_ACCOUNT_RULES, ...s.accountRules } };
}

/** Whether an account may go on this side of a journal of this type. */
export function allowedOn(settings: Pick<BookSettings, 'accountRules'>, journalType: JournalType, side: 'debit' | 'credit', account: { type: string; subtype?: string | null }): boolean {
  const rule = (settings.accountRules[journalType] ?? DEFAULT_ACCOUNT_RULES[journalType])[side];
  return !rule || rule.includes(accountKind(account));
}

/** "Cash, Bank or Income" for messages. */
export const kindList = (kinds: readonly AccountKind[]) => {
  const l = kinds.map((k) => ACCOUNT_KIND_LABELS[k]);
  return l.length > 1 ? `${l.slice(0, -1).join(', ')} or ${l[l.length - 1]}` : (l[0] ?? 'nothing');
};
