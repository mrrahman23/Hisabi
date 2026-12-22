import { ForbiddenException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { and, asc, desc, eq, gt, inArray, lt, sql, type SQL } from 'drizzle-orm';
import { Decimal } from 'decimal.js';
import type { AppAbility } from '@erp/authz';
import { DATABASE, type Db, newId, type RequestContext, type Tx, writeOutbox } from '@erp/platform';
import {
  type CancelDocumentInput,
  DOC_PREFIX,
  type ReceiveTransferInput,
  type TransferReceivedV1,
  type DocListQuery,
  type DocType,
  type DocumentInput,
  type DocumentCancelledV1,
  type DocumentPostedV1,
  InventoryTopics,
  type StockValueLineV1,
  lineDirection,
  type SaleMode,
  type UpdateDocumentInput,
} from '@erp/inventory-contracts';
import { PARTIES_API, type PartiesApi } from '@erp/parties-contracts';
import { CatalogService, type Item, type UnitBook } from './catalog.service.js';
import { documentLines, documents, items, lots, moves, recipes, requests, storeItems, units, warehouses } from './db/schema.js';
import { refreshRequest } from './requests.service.js';
import { SettingsService } from './settings.service.js';
import { StoresService, type Store } from './stores.service.js';
import { allocate, expiryFromShelfLife } from './engine/allocate.js';
import { toBase } from './engine/units.js';

type Doc = typeof documents.$inferSelect;
type Line = typeof documentLines.$inferSelect;
type Lot = typeof lots.$inferSelect;
const D = (v: Decimal.Value) => new Decimal(v);
const q6 = (d: Decimal) => d.toDecimalPlaces(6).toString();
const m4 = (d: Decimal) => d.toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
/** Qualified, for correlated subqueries (drizzle would print a bare "id"). */
const DOC_ID = sql.raw('inventory.documents.id');
const fail = (msg: string) => new UnprocessableEntityException(msg);

/**
 * Stock documents. Posting turns lines into lot movements:
 *   in  -> a new lot (with its batch, expiry or serial) at the line's cost
 *   out -> taken from lots in FEFO/FIFO order, or the chosen batch / lot / serials, at their cost
 * Transfers move lots between stores keeping cost and dates; production consumes components and
 * makes one finished lot costing what went in plus extra cost. Cancelling puts everything back.
 */
@Injectable()
export class DocumentsService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    private readonly catalog: CatalogService,
    private readonly stores: StoresService,
    private readonly settings: SettingsService,
    @Inject(PARTIES_API) private readonly parties: PartiesApi,
  ) {}

  /* ------------------------------ read ------------------------------ */

  list(ctx: RequestContext, ability: AppAbility, q: DocListQuery) {
    return this.db.withTenant(ctx, async (tx) => {
      const where: SQL[] = [];
      const ids = await this.stores.ids(tx, ability, 'inventory.document:read', q);
      if (ids && !ids.length) return { total: 0, rows: [] };
      if (ids) where.push(sql`(${inArray(documents.warehouseId, ids)} or ${inArray(documents.toWarehouseId, ids)})`);
      if (q.docType) where.push(eq(documents.docType, q.docType));
      if (q.status) where.push(eq(documents.status, q.status));
      if (q.partyId) where.push(eq(documents.partyId, q.partyId));
      if (q.from) where.push(sql`${documents.date} >= ${q.from}`);
      if (q.to) where.push(sql`${documents.date} <= ${q.to}`);
      if (q.search) {
        const s = `%${q.search.toLowerCase()}%`;
        where.push(sql`(lower(coalesce(${documents.number}, '')) like ${s} or lower(coalesce(${documents.reference}, '')) like ${s}
          or lower(coalesce(${documents.partyName}, '')) like ${s} or lower(coalesce(${documents.notes}, '')) like ${s}
          or exists (select 1 from inventory.document_lines l join inventory.items i on i.id = l.item_id
                     where l.document_id = ${DOC_ID} and (lower(i.name) like ${s} or lower(i.code) like ${s}
                       or lower(coalesce(l.batch_no, '')) like ${s} or exists (select 1 from unnest(l.serials) x where lower(x) like ${s}))))`);
      }
      const cond = where.length ? and(...where) : undefined;
      const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(documents).where(cond);
      const rows = await tx
        .select({
          doc: documents,
          items: sql<string>`(select string_agg(distinct i.name, ', ') from inventory.document_lines l join inventory.items i on i.id = l.item_id where l.document_id = ${DOC_ID})`,
          lineCount: sql<number>`(select count(*)::int from inventory.document_lines l where l.document_id = ${DOC_ID})`,
        })
        .from(documents)
        .where(cond)
        .orderBy(desc(documents.date), desc(documents.createdAt))
        .limit(q.limit)
        .offset(q.offset);
      const wh = await this.warehouseNames(tx);
      return {
        total: n,
        rows: rows.map((r) => ({ ...header(r.doc, wh), items: r.items ?? '', lineCount: r.lineCount })),
      };
    });
  }

  get(ctx: RequestContext, ability: AppAbility, id: string) {
    return this.db.withTenant(ctx, async (tx) => {
      await this.visible(tx, ability, id, 'inventory.document:read');
      return this.load(tx, id);
    });
  }

  /** Not found unless the user may do `key` in the document's store (or, for a transfer, its destination when reading). */
  private async visible(tx: Tx, ability: AppAbility, id: string, key: string) {
    const [doc] = await tx.select().from(documents).where(eq(documents.id, id));
    if (!doc) throw new NotFoundException('Document not found');
    const ws = await tx.select().from(warehouses).where(inArray(warehouses.id, [doc.warehouseId, ...(doc.toWarehouseId && key.endsWith(':read') ? [doc.toWarehouseId] : [])]));
    if (!ws.some((w) => this.stores.can(ability, key, w))) {
      if (key.endsWith(':read')) throw new NotFoundException('Document not found');
      throw new ForbiddenException(`You can't do this in ${ws.find((w) => w.id === doc.warehouseId)?.name ?? 'this store'}`);
    }
    return doc;
  }

  private async load(tx: Tx, id: string) {
    const [doc] = await tx.select().from(documents).where(eq(documents.id, id));
    if (!doc) throw new NotFoundException('Document not found');
    const lineRows = await tx
      .select({ line: documentLines, itemCode: items.code, itemName: items.name, tracking: items.tracking, baseUnitId: items.baseUnitId, unitCode: units.code })
      .from(documentLines)
      .innerJoin(items, eq(items.id, documentLines.itemId))
      .innerJoin(units, eq(units.id, documentLines.unitId))
      .where(eq(documentLines.documentId, id))
      .orderBy(asc(documentLines.lineNo));
    const baseCodes = new Map((await tx.select({ id: units.id, code: units.code }).from(units)).map((u) => [u.id, u.code]));
    const alloc = await tx
      .select({ lineId: moves.lineId, lotId: moves.lotId, itemId: moves.itemId, itemName: items.name, warehouseId: moves.warehouseId, qty: moves.qty, value: moves.value, batchNo: lots.batchNo, serialNo: lots.serialNo, expiryDate: lots.expiryDate })
      .from(moves)
      .innerJoin(lots, eq(lots.id, moves.lotId))
      .innerJoin(items, eq(items.id, moves.itemId))
      .where(and(eq(moves.documentId, id), eq(moves.isReversal, false)))
      .orderBy(asc(moves.createdAt));
    const wh = await this.warehouseNames(tx);
    // a transfer still travelling: its lots wait at the destination
    const transit = doc.status === 'in_transit'
      ? await tx.select().from(lots).where(and(eq(lots.documentId, id), eq(lots.inTransit, true)))
      : [];
    const arrived = doc.docType === 'transfer' && doc.toWarehouseId
      ? alloc.filter((a) => a.warehouseId === doc.toWarehouseId)
      : [];
    return {
      ...header(doc, wh),
      cancelledBy: doc.cancelledBy, cancelledAt: doc.cancelledAt, cancelReason: doc.cancelReason,
      receivedBy: doc.receivedBy, receivedAt: doc.receivedAt, receiptNote: doc.receiptNote,
      lines: lineRows.map(({ line, ...x }) => {
        const { tenantId: _t, documentId: _d, ...l } = line;
        const own = alloc.filter((a) => a.lineId === l.id);
        return {
          ...l, itemCode: x.itemCode, itemName: x.itemName, tracking: x.tracking, unitCode: x.unitCode, baseUnitCode: baseCodes.get(x.baseUnitId) ?? '',
          lots: own.filter((a) => doc.docType !== 'transfer' || a.warehouseId === doc.warehouseId).map(({ lineId: _l, ...a }) => ({ ...a, warehouseName: wh.get(a.warehouseId) ?? '' })),
          inTransitQty: q6(transit.filter((t) => t.transitLineId === l.id).reduce((s, t) => s.plus(t.qtyLeft), D(0))),
          inTransitSerials: transit.filter((t) => t.transitLineId === l.id && t.serialNo).map((t) => t.serialNo!),
          receivedQty: doc.docType === 'transfer' ? q6(arrived.filter((a) => a.lineId === l.id).reduce((s, a) => s.plus(a.qty), D(0))) : null,
        };
      }),
    };
  }

  private async warehouseNames(tx: Tx) {
    return new Map((await tx.select({ id: warehouses.id, name: warehouses.name }).from(warehouses)).map((w) => [w.id, w.name]));
  }

  /* ------------------------------ write ------------------------------ */

  create(ctx: RequestContext, ability: AppAbility, input: DocumentInput) {
    return this.db.withTenant(ctx, async (tx) => this.load(tx, await this.createInTx(tx, ctx, ability, input)));
  }

  /** For other services in this module (stock counts); `ability` null = already checked by the caller. */
  async createInTx(tx: Tx, ctx: RequestContext, ability: AppAbility | null, input: DocumentInput, extra: { countId?: string } = {}): Promise<string> {
    const id = newId();
    await tx.insert(documents).values({
      id, tenantId: ctx.tenantId, docType: input.docType, status: 'draft', ...(await this.headerValues(tx, ctx, ability, input.docType, input)),
      valueIn: '0', valueOut: '0', createdBy: ctx.userId, countId: extra.countId ?? null,
    });
    await this.writeLines(tx, ctx.tenantId, id, input.docType, input);
    if (input.post) await this.postInTx(tx, ctx, id);
    return id;
  }

  update(ctx: RequestContext, ability: AppAbility, id: string, input: UpdateDocumentInput) {
    return this.db.withTenant(ctx, async (tx) => {
      await this.visible(tx, ability, id, 'inventory.document:create');
      const doc = await this.lockDraft(tx, id);
      await tx.update(documents).set(await this.headerValues(tx, ctx, ability, doc.docType, input)).where(eq(documents.id, id));
      await tx.delete(documentLines).where(eq(documentLines.documentId, id));
      await this.writeLines(tx, ctx.tenantId, id, doc.docType, input);
      if (input.post) await this.postInTx(tx, ctx, id);
      return this.load(tx, id);
    });
  }

  remove(ctx: RequestContext, ability: AppAbility, id: string) {
    return this.db.withTenant(ctx, async (tx) => {
      await this.visible(tx, ability, id, 'inventory.document:create');
      await this.lockDraft(tx, id);
      await tx.delete(documents).where(eq(documents.id, id));
    });
  }

  post(ctx: RequestContext, ability: AppAbility, id: string) {
    return this.db.withTenant(ctx, async (tx) => {
      await this.visible(tx, ability, id, 'inventory.document:post');
      await this.lockDraft(tx, id);
      await this.postInTx(tx, ctx, id);
      return this.load(tx, id);
    });
  }

  private async lockDraft(tx: Tx, id: string): Promise<Doc> {
    const [doc] = await tx.select().from(documents).where(eq(documents.id, id)).for('update');
    if (!doc) throw new NotFoundException('Document not found');
    if (doc.status !== 'draft') throw fail('Only drafts can be changed or posted');
    return doc;
  }

  private async headerValues(tx: Tx, ctx: RequestContext, ability: AppAbility | null, docType: DocType, input: UpdateDocumentInput) {
    const from = await this.stores.get(tx, ctx, input.warehouseId);
    if (!from.isActive) throw fail(`${from.name} is not active`);
    if (ability) {
      this.stores.assert(ability, 'inventory.document:create', from);
      if (input.post) this.stores.assert(ability, 'inventory.document:post', from);
    }
    let toWarehouseId: string | null = null;
    let requestId: string | null = null;
    if (docType === 'transfer') {
      if (!input.toWarehouseId) throw fail('Choose the store the stock goes to');
      const to = await this.stores.get(tx, ctx, input.toWarehouseId);
      if (to.id === from.id) throw fail('Choose a different store to transfer to');
      if (!to.isActive) throw fail(`${to.name} is not active`);
      toWarehouseId = to.id;
      if (input.requestId) {
        const [r] = await tx.select().from(requests).where(eq(requests.id, input.requestId));
        if (!r) throw fail('Stock request not found');
        if (r.status !== 'open') throw fail(`Request ${r.number ?? ''} is ${r.status}; only open requests can be filled`);
        if (r.fromWarehouseId !== from.id || r.warehouseId !== to.id) throw fail(`Request ${r.number} asks for stock from ${await this.storeName(tx, r.fromWarehouseId)} to ${await this.storeName(tx, r.warehouseId)}`);
        requestId = r.id;
      }
    }
    if (input.recipeId) {
      const [r] = await tx.select({ id: recipes.id }).from(recipes).where(eq(recipes.id, input.recipeId));
      if (!r) throw fail('Recipe not found');
    }
    if (input.purpose === 'customer_return' && docType !== 'receipt') throw fail('A customer return brings stock in: use a stock-in document');
    const purpose = docType === 'issue' ? input.purpose ?? 'sale' : docType === 'receipt' && input.purpose === 'customer_return' ? 'customer_return' : null;
    let partyName = input.partyName ?? null;
    if (input.partyId) {
      const [p] = await this.parties.get(ctx, [input.partyId]);
      if (!p) throw fail('Customer/supplier not found');
      if (!p.isActive) throw fail(`${p.name} is inactive`);
      const wants = purpose === 'customer_return' || purpose === 'sale' ? 'customer' : docType === 'receipt' || purpose === 'return' ? 'supplier' : null;
      if (wants === 'supplier' && !p.isSupplier) throw fail(`${p.name} is not a supplier`);
      if (wants === 'customer' && !p.isCustomer) throw fail(`${p.name} is not a customer`);
      partyName ??= p.name;
    }
    return {
      date: input.date, warehouseId: from.id, toWarehouseId,
      purpose,
      partyId: input.partyId ?? null,
      partyName, reference: input.reference ?? null, notes: input.notes ?? null,
      recipeId: docType === 'production' ? input.recipeId ?? null : null,
      extraCost: docType === 'production' ? input.extraCost ?? '0' : '0',
      requestId,
    };
  }

  private async storeName(tx: Tx, id: string) {
    return (await this.warehouseNames(tx)).get(id) ?? 'another store';
  }

  /** Lines are stored with their base quantity; conversions and directions are checked here. */
  private async writeLines(tx: Tx, tenantId: string, docId: string, docType: DocType, input: UpdateDocumentInput) {
    const itemRows = await tx.select().from(items).where(inArray(items.id, [...new Set(input.lines.map((l) => l.itemId))]));
    const byId = new Map(itemRows.map((i) => [i.id, i]));
    const book = await this.catalog.unitBook(tx, itemRows);
    if (docType === 'adjustment' && input.lines.some((l) => !l.direction)) throw fail('Say whether each adjustment line adds or removes stock');
    if (docType === 'production') {
      const ins = input.lines.filter((l) => l.direction === 'in');
      if (ins.length !== 1) throw fail('A production has exactly one finished item (the line marked "made")');
      if (!input.lines.some((l) => l.direction === 'out')) throw fail('Add the components used');
    }
    const rows = input.lines.map((l, i) => {
      const item = byId.get(l.itemId);
      if (!item) throw fail(`Line ${i + 1}: item not found`);
      if (!item.isActive) throw fail(`Line ${i + 1}: ${item.name} is not active`);
      if (item.stockMode === 'service') throw fail(`Line ${i + 1}: ${item.name} is a service and has no stock`);
      if (item.variantOptions) throw fail(`Line ${i + 1}: ${item.name} comes in ${item.variantOptions.map((o) => o.name.toLowerCase()).join(' and ')}; choose which one`);
      if (item.stockMode === 'made_on_sale' && (docType !== 'issue')) {
        throw fail(`Line ${i + 1}: ${item.name} is made when sold and has no stock of its own; it can only go out (its recipe's components go with it)`);
      }
      const baseQty = toBase(l.qty, book.factor(item, l.unitId));
      if (baseQty.lte(0)) throw fail(`Line ${i + 1}: ${l.qty} ${book.code(l.unitId)} is less than the smallest quantity of ${item.name} that can be recorded`);
      const serials = l.serials.map((s) => s.trim()).filter(Boolean);
      return {
        id: newId(), tenantId, documentId: docId, lineNo: i + 1, direction: lineDirection(docType, l), itemId: l.itemId, unitId: l.unitId, qty: l.qty,
        baseQty: q6(baseQty), rate: l.rate ?? null, amount: null, price: l.price ?? null, batchNo: l.batchNo ?? null, expiryDate: l.expiryDate ?? null,
        mfgDate: l.mfgDate ?? null, serials, lotId: l.lotId ?? null, notes: l.notes ?? null,
      };
    });
    await tx.insert(documentLines).values(rows);
  }

  /* ------------------------------ posting ------------------------------ */

  private async postInTx(tx: Tx, ctx: RequestContext, id: string) {
    const [doc] = await tx.select().from(documents).where(eq(documents.id, id)).for('update');
    if (!doc || doc.status !== 'draft') throw fail('Only drafts can be posted');
    const lines = await tx.select().from(documentLines).where(eq(documentLines.documentId, id)).orderBy(asc(documentLines.lineNo));
    const itemRows = await tx.select().from(items).where(inArray(items.id, [...new Set(lines.map((l) => l.itemId))]));
    const byId = new Map(itemRows.map((i) => [i.id, i]));
    const book = await this.catalog.unitBook(tx, itemRows);
    const wh = await this.warehouseNames(tx);
    const transit = doc.docType === 'transfer' && (await this.needsReceipt(tx, ctx, doc));
    const p = new Poster(tx, ctx.tenantId, doc, book, wh, this.catalog, transit);

    let valueOut = new Decimal(0);
    for (const l of lines.filter((x) => x.direction === 'out')) valueOut = valueOut.plus(await p.out(l, byId.get(l.itemId)!));
    let valueIn = new Decimal(0);
    for (const l of lines.filter((x) => x.direction === 'in')) {
      const cost = doc.docType === 'production' ? valueOut.plus(doc.extraCost) : null;
      valueIn = valueIn.plus(await p.in(l, byId.get(l.itemId)!, cost));
    }
    if (doc.docType === 'transfer') valueIn = transit ? D(0) : valueOut;

    const prefix = DOC_PREFIX[doc.docType];
    const year = Number(doc.date.slice(0, 4));
    const seq = await tx.execute<{ n: string }>(sql`
      insert into inventory.number_sequences as s (tenant_id, prefix, year, next_value) values (${ctx.tenantId}, ${prefix}, ${year}, 2)
      on conflict (tenant_id, prefix, year) do update set next_value = s.next_value + 1
      returning s.next_value - 1 as n`);
    const number = `${prefix}-${year}-${String(seq.rows[0]!.n).padStart(6, '0')}`;
    await tx.update(documents).set({ status: transit ? 'in_transit' : 'posted', number, valueIn: m4(valueIn).toFixed(4), valueOut: m4(valueOut).toFixed(4), postedBy: ctx.userId, postedAt: new Date() }).where(eq(documents.id, id));
    const from = await this.stores.get(tx, ctx, doc.warehouseId);
    const to = doc.toWarehouseId ? await this.stores.get(tx, ctx, doc.toWarehouseId) : null;
    const event: DocumentPostedV1 = {
      documentId: id, number, docType: doc.docType, purpose: doc.purpose, date: doc.date, warehouseId: doc.warehouseId,
      valueIn: m4(valueIn).toFixed(4), valueOut: m4(valueOut).toFixed(4), extraCost: D(doc.extraCost).toFixed(4),
      toWarehouseId: doc.toWarehouseId, inTransit: transit,
      branchId: from.branchId, companyId: from.companyId, toBranchId: to?.branchId ?? null, toCompanyId: to?.companyId ?? null,
      partyId: doc.partyId, partyName: doc.partyName, reference: doc.reference, userId: ctx.userId,
      lines: await valueLines(tx, id),
    };
    await writeOutbox(tx, 'inventory', { tenantId: ctx.tenantId, topic: InventoryTopics.DocumentPosted, payload: event });
    if (doc.requestId) await refreshRequest(tx, ctx, doc.requestId);
  }

  /** Does this transfer travel (wait to be received) under the tenant's settings? */
  private async needsReceipt(tx: Tx, ctx: RequestContext, doc: Doc) {
    const mode = (await this.settings.read(tx, ctx)).transferReceipt;
    if (mode === 'never') return false;
    if (mode === 'always') return true;
    const [a, b] = [await this.stores.get(tx, ctx, doc.warehouseId), await this.stores.get(tx, ctx, doc.toWarehouseId!)];
    return a.branchId !== b.branchId;
  }

  /* ------------------------------ receive a transfer ------------------------------ */

  receive(ctx: RequestContext, ability: AppAbility, id: string, input: ReceiveTransferInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const [doc] = await tx.select().from(documents).where(eq(documents.id, id)).for('update');
      if (!doc) throw new NotFoundException('Document not found');
      if (doc.status !== 'in_transit') throw fail(doc.docType === 'transfer' ? 'This transfer is not waiting to be received' : 'Only transfers are received');
      const to: Store = await this.stores.get(tx, ctx, doc.toWarehouseId!);
      if (!this.stores.can(ability, 'inventory.document:read', to) && !this.stores.can(ability, 'inventory.document:read', await this.stores.get(tx, ctx, doc.warehouseId))) throw new NotFoundException('Document not found');
      this.stores.assert(ability, 'inventory.document:post', to);
      const date = input.date ?? new Date().toISOString().slice(0, 10);
      if (date < doc.date) throw fail(`It can't arrive before it was sent (${doc.date})`);

      const lines = await tx.select().from(documentLines).where(eq(documentLines.documentId, id)).orderBy(asc(documentLines.lineNo));
      const given = new Map(input.lines.map((l) => [l.lineId, l]));
      for (const g of input.lines) if (!lines.some((l) => l.id === g.lineId)) throw fail('A received line is not on this transfer');
      const names = new Map((await tx.select({ id: items.id, name: items.name, tracking: items.tracking }).from(items).where(inArray(items.id, lines.map((l) => l.itemId)))).map((i) => [i.id, i]));
      let valueIn = D(0);
      let valueSent = D(0);
      for (const l of lines) {
        const travelling = await tx.select().from(lots)
          .where(and(eq(lots.documentId, id), eq(lots.transitLineId, l.id), eq(lots.inTransit, true)))
          .orderBy(sql`${lots.expiryDate} asc nulls last`, asc(lots.receivedDate), asc(lots.createdAt)).for('update');
        const sent = travelling.reduce((s, t) => s.plus(t.qtyLeft), D(0));
        const g = given.get(l.id);
        const item = names.get(l.itemId)!;
        // received in the line's unit -> base
        let got = g ? D(g.qty).times(D(l.baseQty).div(l.qty)).toDecimalPlaces(6) : sent;
        if (got.gt(sent)) throw fail(`${item.name}: ${D(g!.qty)} received is more than was sent`);
        let missing = new Set<string>();
        if (item.tracking === 'serial' && got.lt(sent)) {
          const ms = (g?.missingSerials ?? []).map((s) => s.toLowerCase());
          if (D(ms.length).cmp(sent.minus(got)) !== 0) throw fail(`${item.name}: list the ${sent.minus(got)} serial number(s) that did not arrive`);
          missing = new Set(ms);
          const known = new Set(travelling.map((t) => t.serialNo!.toLowerCase()));
          const bad = ms.filter((m) => !known.has(m));
          if (bad.length) throw fail(`${item.name}: serial ${bad.join(', ')} was not sent on this transfer`);
        }
        for (const t of travelling) {
          valueSent = valueSent.plus(D(t.qtyLeft).times(t.unitCost));
          let take: Decimal;
          if (item.tracking === 'serial') take = missing.has(t.serialNo!.toLowerCase()) ? D(0) : D(t.qtyLeft);
          else { take = Decimal.min(got, t.qtyLeft); got = got.minus(take); }
          await tx.update(lots).set({ inTransit: false, qtyLeft: take.toFixed(6), receivedDate: date }).where(eq(lots.id, t.id));
          if (take.gt(0)) {
            const v = m4(take.times(t.unitCost));
            valueIn = valueIn.plus(v);
            await tx.insert(moves).values({ id: newId(), tenantId: ctx.tenantId, documentId: id, lineId: l.id, itemId: l.itemId, warehouseId: to.id, lotId: t.id, date, qty: take.toFixed(6), value: v.toFixed(4), isReversal: false });
          }
        }
      }
      // value out was booked when it left; the difference is what went missing on the way
      const loss = Decimal.max(D(doc.valueOut).minus(valueIn), 0);
      await tx.update(documents).set({ status: 'posted', valueIn: m4(valueIn).toFixed(4), transitLoss: m4(loss).toFixed(4), receivedBy: ctx.userId, receivedAt: new Date(), receiptNote: input.note ?? null }).where(eq(documents.id, id));
      // per account group: what left minus what arrived is what went missing
      const lost = (await valueLines(tx, id, { byGroup: true })).filter((l) => D(l.value).lt(0))
        .map((l) => ({ ...l, warehouseId: to.id, branchId: to.branchId, companyId: to.companyId }));
      const event: TransferReceivedV1 = {
        documentId: id, number: doc.number!, date, warehouseId: doc.warehouseId, toWarehouseId: to.id, valueIn: m4(valueIn).toFixed(4), transitLoss: m4(loss).toFixed(4),
        userId: ctx.userId, lines: lost,
      };
      await writeOutbox(tx, 'inventory', { tenantId: ctx.tenantId, topic: InventoryTopics.TransferReceived, payload: event });
      void valueSent;
      return this.load(tx, id);
    });
  }

  /* ------------------------------ cancel ------------------------------ */

  /** `ability` null: another module's own document (it checked its rights). */
  cancel(ctx: RequestContext, ability: AppAbility | null, id: string, input: CancelDocumentInput) {
    return this.db.withTenant(ctx, async (tx) => {
      if (ability) await this.visible(tx, ability, id, 'inventory.document:cancel');
      const [doc] = await tx.select().from(documents).where(eq(documents.id, id)).for('update');
      if (!doc) throw new NotFoundException('Document not found');
      if (doc.status !== 'posted' && doc.status !== 'in_transit') throw fail('Only posted documents can be cancelled');
      if (doc.docType === 'cost') throw fail('A cost adjustment is undone by cancelling the supplier bill that made it');
      await refuseIfRevalued(tx, doc);
      // stock still on the way simply goes back: its travelling lots are emptied
      if (doc.status === 'in_transit') await tx.update(lots).set({ qtyLeft: '0', inTransit: false }).where(and(eq(lots.documentId, id), eq(lots.inTransit, true)));
      const mv = await tx.select().from(moves).where(and(eq(moves.documentId, id), eq(moves.isReversal, false))).orderBy(asc(moves.createdAt));
      const itemNames = new Map((await tx.select({ id: items.id, name: items.name }).from(items).where(inArray(items.id, [...new Set(mv.map((m) => m.itemId))]))).map((i) => [i.id, i.name]));
      const reverse = (m: typeof mv[number]) => ({ ...m, id: newId(), qty: D(m.qty).neg().toFixed(6), value: D(m.value).neg().toFixed(4), isReversal: true, createdAt: new Date() });

      // stock that came in must still be there; then stock that went out goes back
      for (const m of mv.filter((x) => D(x.qty).gt(0))) {
        const [lot] = await tx.select().from(lots).where(eq(lots.id, m.lotId)).for('update');
        if (D(lot!.qtyLeft).lt(m.qty)) {
          const users = await tx
            .selectDistinct({ number: documents.number })
            .from(moves)
            .innerJoin(documents, eq(documents.id, moves.documentId))
            .where(and(eq(moves.lotId, m.lotId), lt(moves.qty, '0'), eq(moves.isReversal, false), eq(documents.status, 'posted')))
            .limit(5);
          const by = users.map((u) => u.number).filter(Boolean).join(', ');
          throw fail(`Can't cancel: ${itemNames.get(m.itemId)}${lot!.batchNo ? ` (batch ${lot!.batchNo})` : ''}${lot!.serialNo ? ` (serial ${lot!.serialNo})` : ''} from this document has already gone out${by ? ` on ${by}` : ''}. Cancel that first.`);
        }
        await tx.update(lots).set({ qtyLeft: sql`${lots.qtyLeft} - ${m.qty}` }).where(eq(lots.id, m.lotId));
        await tx.insert(moves).values(reverse(m));
      }
      for (const m of mv.filter((x) => D(x.qty).lt(0))) {
        await tx.update(lots).set({ qtyLeft: sql`${lots.qtyLeft} + ${D(m.qty).neg().toFixed(6)}` }).where(eq(lots.id, m.lotId));
        await tx.insert(moves).values(reverse(m));
      }
      await tx.update(documents).set({ status: 'cancelled', cancelledBy: ctx.userId, cancelledAt: new Date(), cancelReason: input.reason }).where(eq(documents.id, id));
      const cancelled: DocumentCancelledV1 = { documentId: id, number: doc.number, docType: doc.docType, date: new Date().toISOString().slice(0, 10), userId: ctx.userId };
      await writeOutbox(tx, 'inventory', { tenantId: ctx.tenantId, topic: InventoryTopics.DocumentCancelled, payload: cancelled });
      if (doc.requestId) await refreshRequest(tx, ctx, doc.requestId);
      return this.load(tx, id);
    });
  }
}

