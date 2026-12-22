import type { RequestContext } from '@erp/platform';
import { z } from 'zod';

/**
 * For an update (PATCH): every field optional and without its default, so only what is sent changes.
 * (zod keeps a field's default inside .partial(), which would reset fields the caller left out.)
 */
function patchOf<T extends z.ZodRawShape>(schema: z.ZodObject<T>): ReturnType<z.ZodObject<T>['partial']> {
  const shape: Record<string, z.ZodType> = {};
  for (const [k, v] of Object.entries(schema.shape)) shape[k] = (v instanceof z.ZodDefault ? (v.unwrap() as z.ZodType) : (v as z.ZodType)).optional();
  return z.object(shape) as unknown as ReturnType<z.ZodObject<T>['partial']>;
}
import { IsoDate } from './common.js';

/* Customers and suppliers in the books: control accounts per party group, balances, statements, ageing. */

export const PARTY_SIDES = ['customer', 'supplier'] as const;
export type PartySide = (typeof PARTY_SIDES)[number];

export const SavePartyAccountsInput = z.object({
  bookId: z.string().uuid().optional(),
  /** groupId null = the book's default for that kind; accountId null clears the cell. */
  cells: z.array(z.object({ kind: z.enum(PARTY_SIDES), groupId: z.string().uuid().nullable(), accountId: z.string().uuid().nullable() })).max(500),
});
export type SavePartyAccountsInput = z.infer<typeof SavePartyAccountsInput>;

/** Days past the due date (invoice date + the party's credit days). */
export const AGEING_BUCKETS = ['notDue', 'd1_30', 'd31_60', 'd61_90', 'd90plus'] as const;
export type AgeingBucket = (typeof AGEING_BUCKETS)[number];
export const AGEING_LABELS: Record<AgeingBucket, string> = { notDue: 'Not due', d1_30: '1-30 days', d31_60: '31-60 days', d61_90: '61-90 days', d90plus: 'Over 90 days' };

export const PartyBalancesQuery = z.object({
  bookId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  kind: z.enum(PARTY_SIDES),
  groupId: z.string().uuid().optional(),
  /** Just this party (its row is returned even when nothing is outstanding). */
  partyId: z.string().uuid().optional(),
  asOf: IsoDate.optional(),
  /** Also list parties with nothing outstanding. */
  all: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  search: z.string().trim().max(100).optional(),
});
export type PartyBalancesQuery = z.infer<typeof PartyBalancesQuery>;

export const PartyStatementQuery = z.object({
  bookId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  from: IsoDate.optional(),
  to: IsoDate.optional(),
  limit: z.coerce.number().int().min(1).max(5000).default(1000),
});
export type PartyStatementQuery = z.infer<typeof PartyStatementQuery>;

/* ------------------------------------------------------------------ VAT */

export const TAX_KINDS = ['standard', 'reduced', 'truncated', 'zero', 'exempt', 'out_of_scope'] as const;
export type TaxKind = (typeof TAX_KINDS)[number];
export const TAX_KIND_LABELS: Record<TaxKind, string> = {
  standard: 'Standard', reduced: 'Reduced', truncated: 'Truncated (fixed)', zero: 'Zero-rated', exempt: 'Exempt', out_of_scope: 'Outside VAT',
};

const Rate = z.union([z.string(), z.number()]).transform((v) => String(v).trim()).refine((v) => /^\d{1,2}(\.\d{1,4})?$/.test(v), 'A rate in percent, e.g. 15 or 7.5');

const TaxCodeFields = z.object({
  code: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,19}$/, 'Letters, digits, dot or dash (max 20)'),
  name: z.string().trim().min(1).max(120),
  kind: z.enum(TAX_KINDS),
  /** Percent: 15 means 15%. */
  rate: Rate,
  description: z.string().trim().max(300).nullish().transform((v) => (v ? v : null)),
  sort: z.number().int().min(0).max(9999).default(0),
});
const noRateWithoutTax = (t: { kind?: TaxKind | undefined; rate?: string | undefined }) => !t.kind || !['zero', 'exempt', 'out_of_scope'].includes(t.kind) || !t.rate || Number(t.rate) === 0;
export const TaxCodeInput = TaxCodeFields.refine(noRateWithoutTax, { message: 'Zero-rated, exempt and outside-VAT codes have a rate of 0', path: ['rate'] });
export type TaxCodeInput = z.input<typeof TaxCodeInput>;
export const UpdateTaxCodeInput = patchOf(TaxCodeFields.omit({ code: true })).extend({ isActive: z.boolean().optional() })
  .refine(noRateWithoutTax, { message: 'Zero-rated, exempt and outside-VAT codes have a rate of 0', path: ['rate'] });
