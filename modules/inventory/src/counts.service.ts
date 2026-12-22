import { Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { and, asc, desc, eq, gt, inArray, lte, sql, type SQL } from 'drizzle-orm';
import { Decimal } from 'decimal.js';
import type { AppAbility } from '@erp/authz';
import { DATABASE, type Db, newId, type RequestContext, type Tx } from '@erp/platform';
import { type CountInput, type CountListQuery, DocumentInput } from '@erp/inventory-contracts';
import { CatalogService } from './catalog.service.js';
import { countLines, counts, documents, items, lots, moves, units, warehouses } from './db/schema.js';
import { DocumentsService } from './documents.service.js';
import { toBase } from './engine/units.js';
import { nextNumber } from './numbering.js';
import { StoresService } from './stores.service.js';

type Count = typeof counts.$inferSelect;
const D = (v: Decimal.Value) => new Decimal(v);
const q6 = (d: Decimal) => d.toDecimalPlaces(6).toString();
const fail = (msg: string) => new UnprocessableEntityException(msg);

/**
 * Stock counts. Count what is on the shelf (in any units: 3 case + 5 bottle + 200 ml), compare with
 * what the books expect on that date, and post the difference:
 *   shortage -> adjustment out (loss), stock out "consumption" (kitchen) or stock out "sale" (bar register)
 *   excess   -> adjustment in at average cost, into the newest batch of that item in the store
 */
@Injectable()
export class CountsService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    private readonly catalog: CatalogService,
    private readonly stores: StoresService,
    private readonly docs: DocumentsService,
  ) {}

  list(ctx: RequestContext, ability: AppAbility, q: CountListQuery) {
    return this.db.withTenant(ctx, async (tx) => {
      const ids = await this.stores.ids(tx, ability, 'inventory.count:read', q);
      if (ids && !ids.length) return { total: 0, rows: [] };
      const where: SQL[] = [];
      if (ids) where.push(inArray(counts.warehouseId, ids));
      if (q.status) where.push(eq(counts.status, q.status));
      const cond = where.length ? and(...where) : undefined;
      const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(counts).where(cond);
      const rows = await tx
        .select({ c: counts, lines: sql<number>`(select count(*)::int from inventory.count_lines l where l.count_id = inventory.counts.id)` })
        .from(counts).where(cond).orderBy(desc(counts.date), desc(counts.createdAt)).limit(q.limit).offset(q.offset);
      const wh = await this.names(tx);
      return { total: n, rows: rows.map((r) => ({ ...this.header(r.c, wh), lineCount: r.lines })) };
    });
  }

  get(ctx: RequestContext, ability: AppAbility, id: string) {
    return this.db.withTenant(ctx, async (tx) => this.load(tx, await this.visible(tx, ctx, ability, id, 'inventory.count:read')));
  }

  create(ctx: RequestContext, ability: AppAbility, input: CountInput) {
    return this.db.withTenant(ctx, async (tx) => {
      await this.checkStore(tx, ctx, ability, input);
      const id = newId();
      await tx.insert(counts).values({ id, tenantId: ctx.tenantId, date: input.date, warehouseId: input.warehouseId, status: 'draft', shortageAs: input.shortageAs, notes: input.notes, createdBy: ctx.userId });
      await this.writeLines(tx, ctx, id, input);
      if (input.post) await this.postInTx(tx, ctx, ability, id);
      return this.load(tx, (await tx.select().from(counts).where(eq(counts.id, id)))[0]!);
    });
  }

  update(ctx: RequestContext, ability: AppAbility, id: string, input: CountInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const c = await this.visible(tx, ctx, ability, id, 'inventory.count:create');
      if (c.status !== 'draft') throw fail('Only draft counts can be changed');
      await this.checkStore(tx, ctx, ability, input);
      await tx.update(counts).set({ date: input.date, warehouseId: input.warehouseId, shortageAs: input.shortageAs, notes: input.notes }).where(eq(counts.id, id));
      await tx.delete(countLines).where(eq(countLines.countId, id));
      await this.writeLines(tx, ctx, id, input);
      if (input.post) await this.postInTx(tx, ctx, ability, id);
      return this.load(tx, (await tx.select().from(counts).where(eq(counts.id, id)))[0]!);
    });
  }

  remove(ctx: RequestContext, ability: AppAbility, id: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const c = await this.visible(tx, ctx, ability, id, 'inventory.count:create');
      if (c.status !== 'draft') throw fail('A posted count stays; cancel the documents it made if it was wrong');
      await tx.delete(counts).where(eq(counts.id, id));
    });
  }

  /* ------------------------------ posting ------------------------------ */

  private async postInTx(tx: Tx, ctx: RequestContext, ability: AppAbility, id: string) {
    const [c] = await tx.select().from(counts).where(eq(counts.id, id)).for('update');
    if (!c || c.status !== 'draft') throw fail('Only draft counts can be posted');
    this.stores.assert(ability, 'inventory.count:post', await this.stores.get(tx, ctx, c.warehouseId));
    const lines = await tx.select().from(countLines).where(eq(countLines.countId, id)).orderBy(asc(countLines.lineNo));
    const itemRows = await tx.select().from(items).where(inArray(items.id, lines.map((l) => l.itemId)));
    const byId = new Map(itemRows.map((i) => [i.id, i]));
    const expected = await this.expected(tx, c.warehouseId, c.date, lines.map((l) => l.itemId));

    type RawLine = Record<string, unknown>;
    const short: RawLine[] = [];
    const excess: RawLine[] = [];
    for (const l of lines) {
      const it = byId.get(l.itemId)!;
      const exp = expected.get(l.itemId) ?? D(0);
      const diff = D(l.countedQty).minus(exp);
      await tx.update(countLines).set({ expectedQty: q6(exp), unitCost: (await this.avgCost(tx, c.warehouseId, it.id)).toFixed(10) }).where(eq(countLines.id, l.id));
      if (diff.isZero()) continue;
      if (it.tracking === 'serial') throw fail(`${it.name} is serial-numbered: count shows ${diff.gt(0) ? 'more' : 'fewer'} pieces than the books. Enter a stock in / stock out with the serial numbers instead.`);
      const base = { itemId: it.id, unitId: it.baseUnitId, qty: q6(diff.abs()), serials: [] as string[], notes: `Count ${l.notes ?? ''}`.trim() };
      if (diff.lt(0)) short.push({ ...base, direction: 'out' });
      else {
        // excess goes into the newest batch of the item in this store (batch and expiry are needed for tracked items)
        const [newest] = await tx.select().from(lots).where(and(eq(lots.itemId, it.id), eq(lots.warehouseId, c.warehouseId), eq(lots.inTransit, false)))
          .orderBy(desc(lots.receivedDate), desc(lots.createdAt)).limit(1);
        if ((it.tracking === 'batch' || it.hasExpiry) && !newest) throw fail(`${it.name}: found more than expected, but there is no earlier batch in this store to add it to; enter it as an adjustment with its batch and expiry`);
        excess.push({ ...base, direction: 'in', batchNo: it.tracking === 'batch' ? newest!.batchNo : null, expiryDate: it.hasExpiry ? newest!.expiryDate : null });
      }
    }

    const number = await nextNumber(tx, ctx.tenantId, 'CNT', c.date);
    const ref = { date: c.date, warehouseId: c.warehouseId, reference: number, notes: c.notes, post: true };
    let valueShort = D(0);
    let valueExcess = D(0);
    if (short.length) {
      const input = DocumentInput.parse(c.shortageAs === 'loss'
        ? { ...ref, docType: 'adjustment', lines: short }
        : { ...ref, docType: 'issue', purpose: c.shortageAs, partyName: c.shortageAs === 'sale' ? 'Counter sales (from count)' : null, lines: short.map(({ direction: _d, ...l }) => l) });
      const docId = await this.docs.createInTx(tx, ctx, null, input, { countId: id });
      valueShort = D((await tx.select({ v: documents.valueOut }).from(documents).where(eq(documents.id, docId)))[0]!.v);
    }
    if (excess.length) {
      const docId = await this.docs.createInTx(tx, ctx, null, DocumentInput.parse({ ...ref, docType: 'adjustment', lines: excess }), { countId: id });
      valueExcess = D((await tx.select({ v: documents.valueIn }).from(documents).where(eq(documents.id, docId)))[0]!.v);
    }
    await tx.update(counts).set({ status: 'posted', number, valueShort: valueShort.toFixed(4), valueExcess: valueExcess.toFixed(4), postedBy: ctx.userId, postedAt: new Date() }).where(eq(counts.id, id));
  }

  post(ctx: RequestContext, ability: AppAbility, id: string) {
    return this.db.withTenant(ctx, async (tx) => {
      await this.visible(tx, ctx, ability, id, 'inventory.count:post');
      await this.postInTx(tx, ctx, ability, id);
      return this.load(tx, (await tx.select().from(counts).where(eq(counts.id, id)))[0]!);
    });
  }

  /* ------------------------------ helpers ------------------------------ */

  /** On-hand quantity per item in a store at the end of a date, from the stock ledger. */
  private async expected(tx: Tx, warehouseId: string, date: string, itemIds: string[]) {
    if (!itemIds.length) return new Map<string, Decimal>();
    const rows = await tx.select({ itemId: moves.itemId, qty: sql<string>`sum(${moves.qty})` }).from(moves)
      .where(and(eq(moves.warehouseId, warehouseId), lte(moves.date, date), inArray(moves.itemId, itemIds))).groupBy(moves.itemId);
    return new Map(rows.map((r) => [r.itemId, D(r.qty)]));
  }

  private async avgCost(tx: Tx, warehouseId: string, itemId: string) {
    const [s] = await tx.select({ qty: sql<string>`sum(${lots.qtyLeft})`, value: sql<string>`sum(${lots.qtyLeft} * ${lots.unitCost})` }).from(lots)
      .where(and(eq(lots.itemId, itemId), eq(lots.warehouseId, warehouseId), gt(lots.qtyLeft, '0'), eq(lots.inTransit, false)));
    if (s?.qty && D(s.qty).gt(0)) return D(s.value).div(s.qty);
    const [last] = await tx.select({ c: lots.unitCost }).from(lots).where(eq(lots.itemId, itemId)).orderBy(desc(lots.createdAt)).limit(1);
    return D(last?.c ?? 0);
  }

  private async checkStore(tx: Tx, ctx: RequestContext, ability: AppAbility, input: CountInput) {
    const w = await this.stores.get(tx, ctx, input.warehouseId);
    if (!w.isActive) throw fail(`${w.name} is not active`);
    this.stores.assert(ability, 'inventory.count:create', w);
    if (input.post) this.stores.assert(ability, 'inventory.count:post', w);
    const ids = input.lines.map((l) => l.itemId);
    if (new Set(ids).size !== ids.length) throw fail('An item is on the count twice');
  }

  private async writeLines(tx: Tx, ctx: RequestContext, id: string, input: CountInput) {
    const rows = await tx.select().from(items).where(inArray(items.id, input.lines.map((l) => l.itemId)));
    const byId = new Map(rows.map((r) => [r.id, r]));
    const book = await this.catalog.unitBook(tx, rows);
    await tx.insert(countLines).values(input.lines.map((l, i) => {
      const it = byId.get(l.itemId);
      if (!it) throw fail(`Line ${i + 1}: item not found`);
      if (it.stockMode !== 'stocked') throw fail(`${it.name} is not kept in stock; count its ingredients`);
      const counted = l.entries.reduce((s, e) => s.plus(toBase(e.qty, book.factor(it, e.unitId))), D(0));
      return { id: newId(), tenantId: ctx.tenantId, countId: id, lineNo: i + 1, itemId: it.id, entries: l.entries, countedQty: q6(counted), notes: l.notes };
    }));
  }

  private async visible(tx: Tx, ctx: RequestContext, ability: AppAbility, id: string, key: string) {
    const [c] = await tx.select().from(counts).where(eq(counts.id, id));
    if (!c) throw new NotFoundException('Count not found');
    const w = await this.stores.get(tx, ctx, c.warehouseId);
    if (!this.stores.can(ability, 'inventory.count:read', w)) throw new NotFoundException('Count not found');
    this.stores.assert(ability, key, w);
    return c;
  }

  private async load(tx: Tx, c: Count) {
    const lines = await tx.select().from(countLines).where(eq(countLines.countId, c.id)).orderBy(asc(countLines.lineNo));
    const its = lines.length ? await tx.select().from(items).where(inArray(items.id, lines.map((l) => l.itemId))) : [];
    const byId = new Map(its.map((i) => [i.id, i]));
    const codes = new Map((await tx.select({ id: units.id, code: units.code }).from(units)).map((u) => [u.id, u.code]));
    const live = c.status === 'draft' ? await this.expected(tx, c.warehouseId, c.date, lines.map((l) => l.itemId)) : null;
    const docs = await tx.select({ id: documents.id, number: documents.number, docType: documents.docType, purpose: documents.purpose, status: documents.status, valueIn: documents.valueIn, valueOut: documents.valueOut })
      .from(documents).where(eq(documents.countId, c.id));
    const wh = await this.names(tx);
    const out = [];
    for (const l of lines) {
      const it = byId.get(l.itemId)!;
      const exp = live ? live.get(l.itemId) ?? D(0) : D(l.expectedQty ?? 0);
      const cost = l.unitCost ? D(l.unitCost) : await this.avgCost(tx, c.warehouseId, it.id);
      const diff = D(l.countedQty).minus(exp);
      out.push({
        id: l.id, itemId: it.id, itemCode: it.code, itemName: it.name, baseUnitId: it.baseUnitId, baseUnitCode: codes.get(it.baseUnitId) ?? '', tracking: it.tracking,
        entries: l.entries.map((e) => ({ ...e, unitCode: codes.get(e.unitId) ?? '' })), countedQty: D(l.countedQty).toString(), expectedQty: q6(exp),
        difference: q6(diff), unitCost: cost.toDecimalPlaces(4).toString(), differenceValue: diff.times(cost).toFixed(2), notes: l.notes,
      });
    }
    return { ...this.header(c, wh), lines: out, documents: docs };
  }

  private header(c: Count, wh: Map<string, string>) {
    return {
      id: c.id, number: c.number, date: c.date, status: c.status, shortageAs: c.shortageAs, notes: c.notes, warehouseId: c.warehouseId, warehouseName: wh.get(c.warehouseId) ?? '',
      valueShort: c.valueShort, valueExcess: c.valueExcess, createdAt: c.createdAt, postedAt: c.postedAt,
    };
  }

  private async names(tx: Tx) {
    return new Map((await tx.select({ id: warehouses.id, name: warehouses.name }).from(warehouses)).map((w) => [w.id, w.name]));
  }
}