/** Posts the lines of one document. */
class Poster {
  constructor(
    private readonly tx: Tx,
    private readonly tenantId: string,
    private readonly doc: Doc,
    private readonly book: UnitBook,
    private readonly wh: Map<string, string>,
    private readonly catalog: CatalogService,
    /** A transfer that travels: destination lots wait in transit, with no stock movement there yet. */
    private readonly transit = false,
  ) {}

  private qtyIn(l: Line, base: Decimal.Value) {
    return D(base).div(D(l.baseQty).div(l.qty)).toDecimalPlaces(6).toString();
  }

  /** Stock leaving the store. Returns its value. */
  async out(l: Line, item: Item): Promise<Decimal> {
    const mode = await this.saleMode(item);
    const why = `${D(l.qty)} ${this.book.code(l.unitId)} of ${item.name}`;
    let value: Decimal;
    if (mode === 'recipe') value = await this.explode(l, item, D(l.baseQty), 0, why);
    else if (mode === 'stock_then_recipe') {
      // what has been made goes first; the rest is made now from the recipe
      const need = D(l.baseQty);
      const fromStock = Decimal.min(need, await this.usable(l, item));
      value = fromStock.gt(0) ? await this.take(l, item, fromStock, null) : D(0);
      if (need.gt(fromStock)) value = value.plus(await this.explode(l, item, need.minus(fromStock), 0, why));
    } else value = await this.take(l, item, D(l.baseQty), null);
    await this.tx.update(documentLines).set({ amount: m4(value).toFixed(4), rate: m4(value).div(l.qty).toFixed(10) }).where(eq(documentLines.id, l.id));
    return value;
  }

