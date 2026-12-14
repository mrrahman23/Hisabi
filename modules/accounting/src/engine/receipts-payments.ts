import { Decimal } from 'decimal.js';

export interface RpLine { journalId: string; accountId: string; debit: Decimal.Value; credit: Decimal.Value }

/**
 * Attributes each journal's net cash movement to the accounts on the other side.
 *
 * For a journal that brings money in (net debit N on the money accounts), N is shared among the
 * other accounts it credits, in proportion to those credits; money going out is shared among the
 * accounts it debits. So a receipt of 9,700 settling a 10,000 invoice with a 300 discount shows
 * 9,700 against the customer and nothing against the discount. Shares are rounded to 4 decimals
 * and the last one takes the remainder, so totals always reconcile exactly.
 */
export function allocateCashMovements(lines: RpLine[], money: ReadonlySet<string>): { receipts: Map<string, Decimal>; payments: Map<string, Decimal> } {
  const receipts = new Map<string, Decimal>();
  const payments = new Map<string, Decimal>();
  const byJournal = new Map<string, Map<string, Decimal>>(); // journal -> account -> net debit
  for (const l of lines) {
    const j = byJournal.get(l.journalId) ?? new Map<string, Decimal>();
    j.set(l.accountId, (j.get(l.accountId) ?? new Decimal(0)).plus(l.debit).minus(l.credit));
    byJournal.set(l.journalId, j);
  }
  for (const acc of byJournal.values()) {
    let net = new Decimal(0);
    for (const [id, v] of acc) if (money.has(id)) net = net.plus(v);
    if (net.isZero()) continue; // transfer among money accounts, or no money at all
    const inflow = net.gt(0);
    // the other side: accounts credited (money in) or debited (money out)
    const sources = [...acc].filter(([id, v]) => !money.has(id) && (inflow ? v.lt(0) : v.gt(0))).map(([id, v]) => [id, v.abs()] as const);
    const base = sources.reduce((s, [, v]) => s.plus(v), new Decimal(0));
    if (base.isZero()) continue;
    const target = inflow ? receipts : payments;
    let left = net.abs();
    sources.forEach(([id, v], i) => {
      const share = i === sources.length - 1 ? left : net.abs().times(v).div(base).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
      left = left.minus(share);
      target.set(id, (target.get(id) ?? new Decimal(0)).plus(share));
    });
  }
  return { receipts, payments };
}
