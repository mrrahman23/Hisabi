import { z } from 'zod';
import { Amount, IsoDate } from './common.js';

/**
 * Cash/bank payment and receipt vouchers: the everyday entry screen.
 * One cash or bank account on one side, any number of "particulars" on the other, and an
 * optional discount. The server turns it into a balanced journal:
 *
 *   payment: Dr each particular            Cr cash/bank (total - discount), Cr discount account
 *   receipt: Cr each particular            Dr cash/bank (total - discount), Dr discount account
 */
export const VOUCHER_KINDS = ['payment', 'receipt'] as const;
export type VoucherKind = (typeof VOUCHER_KINDS)[number];
export const VOUCHER_MODES = ['cash', 'bank'] as const;
export type VoucherMode = (typeof VOUCHER_MODES)[number];

/** Number series per voucher: CP-2026-000001, BP-..., CR-..., BR-... */
export const VOUCHER_SERIES: Record<VoucherKind, Record<VoucherMode, string>> = {
  payment: { cash: 'CP', bank: 'BP' },
  receipt: { cash: 'CR', bank: 'BR' },
};

export const VoucherLineInput = z.object({
  /** May be left out when a party is given: the control account of its group is used. */
  accountId: z.string().uuid().optional(),
  /** The customer (receipt) or supplier (payment) this line settles. */
  partyId: z.string().uuid().nullish(),
  amount: Amount,
  description: z.string().trim().max(300).nullish(),
  costCenterId: z.string().uuid().nullish(),
}).refine((l) => !!l.accountId || !!l.partyId, { message: 'Choose an account or a customer/supplier', path: ['accountId'] });
export type VoucherLineInput = z.infer<typeof VoucherLineInput>;

export const VoucherInput = z
  .object({
    bookId: z.string().uuid().optional(),
    /** The branch whose cash or bank this is. Default: the company's head office. */
    branchId: z.string().uuid().optional(),
    kind: z.enum(VOUCHER_KINDS),
    mode: z.enum(VOUCHER_MODES),
    date: IsoDate,
    /** The cash or bank account money leaves (payment) or enters (receipt). */
    cashAccountId: z.string().uuid(),
    /** Cheque or transfer number for bank vouchers, or any reference. */
    reference: z.string().trim().max(100).nullish(),
    narration: z.string().trim().max(500).default(''),
    /** Default cost centre for lines that do not set their own. */
    costCenterId: z.string().uuid().nullish(),
    lines: z.array(VoucherLineInput).min(1).max(200),
    /** Discount received (payment) or allowed (receipt). */
    discountAccountId: z.string().uuid().nullish(),
    discountAmount: Amount.optional(),
    post: z.boolean().default(true),
    /** Integrations: idempotency, as for journals. */
    externalSystem: z.string().regex(/^[a-z][a-z0-9_.:-]{1,59}$/).nullish(),
    externalId: z.string().min(1).max(100).nullish(),
  })
  .refine((v) => !v.discountAmount || Number(v.discountAmount) === 0 || !!v.discountAccountId, {
    message: 'Choose the discount account', path: ['discountAccountId'],
  })
  .refine((v) => v.lines.every((l) => Number(l.amount) > 0), { message: 'Every line needs an amount', path: ['lines'] })
  .refine((v) => v.lines.every((l) => l.accountId !== v.cashAccountId), {
    message: 'A particular cannot be the same account as the cash/bank account', path: ['lines'],
  });
export type VoucherInput = z.infer<typeof VoucherInput>;