  /**
   * How this line takes stock. Items made when sold always use their recipe. On a sale, the store can
   * say otherwise for a stocked item (the café makes on sale what the factory makes beforehand), and
   * an item can be made from its recipe when too little has been made.
   */
  private async saleMode(item: Item): Promise<SaleMode> {
    if (item.stockMode === 'made_on_sale') return 'recipe';
    if (this.doc.docType !== 'issue' || this.doc.purpose !== 'sale' || item.tracking === 'serial') return 'stock';
    const [si] = await this.tx.select({ mode: storeItems.saleMode }).from(storeItems)
      .where(and(eq(storeItems.warehouseId, this.doc.warehouseId), eq(storeItems.itemId, item.id)));
    return si?.mode ?? (item.makeIfShort ? 'stock_then_recipe' : 'stock');
  }

  /** Base quantity of the item this line could take from the store (unexpired, not in transit). */
  private async usable(l: Line, item: Item): Promise<Decimal> {
    const where: SQL[] = [eq(lots.itemId, item.id), eq(lots.warehouseId, this.doc.warehouseId), gt(lots.qtyLeft, '0'), eq(lots.inTransit, false),
      sql`(${lots.expiryDate} is null or ${lots.expiryDate} >= ${this.doc.date})`];
    if (l.lotId) where.push(eq(lots.id, l.lotId));
    if (l.batchNo) where.push(sql`lower(${lots.batchNo}) = lower(${l.batchNo})`);
    const [r] = await this.tx.select({ n: sql<string>`coalesce(sum(${lots.qtyLeft}), 0)` }).from(lots).where(and(...where));
    return D(r!.n);
  }

