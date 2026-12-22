import { Decimal } from 'decimal.js';

export interface PickLot { id: string; qtyLeft: string; unitCost: string; expiryDate: string | null; receivedDate: string; createdAt: Date | string; batchNo: string | null; serialNo: string | null }
export interface Allocation { lotId: string; qty: Decimal; value: Decimal }

export class AllocationError extends Error {}

/**
 * The order stock leaves in: earliest expiry first (FEFO), then oldest receipt (FIFO).
 * Lots without an expiry go after those with one.
 */
export function pickOrder<T extends PickLot>(lots: T[]): T[] {
  const t = (v: Date | string) => new Date(v).getTime();
  return [...lots].sort((a, b) => {
    if (a.expiryDate !== b.expiryDate) {
      if (!a.expiryDate) return 1;
      if (!b.expiryDate) return -1;
      return a.expiryDate < b.expiryDate ? -1 : 1;
    }
    if (a.receivedDate !== b.receivedDate) return a.receivedDate < b.receivedDate ? -1 : 1;
    return t(a.createdAt) - t(b.createdAt);
  });
}

/** Take `need` base units from the lots in pick order; value at each lot's cost, rounded to 4 decimals. */
export function allocate(lots: PickLot[], need: Decimal): { allocations: Allocation[]; short: Decimal } {
  const allocations: Allocation[] = [];
  let left = need;
  for (const lot of pickOrder(lots)) {
    if (left.lte(0)) break;
    const avail = new Decimal(lot.qtyLeft);
    if (avail.lte(0)) continue;
    const take = Decimal.min(avail, left);
    allocations.push({ lotId: lot.id, qty: take, value: take.times(lot.unitCost).toDecimalPlaces(4, Decimal.ROUND_HALF_UP) });
    left = left.minus(take);
  }
  return { allocations, short: Decimal.max(left, 0) };
}

/** Expiry from manufacturing (or receipt) date plus shelf life, as YYYY-MM-DD. */
export function expiryFromShelfLife(from: string, days: number): string {
  const d = new Date(`${from}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
