import { z } from 'zod';

/**
 * What an account group of items books to, per purpose. Inventory owns the groups (an item has one);
 * each company book maps them to its own accounts. A blank cell takes the book's default row, and a
 * blank default is created the first time it is needed.
 */
export const ITEM_ACCOUNT_ROLES = [
  'inventory', 'cogs', 'sales', 'sales_return', 'purchase', 'consumption', 'damage',
  'adjustment', 'grni', 'transit_loss', 'production_absorbed', 'opening',
] as const;
export type ItemAccountRole = (typeof ITEM_ACCOUNT_ROLES)[number];

export const ITEM_ACCOUNT_ROLE_INFO: Record<ItemAccountRole, { label: string; hint: string; perGroup: boolean }> = {
  inventory: { label: 'Stock (inventory)', hint: 'Value of stock on hand', perGroup: true },
  cogs: { label: 'Cost of sales', hint: 'Cost of stock sold', perGroup: true },
  sales: { label: 'Sales', hint: 'Income from selling it', perGroup: true },
  sales_return: { label: 'Sales returns', hint: 'Goods customers return', perGroup: true },
  purchase: { label: 'Purchases / expense', hint: 'Services and non-stock items bought', perGroup: true },
  consumption: { label: 'Consumption', hint: 'Stock used in the kitchen, workshop or office', perGroup: true },
  damage: { label: 'Damage & expiry', hint: 'Stock written off as damaged or expired', perGroup: true },
  adjustment: { label: 'Count differences', hint: 'Shortages and surpluses found in counts and adjustments', perGroup: true },
  grni: { label: 'Goods received, not invoiced', hint: 'Stock received before the supplier bill is entered', perGroup: false },
  transit_loss: { label: 'Transit loss', hint: 'Stock lost between stores', perGroup: false },
  production_absorbed: { label: 'Production overhead absorbed', hint: 'Labour and overhead added to finished goods', perGroup: false },
  opening: { label: 'Opening balance equity', hint: 'Other side of opening stock', perGroup: false },
};

export const SaveItemAccountsInput = z.object({
  bookId: z.string().uuid().nullish(),
  /** Cells to set; accountId null clears the cell (it takes the default again). */
  cells: z.array(z.object({
    accountGroupId: z.string().uuid().nullable(),
    role: z.enum(ITEM_ACCOUNT_ROLES),
    accountId: z.string().uuid().nullable(),
  })).min(1).max(2000),
});
export type SaveItemAccountsInput = z.infer<typeof SaveItemAccountsInput>;

export const UNPOSTED_STATUSES = ['open', 'posted', 'dismissed'] as const;
export type UnpostedStatus = (typeof UNPOSTED_STATUSES)[number];
export const UnpostedListQuery = z.object({
  status: z.enum(UNPOSTED_STATUSES).default('open'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
export type UnpostedListQuery = z.infer<typeof UnpostedListQuery>;
export const DismissUnpostedInput = z.object({ note: z.string().trim().min(1).max(300) });
export type DismissUnpostedInput = z.infer<typeof DismissUnpostedInput>;