  /**
   * An item made when sold: its recipe's components go out instead, scaled to the quantity
   * (2 plates of a dish whose recipe makes 10 plates take a fifth of each ingredient).
   * Components that are themselves made when sold are expanded too, up to 4 levels.
   */
  private async explode(l: Line, item: Item, need: Decimal, depth: number, why: string): Promise<Decimal> {
    if (depth > 4) throw fail(`The recipe of ${item.name} nests too deep (more than 4 levels of items made when sold)`);
    const r = await this.catalog.saleRecipe(this.tx, item.id);
    if (!r) throw fail(`${item.name} is made when sold but has no active recipe; add one under Recipes`);
    const comps = await this.tx.select().from(items).where(inArray(items.id, r.components.map((c) => c.itemId)));
    const byId = new Map(comps.map((c) => [c.id, c]));
    const book = await this.catalog.unitBook(this.tx, [item, ...comps]);
    const scale = need.div(toBase(r.outputQty, book.factor(item, r.outputUnitId)));
    let value = D(0);
    for (const c of r.components) {
      const ci = byId.get(c.itemId)!;
      if (ci.stockMode === 'service') continue;
      const cNeed = toBase(c.qty, book.factor(ci, c.unitId)).times(scale).toDecimalPlaces(6, Decimal.ROUND_HALF_UP);
      if (cNeed.lte(0)) continue;
      value = value.plus(ci.stockMode === 'made_on_sale'
        ? await this.explode(l, ci, cNeed, depth + 1, why)
        : await this.take(l, ci, cNeed, { why, baseCode: book.code(ci.baseUnitId) }));
    }
    return value;
  }

