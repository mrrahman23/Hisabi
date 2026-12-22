import { Inject, Injectable, UnprocessableEntityException } from '@nestjs/common';
import { and, asc, eq, gt, inArray, lt, sql } from 'drizzle-orm';
import { Decimal } from 'decimal.js';
import { DATABASE, type Db, type RequestContext, type Tx } from '@erp/platform';
import { type CostAdjusted, type CostAdjustmentInput, DocumentInput, type InventoryApi, type PostedStock, type PurchaseReceiptInput, type SupplierReturnInput, PosCatalog, PosCatalogItem, PosStockInput, SaleItemInfo, SaleMode, StoreInfo } from '@erp/inventory-contracts';
import { CatalogService, variantLabel } from './catalog.service.js';
import { CategoryTree } from './classification.service.js';
import { categories, documentLines, documents, itemBarcodes, items, lots, moves, storeItems } from './db/schema.js';
import { CostingService } from './costing.service.js';
import { DocumentsService } from './documents.service.js';
import { StoresService } from './stores.service.js';

const D = (v: Decimal.Value) => new Decimal(v);

/**
 * INVENTORY_API: what the sales module (and later others) may ask inventory. The caller has already
 * checked the user may sell in the store, so stock documents made here skip inventory's own role checks.
 */
@Injectable()
export class InventoryApiService implements InventoryApi {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    private readonly catalogSvc: CatalogService,
    private readonly docs: DocumentsService,
    private readonly stores: StoresService,
    private readonly costing: CostingService,
  ) {}

  store(ctx: RequestContext, id: string): Promise<StoreInfo | null> {
    return this.db.withTenant(ctx, async (tx) => {
      const w = await this.stores.get(tx, ctx, id).catch(() => null);
      return w ? { id: w.id, code: w.code, name: w.name, kind: w.kind, branchId: w.branchId, companyId: w.companyId, isActive: w.isActive } : null;
    });
  }

  catalog(ctx: RequestContext, warehouseId: string): Promise<PosCatalog> {
    return this.db.withTenant(ctx, async (tx) => {
      const rows = await tx.select().from(items).where(eq(items.isActive, true)).orderBy(asc(items.name));
      const book = await this.catalogSvc.unitBook(tx, rows);
      const tree = new CategoryTree(await tx.select().from(categories));
      const today = new Date().toISOString().slice(0, 10);
      const stock = new Map((await tx.select({ itemId: lots.itemId, qty: sql<string>`sum(${lots.qtyLeft})` }).from(lots)
        .where(and(eq(lots.warehouseId, warehouseId), gt(lots.qtyLeft, '0'), eq(lots.inTransit, false), sql`(${lots.expiryDate} is null or ${lots.expiryDate} >= ${today})`))
        .groupBy(lots.itemId)).map((r) => [r.itemId, r.qty]));
      const modes = new Map((await tx.select({ itemId: storeItems.itemId, mode: storeItems.saleMode }).from(storeItems).where(eq(storeItems.warehouseId, warehouseId))).map((r) => [r.itemId, r.mode]));
      const extra = await tx.select().from(itemBarcodes);
      const byParent = new Map(rows.filter((r) => r.variantOptions).map((r) => [r.id, r]));
      const out: PosCatalogItem[] = rows.map((r) => {
        const own: SaleMode = r.stockMode === 'made_on_sale' ? 'recipe' : modes.get(r.id) ?? (r.makeIfShort ? 'stock_then_recipe' : 'stock');
        return {
          id: r.id, code: r.code, name: r.name, categoryId: r.categoryId, accountGroupId: r.accountGroupId, stockMode: r.stockMode, tracking: r.tracking, hasExpiry: r.hasExpiry,
          salePrice: r.salePrice === null ? null : D(r.salePrice).toString(),
          vatCode: r.vatCode ?? (r.categoryId ? tree.inherited(r.categoryId, 'vatCode') ?? null : null),
          barcode: r.barcode,
          barcodes: extra.filter((b) => b.itemId === r.id).map((b) => ({ barcode: b.barcode, unitId: b.unitId, qty: b.qty === null ? null : D(b.qty).toString() })),
          baseUnitId: r.baseUnitId, baseUnitCode: book.code(r.baseUnitId), salesUnitId: r.salesUnitId,
          units: book.list(r).map((u) => ({ unitId: u.unitId, code: u.code, factor: u.factor })),
          hasVariants: !!r.variantOptions, variantOptions: r.variantOptions ?? null,
          parentId: r.parentId, variantValues: r.variantValues ?? null, variantLabel: variantLabel(r.variantValues, r.parentId ? byParent.get(r.parentId)?.variantOptions : null),
          onHand: r.stockMode === 'stocked' && !r.variantOptions ? D(stock.get(r.id) ?? 0).toString() : null,
          saleMode: own,
        };
      });
      const cats = tree.rows.filter((c) => c.isActive).map((c) => ({
        id: c.id, parentId: c.parentId, name: c.name, color: tree.inherited(c.id, 'color') ?? null, icon: tree.inherited(c.id, 'icon') ?? null, sort: c.sort,
      }));
      return { warehouseId, categories: cats, items: out, at: new Date().toISOString() };
    });
  }

  items(ctx: RequestContext, ids: string[]): Promise<SaleItemInfo[]> {
    return this.db.withTenant(ctx, async (tx) => {
      if (!ids.length) return [];
      const rows = await tx.select().from(items).where(inArray(items.id, [...new Set(ids)]));
      const book = await this.catalogSvc.unitBook(tx, rows);
      const tree = new CategoryTree(await tx.select().from(categories));
      return rows.map((r) => ({
        id: r.id, code: r.code, name: r.name, accountGroupId: r.accountGroupId, stockMode: r.stockMode,
        vatCode: r.vatCode ?? (r.categoryId ? tree.inherited(r.categoryId, 'vatCode') ?? null : null), baseUnitId: r.baseUnitId,
        units: book.list(r).map((u) => ({ unitId: u.unitId, code: u.code, factor: u.factor })), hasVariants: !!r.variantOptions, isActive: r.isActive,
        tracking: r.tracking, hasExpiry: r.hasExpiry, purchaseUnitId: r.purchaseUnitId, baseUnitCode: book.code(r.baseUnitId),
        weight: r.weight === null ? null : D(r.weight).toString(),
      }));
    });
  }

  postSale(ctx: RequestContext, input: PosStockInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const stockLines = await this.stockLines(tx, input.lines);
      if (!stockLines.length) return null;
      const id = await this.docs.createInTx(tx, ctx, null, DocumentInput.parse({
        docType: 'issue', purpose: 'sale', date: input.date, warehouseId: input.warehouseId, partyId: input.partyId ?? null, partyName: input.partyName ?? null,
        reference: input.reference, notes: input.notes ?? null, post: true,
        lines: stockLines.map((l) => ({ itemId: l.itemId, unitId: l.unitId, qty: l.qty, price: l.price ?? null, serials: l.serials ?? [] })),
      }));
      const [d] = await tx.select({ number: documents.number }).from(documents).where(eq(documents.id, id));
      return { documentId: id, number: d!.number! };
    });
  }

  postCustomerReturn(ctx: RequestContext, input: PosStockInput & { saleDocumentId?: string | null }) {
    return this.db.withTenant(ctx, async (tx) => {
      const ls = (await this.stockLines(tx, input.lines)).filter((l) => l.stockMode === 'stocked');
      if (!ls.length) return null;
      const its = await tx.select().from(items).where(inArray(items.id, ls.map((l) => l.itemId)));
      const book = await this.catalogSvc.unitBook(tx, its);
      const byId = new Map(its.map((i) => [i.id, i]));
      const lines = [];
      for (const l of ls) {
        const it = byId.get(l.itemId)!;
        // what one base unit cost when it was sold (else what stock costs now), and the batch it came from
        const sold = input.saleDocumentId
          ? await tx.select({ qty: moves.qty, value: moves.value, batchNo: lots.batchNo, expiryDate: lots.expiryDate, mfgDate: lots.mfgDate })
            .from(moves).innerJoin(lots, eq(lots.id, moves.lotId))
            .where(and(eq(moves.documentId, input.saleDocumentId), eq(moves.itemId, it.id), lt(moves.qty, '0'), eq(moves.isReversal, false)))
          : [];
        let unitCost: Decimal;
        if (sold.length) {
          const q = sold.reduce((s, m) => s.plus(m.qty), D(0)).abs();
          unitCost = sold.reduce((s, m) => s.plus(m.value), D(0)).abs().div(q);
        } else {
          const [a] = await tx.select({ qty: sql<string>`coalesce(sum(${lots.qtyLeft}), 0)`, value: sql<string>`coalesce(sum(${lots.qtyLeft} * ${lots.unitCost}), 0)` }).from(lots).where(and(eq(lots.itemId, it.id), gt(lots.qtyLeft, '0')));
          const [last] = D(a!.qty).gt(0) ? [] : await tx.select({ c: lots.unitCost }).from(lots).where(eq(lots.itemId, it.id)).orderBy(sql`${lots.createdAt} desc`).limit(1);
          unitCost = D(a!.qty).gt(0) ? D(a!.value).div(a!.qty) : D(last?.c ?? 0);
        }
        const lot = sold[0];
        if (it.tracking === 'batch' && !lot?.batchNo) throw new UnprocessableEntityException(`${it.name} is kept by batch: return it against its sale so the batch is known`);
        if (it.hasExpiry && !lot?.expiryDate) throw new UnprocessableEntityException(`${it.name} has an expiry date: return it against its sale so the expiry is known`);
        const rate = unitCost.times(book.factor(it, l.unitId)).toDecimalPlaces(4);
        lines.push({ itemId: l.itemId, unitId: l.unitId, qty: l.qty, rate: rate.toFixed(4), batchNo: lot?.batchNo ?? null, expiryDate: lot?.expiryDate ?? null, mfgDate: lot?.mfgDate ?? null, serials: l.serials ?? [] });
      }
      const id = await this.docs.createInTx(tx, ctx, null, DocumentInput.parse({
        docType: 'receipt', purpose: 'customer_return', date: input.date, warehouseId: input.warehouseId, partyId: input.partyId ?? null, partyName: input.partyName ?? null,
        reference: input.reference, notes: input.notes ?? null, post: true, lines,
      }));
      const [d] = await tx.select({ number: documents.number }).from(documents).where(eq(documents.id, id));
      return { documentId: id, number: d!.number! };
    });
  }

  postPurchaseReceipt(ctx: RequestContext, input: PurchaseReceiptInput): Promise<PostedStock> {
    return this.db.withTenant(ctx, async (tx) => {
      const id = await this.docs.createInTx(tx, ctx, null, DocumentInput.parse({
        docType: 'receipt', date: input.date, warehouseId: input.warehouseId, partyId: input.partyId, partyName: input.partyName ?? null,
        reference: input.reference, notes: input.notes ?? null, post: true,
        lines: input.lines.map((l) => ({ itemId: l.itemId, unitId: l.unitId, qty: l.qty, rate: l.rate, batchNo: l.batchNo ?? null, expiryDate: l.expiryDate ?? null, mfgDate: l.mfgDate ?? null, serials: l.serials ?? [] })),
      }));
      return this.posted(tx, id);
    });
  }

  postSupplierReturn(ctx: RequestContext, input: SupplierReturnInput): Promise<PostedStock> {
    return this.db.withTenant(ctx, async (tx) => {
      const id = await this.docs.createInTx(tx, ctx, null, DocumentInput.parse({
        docType: 'issue', purpose: 'return', date: input.date, warehouseId: input.warehouseId, partyId: input.partyId, partyName: input.partyName ?? null,
        reference: input.reference, notes: input.notes ?? null, post: true,
        lines: input.lines.map((l) => ({ itemId: l.itemId, unitId: l.unitId, qty: l.qty, batchNo: l.batchNo ?? null, serials: l.serials ?? [] })),
      }));
      return this.posted(tx, id);
    });
  }

  adjustCost(ctx: RequestContext, input: CostAdjustmentInput): Promise<CostAdjusted | null> {
    return this.db.withTenant(ctx, (tx) => this.costing.adjustInTx(tx, ctx, input));
  }

  async cancelDocument(ctx: RequestContext, documentId: string, reason: string): Promise<void> {
    await this.docs.cancel(ctx, null, documentId, { reason });
  }

  private async posted(tx: Tx, id: string): Promise<PostedStock> {
    const [d] = await tx.select().from(documents).where(eq(documents.id, id));
    const ls = await tx.select().from(documentLines).where(eq(documentLines.documentId, id)).orderBy(asc(documentLines.lineNo));
    return {
      documentId: id, number: d!.number!, value: D(d!.docType === 'issue' ? d!.valueOut : d!.valueIn).toFixed(4),
      lines: ls.map((l) => ({ lineId: l.id, itemId: l.itemId, unitId: l.unitId, qty: D(l.qty).toString(), baseQty: D(l.baseQty).toString(), amount: D(l.amount ?? 0).toFixed(4) })),
    };
  }

  /** Lines that move stock (services never do), with their item's kind. */
  private async stockLines(tx: Tx, lines: PosStockInput['lines']) {
    const its = await tx.select({ id: items.id, stockMode: items.stockMode }).from(items).where(inArray(items.id, [...new Set(lines.map((l) => l.itemId))]));
    const mode = new Map(its.map((i) => [i.id, i.stockMode]));
    return lines.filter((l) => mode.has(l.itemId) && mode.get(l.itemId) !== 'service').map((l) => ({ ...l, stockMode: mode.get(l.itemId)! }));
  }
}

