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
import type { RequestContext } from '@erp/platform';

/* Customers and suppliers ("parties"). One list: a distributor who also sells you packaging is one party
 * with both roles. Each role puts the party in a group; Accounting maps every group to a control account
 * per book, and tags journal lines with the party. */

export const PARTY_KINDS = ['customer', 'supplier'] as const;
export type PartyKind = (typeof PARTY_KINDS)[number];
export const PARTY_KIND_LABELS: Record<PartyKind, string> = { customer: 'Customer', supplier: 'Supplier' };

export const PartyCode = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,29}$/, 'Letters, digits, dot, dash or underscore (max 30)');
const optText = (max: number) => z.string().trim().max(max).nullish().transform((v) => (v ? v : null));
const Money = z.union([z.string(), z.number()]).transform((v) => String(v).trim()).refine((v) => /^\d{1,15}(\.\d{1,2})?$/.test(v), 'Enter an amount, e.g. 50000 or 50000.00');

export const PartyGroupInput = z.object({
  code: PartyCode,
  name: z.string().trim().min(1).max(120),
  kind: z.enum(PARTY_KINDS),
  description: optText(300),
  sort: z.number().int().min(0).max(9999).default(0),
});
export type PartyGroupInput = z.input<typeof PartyGroupInput>;
export const UpdatePartyGroupInput = patchOf(PartyGroupInput.omit({ code: true, kind: true })).extend({ isActive: z.boolean().optional() });
export type UpdatePartyGroupInput = z.infer<typeof UpdatePartyGroupInput>;

const PartyFields = z.object({
  /** Left out: C-0001 for customers, S-0001 for suppliers, P-0001 for both. */
  code: PartyCode.optional(),
  name: z.string().trim().min(1).max(150),
  /** Name in Bangla or another script, for printing. */
  nameLocal: optText(150),
  isCustomer: z.boolean().default(false),
  isSupplier: z.boolean().default(false),
  /** Left out for a customer: the first customer group. */
  customerGroupId: z.string().uuid().nullish(),
  supplierGroupId: z.string().uuid().nullish(),
  contactName: optText(120),
  phone: optText(40),
  email: z.string().trim().max(120).email('Enter a valid email').nullish().or(z.literal('')).transform((v) => (v ? v : null)),
  address: optText(300),
  city: optText(80),
  /** VAT registration (BIN) or other tax number. */
  taxId: optText(40),
  /** Days allowed before an invoice is due; 0 = cash or on receipt. */
  creditDays: z.number().int().min(0).max(365).default(0),
  /** Most a customer may owe; empty = no limit. */
  creditLimit: Money.nullish().transform((v) => v ?? null),
  /** The VAT code used on this party's lines unless the item says otherwise (Accounting › VAT codes). */
  vatCode: z.string().trim().max(20).nullish().transform((v) => (v ? v : null)),
  /** Suppliers: VAT deducted at source and income tax deducted at source on their bills (Accounting › Withholding). */
  vdsCode: z.string().trim().max(20).nullish().transform((v) => (v ? v : null)),
  tdsCode: z.string().trim().max(20).nullish().transform((v) => (v ? v : null)),
  notes: optText(1000),
});

export const PartyInput = PartyFields.refine((p) => p.isCustomer || p.isSupplier, { message: 'A party is a customer, a supplier or both', path: ['isCustomer'] });
export type PartyInput = z.input<typeof PartyInput>;
export const UpdatePartyInput = patchOf(PartyFields.omit({ code: true })).extend({ isActive: z.boolean().optional() });
export type UpdatePartyInput = z.input<typeof UpdatePartyInput>;

export const PartyListQuery = z.object({
  search: z.string().trim().max(100).optional(),
  kind: z.enum(PARTY_KINDS).optional(),
  groupId: z.string().uuid().optional(),
  status: z.enum(['active', 'inactive', 'all']).default('active'),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});
export type PartyListQuery = z.infer<typeof PartyListQuery>;

/** A party as other modules see it. */
export interface PartyInfo {
  id: string;
  code: string;
  name: string;
  isCustomer: boolean;
  isSupplier: boolean;
  customerGroupId: string | null;
  supplierGroupId: string | null;
  creditDays: number;
  creditLimit: string | null;
  vatCode: string | null;
  vdsCode: string | null;
  tdsCode: string | null;
  taxId: string | null;
  isActive: boolean;
}

export interface PartyGroupInfo { id: string; code: string; name: string; kind: PartyKind; sort: number; isActive: boolean }

/**
 * What other modules may ask the parties module. In-process today; a client of the parties service
 * when it runs on its own.
 */
export interface PartiesApi {
  /** Parties by id (missing ids are left out). */
  get(ctx: RequestContext, ids: string[]): Promise<PartyInfo[]>;
  /** Every party with this role (active or not), by name. */
  list(ctx: RequestContext, opts?: { kind?: PartyKind }): Promise<PartyInfo[]>;
  /** Every group, active or not, in display order. */
  groups(ctx: RequestContext): Promise<PartyGroupInfo[]>;
}
export const PARTIES_API = Symbol('PARTIES_API');