  /**
   * Takes `need` (base units) of a stocked item out of the document's store.
   * `component` set: it is an ingredient of a made-on-sale line, so the line's batch, lot and serial
   * choices don't apply and messages talk about what it is needed for.
   */
  private async take(l: Line, item: Item, need: Decimal, component: { why: string; baseCode: string } | null): Promise<Decimal> {
    const { tx, doc } = this;
    const store = this.wh.get(doc.warehouseId) ?? 'this store';
    const unit = this.book.code(l.unitId);
    const where: SQL[] = [eq(lots.itemId, item.id), eq(lots.warehouseId, doc.warehouseId), gt(lots.qtyLeft, '0'), eq(lots.inTransit, false)];
    const allowExpired = doc.docType === 'adjustment' || doc.docType === 'transfer' || (doc.docType === 'issue' && (doc.purpose === 'damage' || doc.purpose === 'return'));
    let cand: Lot[];
    if (item.tracking === 'serial') {
      if (component) throw fail(`${item.name} is serial-numbered, so it can't be used up through a recipe (${component.why}); issue it on its own line with its serial numbers`);
      const serials = l.serials;
      if (!serials.length) throw fail(`Pick the serial numbers of ${item.name} that are going out`);
      if (!need.isInteger() || D(serials.length).cmp(need) !== 0) throw fail(`${item.name}: ${l.qty} ${unit} is ${need} pieces, but ${serials.length} serial number${serials.length === 1 ? '' : 's'} given`);
      const lower = serials.map((x) => x.toLowerCase());
      if (new Set(lower).size !== lower.length) throw fail(`${item.name}: a serial number is listed twice`);
      cand = await tx.select().from(lots).where(and(...where, inArray(sql`lower(${lots.serialNo})`, lower))).for('update');
      const found = new Set(cand.map((c) => c.serialNo!.toLowerCase()));
      const missing = serials.filter((x) => !found.has(x.toLowerCase()));
      if (missing.length) throw fail(`${item.name}: serial ${missing.slice(0, 5).join(', ')} ${missing.length === 1 ? 'is' : 'are'} not in stock in ${store}`);
    } else {
      if (!component && l.lotId) where.push(eq(lots.id, l.lotId));
      if (!component && l.batchNo) where.push(sql`lower(${lots.batchNo}) = lower(${l.batchNo})`);
      cand = await tx.select().from(lots).where(and(...where)).for('update');
    }
    const usable = allowExpired ? cand : cand.filter((c) => !c.expiryDate || c.expiryDate >= doc.date);
    const expired = cand.filter((c) => !usable.includes(c)).reduce((sum, c) => sum.plus(c.qtyLeft), D(0));
    if (item.tracking === 'serial' && expired.gt(0)) throw fail(`${item.name}: a chosen serial number has expired; it can only go out as damage or return`);
    const { allocations, short } = allocate(usable, need);
    if (short.gt(0)) {
      if (component) {
        const more = expired.gt(0) ? ` (${q6(expired)} ${component.baseCode} more has expired)` : '';
        throw fail(`Not enough ${item.name} in ${store} for ${component.why}: ${q6(need.minus(short))} ${component.baseCode} there, ${q6(need)} ${component.baseCode} needed${more}`);
      }
      const what = `${item.name}${l.batchNo ? ` batch ${l.batchNo}` : ''}`;
      const more = expired.gt(0) ? ` (${this.qtyIn(l, expired)} ${unit} more has expired: it can only go out as damage, a return or an adjustment)` : '';
      throw fail(`Only ${this.qtyIn(l, need.minus(short))} ${unit} of ${what} in ${store}, but this needs ${D(l.qty).toString()} ${unit}${more}`);
    }
    const byLot = new Map(cand.map((c) => [c.id, c]));
    let value = D(0);
    for (const a of allocations) {
      const lot = byLot.get(a.lotId)!;
      await tx.update(lots).set({ qtyLeft: sql`${lots.qtyLeft} - ${a.qty.toFixed(6)}` }).where(eq(lots.id, a.lotId));
      await tx.insert(moves).values({ id: newId(), tenantId: this.tenantId, documentId: doc.id, lineId: l.id, itemId: item.id, warehouseId: doc.warehouseId, lotId: a.lotId, date: doc.date, qty: a.qty.neg().toFixed(6), value: a.value.neg().toFixed(4), isReversal: false });
      if (doc.docType === 'transfer') {
        const lotId = newId();
        await tx.insert(lots).values({
          id: lotId, tenantId: this.tenantId, itemId: item.id, warehouseId: doc.toWarehouseId!, batchNo: lot.batchNo, serialNo: lot.serialNo, expiryDate: lot.expiryDate, mfgDate: lot.mfgDate,
          unitCost: lot.unitCost, qtyIn: a.qty.toFixed(6), qtyLeft: a.qty.toFixed(6), receivedDate: lot.receivedDate, documentId: doc.id, originLotId: lot.id,
          inTransit: this.transit, transitLineId: l.id,
        });
        if (!this.transit) {
          await tx.insert(moves).values({ id: newId(), tenantId: this.tenantId, documentId: doc.id, lineId: l.id, itemId: item.id, warehouseId: doc.toWarehouseId!, lotId, date: doc.date, qty: a.qty.toFixed(6), value: a.value.toFixed(4), isReversal: false });
        }
      }
      value = value.plus(a.value);
    }
    return value;
  }

