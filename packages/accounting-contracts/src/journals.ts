import { z } from 'zod';
import { Amount, IsoDate, JOURNAL_STATUSES, JOURNAL_TYPES } from './common.js';

export const JournalLineInput = z
  .object({
    /** May be left out on a customer or supplier line: the party group's control account is used. */
    accountId: z.string().uuid().optional(),
    debit: Amount.optional(),
    credit: Amount.optional(),
    description: z.string().trim().max(300).nullish(),
    costCenterId: z.string().uuid().nullish(),
    branchId: z.string().uuid().nullish(),
    partyId: z.string().uuid().nullish(),
  })
  .refine((l) => {
    const d = Number(l.debit ?? 0);
    const c = Number(l.credit ?? 0);
    return (d > 0) !== (c > 0);
  }, 'Each line needs either a debit or a credit amount (not both)')
  .refine((l) => !!l.accountId || !!l.partyId, { message: 'Choose an account or a customer/supplier', path: ['accountId'] });
export type JournalLineInput = z.infer<typeof JournalLineInput>;

export const JournalInput = z.object({
  bookId: z.string().uuid().optional(),
  /** The branch the entry belongs to; lines without their own branch take it. Default: the company's head office. */
  branchId: z.string().uuid().optional(),
  journalType: z.enum(JOURNAL_TYPES).default('general'),
  date: IsoDate,
  memo: z.string().trim().max(500).default(''),
  reference: z.string().trim().max(100).nullish(),
  lines: z.array(JournalLineInput).min(2).max(500),
  /** Integrations: identify the source document so retries never double-book. */
  externalSystem: z.string().regex(/^[a-z][a-z0-9_.:-]{1,59}$/).nullish(),
  externalId: z.string().min(1).max(100).nullish(),
  /** Post immediately (subject to permission, policies and approval workflows). */
  post: z.boolean().default(false),
});
export type JournalInput = z.infer<typeof JournalInput>;

export const UpdateJournalInput = JournalInput.omit({ bookId: true, externalSystem: true, externalId: true, post: true });
export type UpdateJournalInput = z.infer<typeof UpdateJournalInput>;

export const ReverseJournalInput = z.object({
  date: IsoDate.optional(),
  memo: z.string().trim().max(500).optional(),
});
export type ReverseJournalInput = z.infer<typeof ReverseJournalInput>;

export const JournalListQuery = z.object({
  bookId: z.string().uuid().optional(),
  /** Journals with lines in this branch. */
  branchId: z.string().uuid().optional(),
  status: z.enum(JOURNAL_STATUSES).optional(),
  journalType: z.enum(JOURNAL_TYPES).optional(),
  /** Number series, e.g. CP for cash payment vouchers. */
  series: z.string().regex(/^[A-Z]{2,4}$/).optional(),
  from: IsoDate.optional(),
  to: IsoDate.optional(),
  accountId: z.string().uuid().optional(),
  search: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type JournalListQuery = z.infer<typeof JournalListQuery>;
