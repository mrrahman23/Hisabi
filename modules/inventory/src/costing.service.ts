import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import { Decimal } from 'decimal.js';
import { newId, type RequestContext, type Tx, writeOutbox } from '@erp/platform';
import { type CostAdjusted, type CostAdjustmentInput, type DocumentPostedV1, InventoryTopics, type StockValueLineV1 } from '@erp/inventory-contracts';
import { accountGroups, documentLines, documents, items, lots, moves } from './db/schema.js';
import { valueLines } from './documents.service.js';
import { nextNumber } from './numbering.js';
import { StoresService } from './stores.service.js';

const D = (v: Decimal.Value) => new Decimal(v);
const m4 = (d: Decimal) => d.toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
const fail = (msg: string) => new UnprocessableEntityException(msg);

/**
 * Cost adjustments: a supplier bill at another price than the goods were received at, or freight, duty and
 * C&F charges spread over receipts. For each receipt line the change per base unit is added to the unit cost
 * of its lots that still hold stock (and of their copies in other stores, made by transfers), with a
 * value-only move; whatever had already gone out is booked to cost of sales.
 * Accounting books: Dr Stock (on hand) and Cost of sales (gone), Cr Goods received not invoiced.
 */
@Injectable()
export class CostingService {
  constructor(private readonly stores: StoresService) {}