export type UpdateTaxCodeInput = z.input<typeof UpdateTaxCodeInput>;

export const TAX_ROLES = ['output', 'input'] as const;
export type TaxRole = (typeof TAX_ROLES)[number];
export const TAX_ROLE_LABELS: Record<TaxRole, string> = { output: 'Output VAT (sales)', input: 'Input VAT (purchases)' };

export const SaveTaxAccountsInput = z.object({
  bookId: z.string().uuid().optional(),
  /** taxCodeId null = the book's default; accountId null clears the cell. */
  cells: z.array(z.object({ taxCodeId: z.string().uuid().nullable(), role: z.enum(TAX_ROLES), accountId: z.string().uuid().nullable() })).max(500),
});
export type SaveTaxAccountsInput = z.infer<typeof SaveTaxAccountsInput>;

/** A VAT code as other modules see it (the POS works out VAT with these). */
export interface TaxCodeInfo { id: string; code: string; name: string; kind: TaxKind; rate: string; isActive: boolean }
/* ------------------------------------------------------------------ withholding (VDS, TDS/AIT) */

/**
 * vds: VAT deducted at source (the buyer pays part of the supplier's VAT to the government; Mushak 6.6).
 * tds: income tax deducted at source (AIT) from what the supplier is paid.
 */
export const WITHHOLDING_KINDS = ['vds', 'tds'] as const;
export type WithholdingKind = (typeof WITHHOLDING_KINDS)[number];
export const WITHHOLDING_KIND_LABELS: Record<WithholdingKind, string> = { vds: 'VAT deducted at source (VDS)', tds: 'Tax deducted at source (TDS / AIT)' };
/**
 * What the rate applies to: net = the value before VAT, vat = the VAT charged (100 = all of it),
 * gross = value with VAT. VDS is never more than the VAT on the line.
 */
export const WITHHOLDING_BASES = ['net', 'vat', 'gross'] as const;
export type WithholdingBase = (typeof WITHHOLDING_BASES)[number];
export const WITHHOLDING_BASE_LABELS: Record<WithholdingBase, string> = { net: 'Value before VAT', vat: 'VAT charged', gross: 'Value with VAT' };

const WithholdingRate = z.union([z.string(), z.number()]).transform((v) => String(v).trim()).refine((v) => /^\d{1,3}(\.\d{1,4})?$/.test(v) && Number(v) <= 100, 'A rate in percent, e.g. 5 or 7.5 (at most 100)');
const WithholdingFields = z.object({
  code: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,19}$/, 'Letters, digits, dot or dash (max 20)'),
  name: z.string().trim().min(1).max(120),
  kind: z.enum(WITHHOLDING_KINDS),
  rate: WithholdingRate,
  base: z.enum(WITHHOLDING_BASES),
  /** The law it comes from, printed on certificates, e.g. "ITA 2023 s.89" or "VAT Rule 40". */
  section: z.string().trim().max(60).nullish().transform((v) => (v ? v : null)),
  description: z.string().trim().max(300).nullish().transform((v) => (v ? v : null)),
  sort: z.number().int().min(0).max(9999).default(0),
});
export const WithholdingCodeInput = WithholdingFields.refine((w) => w.kind === 'vds' || w.base !== 'vat', { message: 'Income tax is withheld from the value, not from the VAT', path: ['base'] });
export type WithholdingCodeInput = z.input<typeof WithholdingCodeInput>;
export const UpdateWithholdingCodeInput = patchOf(WithholdingFields.omit({ code: true, kind: true })).extend({ isActive: z.boolean().optional() });
export type UpdateWithholdingCodeInput = z.input<typeof UpdateWithholdingCodeInput>;

export const SaveWithholdingAccountsInput = z.object({
  bookId: z.string().uuid().optional(),
  /** codeId null = the book's default for the kind; accountId null clears the cell. */
  cells: z.array(z.object({ codeId: z.string().uuid().nullable(), kind: z.enum(WITHHOLDING_KINDS), accountId: z.string().uuid().nullable() })).max(500),
});
export type SaveWithholdingAccountsInput = z.infer<typeof SaveWithholdingAccountsInput>;

export interface WithholdingCodeInfo { id: string; code: string; name: string; kind: WithholdingKind; rate: string; base: WithholdingBase; section: string | null; isActive: boolean }

/** What other modules may ask accounting about VAT and withholding. */
export interface TaxApi {
  /** Every VAT code (the standard ones are created on first use). */
  codes(ctx: RequestContext): Promise<TaxCodeInfo[]>;
  /** Every VDS and TDS code (starting ones are created on first use). */
  withholdingCodes(ctx: RequestContext): Promise<WithholdingCodeInfo[]>;
}
export const TAX_API = Symbol('TAX_API');
