import { useCan } from '@/auth/session';
import type { ReorderRow } from '@/features/inventory/api';
import { type OnOrder, useOnOrder } from './api';

/** A reorder row once the store's purchase orders (drafts included) are counted. */
export interface AfterOrders {
  /** Base units still on order, and how much of that is only drafted. */
  onOrder: number; drafts: number; orders: OnOrder['orders'];
  /** Base units still to buy: 0 when nothing is needed. */
  need: number;
  /** Low on the shelf, but what is already ordered lifts it above the reorder level. */
  covered: boolean;
}

/**
 * Same rule as the server's suggestion (fill up to the maximum, or twice the level, or order the fixed reorder
 * quantity) with what is on order counted as coming.
 */
export function afterOrders(r: ReorderRow, o: OnOrder | undefined): AfterOrders {
  const onOrder = Number(o?.qty ?? 0);
  const base = { onOrder, drafts: Number(o?.draftQty ?? 0), orders: o?.orders ?? [] };
  const server = Number(r.suggestedQty ?? 0);
  if (!r.low || r.reorderLevel === null) return { ...base, need: 0, covered: false };
  if (onOrder <= 0) return { ...base, need: server, covered: false };
  const have = Number(r.onHand) + Number(r.incoming) + onOrder;
  if (have > Number(r.reorderLevel)) return { ...base, need: 0, covered: true };
  const target = r.maxQty ? Number(r.maxQty) : Number(r.reorderLevel) * 2;
  const need = r.reorderQty ? Number(r.reorderQty) : Math.max(target - have, 0);
  return { ...base, need: Math.round(need * 1e6) / 1e6, covered: false };
}

/** afterOrders for every row of one store; without purchase access nothing on order is known and rows pass through. */
export function useAfterOrders(warehouseId: string | undefined, rows: ReorderRow[]) {
  const canSee = useCan('purchase.order:read');
  const q = useOnOrder(warehouseId, canSee);
  const by = new Map((q.data ?? []).map((o) => [o.itemId, o]));
  const map = new Map(rows.map((r) => [r.itemId, afterOrders(r, by.get(r.itemId))]));
  return { known: canSee, loading: canSee && q.isPending && !!warehouseId, of: (r: ReorderRow) => map.get(r.itemId) ?? afterOrders(r, undefined) };
}

/** "120 pcs on order (40 drafted)": empty when nothing is. */
export function onOrderText(a: AfterOrders, unit: string, fmt: (n: number) => string) {
  if (a.onOrder <= 0) return '';
  return `${fmt(a.onOrder)} ${unit} on order${a.drafts > 0 ? a.drafts >= a.onOrder ? ' (drafted)' : ` (${fmt(a.drafts)} drafted)` : ''}`;
}