  /** Stock arriving. `cost` is the total for production output; otherwise the line's rate decides. */
  async in(l: Line, item: Item, cost: Decimal | null): Promise<Decimal> {
    const { tx, doc } = this;
    const need = D(l.baseQty);
    let amount: Decimal;
    if (cost) amount = m4(cost);
    else if (l.rate !== null) amount = m4(D(l.qty).times(l.rate));
    else if (doc.docType === 'adjustment') amount = m4(need.times(await this.avgCost(item.id)));
    else throw fail(`Enter the cost (rate) of ${item.name}`);

    if (item.tracking === 'batch' && !l.batchNo) throw fail(`Enter the batch number of ${item.name}`);
    let expiry: string | null = null;
    if (item.hasExpiry) {
      expiry = l.expiryDate ?? (item.shelfLifeDays ? expiryFromShelfLife(l.mfgDate ?? doc.date, item.shelfLifeDays) : null);
      if (!expiry) throw fail(`Enter the expiry date of ${item.name}`);
      if (expiry < doc.date && doc.docType !== 'adjustment' && doc.purpose !== 'customer_return') throw fail(`${item.name}${l.batchNo ? ` batch ${l.batchNo}` : ''} has already expired (${expiry})`);
    }
    const base = {
      tenantId: this.tenantId, itemId: item.id, warehouseId: doc.warehouseId, batchNo: l.batchNo, expiryDate: expiry, mfgDate: l.mfgDate,
      receivedDate: doc.date, documentId: doc.id, originLotId: null,
    };
    const lotsToAdd: { qty: Decimal; value: Decimal; serialNo: string | null }[] = [];
    if (item.tracking === 'serial') {
      const serials = l.serials;
      if (!need.isInteger() || D(serials.length).cmp(need) !== 0) {
        throw fail(`${item.name}: ${D(l.qty)} ${this.book.code(l.unitId)} is ${need} pieces; enter ${need} serial number${need.eq(1) ? '' : 's'} (${serials.length} given)`);
      }
      const lower = serials.map((s) => s.toLowerCase());
      if (new Set(lower).size !== lower.length) throw fail(`${item.name}: a serial number is listed twice`);
      const clash = await tx.select({ s: lots.serialNo }).from(lots).where(and(eq(lots.itemId, item.id), gt(lots.qtyLeft, '0'), inArray(sql`lower(${lots.serialNo})`, lower))).limit(5);
      if (clash.length) throw fail(`${item.name}: serial ${clash.map((c) => c.s).join(', ')} ${clash.length === 1 ? 'is' : 'are'} already in stock`);
      const each = m4(amount.div(serials.length));
      serials.forEach((s, i) => lotsToAdd.push({ qty: D(1), value: i === serials.length - 1 ? amount.minus(each.times(serials.length - 1)) : each, serialNo: s }));
    } else {
      lotsToAdd.push({ qty: need, value: amount, serialNo: null });
    }
    const unitCost = amount.div(need).toFixed(10);
    for (const x of lotsToAdd) {
      const lotId = newId();
      await tx.insert(lots).values({ id: lotId, ...base, serialNo: x.serialNo, unitCost, qtyIn: x.qty.toFixed(6), qtyLeft: x.qty.toFixed(6) });
      await tx.insert(moves).values({ id: newId(), tenantId: this.tenantId, documentId: doc.id, lineId: l.id, itemId: item.id, warehouseId: doc.warehouseId, lotId, date: doc.date, qty: x.qty.toFixed(6), value: x.value.toFixed(4), isReversal: false });
    }
    await tx.update(documentLines).set({ amount: amount.toFixed(4), rate: amount.div(l.qty).toFixed(10), expiryDate: expiry }).where(eq(documentLines.id, l.id));
    return amount;
  }