  async adjustInTx(tx: Tx, ctx: RequestContext, input: CostAdjustmentInput): Promise<CostAdjusted | null> {
    const want = new Map<string, Decimal>();
    for (const l of input.lines) want.set(l.receiptLineId, (want.get(l.receiptLineId) ?? D(0)).plus(l.amount));
    for (const [k, v] of want) if (m4(v).isZero()) want.delete(k);
    if (!want.size) return null;

    const src = await tx
      .select({ line: documentLines, doc: documents })
      .from(documentLines).innerJoin(documents, eq(documents.id, documentLines.documentId))
      .where(inArray(documentLines.id, [...want.keys()]));
    if (src.length !== want.size) throw fail('A received line to adjust was not found');
    for (const s of src) {
      if (s.doc.docType !== 'receipt' || s.doc.purpose) throw fail(`${s.doc.number ?? 'A document'} is not a purchase receipt`);
      if (s.doc.status !== 'posted') throw fail(`Receipt ${s.doc.number ?? ''} is ${s.doc.status}`);
    }
    const home = await this.stores.get(tx, ctx, src[0]!.doc.warehouseId);
    const id = newId();
    await tx.insert(documents).values({
      id, tenantId: ctx.tenantId, docType: 'cost', status: 'draft', date: input.date, warehouseId: home.id, toWarehouseId: null, purpose: null,
      partyId: input.partyId ?? null, partyName: input.partyName ?? null, reference: input.reference, notes: input.notes ?? null,
      recipeId: null, extraCost: '0', requestId: null, valueIn: '0', valueOut: '0', createdBy: ctx.userId, countId: null,
    });
    const itemRows = await tx.select().from(items).where(inArray(items.id, [...new Set(src.map((s) => s.line.itemId))]));
    const itemById = new Map(itemRows.map((i) => [i.id, i]));

    let onHandTotal = D(0);
    const out: CostAdjusted['lines'] = [];
    const expensedByKey = new Map<string, StockValueLineV1>();
    for (const [n, s] of src.entries()) {
      const amount = m4(want.get(s.line.id)!);
      const lineId = newId();
      await tx.insert(documentLines).values({
        id: lineId, tenantId: ctx.tenantId, documentId: id, lineNo: n + 1, direction: 'in', itemId: s.line.itemId, unitId: s.line.unitId,
        qty: s.line.qty, baseQty: s.line.baseQty, rate: null, amount: amount.toFixed(4), price: null, batchNo: null, expiryDate: null, mfgDate: null,
        serials: [], lotId: null, notes: `${s.doc.number}`, sourceLineId: s.line.id, expensed: null,
      });
      const perUnit = amount.div(s.line.baseQty);
      // the lots the line made, and their copies made by transfers
      const family = await tx.execute<{ id: string }>(sql`
        with recursive fam(id) as (
          select distinct lot_id from inventory.moves where line_id = ${s.line.id} and qty > 0 and not is_reversal
          union select l.id from inventory.lots l join fam on l.origin_lot_id = fam.id)
        select id from fam`);
      const lotRows = family.rows.length
        ? await tx.select().from(lots).where(and(inArray(lots.id, family.rows.map((r) => r.id)), gt(lots.qtyLeft, '0'))).for('update')
        : [];
      const item = itemById.get(s.line.itemId)!;
      if (lotRows.some((l) => l.inTransit)) throw fail(`Some ${item.name} from ${s.doc.number} is on its way between stores; receive that transfer first`);
      let onHand = D(0);
      for (const lot of lotRows) {
        const old = D(lot.unitCost);
        const next = Decimal.max(old.plus(perUnit), 0);
        const v = m4(D(lot.qtyLeft).times(next.minus(old)));
        await tx.update(lots).set({ unitCost: next.toFixed(10) }).where(eq(lots.id, lot.id));
        if (v.isZero()) continue;
        await tx.insert(moves).values({
          id: newId(), tenantId: ctx.tenantId, documentId: id, lineId, itemId: lot.itemId, warehouseId: lot.warehouseId, lotId: lot.id,
          date: input.date, qty: '0', value: v.toFixed(4), isReversal: false,
        });
        onHand = onHand.plus(v);
      }
      const expensed = amount.minus(onHand);
      await tx.update(documentLines).set({ expensed: expensed.toFixed(4) }).where(eq(documentLines.id, lineId));
      onHandTotal = onHandTotal.plus(onHand);
      out.push({ receiptLineId: s.line.id, amount: amount.toFixed(4), onHand: onHand.toFixed(4), expensed: expensed.toFixed(4) });
      if (!expensed.isZero()) {
        // booked where the goods were received
        const store = await this.stores.get(tx, ctx, s.doc.warehouseId);
        const key = `${item.accountGroupId ?? ''}|${store.branchId ?? ''}|${store.companyId ?? ''}`;
        const cur = expensedByKey.get(key) ?? {
          groupId: item.accountGroupId, groupName: null, lineGroupId: item.accountGroupId, lineGroupName: null,
          warehouseId: store.id, branchId: store.branchId, companyId: store.companyId, value: '0',
        };
        cur.value = D(cur.value).plus(expensed).toFixed(4);
        expensedByKey.set(key, cur);
      }
    }
    const groupIds = [...new Set([...expensedByKey.values()].map((e) => e.groupId).filter((x): x is string => !!x))];
    const groupNames = new Map(groupIds.length ? (await tx.select({ id: accountGroups.id, name: accountGroups.name }).from(accountGroups).where(inArray(accountGroups.id, groupIds))).map((g) => [g.id, g.name]) : []);
    const expensedLines = [...expensedByKey.values()].filter((e) => !D(e.value).isZero())
      .map((e) => ({ ...e, groupName: e.groupId ? groupNames.get(e.groupId) ?? null : null, lineGroupName: e.groupId ? groupNames.get(e.groupId) ?? null : null }));
    const expensedTotal = expensedLines.reduce((t, e) => t.plus(e.value), D(0));

    const number = await nextNumber(tx, ctx.tenantId, 'CA', input.date);
    await tx.update(documents).set({ status: 'posted', number, valueIn: onHandTotal.toFixed(4), valueOut: '0', postedBy: ctx.userId, postedAt: new Date() }).where(eq(documents.id, id));
    const event: DocumentPostedV1 = {
      documentId: id, number, docType: 'cost', purpose: null, date: input.date, warehouseId: home.id,
      valueIn: onHandTotal.toFixed(4), valueOut: '0', extraCost: '0', toWarehouseId: null, inTransit: false,
      branchId: home.branchId, companyId: home.companyId, toBranchId: null, toCompanyId: null,
      partyId: input.partyId ?? null, partyName: input.partyName ?? null, reference: input.reference, userId: ctx.userId,
      lines: await valueLines(tx, id), expensed: expensedLines,
    };
    await writeOutbox(tx, 'inventory', { tenantId: ctx.tenantId, topic: InventoryTopics.DocumentPosted, payload: event });
    return { documentId: id, number, onHand: onHandTotal.toFixed(4), expensed: expensedTotal.toFixed(4), lines: out };
  }
}
