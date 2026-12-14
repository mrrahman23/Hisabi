import { z } from 'zod';
import { IsoDate, JOURNAL_TYPES } from './common.js';

/**
 * A posting rule turns a business event from any software (POS sale, payroll run, hotel
 * checkout) into a journal, so the sender never needs to know the chart of accounts.
 *
 * Expressions:
 *   "$.total"                    a payload field ($ = payload root)
 *   "@.amount"                   a field of the current item inside forEach
 *   "$.subtotal - $.discount"    arithmetic: + - * / and parentheses
 * Templates ("Sale {{$.invoice_no}}") interpolate fields into text.
 * Accounts are chosen by code, either fixed ("4100") or from the payload ("{{@.revenue_account}}").
 */
export const RuleLine = z.object({
  side: z.enum(['debit', 'credit']),
  account: z.string().min(1).max(60),
  amount: z.string().min(1).max(300),
  forEach: z.string().regex(/^\$(\.[A-Za-z_][A-Za-z0-9_]*)+$/).optional(),
  description: z.string().max(300).optional(),
  costCenter: z.string().max(60).optional(),
  branchId: z.string().max(60).optional(),
  partyId: z.string().max(60).optional(),
});
export type RuleLine = z.infer<typeof RuleLine>;

export const PostingRuleDefinition = z.object({
  journalType: z.enum(JOURNAL_TYPES).default('general'),
  memo: z.string().max(300).default(''),
  reference: z.string().max(100).optional(),
  /** Payload path holding the accounting date (YYYY-MM-DD); defaults to the event's occurredAt date. */
  date: z.string().optional(),
  lines: z.array(RuleLine).min(2).max(50),
});
export type PostingRuleDefinition = z.infer<typeof PostingRuleDefinition>;

export const EventType = z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/, 'e.g. sales.invoice_issued');

export const CreatePostingRuleInput = z.object({
  bookId: z.string().uuid().optional(),
  eventType: EventType,
  name: z.string().trim().min(1).max(120),
  definition: PostingRuleDefinition,
});
export type CreatePostingRuleInput = z.infer<typeof CreatePostingRuleInput>;

export const AccountingEventInput = z.object({
  bookId: z.string().uuid().optional(),
  eventType: EventType,
  /** Unique id of the event in the sending system: retries with the same id return the same journal. */
  eventId: z.string().min(1).max(100),
  sourceSystem: z.string().regex(/^[a-z][a-z0-9_.-]{1,40}$/).default('external'),
  occurredAt: IsoDate.optional(),
  payload: z.record(z.string(), z.unknown()),
  post: z.boolean().default(true),
});
export type AccountingEventInput = z.infer<typeof AccountingEventInput>;

export const TestPostingRuleInput = z.object({
  bookId: z.string().uuid().optional(),
  definition: PostingRuleDefinition,
  payload: z.record(z.string(), z.unknown()),
  occurredAt: IsoDate.optional(),
});
export type TestPostingRuleInput = z.infer<typeof TestPostingRuleInput>;