  /** Average cost per base unit of what is in stock now (any store), else of the last receipt, else 0. */
  private async avgCost(itemId: string): Promise<Decimal> {
    const [s] = await this.tx.select({ qty: sql<string>`sum(${lots.qtyLeft})`, value: sql<string>`sum(${lots.qtyLeft} * ${lots.unitCost})` }).from(lots).where(and(eq(lots.itemId, itemId), gt(lots.qtyLeft, '0'), eq(lots.inTransit, false)));
    if (s?.qty && D(s.qty).gt(0)) return D(s.value).div(s.qty);
    const [last] = await this.tx.select({ c: lots.unitCost }).from(lots).where(eq(lots.itemId, itemId)).orderBy(desc(lots.createdAt)).limit(1);
    return D(last?.c ?? 0);
  }
}

/**
 * A document can't be cancelled once a supplier bill changed the cost of stock it moved: putting the
 * stock back at its old cost would leave the books and the lots disagreeing.
 */
async function refuseIfRevalued(tx: Tx, doc: Doc) {
  const r = await tx.execute<{ number: string | null; item: string }>(sql`
    select distinct cd.number, i.name as item
      from inventory.moves m
      join inventory.documents cd on cd.id = m.document_id and cd.doc_type = 'cost'
      join inventory.items i on i.id = m.item_id
     where m.lot_id in (select lot_id from inventory.moves where document_id = ${doc.id}
                        union select id from inventory.lots where document_id = ${doc.id})
       and m.created_at > coalesce(${doc.postedAt}, now())
     limit 3`);
  if (r.rows.length) {
    throw fail(`Can't cancel: the cost of ${r.rows.map((x) => x.item).join(', ')} was changed afterwards by ${r.rows.map((x) => x.number).join(', ')} (a supplier bill). Enter a stock document the other way instead.`);
  }
}

