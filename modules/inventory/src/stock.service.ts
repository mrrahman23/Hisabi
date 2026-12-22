import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, desc, eq, gt, inArray, ne, sql, type SQL } from 'drizzle-orm';
import type { AppAbility } from '@erp/authz';
import { Decimal } from 'decimal.js';
import { DATABASE, type Db, type RequestContext, type Tx } from '@erp/platform';
import type { ItemLedgerQuery, LotsQuery, ReorderQuery, StockCheckQuery, StockQuery, StoreItemsInput } from '@erp/inventory-contracts';
import { CatalogService, variantLabel } from './catalog.service.js';
import { categories, documents, items, lots, moves, storeItems, units, warehouses } from './db/schema.js';
import { CategoryTree } from './classification.service.js';
import { StoresService } from './stores.service.js';

const D = (v: Decimal.Value) => new Decimal(v);
const q = (v: Decimal.Value) => D(v).toDecimalPlaces(6).toString();

/** Read side: stock on hand, the item stock card, batches and expiry, serial history. */
@Injectable()
export class StockService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    private readonly stores: StoresService,
    private readonly catalog: CatalogService,
  ) {}

  /**
   * Stock checker: the scanned item, its stock store by store, and its product's other sizes/colours
   * with theirs. Quantities show for stores the user may see; other stores say only whether they have it.
   */
  async check(ctx: RequestContext, ability: AppAbility, p: StockCheckQuery) {
    const storeList = await this.stores.list(ctx);
    return this.db.withTenant(ctx, async (tx) => {
      const found = p.itemId ? { item: (await tx.select().from(items).where(eq(items.id, p.itemId)))[0], unitId: null, qty: null } : await this.catalog.findByCode(tx, p.code!);
      if (!found?.item) throw new NotFoundException(p.code ? `Nothing found for ${p.code}` : 'Item not found');
      const item = found.item;
      const productId = item.variantOptions ? item.id : item.parentId;
      const [product] = productId ? await tx.select().from(items).where(eq(items.id, productId)) : [];
      const family = product ? await tx.select().from(items).where(eq(items.parentId, product.id)).orderBy(asc(items.code)) : [item];
      const ids = family.map((f) => f.id);
      const today = new Date().toISOString().slice(0, 10);
      const rows = ids.length ? await tx
        .select({ itemId: lots.itemId, warehouseId: lots.warehouseId, inTransit: lots.inTransit, qty: sql<string>`sum(${lots.qtyLeft})`,
          expired: sql<string>`coalesce(sum(${lots.qtyLeft}) filter (where ${lots.expiryDate} < ${today}), 0)` })
        .from(lots).where(and(inArray(lots.itemId, ids), gt(lots.qtyLeft, '0'))).groupBy(lots.itemId, lots.warehouseId, lots.inTransit) : [];
      const visible = (w: { id: string; branchId: string | null; companyId: string | null }) =>
        this.stores.can(ability, 'inventory.report:read', w) || this.stores.can(ability, 'inventory.document:read', w);
      const here = p.warehouseId ? storeList.find((w) => w.id === p.warehouseId) : undefined;
      const stores = storeList.filter((w) => w.isActive)
        .sort((a, b) => Number(b.id === here?.id) - Number(a.id === here?.id)
          || Number(b.branchId === here?.branchId) - Number(a.branchId === here?.branchId)
          || Number(b.companyId === here?.companyId) - Number(a.companyId === here?.companyId) || a.name.localeCompare(b.name));
      const qtyOf = (itemId: string, warehouseId: string, transit = false) => rows.filter((r) => r.itemId === itemId && r.warehouseId === warehouseId && r.inTransit === transit)
        .reduce((s, r) => s.plus(r.qty).minus(transit ? 0 : r.expired), D(0));
      const { un } = await this.names(tx);
      const variants = family.map((f) => {
        let seen = D(0);
        let elsewhere = false;
        for (const w of stores) {
          const n = qtyOf(f.id, w.id);
          if (visible(w)) seen = seen.plus(n); else if (n.gt(0)) elsewhere = true;
        }
        return {
          itemId: f.id, code: f.code, name: f.name, label: variantLabel(f.variantValues, product?.variantOptions), values: f.variantValues, barcode: f.barcode,
          salePrice: f.salePrice, isActive: f.isActive, here: here ? q(qtyOf(f.id, here.id)) : null, total: q(seen), elsewhere,
        };
      });
      const lotRows = await tx.select().from(lots).where(and(eq(lots.itemId, item.id), gt(lots.qtyLeft, '0'), eq(lots.inTransit, false))).orderBy(asc(lots.expiryDate), asc(lots.receivedDate));
      return {
        scanned: { itemId: item.id, unitId: found.unitId, qty: found.qty },
        item: { id: item.id, code: item.code, name: item.name, barcode: item.barcode, salePrice: item.salePrice, baseUnitCode: un.get(item.baseUnitId) ?? '', isProduct: !!item.variantOptions, stockMode: item.stockMode, tracking: item.tracking, hasExpiry: item.hasExpiry },
        product: product ? { id: product.id, code: product.code, name: product.name, options: product.variantOptions ?? [] } : null,
        variants: product ? variants : [],
        stores: stores.map((w) => {
          const show = visible(w);
          const per = Object.fromEntries(family.map((f) => {
            const n = qtyOf(f.id, w.id);
            return [f.id, show ? q(n) : n.gt(0)];
          }));
          const coming = family.reduce((s, f) => s.plus(qtyOf(f.id, w.id, true)), D(0));
          return { warehouseId: w.id, name: w.name, kind: w.kind, branchName: w.branchName, companyName: w.companyName, here: w.id === here?.id, visible: show, qty: per, incoming: show ? q(coming) : null };
        }).filter((s) => s.visible || Object.values(s.qty).some((v) => v === true)),
        lots: item.tracking === 'none' && !item.hasExpiry ? [] : lotRows.filter((l) => visible(stores.find((w) => w.id === l.warehouseId) ?? { id: l.warehouseId, branchId: null, companyId: null }))
          .slice(0, 100).map((l) => ({ warehouseId: l.warehouseId, batchNo: l.batchNo, serialNo: l.serialNo, expiryDate: l.expiryDate, qty: q(l.qtyLeft), expired: !!l.expiryDate && l.expiryDate < today })),
      };
    });
  }

  private async names(tx: Tx) {
    const wh = new Map((await tx.select({ id: warehouses.id, name: warehouses.name }).from(warehouses)).map((w) => [w.id, w.name]));
    const un = new Map((await tx.select({ id: units.id, code: units.code }).from(units)).map((u) => [u.id, u.code]));
    return { wh, un };
  }

  /** Quantity and value per item from the stock ledger, as of a date (default: everything posted). */
  summary(ctx: RequestContext, ability: AppAbility, p: StockQuery) {
    return this.db.withTenant(ctx, async (tx) => {
      const ids = await this.stores.ids(tx, ability, 'inventory.report:read', p);
      const mw: SQL[] = [];
      if (ids) mw.push(ids.length ? inArray(moves.warehouseId, ids) : sql`false`);
      if (p.asOf) mw.push(sql`${moves.date} <= ${p.asOf}`);
      const totals = tx
        .select({ itemId: moves.itemId, qty: sql<string>`sum(${moves.qty})`.as('qty'), value: sql<string>`sum(${moves.value})`.as('value') })
        .from(moves)
        .where(mw.length ? and(...mw) : undefined)
        .groupBy(moves.itemId)
        .as('t');
      const tree = new CategoryTree(await tx.select().from(categories));
      const iw: SQL[] = [];
      if (p.search) {
        const s = `%${p.search.toLowerCase()}%`;
        iw.push(sql`(lower(${items.name}) like ${s} or lower(${items.code}) like ${s} or ${items.barcode} = ${p.search})`);
      }
      if (p.categoryId) iw.push(inArray(items.categoryId, tree.descendants(p.categoryId)));
      iw.push(eq(items.stockMode, 'stocked'));
      if (!p.includeZero) iw.push(sql`coalesce(${totals.qty}, 0) <> 0`);
      const rows = await tx
        .select({ item: items, qty: totals.qty, value: totals.value })
        .from(items)
        .leftJoin(totals, eq(totals.itemId, items.id))
        .where(iw.length ? and(...iw) : undefined)
        .orderBy(asc(items.name));
      // what expires within 30 days, per item
      const soon = await tx.execute<{ item_id: string; qty: string; first: string }>(sql`
        select item_id, sum(qty_left) as qty, min(expiry_date)::text as first from inventory.lots
        where qty_left > 0 and not in_transit and expiry_date is not null and expiry_date <= current_date + 30
        ${ids ? (ids.length ? sql`and warehouse_id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})` : sql`and false`) : sql``}
        group by item_id`);
      const exp = new Map(soon.rows.map((r) => [r.item_id, r]));
      const { un } = await this.names(tx);
      let totalValue = D(0);
      const out = rows.map(({ item, qty, value }) => {
        const qd = D(qty ?? 0);
        totalValue = totalValue.plus(value ?? 0);
        const e = exp.get(item.id);
        return {
          itemId: item.id, code: item.code, name: item.name, category: tree.path(item.categoryId), categoryId: item.categoryId, tracking: item.tracking, hasExpiry: item.hasExpiry,
          baseUnitId: item.baseUnitId, baseUnitCode: un.get(item.baseUnitId) ?? '', salesUnitId: item.salesUnitId, qty: q(qd), value: D(value ?? 0).toFixed(4),
          avgCost: qd.gt(0) ? D(value ?? 0).div(qd).toDecimalPlaces(4).toString() : null,
          reorderLevel: item.reorderLevel, low: item.reorderLevel !== null && qd.lte(item.reorderLevel),
          expiringQty: e ? q(e.qty) : '0', firstExpiry: e?.first ?? null,
        };
      });
      return { asOf: p.asOf ?? null, rows: out, totalValue: totalValue.toFixed(4) };
    });
  }

  /** Stock card: every posted movement of an item, one row per document line, with a running balance. */
  ledger(ctx: RequestContext, ability: AppAbility, p: ItemLedgerQuery) {
    return this.db.withTenant(ctx, async (tx) => {
      const ids = await this.stores.ids(tx, ability, 'inventory.report:read', p);
      const [item] = await tx.select().from(items).where(eq(items.id, p.itemId));
      if (!item) throw new NotFoundException('Item not found');
      const base: SQL[] = [eq(moves.itemId, p.itemId), ne(documents.status, 'cancelled')];
      if (ids) base.push(ids.length ? inArray(moves.warehouseId, ids) : sql`false`);
      let openQty = D(0);
      let openValue = D(0);
      if (p.from) {
        const [o] = await tx.select({ qty: sql<string>`coalesce(sum(${moves.qty}), 0)`, value: sql<string>`coalesce(sum(${moves.value}), 0)` })
          .from(moves).innerJoin(documents, eq(documents.id, moves.documentId)).where(and(...base, sql`${moves.date} < ${p.from}`));
        openQty = D(o!.qty);
        openValue = D(o!.value);
      }
      const where = [...base];
      if (p.from) where.push(sql`${moves.date} >= ${p.from}`);
      if (p.to) where.push(sql`${moves.date} <= ${p.to}`);
      const rows = await tx
        .select({
          documentId: moves.documentId, lineId: moves.lineId, warehouseId: moves.warehouseId, date: moves.date,
          number: documents.number, docType: documents.docType, purpose: documents.purpose, partyName: documents.partyName, reference: documents.reference,
          qty: sql<string>`sum(${moves.qty})`, value: sql<string>`sum(${moves.value})`,
          batches: sql<string | null>`string_agg(distinct ${lots.batchNo}, ', ')`, serials: sql<number>`count(${lots.serialNo})::int`,
          first: sql<Date>`min(${moves.createdAt})`,
        })
        .from(moves)
        .innerJoin(documents, eq(documents.id, moves.documentId))
        .innerJoin(lots, eq(lots.id, moves.lotId))
        .where(and(...where))
        .groupBy(moves.documentId, moves.lineId, moves.warehouseId, moves.date, documents.number, documents.docType, documents.purpose, documents.partyName, documents.reference)
        .orderBy(asc(moves.date), sql`min(${moves.createdAt})`);
      const { wh, un } = await this.names(tx);
      let bq = openQty;
      let bv = openValue;
      const out = rows.map((r) => {
        bq = bq.plus(r.qty);
        bv = bv.plus(r.value);
        const qd = D(r.qty);
        return {
          date: r.date, documentId: r.documentId, number: r.number, docType: r.docType, purpose: r.purpose, partyName: r.partyName, reference: r.reference,
          warehouseName: wh.get(r.warehouseId) ?? '', batches: r.batches, serialCount: r.serials,
          qtyIn: qd.gt(0) ? q(qd) : '0', qtyOut: qd.lt(0) ? q(qd.neg()) : '0', value: D(r.value).toFixed(4), balanceQty: q(bq), balanceValue: bv.toFixed(4),
        };
      });
      return {
        item: { id: item.id, code: item.code, name: item.name, baseUnitCode: un.get(item.baseUnitId) ?? '', tracking: item.tracking, hasExpiry: item.hasExpiry },
        openingQty: q(openQty), openingValue: openValue.toFixed(4), rows: out, closingQty: q(bq), closingValue: bv.toFixed(4),
      };
    });
  }

  /** Batches / lots, e.g. what can be picked, or what is expiring. */
  lots(ctx: RequestContext, ability: AppAbility, p: LotsQuery) {
    return this.db.withTenant(ctx, async (tx) => {
      const ids = await this.stores.ids(tx, ability, 'inventory.document:read', p);
      const where: SQL[] = [];
      if (ids) where.push(ids.length ? inArray(lots.warehouseId, ids) : sql`false`);
      if (!p.includeEmpty) where.push(gt(lots.qtyLeft, '0'));
      where.push(eq(lots.inTransit, false));
      if (p.itemId) where.push(eq(lots.itemId, p.itemId));
      if (p.expiringWithinDays !== undefined) where.push(sql`${lots.expiryDate} is not null and ${lots.expiryDate} <= current_date + ${p.expiringWithinDays}::int`);
      if (p.search) {
        const s = `%${p.search.toLowerCase()}%`;
        where.push(sql`(lower(coalesce(${lots.batchNo}, '')) like ${s} or lower(coalesce(${lots.serialNo}, '')) like ${s} or lower(${items.name}) like ${s} or lower(${items.code}) like ${s})`);
      }
      const rows = await tx
        .select({ lot: lots, itemCode: items.code, itemName: items.name, baseUnitId: items.baseUnitId, number: documents.number })
        .from(lots)
        .innerJoin(items, eq(items.id, lots.itemId))
        .innerJoin(documents, eq(documents.id, lots.documentId))
        .where(where.length ? and(...where) : undefined)
        .orderBy(sql`${lots.expiryDate} asc nulls last`, asc(lots.receivedDate), asc(lots.createdAt))
        .limit(2000);
      const { wh, un } = await this.names(tx);
      const today = new Date().toISOString().slice(0, 10);
      return rows.map(({ lot, ...x }) => ({
        id: lot.id, itemId: lot.itemId, itemCode: x.itemCode, itemName: x.itemName, warehouseId: lot.warehouseId, warehouseName: wh.get(lot.warehouseId) ?? '',
        batchNo: lot.batchNo, serialNo: lot.serialNo, expiryDate: lot.expiryDate, mfgDate: lot.mfgDate, receivedDate: lot.receivedDate,
        qtyIn: q(lot.qtyIn), qtyLeft: q(lot.qtyLeft), baseUnitCode: un.get(x.baseUnitId) ?? '', unitCost: D(lot.unitCost).toDecimalPlaces(4).toString(),
        value: D(lot.qtyLeft).times(lot.unitCost).toFixed(2), documentId: lot.documentId, documentNumber: x.number,
        daysLeft: lot.expiryDate ? Math.round((Date.parse(lot.expiryDate) - Date.parse(today)) / 86_400_000) : null,
      }));
    });
  }

  /** Where a serial number is now, and everything that happened to it. */
  serial(ctx: RequestContext, ability: AppAbility, serial: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const ids = await this.stores.ids(tx, ability, 'inventory.report:read');
      const all = await tx
        .select({ lot: lots, itemCode: items.code, itemName: items.name })
        .from(lots)
        .innerJoin(items, eq(items.id, lots.itemId))
        .where(sql`lower(${lots.serialNo}) = lower(${serial})`)
        .orderBy(desc(lots.createdAt));
      // a serial is visible when it ever sat in a store this user may see
      const items_ = new Set(all.filter((f) => !ids || ids.includes(f.lot.warehouseId)).map((f) => f.lot.itemId));
      const found = all.filter((f) => items_.has(f.lot.itemId));
      const { wh } = await this.names(tx);
      const byItem = new Map<string, typeof found>();
      for (const f of found) byItem.set(f.lot.itemId, [...(byItem.get(f.lot.itemId) ?? []), f]);
      const result = [];
      for (const [itemId, list] of byItem) {
        const lotIds = list.map((l) => l.lot.id);
        const history = await tx
          .select({ date: moves.date, qty: moves.qty, warehouseId: moves.warehouseId, isReversal: moves.isReversal, documentId: documents.id, number: documents.number, docType: documents.docType, purpose: documents.purpose, partyName: documents.partyName, status: documents.status, at: moves.createdAt })
          .from(moves)
          .innerJoin(documents, eq(documents.id, moves.documentId))
          .where(sql`${moves.lotId} in (${sql.join(lotIds.map((id) => sql`${id}`), sql`, `)})`)
          .orderBy(asc(moves.createdAt));
        const now = list.find((l) => D(l.lot.qtyLeft).gt(0));
        const last = [...history].reverse().find((h) => !h.isReversal && h.status === 'posted' && D(h.qty).lt(0));
        result.push({
          itemId, itemCode: list[0]!.itemCode, itemName: list[0]!.itemName, serialNo: list[0]!.lot.serialNo,
          inStock: !!now, warehouseName: now ? wh.get(now.lot.warehouseId) ?? '' : null, expiryDate: (now ?? list[0]!).lot.expiryDate,
          lastOut: !now && last ? { date: last.date, number: last.number, docType: last.docType, purpose: last.purpose, partyName: last.partyName } : null,
          history: history.map((h) => ({ date: h.date, documentId: h.documentId, number: h.number, docType: h.docType, purpose: h.purpose, partyName: h.partyName, warehouseName: wh.get(h.warehouseId) ?? '', direction: D(h.qty).gt(0) ? 'in' : 'out', isReversal: h.isReversal })),
        });
      }
      return result;
    });
  }

  /* ------------------------------ per-store settings and reorder ------------------------------ */

  /**
   * Items of one store with stock, what is on its way, reorder level / quantity and shelf location.
   * all=false: only those at or below their level (the reorder list); all=true: every stocked item (to edit the settings).
   */
  reorder(ctx: RequestContext, ability: AppAbility, p: ReorderQuery) {
    return this.db.withTenant(ctx, async (tx) => {
      const w = await this.stores.get(tx, ctx, p.warehouseId);
      this.stores.assert(ability, 'inventory.report:read', w);
      const its = await tx.select().from(items).where(and(eq(items.stockMode, 'stocked'), eq(items.isActive, true), sql`${items.variantOptions} is null`)).orderBy(asc(items.name));
      const onHand = new Map((await tx.select({ itemId: moves.itemId, qty: sql<string>`sum(${moves.qty})` }).from(moves).where(eq(moves.warehouseId, w.id)).groupBy(moves.itemId)).map((r) => [r.itemId, D(r.qty)]));
      const incoming = new Map((await tx.select({ itemId: lots.itemId, qty: sql<string>`sum(${lots.qtyLeft})` }).from(lots).where(and(eq(lots.warehouseId, w.id), eq(lots.inTransit, true))).groupBy(lots.itemId)).map((r) => [r.itemId, D(r.qty)]));
      const settings = new Map((await tx.select().from(storeItems).where(eq(storeItems.warehouseId, w.id))).map((r) => [r.itemId, r]));
      const { un } = await this.names(tx);
      const tree = new CategoryTree(await tx.select().from(categories));
      const rows = [];
      for (const it of its) {
        const st = settings.get(it.id);
        const have = onHand.get(it.id) ?? D(0);
        const coming = incoming.get(it.id) ?? D(0);
        const level = st?.reorderLevel ?? it.reorderLevel;
        const low = level !== null && have.plus(coming).lte(level);
        if (!p.all && !low) continue;
        let suggest: Decimal | null = null;
        if (low) {
          const target = st?.maxQty ? D(st.maxQty) : D(level!).times(2);
          suggest = st?.reorderQty ? D(st.reorderQty) : Decimal.max(target.minus(have).minus(coming), 0);
        }
        rows.push({
          itemId: it.id, code: it.code, name: it.name, category: tree.path(it.categoryId), categoryId: it.categoryId, baseUnitId: it.baseUnitId, baseUnitCode: un.get(it.baseUnitId) ?? '',
          onHand: q(have), incoming: q(coming), reorderLevel: level, storeReorderLevel: st?.reorderLevel ?? null, itemReorderLevel: it.reorderLevel,
          reorderQty: st?.reorderQty ?? null, maxQty: st?.maxQty ?? null, binLocation: st?.binLocation ?? null, saleMode: st?.saleMode ?? null, makeIfShort: it.makeIfShort, low, suggestedQty: suggest ? q(suggest) : null,
        });
      }
      return { warehouseId: w.id, warehouseName: w.name, rows };
    });
  }

  saveStoreItems(ctx: RequestContext, ability: AppAbility, warehouseId: string, input: StoreItemsInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const w = await this.stores.get(tx, ctx, warehouseId);
      this.stores.assert(ability, 'inventory.store:manage', w);
      for (const r of input.items) {
        const values = { reorderLevel: r.reorderLevel ?? null, reorderQty: r.reorderQty ?? null, maxQty: r.maxQty ?? null, binLocation: r.binLocation ?? null, ...(r.saleMode === undefined ? {} : { saleMode: r.saleMode }), updatedAt: new Date() };
        await tx.insert(storeItems).values({ tenantId: ctx.tenantId, warehouseId: w.id, itemId: r.itemId, ...values })
          .onConflictDoUpdate({ target: [storeItems.tenantId, storeItems.warehouseId, storeItems.itemId], set: values });
      }
      return { saved: input.items.length };
    });
  }

  /* ------------------------------ stock by location ------------------------------ */

  /** Quantity of every item in every store the user may see (plus what is on its way to each), for a company / branch view. */
  matrix(ctx: RequestContext, ability: AppAbility, p: StockQuery) {
    return this.db.withTenant(ctx, async (tx) => {
      const ids = await this.stores.ids(tx, ability, 'inventory.report:read', p);
      let ws = (await tx.select().from(warehouses).orderBy(asc(warehouses.name))).filter((w) => !ids || ids.includes(w.id));
      const wIds = ws.map((w) => w.id);
      if (!wIds.length) return { stores: [], rows: [] };
      const mw: SQL[] = [inArray(moves.warehouseId, wIds)];
      if (p.asOf) mw.push(sql`${moves.date} <= ${p.asOf}`);
      const qty = await tx.select({ itemId: moves.itemId, warehouseId: moves.warehouseId, qty: sql<string>`sum(${moves.qty})`, value: sql<string>`sum(${moves.value})` })
        .from(moves).where(and(...mw)).groupBy(moves.itemId, moves.warehouseId);
      const transit = await tx.select({ itemId: lots.itemId, warehouseId: lots.warehouseId, qty: sql<string>`sum(${lots.qtyLeft})` })
        .from(lots).where(and(eq(lots.inTransit, true), inArray(lots.warehouseId, wIds))).groupBy(lots.itemId, lots.warehouseId);
      // a closed store gets a column only while something is still in it
      const holds = (id: string) => qty.some((x) => x.warehouseId === id && !D(x.qty).isZero()) || transit.some((x) => x.warehouseId === id && !D(x.qty).isZero());
      ws = ws.filter((w) => w.isActive || holds(w.id));
      const tree = new CategoryTree(await tx.select().from(categories));
      const iw: SQL[] = [eq(items.stockMode, 'stocked')];
      if (p.search) {
        const s = `%${p.search.toLowerCase()}%`;
        iw.push(sql`(lower(${items.name}) like ${s} or lower(${items.code}) like ${s} or lower(coalesce(${items.genericName}, '')) like ${s})`);
      }
      if (p.categoryId) iw.push(inArray(items.categoryId, tree.descendants(p.categoryId)));
      const its = await tx.select().from(items).where(and(...iw)).orderBy(asc(items.name));
      const { un } = await this.names(tx);
      const rows = its.map((it) => {
        const cells: Record<string, { qty: string; value: string; inTransit: string }> = {};
        let total = D(0);
        let totalValue = D(0);
        for (const w of ws) {
          const m = qty.find((x) => x.itemId === it.id && x.warehouseId === w.id);
          const t = transit.find((x) => x.itemId === it.id && x.warehouseId === w.id);
          if (!m && !t) continue;
          cells[w.id] = { qty: q(m?.qty ?? 0), value: D(m?.value ?? 0).toFixed(2), inTransit: q(t?.qty ?? 0) };
          total = total.plus(m?.qty ?? 0);
          totalValue = totalValue.plus(m?.value ?? 0);
        }
        return { itemId: it.id, code: it.code, name: it.name, category: tree.path(it.categoryId), categoryId: it.categoryId, baseUnitCode: un.get(it.baseUnitId) ?? '', cells, total: q(total), totalValue: totalValue.toFixed(2) };
      }).filter((r) => p.includeZero || Object.keys(r.cells).length > 0);
      return {
        stores: ws.map((w) => ({ id: w.id, code: w.code, name: w.name, kind: w.kind, branchId: w.branchId, companyId: w.companyId })),
        rows,
      };
    });
  }

  /**
   * Inventory dashboard: the last six calendar months of stock coming in and going out (by value), the stock
   * value at each month end, where it came from and went, and today's value per store.
   * Cancelled documents are left out (their reversal cancels them). Landed-cost revaluations are not movements.
   * Transfers count only when they cross the edge of the stores in view; inside it they just move stock around.
   */
  dashboard(ctx: RequestContext, ability: AppAbility, p: StockQuery) {
    return this.db.withTenant(ctx, async (tx) => {
      const ids = await this.stores.ids(tx, ability, 'inventory.report:read', p);
      const list = (xs: string[]) => sql.join(xs.map((x) => sql`${x}`), sql`, `);
      const inScope = (col: SQL) => (ids ? (ids.length ? sql`${col} in (${list(ids)})` : sql`false`) : sql`true`);

      const [{ today }] = (await tx.execute<{ today: string }>(sql`select current_date::text as today`)).rows as [{ today: string }];
      const [ty, tm] = today.split('-').map(Number) as [number, number];
      const months = Array.from({ length: 6 }, (_, k) => {
        const idx = ty * 12 + (tm - 1) - (5 - k);
        const [y, m] = [Math.floor(idx / 12), (idx % 12) + 1];
        const from = `${y}-${String(m).padStart(2, '0')}-01`;
        const to = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
        return { month: new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en', { month: 'short', year: 'numeric', timeZone: 'UTC' }), from, to };
      });
      const start = months[0]!.from;

      // one row per month × bucket; bucket names say where stock came from (in) or went (out)
      const flow = await tx.execute<{ month: string; bucket: string; dir: 'in' | 'out'; value: string }>(sql`
        select to_char(m.date, 'YYYY-MM') as month,
          case
            when m.value >= 0 then case d.doc_type
              when 'opening' then 'opening' when 'production' then 'produced' when 'transfer' then 'transfer_in' when 'adjustment' then 'adjusted'
              else case when d.purpose = 'customer_return' then 'customer_return' else 'purchased' end end
            else case d.doc_type
              when 'production' then 'used' when 'transfer' then 'transfer_out' when 'adjustment' then 'adjusted'
              else case d.purpose when 'sale' then 'sold' when 'consumption' then 'used' when 'damage' then 'damaged' when 'return' then 'supplier_return' else 'other' end end
          end as bucket,
          case when m.value >= 0 then 'in' else 'out' end as dir,
          abs(sum(m.value))::text as value
        from inventory.moves m join inventory.documents d on d.id = m.document_id
        where d.status = 'posted' and not m.is_reversal and d.doc_type <> 'cost' and m.date >= ${start} and m.date <= ${months[5]!.to}
          and ${inScope(sql`m.warehouse_id`)}
          and (d.doc_type <> 'transfer' or not ${inScope(sql`(case when m.warehouse_id = d.warehouse_id then d.to_warehouse_id else d.warehouse_id end)`)})
        group by 1, 2, 3`);

      // stock value at each month end: everything before the window, then a running total
      const before = await tx.execute<{ value: string | null }>(sql`
        select sum(value)::text as value from inventory.moves where date < ${start} and ${inScope(sql`warehouse_id`)}`);
      const perMonth = await tx.execute<{ month: string; value: string }>(sql`
        select to_char(date, 'YYYY-MM') as month, sum(value)::text as value from inventory.moves
        where date >= ${start} and date <= ${months[5]!.to} and ${inScope(sql`warehouse_id`)} group by 1`);
      const delta = new Map(perMonth.rows.map((r) => [r.month, D(r.value)]));
      let running = D(before.rows[0]?.value ?? 0);

      const inBy: Record<string, string> = {};
      const outBy: Record<string, string> = {};
      const add = (rec: Record<string, string>, k: string, v: string) => { rec[k] = D(rec[k] ?? 0).plus(v).toFixed(2); };
      const series = months.map((mo) => {
        const key = mo.from.slice(0, 7);
        let inV = D(0), outV = D(0);
        for (const r of flow.rows.filter((x) => x.month === key)) {
          if (r.dir === 'in') { inV = inV.plus(r.value); add(inBy, r.bucket, r.value); } else { outV = outV.plus(r.value); add(outBy, r.bucket, r.value); }
        }
        running = running.plus(delta.get(key) ?? 0);
        return { ...mo, in: inV.toFixed(2), out: outV.toFixed(2), closingValue: running.toFixed(2) };
      });

      const perStore = await tx.execute<{ warehouse_id: string; value: string }>(sql`
        select warehouse_id, sum(value)::text as value from inventory.moves where ${inScope(sql`warehouse_id`)} group by 1`);
      const { wh } = await this.names(tx);
      const byStore = perStore.rows
        .map((r) => ({ warehouseId: r.warehouse_id, name: wh.get(r.warehouse_id) ?? '—', value: D(r.value).toFixed(2) }))
        .filter((r) => D(r.value).abs().gt(0.005))
        .sort((a, b) => D(b.value).cmp(a.value));

      return { asOf: today, months: series, inBy, outBy, byStore };
    });
  }


  /**
   * How healthy the shelves are: days of cover per item (on hand against what was sold or used in the last 30 days),
   * stock that has not moved, sell-through per category, expiry exposure by value, and count accuracy over the last 90 days.
   */
  health(ctx: RequestContext, ability: AppAbility, p: StockQuery) {
    return this.db.withTenant(ctx, async (tx) => {
      const ids = await this.stores.ids(tx, ability, 'inventory.report:read', p);
      const list = (xs: string[]) => sql.join(xs.map((x) => sql`${x}`), sql`, `);
      const inScope = (col: SQL) => (ids ? (ids.length ? sql`${col} in (${list(ids)})` : sql`false`) : sql`true`);
      const [{ today }] = (await tx.execute<{ today: string }>(sql`select current_date::text as today`)).rows as [{ today: string }];
      // "out" = what the business used up: sold, consumed, or put into production (not transfers, damage, returns or count corrections)
      const sale = sql`d.status = 'posted' and not m.is_reversal and m.qty < 0
        and (d.doc_type = 'production' or (d.doc_type = 'issue' and coalesce(d.purpose, 'sale') in ('sale', 'consumption')))`;

      const onHand = await tx.execute<{ item_id: string; qty: string; value: string }>(sql`
        select item_id, sum(qty)::text as qty, sum(value)::text as value from inventory.moves where ${inScope(sql`warehouse_id`)}
        group by 1 having sum(qty) <> 0`);
      const sold = await tx.execute<{ item_id: string; qty30: string; cost30: string; cost365: string }>(sql`
        select m.item_id,
          coalesce(-sum(m.qty) filter (where m.date > current_date - 30), 0)::text as qty30,
          coalesce(-sum(m.value) filter (where m.date > current_date - 30), 0)::text as cost30,
          (-sum(m.value))::text as cost365
        from inventory.moves m join inventory.documents d on d.id = m.document_id
        where ${sale} and m.date > current_date - 365 and ${inScope(sql`m.warehouse_id`)} group by 1`);
      const itemRows = await tx.select({ id: items.id, code: items.code, name: items.name, categoryId: items.categoryId, baseUnitId: items.baseUnitId, stockMode: items.stockMode }).from(items);
      const cats = await tx.select({ id: categories.id, parentId: categories.parentId, name: categories.name }).from(categories);
      const catById = new Map(cats.map((c) => [c.id, c]));
      const topCat = (id: string | null) => { let c = id ? catById.get(id) : undefined; while (c?.parentId && catById.get(c.parentId)) c = catById.get(c.parentId); return c?.name ?? 'Uncategorised'; };
      const { un } = await this.names(tx);
      const info = new Map(itemRows.map((i) => [i.id, i]));
      const soldBy = new Map(sold.rows.map((r) => [r.item_id, r]));

      const rows = onHand.rows.flatMap((r) => {
        const it = info.get(r.item_id);
        if (!it || it.stockMode !== 'stocked' || D(r.qty).lte(0)) return [];
        const s = soldBy.get(r.item_id);
        const perDay = D(s?.qty30 ?? 0).div(30);
        const cover = perDay.gt(0) ? D(r.qty).div(perDay).toDecimalPlaces(0).toNumber() : null;
        const status = cover === null ? 'idle' : cover < 7 ? 'critical' : cover < 30 ? 'watch' : 'healthy';
        return [{ itemId: it.id, code: it.code, name: it.name, category: topCat(it.categoryId), unitCode: un.get(it.baseUnitId) ?? '', qty: D(r.qty).toString(), value: D(r.value).toFixed(2), sold30: D(s?.qty30 ?? 0).toString(), cover, status }];
      }).sort((a, b) => (a.cover ?? 1e9) - (b.cover ?? 1e9));

      const value = rows.reduce((t, r) => t.plus(r.value), D(0));
      const cost365 = sold.rows.reduce((t, r) => t.plus(r.cost365), D(0));
      const covers = rows.map((r) => r.cover).filter((c): c is number => c !== null).sort((a, b) => a - b);
      const median = covers.length ? covers[Math.floor(covers.length / 2)]! : null;

      const byCat = new Map<string, { value: Decimal; sold: Decimal }>();
      for (const r of rows) { const c = byCat.get(r.category) ?? { value: D(0), sold: D(0) }; c.value = c.value.plus(r.value); byCat.set(r.category, c); }
      for (const s of sold.rows) {
        const it = info.get(s.item_id); if (!it) continue;
        const k = topCat(it.categoryId); const c = byCat.get(k) ?? { value: D(0), sold: D(0) }; c.sold = c.sold.plus(s.cost30); byCat.set(k, c);
      }
      const categoriesOut = [...byCat].map(([name, c]) => ({
        name, value: c.value.toFixed(2), sold30: c.sold.toFixed(2),
        sellThrough: c.value.plus(c.sold).gt(0) ? c.sold.div(c.value.plus(c.sold)).times(100).toDecimalPlaces(1).toNumber() : 0,
      })).sort((a, b) => D(b.value).cmp(a.value));

      const exp = await tx.execute<{ bucket: string; value: string; lots: number }>(sql`
        select case when expiry_date < current_date then 'expired' when expiry_date <= current_date + 30 then 'd30'
                    when expiry_date <= current_date + 60 then 'd60' else 'd90' end as bucket,
          sum(qty_left * unit_cost)::text as value, count(*)::int as lots
        from inventory.lots where qty_left > 0 and not in_transit and expiry_date is not null and expiry_date <= current_date + 90
          and ${inScope(sql`warehouse_id`)} group by 1`);
      const expiry = (['expired', 'd30', 'd60', 'd90'] as const).map((b) => {
        const r = exp.rows.find((x) => x.bucket === b);
        return { bucket: b, value: D(r?.value ?? 0).toFixed(2), lots: r?.lots ?? 0 };
      });

      const cnt = await tx.execute<{ counts: number; lines: number; exact: number; variance: string | null }>(sql`
        select count(distinct c.id)::int as counts, count(l.id)::int as lines,
          count(l.id) filter (where l.expected_qty is not null and l.counted_qty = l.expected_qty)::int as exact,
          sum((l.counted_qty - coalesce(l.expected_qty, l.counted_qty)) * coalesce(l.unit_cost, 0))::text as variance
        from inventory.counts c join inventory.count_lines l on l.count_id = c.id
        where c.status = 'posted' and c.date > current_date - 90 and ${inScope(sql`c.warehouse_id`)}`);
      const c0 = cnt.rows[0];

      return {
        asOf: today,
        totals: {
          value: value.toFixed(2), items: rows.length, medianCover: median,
          turns: value.gt(0) ? cost365.div(value).toDecimalPlaces(1).toNumber() : null,
          idleValue: rows.filter((r) => r.status === 'idle').reduce((t, r) => t.plus(r.value), D(0)).toFixed(2),
          expiring90: expiry.reduce((t, e) => t.plus(e.value), D(0)).toFixed(2),
        },
        items: rows, categories: categoriesOut, expiry,
        counts: { counts: c0?.counts ?? 0, lines: c0?.lines ?? 0, exact: c0?.exact ?? 0, variance: D(c0?.variance ?? 0).toFixed(2) },
      };
    });
  }
}
