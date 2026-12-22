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

/* The organization: companies (legal entities), their branches, and the locations inside a branch
 * where people work or stock is kept: warehouses, showrooms, shops, factories, kitchens, offices. */

export const Code = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,29}$/, 'Letters, digits, dot, dash or underscore (max 30)');
const optText = (max: number) => z.string().trim().max(max).nullish().transform((v) => (v ? v : null));

export const LOCATION_KINDS = ['warehouse', 'showroom', 'shop', 'factory', 'kitchen', 'office', 'other'] as const;
export type LocationKind = (typeof LOCATION_KINDS)[number];
export const LOCATION_KIND_LABELS: Record<LocationKind, string> = {
  warehouse: 'Warehouse', showroom: 'Showroom', shop: 'Shop / outlet', factory: 'Factory', kitchen: 'Kitchen', office: 'Office', other: 'Other',
};

export const CompanyInput = z.object({
  code: Code,
  name: z.string().trim().min(1).max(150),
  legalName: optText(200),
  taxId: optText(60),
  address: optText(300),
  phone: optText(40),
  email: optText(120),
});
export type CompanyInput = z.infer<typeof CompanyInput>;
export const UpdateCompanyInput = patchOf(CompanyInput.omit({ code: true })).extend({ isActive: z.boolean().optional() });
export type UpdateCompanyInput = z.infer<typeof UpdateCompanyInput>;

export const BranchInput = z.object({
  companyId: z.string().uuid(),
  code: Code,
  name: z.string().trim().min(1).max(150),
  address: optText(300),
  phone: optText(40),
});
export type BranchInput = z.infer<typeof BranchInput>;
export const UpdateBranchInput = patchOf(BranchInput.omit({ code: true, companyId: true })).extend({ isActive: z.boolean().optional() });
export type UpdateBranchInput = z.infer<typeof UpdateBranchInput>;

export const LocationInput = z.object({
  /** Optional: adopt an id already used elsewhere (e.g. an inventory store created before the org existed). */
  id: z.string().uuid().optional(),
  branchId: z.string().uuid(),
  code: Code,
  name: z.string().trim().min(1).max(150),
  kind: z.enum(LOCATION_KINDS).default('warehouse'),
  /** Can stock be kept here? Offices usually not. */
  holdsStock: z.boolean().optional(),
  address: optText(300),
});
export type LocationInput = z.input<typeof LocationInput>;
export const UpdateLocationInput = z.object({
  name: z.string().trim().min(1).max(150).optional(),
  kind: z.enum(LOCATION_KINDS).optional(),
  holdsStock: z.boolean().optional(),
  address: optText(300).optional(),
  isActive: z.boolean().optional(),
});
export type UpdateLocationInput = z.infer<typeof UpdateLocationInput>;

export const OrgSetupInput = z.object({
  companyName: z.string().trim().min(1).max(150),
  branchName: z.string().trim().min(1).max(150).default('Head office'),
});
export type OrgSetupInput = z.input<typeof OrgSetupInput>;

/** A location with its branch and company, as other modules see it. */
export interface LocationInfo {
  id: string; code: string; name: string; kind: LocationKind; holdsStock: boolean; isActive: boolean; address: string | null;
  branchId: string; branchCode: string; branchName: string; companyId: string; companyCode: string; companyName: string;
}

export interface BranchInfo { id: string; code: string; name: string; isActive: boolean; companyId: string; companyCode: string; companyName: string }
/** legalName, taxId (BIN) and address are printed on documents such as withholding certificates. */
export interface CompanyInfo { id: string; code: string; name: string; isActive: boolean; legalName?: string | null; taxId?: string | null; address?: string | null }

/**
 * What other modules may ask the organization module. In-process today; an HTTP/gRPC client
 * when org runs as its own service.
 */
export interface OrgApi {
  /** Locations of the tenant (optionally only these ids), with branch and company. */
  locations(ctx: RequestContext, opts?: { ids?: string[]; holdsStock?: boolean }): Promise<LocationInfo[]>;
  /** Companies, oldest first (the first is the default company). */
  companies(ctx: RequestContext): Promise<CompanyInfo[]>;
  /** Branches with their company, oldest first per company (the first is the head office). */
  branches(ctx: RequestContext): Promise<BranchInfo[]>;
  /** The first company and its head-office branch, created when missing. */
  ensureDefault(ctx: RequestContext, input: { companyName: string }): Promise<{ companyId: string; branchId: string }>;
  /** Create a location (with a given id), or return it if it exists. */
  ensureLocation(ctx: RequestContext, input: LocationInput): Promise<LocationInfo>;
}
export const ORG_API = Symbol('ORG_API');

export const OrgTopics = { LocationChanged: 'org.location.changed.v1' } as const;