/**
 * The value a document moved, per account group (of the stock item and of the line's item) and store.
 * byGroup: summed over all stores and directions (a transfer's net is what went missing).
 */
export async function valueLines(tx: Tx, documentId: string, opts: { byGroup?: boolean } = {}): Promise<StockValueLineV1[]> {
  const where = (by: boolean) => by
    ? sql`group by si.account_group_id, sg.name, li.account_group_id, lg.name`
    : sql`group by si.account_group_id, sg.name, li.account_group_id, lg.name, m.warehouse_id, w.branch_id, w.company_id, sign(m.value)`;
  const r = await tx.execute<{ group_id: string | null; group_name: string | null; line_group_id: string | null; line_group_name: string | null; warehouse_id: string | null; branch_id: string | null; company_id: string | null; value: string }>(sql`
    select si.account_group_id as group_id, sg.name as group_name, li.account_group_id as line_group_id, lg.name as line_group_name,
           ${opts.byGroup ? sql`null::uuid as warehouse_id, null::uuid as branch_id, null::uuid as company_id` : sql`m.warehouse_id, w.branch_id, w.company_id`},
           sum(m.value)::text as value
      from inventory.moves m
      join inventory.document_lines dl on dl.id = m.line_id
      join inventory.items si on si.id = m.item_id
      join inventory.items li on li.id = dl.item_id
      join inventory.warehouses w on w.id = m.warehouse_id
      left join inventory.account_groups sg on sg.id = si.account_group_id
      left join inventory.account_groups lg on lg.id = li.account_group_id
     where m.document_id = ${documentId} and not m.is_reversal
     ${where(!!opts.byGroup)}
    having sum(m.value) <> 0`);
  return r.rows.map((x) => ({
    groupId: x.group_id, groupName: x.group_name, lineGroupId: x.line_group_id, lineGroupName: x.line_group_name,
    warehouseId: x.warehouse_id ?? '', branchId: x.branch_id, companyId: x.company_id, value: D(x.value).toFixed(4),
  }));
}

function header(d: Doc, wh: Map<string, string>) {
  return {
    id: d.id, number: d.number, docType: d.docType, status: d.status, date: d.date, warehouseId: d.warehouseId, warehouseName: wh.get(d.warehouseId) ?? '',
    toWarehouseId: d.toWarehouseId, toWarehouseName: d.toWarehouseId ? wh.get(d.toWarehouseId) ?? '' : null, purpose: d.purpose, partyId: d.partyId, partyName: d.partyName,
    reference: d.reference, notes: d.notes, recipeId: d.recipeId, extraCost: d.extraCost, valueIn: d.valueIn, valueOut: d.valueOut,
    createdBy: d.createdBy, createdAt: d.createdAt, postedBy: d.postedBy, postedAt: d.postedAt,
    transitLoss: d.transitLoss, requestId: d.requestId, countId: d.countId, receivedAt: d.receivedAt,
  };
}
