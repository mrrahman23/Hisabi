import { z } from 'zod';
import { ACCOUNT_SUBTYPES, ACCOUNT_TYPES, Code, CurrencyCode } from './common.js';

export const SetupInput = z.object({
  bookName: z.string().trim().min(1).max(120),
  baseCurrency: CurrencyCode.default('BDT'),
  /** 7 = July (Bangladesh fiscal year July-June); 1 = January (calendar year, e.g. KSA). */
  fiscalYearStartMonth: z.number().int().min(1).max(12).default(7),
  timeZone: z.string().default('Asia/Dhaka'),
  chartTemplate: z.enum(['standard', 'empty']).default('standard'),
});
export type SetupInput = z.infer<typeof SetupInput>;

/**
 * Balance shown on entry screens, and whether manual entries may take it past zero:
 * default follows the book setting; restrict refuses an entry that takes the balance past zero to
 * the other side of the account's normal side (more than `balanceLimit`).
 */
export const BALANCE_SETTINGS = ['default', 'show', 'hide', 'show_restrict', 'hide_restrict'] as const;
export type BalanceSetting = (typeof BALANCE_SETTINGS)[number];
export const BALANCE_SETTING_LABELS: Record<BalanceSetting, string> = {
  default: 'Default',
  show: 'Show',
  hide: 'Hide',
  show_restrict: 'Show & restrict',
  hide_restrict: 'Hide & restrict',
};
export const isRestricted = (s: BalanceSetting) => s === 'show_restrict' || s === 'hide_restrict';
const BalanceLimit = z.union([z.string(), z.number()]).transform(String).pipe(z.string().regex(/^\d{1,16}(\.\d{1,4})?$/, 'a non-negative amount'));

export const CreateAccountInput = z.object({
  code: Code,
  name: z.string().trim().min(1).max(150),
  nameLocal: z.string().trim().max(150).nullish(),
  type: z.enum(ACCOUNT_TYPES),
  subtype: z.enum(ACCOUNT_SUBTYPES).nullish(),
  parentId: z.string().uuid().nullish(),
  isGroup: z.boolean().default(false),
  allowManualEntries: z.boolean().default(true),
  balanceSetting: z.enum(BALANCE_SETTINGS).default('default'),
  balanceLimit: BalanceLimit.default('0'),
});
export type CreateAccountInput = z.infer<typeof CreateAccountInput>;

export const UpdateAccountInput = z.object({
  code: Code.optional(),
  name: z.string().trim().min(1).max(150).optional(),
  nameLocal: z.string().trim().max(150).nullish(),
  subtype: z.enum(ACCOUNT_SUBTYPES).nullish(),
  parentId: z.string().uuid().nullish(),
  isActive: z.boolean().optional(),
  allowManualEntries: z.boolean().optional(),
  balanceSetting: z.enum(BALANCE_SETTINGS).optional(),
  balanceLimit: BalanceLimit.optional(),
});
export type UpdateAccountInput = z.infer<typeof UpdateAccountInput>;

export const CreateCostCenterInput = z.object({
  code: Code,
  name: z.string().trim().min(1).max(120),
  parentId: z.string().uuid().nullish(),
});
export type CreateCostCenterInput = z.infer<typeof CreateCostCenterInput>;

export const GenerateYearInput = z.object({
  /** Calendar year in which the fiscal year starts, e.g. 2026 for FY 2026-27. */
  startYear: z.number().int().min(2000).max(2100),
});
export type GenerateYearInput = z.infer<typeof GenerateYearInput>;
