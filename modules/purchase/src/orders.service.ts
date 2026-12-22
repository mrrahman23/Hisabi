import { ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, type OnModuleInit, UnprocessableEntityException } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { Decimal } from 'decimal.js';
import { type AppAbility, canOn } from '@erp/authz';
import { DATABASE, type Db, type DomainEvent, EVENT_BUS, type EventBus, newId, type RequestContext, type Tx } from '@erp/platform';
import { INVENTORY_API, type InventoryApi, type StoreInfo } from '@erp/inventory-contracts';
import { PARTIES_API, type PartiesApi, type PartyInfo } from '@erp/parties-contracts';
import { TAX_API, type TaxApi } from '@erp/accounting-contracts';
import { APPROVALS_API, type ApprovalDecidedV1, type ApprovalsApi, IamTopics } from '@erp/iam-contracts';
import {
  lineNet, lineTax, type OrderInput, type OrderListQuery, type OrderStatus, PURCHASE_DOCUMENT_TYPE, type ReceiptListQuery, type ReceiveInput, type ReturnUnbilledInput,
} from '@erp/purchase-contracts';
import { orderLines, orders, receiptLines, receipts } from './db/schema.js';
import { nextNumber } from './numbering.js';

type Order = typeof orders.$inferSelect;
const D = (v: Decimal.Value) => new Decimal(v);
const q6 = (d: Decimal.Value) => D(d).toDecimalPlaces(6).toString();
const fail = (msg: string) => new UnprocessableEntityException(msg);
export const placeOf = (s: { warehouseId: string; branchId: string | null; companyId: string | null }) => ({ location_id: s.warehouseId, branch_id: s.branchId, company_id: s.companyId });

export async function supplierOf(parties: PartiesApi, ctx: RequestContext, id: string): Promise<PartyInfo> {
  const [p] = await parties.get(ctx, [id]);
  if (!p) throw fail('Supplier not found');
  if (!p.isSupplier) throw fail(`${p.name} is not a supplier`);
  return p;
}

/**
 * Purchase orders and the goods received against them. Submitting an order asks IAM's approval workflows
 * (document type purchase.order: snapshot amount, supplier, branch, company, store); with no workflow it opens at once.
 * Receiving makes a stock-in document in inventory at the order's price (before VAT), so the books show
 * Dr Stock / Cr Goods received not invoiced until the bill arrives.
 */
@Injectable()
export class OrdersService implements OnModuleInit {
  private readonly log = new Logger('PurchaseOrders');

  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(EVENT_BUS) private readonly bus: EventBus,
    @Inject(INVENTORY_API) private readonly inventory: InventoryApi,
    @Inject(PARTIES_API) private readonly parties: PartiesApi,
    @Inject(TAX_API) private readonly tax: TaxApi,
    @Inject(APPROVALS_API) private readonly approvals: ApprovalsApi,
  ) {}

  onModuleInit(): void {
    this.bus.subscribe(IamTopics.ApprovalDecided, (e) => this.onApprovalDecided(e));
  }

  /* ------------------------------------------------------------------ read */

  list(ctx: RequestContext, ability: AppAbility, q: OrderListQuery) {
    return this.db.withTenant(ctx, async (tx) => {
      const where: SQL[] = [];
      if (q.status === 'to_receive') where.push(inArray(orders.status, ['open', 'partly_received']));
      else if (q.status) where.push(eq(orders.status, q.status));
      if (q.supplierId) where.push(eq(orders.supplierId, q.supplierId));
      if (q.from) where.push(sql`${orders.date} >= ${q.from}`);
      if (q.to) where.push(sql`${orders.date} <= ${q.to}`);
      if (q.search) {
        const s = `%${q.search.toLowerCase()}%`;
        where.push(sql`(lower(${orders.number}) like ${s} or lower(${orders.supplierName}) like ${s} or lower(coalesce(${orders.reference}, '')) like ${s}
          or exists (select 1 from purchase.order_lines l where l.order_id = purchase.orders.id and (lower(l.item_name) like ${s} or lower(l.item_code) like ${s})))`);
      }
      const rows = await tx.select({
        o: orders,
        ordered: sql<string>`(select coalesce(sum(l.qty * l.factor), 0) from purchase.order_lines l where l.order_id = purchase.orders.id)`,
        received: sql<string>`(select coalesce(sum(l.received_qty * l.factor), 0) from purchase.order_lines l where l.order_id = purchase.orders.id)`,
      }).from(orders).where(where.length ? and(...where) : undefined).orderBy(desc(orders.date), desc(orders.createdAt));
      const visible = rows.filter((r) => canOn(ability, 'purchase.order:read', placeOf(r.o)));
      const names = await this.storeNames(ctx, visible.map((r) => r.o.warehouseId));
      return {
        total: visible.length,
        rows: visible.slice(q.offset, q.offset + q.limit).map((r) => ({
          ...dto(r.o), warehouseName: names.get(r.o.warehouseId) ?? '',
          receivedPct: D(r.ordered).gt(0) ? D(r.received).div(r.ordered).times(100).toDecimalPlaces(0).toNumber() : 0,
        })),
      };
    });
  }

  /**
   * The last price each item was ordered at, from the newest order (not cancelled) the user may see:
   * the supplier, unit and rate to start a reorder from.
   */
  lastPrices(ctx: RequestContext, ability: AppAbility, itemIds: string[]) {
    if (!itemIds.length) return Promise.resolve([]);
    return this.db.withTenant(ctx, async (tx) => {
      const rows = await tx.select({
        itemId: orderLines.itemId, unitId: orderLines.unitId, unitCode: orderLines.unitCode, factor: orderLines.factor, rate: orderLines.rate,
        supplierId: orders.supplierId, supplierName: orders.supplierName, date: orders.date, number: orders.number,
        warehouseId: orders.warehouseId, branchId: orders.branchId, companyId: orders.companyId,
      }).from(orderLines).innerJoin(orders, eq(orders.id, orderLines.orderId))
        .where(and(inArray(orderLines.itemId, itemIds), sql`${orders.status} <> 'cancelled'`))
        .orderBy(desc(orders.date), desc(orders.createdAt));
      const seen = new Set<string>();
      const out: { itemId: string; supplierId: string; supplierName: string; unitId: string; unitCode: string; factor: string; rate: string; date: string; orderNumber: string }[] = [];
      for (const r of rows) {
        if (seen.has(r.itemId) || !canOn(ability, 'purchase.order:read', placeOf(r))) continue;
        seen.add(r.itemId);
        out.push({ itemId: r.itemId, supplierId: r.supplierId, supplierName: r.supplierName, unitId: r.unitId, unitCode: r.unitCode, factor: r.factor, rate: r.rate, date: r.date, orderNumber: r.number });
      }
      return out;
    });
  }

  /**
   * What one store still has on order, per item, in base units: drafts, orders waiting for approval, open and partly
   * received orders, less what has already arrived. Drafts are counted too (and reported apart), so drafting twice
   * from the reorder list does not order the same stock twice.
   */
  onOrder(ctx: RequestContext, ability: AppAbility, warehouseId: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const rows = await tx.select({
        itemId: orderLines.itemId, qty: orderLines.qty, receivedQty: orderLines.receivedQty, factor: orderLines.factor,
        orderId: orders.id, number: orders.number, status: orders.status, expectedDate: orders.expectedDate,
        warehouseId: orders.warehouseId, branchId: orders.branchId, companyId: orders.companyId,
      }).from(orderLines).innerJoin(orders, eq(orders.id, orderLines.orderId))
        .where(and(eq(orders.warehouseId, warehouseId), inArray(orders.status, ['draft', 'pending_approval', 'open', 'partly_received'])))
        .orderBy(asc(orders.date), asc(orders.createdAt));
      type Row = { itemId: string; qty: Decimal; draftQty: Decimal; orders: { id: string; number: string; status: string; expectedDate: string | null; qty: string }[] };
      const by = new Map<string, Row>();
      for (const r of rows) {
        if (!canOn(ability, 'purchase.order:read', placeOf(r))) continue;
        const left = Decimal.max(D(r.qty).minus(r.receivedQty), 0).times(r.factor);
        if (left.lte(0)) continue;
        const row = by.get(r.itemId) ?? { itemId: r.itemId, qty: D(0), draftQty: D(0), orders: [] };
        row.qty = row.qty.plus(left);
        if (r.status === 'draft') row.draftQty = row.draftQty.plus(left);
        const seen = row.orders.find((o) => o.id === r.orderId);
        if (seen) seen.qty = q6(D(seen.qty).plus(left));
        else row.orders.push({ id: r.orderId, number: r.number, status: r.status, expectedDate: r.expectedDate, qty: q6(left) });
        by.set(r.itemId, row);
      }
      return [...by.values()].map((r) => ({ ...r, qty: q6(r.qty), draftQty: q6(r.draftQty) }));
    });
  }

  get(ctx: RequestContext, ability: AppAbility, id: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const o = await this.load(tx, id);
      if (!canOn(ability, 'purchase.order:read', placeOf(o))) throw new NotFoundException('Purchase order not found');
      return this.detail(tx, ctx, o);
    });
  }

  private async detail(tx: Tx, ctx: RequestContext, o: Order) {
    const ls = await tx.select().from(orderLines).where(eq(orderLines.orderId, o.id)).orderBy(asc(orderLines.lineNo));
    const rs = await tx.select().from(receipts).where(eq(receipts.orderId, o.id)).orderBy(asc(receipts.createdAt));
    const names = await this.storeNames(ctx, [o.warehouseId, ...rs.map((r) => r.warehouseId)]);
    const [p] = await this.parties.get(ctx, [o.supplierId]);
    return {
      ...dto(o), warehouseName: names.get(o.warehouseId) ?? '', supplierTaxId: p?.taxId ?? null,
      lines: ls.map(({ tenantId: _t, ...l }) => ({
        ...l, qty: q6(l.qty), receivedQty: q6(l.receivedQty), remainingQty: q6(Decimal.max(D(l.qty).minus(l.receivedQty), 0)),
        rate: D(l.rate).toString(), discountPct: D(l.discountPct).toString(), vatRate: D(l.vatRate).toString(), factor: D(l.factor).toString(),
      })),
      receipts: rs.map((r) => ({ id: r.id, number: r.number, documentId: r.documentId, date: r.date, status: r.status, value: r.value, reference: r.reference, warehouseName: names.get(r.warehouseId) ?? '' })),
    };
  }

  private async load(tx: Tx, id: string, lock = false): Promise<Order> {
    const q = tx.select().from(orders).where(eq(orders.id, id));
    const [o] = lock ? await q.for('update') : await q;
    if (!o) throw new NotFoundException('Purchase order not found');
    return o;
  }

  private async storeNames(ctx: RequestContext, ids: string[]) {
    const out = new Map<string, string>();
    for (const id of new Set(ids)) out.set(id, (await this.inventory.store(ctx, id))?.name ?? '');
    return out;
  }

  /* ------------------------------------------------------------------ write */

  create(ctx: RequestContext, ability: AppAbility, input: OrderInput) {
    return this.save(ctx, ability, null, input);
  }

  update(ctx: RequestContext, ability: AppAbility, id: string, input: OrderInput) {
    return this.save(ctx, ability, id, input);
  }

  private async save(ctx: RequestContext, ability: AppAbility, id: string | null, input: OrderInput) {
    const supplier = await supplierOf(this.parties, ctx, input.supplierId);
    if (!supplier.isActive) throw fail(`${supplier.name} is inactive`);
    const store = await this.storeOf(ctx, input.warehouseId);
    if (!canOn(ability, 'purchase.order:create', placeOf({ warehouseId: store.id, branchId: store.branchId, companyId: store.companyId }))) {
      throw new ForbiddenException(`You can't order for ${store.name}`);
    }
    const lines = await this.priceLines(ctx, supplier, input);
    const net = lines.reduce((s, l) => s.plus(l.net), D(0));
    const vat = lines.reduce((s, l) => s.plus(l.vat), D(0));
    return this.db.withTenant(ctx, async (tx) => {
      const head = {
        supplierId: supplier.id, supplierName: supplier.name, date: input.date, expectedDate: input.expectedDate ?? null, warehouseId: store.id,
        branchId: store.branchId, companyId: store.companyId, reference: input.reference, notes: input.notes, terms: input.terms,
        net: net.toFixed(4), vat: vat.toFixed(4), total: net.plus(vat).toFixed(4), updatedAt: new Date(),
      };
      let orderId = id;
      if (orderId) {
        const o = await this.load(tx, orderId, true);
        if (!canOn(ability, 'purchase.order:create', placeOf(o))) throw new NotFoundException('Purchase order not found');
        if (o.status !== 'draft') throw new ConflictException('Only draft orders can be changed');
        await tx.update(orders).set(head).where(eq(orders.id, orderId));
        await tx.delete(orderLines).where(eq(orderLines.orderId, orderId));
      } else {
        orderId = newId();
        await tx.insert(orders).values({ id: orderId, tenantId: ctx.tenantId, number: await nextNumber(tx, ctx.tenantId, 'PO', input.date), status: 'draft', createdBy: ctx.userId, ...head });
      }
      await tx.insert(orderLines).values(lines.map((l, i) => ({ ...l, id: newId(), tenantId: ctx.tenantId, orderId: orderId!, lineNo: i + 1, net: l.net.toFixed(4), vat: l.vat.toFixed(4), receivedQty: '0' })));
      return this.detail(tx, ctx, await this.load(tx, orderId));
    });
  }

  private async storeOf(ctx: RequestContext, id: string): Promise<StoreInfo> {
    const s = await this.inventory.store(ctx, id);
    if (!s) throw fail('Store not found');
    if (!s.isActive) throw fail(`${s.name} is not active`);
    return s;
  }

  /** Items, units and VAT of the lines: the line's VAT code, else the item's, else the supplier's. */
  private async priceLines(ctx: RequestContext, supplier: PartyInfo, input: OrderInput) {
    const its = new Map((await this.inventory.items(ctx, input.lines.map((l) => l.itemId))).map((i) => [i.id, i]));
    const vat = new Map((await this.tax.codes(ctx)).map((c) => [c.code.toLowerCase(), c]));
    return input.lines.map((l, i) => {
      const it = its.get(l.itemId);
      if (!it) throw fail(`Line ${i + 1}: item not found`);
      if (!it.isActive) throw fail(`Line ${i + 1}: ${it.name} is not active`);
      if (it.hasVariants) throw fail(`Line ${i + 1}: ${it.name} comes in sizes or colours; choose which one`);
      if (it.stockMode !== 'stocked') throw fail(`Line ${i + 1}: ${it.name} is not kept in stock; bill it as an expense instead`);
      const u = it.units.find((x) => x.unitId === l.unitId);
      if (!u) throw fail(`Line ${i + 1}: ${it.name} is not counted in that unit`);
      const code = l.vatCode ?? it.vatCode ?? supplier.vatCode;
      const vc = code ? vat.get(code.toLowerCase()) : undefined;
      if (code && !vc) throw fail(`Line ${i + 1}: VAT code ${code} not found`);
      const net = lineNet(l.qty, l.rate, l.discountPct);
      const { vat: v } = lineTax(net, vc?.rate ?? 0);
      return {
        itemId: it.id, itemCode: it.code, itemName: it.name, unitId: u.unitId, unitCode: u.code, factor: u.factor, qty: l.qty, rate: l.rate, discountPct: l.discountPct,
        vatCode: vc?.code ?? null, vatRate: vc?.rate ?? '0', net, vat: v, notes: l.notes,
      };
    });
  }

  remove(ctx: RequestContext, ability: AppAbility, id: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const o = await this.load(tx, id, true);
      if (!canOn(ability, 'purchase.order:create', placeOf(o))) throw new NotFoundException('Purchase order not found');
      if (o.status !== 'draft') throw new ConflictException('Only draft orders can be deleted; cancel it instead');
      await tx.delete(orders).where(eq(orders.id, id));
    });
  }

  /** Ask for approval; with no workflow for it the order opens at once. */
  async submit(ctx: RequestContext, ability: AppAbility, id: string) {
    const o = await this.db.withTenant(ctx, (tx) => this.load(tx, id));
    if (!canOn(ability, 'purchase.order:create', placeOf(o))) throw new NotFoundException('Purchase order not found');
    if (o.status !== 'draft') throw new ConflictException(`This order is ${o.status.replace('_', ' ')}`);
    const approval = await this.approvals.submit(ctx, {
      documentType: PURCHASE_DOCUMENT_TYPE, documentId: id,
      snapshot: { amount: Number(o.total), net: Number(o.net), supplier_id: o.supplierId, branch_id: o.branchId, company_id: o.companyId, location_id: o.warehouseId },
    });
    return this.db.withTenant(ctx, async (tx) => {
      const set = approval.required
        ? { status: 'pending_approval' as const, approvalRequestId: approval.requestId }
        : { status: 'open' as const, approvedBy: ctx.userId, approvedAt: new Date() };
      await tx.update(orders).set({ ...set, submittedAt: new Date(), updatedAt: new Date() }).where(and(eq(orders.id, id), eq(orders.status, 'draft')));
      return this.detail(tx, ctx, await this.load(tx, id));
    });
  }

  /** IAM decided. Idempotent: events may come more than once. */
  private async onApprovalDecided(event: DomainEvent): Promise<void> {
    const p = event.payload as ApprovalDecidedV1;
    if (p.documentType !== PURCHASE_DOCUMENT_TYPE) return;
    const ctx: RequestContext = { tenantId: event.tenantId, userId: p.decidedBy, requestId: `event:${event.id}` };
    try {
      await this.db.withTenant(ctx, async (tx) => {
        const [o] = await tx.select().from(orders).where(eq(orders.id, p.documentId));
        if (!o || o.status !== 'pending_approval' || o.approvalRequestId !== p.requestId) return;
        const set = p.outcome === 'approved'
          ? { status: 'open' as const, approvedBy: p.decidedBy, approvedAt: new Date() }
          : { status: 'draft' as const, approvalRequestId: null };
        await tx.update(orders).set({ ...set, updatedAt: new Date() }).where(eq(orders.id, o.id));
      });
    } catch (err) {
      this.log.warn(`Approval of purchase order ${p.documentId} not applied: ${(err as Error).message}`);
    }
  }

  cancel(ctx: RequestContext, ability: AppAbility, id: string, reason: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const o = await this.load(tx, id, true);
      if (!canOn(ability, 'purchase.order:create', placeOf(o))) throw new NotFoundException('Purchase order not found');
      if (!['draft', 'pending_approval', 'open'].includes(o.status)) throw new ConflictException(o.status === 'partly_received' ? 'Goods have arrived on this order: close it instead' : `This order is ${o.status}`);
      await tx.update(orders).set({ status: 'cancelled', cancelledBy: ctx.userId, cancelledAt: new Date(), cancelReason: reason, updatedAt: new Date() }).where(eq(orders.id, id));
      return this.detail(tx, ctx, await this.load(tx, id));
    });
  }

  /** Nothing more is expected (what is still open is dropped). */
  close(ctx: RequestContext, ability: AppAbility, id: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const o = await this.load(tx, id, true);
      if (!canOn(ability, 'purchase.order:create', placeOf(o))) throw new NotFoundException('Purchase order not found');
      if (!['open', 'partly_received'].includes(o.status)) throw new ConflictException('Only open orders can be closed');
      await tx.update(orders).set({ status: 'closed', closedAt: new Date(), updatedAt: new Date() }).where(eq(orders.id, id));
      return this.detail(tx, ctx, await this.load(tx, id));
    });
  }

  /* ------------------------------------------------------------------ receiving */

  async receive(ctx: RequestContext, ability: AppAbility, id: string, input: ReceiveInput) {
    // checked first, then the stock goes in, then the order is updated (the stock is taken back if that fails)
    const { o, ls } = await this.db.withTenant(ctx, async (tx) => {
      const o = await this.load(tx, id);
      if (!canOn(ability, 'purchase.order:read', placeOf(o))) throw new NotFoundException('Purchase order not found');
      return { o, ls: await tx.select().from(orderLines).where(eq(orderLines.orderId, id)) };
    });
    if (!['open', 'partly_received'].includes(o.status)) {
      throw new ConflictException(o.status === 'pending_approval' ? 'This order is waiting for approval' : `This order is ${o.status.replace('_', ' ')}; nothing can be received on it`);
    }
    if (input.date < o.date) throw fail(`Goods can't arrive before the order date (${o.date})`);
    const store = await this.storeOf(ctx, input.warehouseId ?? o.warehouseId);
    if (store.companyId !== o.companyId) throw fail(`${store.name} belongs to another company than the order`);
    if (!canOn(ability, 'purchase.receipt:create', placeOf({ warehouseId: store.id, branchId: store.branchId, companyId: store.companyId }))) {
      throw new ForbiddenException(`You can't receive goods into ${store.name}`);
    }
    const byId = new Map(ls.map((l) => [l.id, l]));
    const seen = new Set<string>();
    const lines = input.lines.map((g) => {
      const l = byId.get(g.orderLineId);
      if (!l) throw fail('A received line is not on this order');
      if (seen.has(l.id)) throw fail(`${l.itemName} is listed twice`);
      seen.add(l.id);
      const left = D(l.qty).minus(l.receivedQty);
      if (D(g.qty).gt(left)) throw fail(`${l.itemName}: ${D(g.qty)} ${l.unitCode} is more than the ${q6(left)} ${l.unitCode} still to come`);
      // price per unit before VAT, after the line's discount
      const rate = D(l.rate).times(D(100).minus(l.discountPct)).div(100).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
      return { l, g, rate };
    });
    const its = new Map((await this.inventory.items(ctx, lines.map((x) => x.l.itemId))).map((i) => [i.id, i]));
    const posted = await this.inventory.postPurchaseReceipt(ctx, {
      warehouseId: store.id, date: input.date, partyId: o.supplierId, partyName: o.supplierName,
      reference: [o.number, input.reference].filter(Boolean).join(' / '), notes: input.notes,
      lines: lines.map(({ l, g, rate }) => ({ itemId: l.itemId, unitId: l.unitId, qty: g.qty, rate: rate.toFixed(4), batchNo: g.batchNo, expiryDate: g.expiryDate ?? null, mfgDate: g.mfgDate ?? null, serials: g.serials })),
    });
    try {
      return await this.db.withTenant(ctx, async (tx) => {
        await this.load(tx, id, true);
        const rid = newId();
        await tx.insert(receipts).values({
          id: rid, tenantId: ctx.tenantId, documentId: posted.documentId, number: posted.number, status: 'posted', orderId: o.id, supplierId: o.supplierId, supplierName: o.supplierName,
          date: input.date, warehouseId: store.id, branchId: store.branchId, companyId: store.companyId, reference: input.reference, notes: input.notes, value: posted.value, createdBy: ctx.userId,
        });
        await tx.insert(receiptLines).values(lines.map(({ l, g, rate }, i) => {
          const pl = posted.lines[i]!;
          const w = its.get(l.itemId)?.weight;
          return {
            id: pl.lineId, tenantId: ctx.tenantId, receiptId: rid, orderLineId: l.id, lineNo: i + 1, itemId: l.itemId, itemName: l.itemName, unitId: l.unitId, unitCode: l.unitCode,
            qty: g.qty, baseQty: pl.baseQty, rate: rate.toFixed(4), value: pl.amount, vatCode: l.vatCode, weight: w ? D(w).times(pl.baseQty).toFixed(6) : null, batchNo: g.batchNo,
            billedQty: '0', returnedQty: '0', debitedQty: '0',
          };
        }));
        for (const { l, g } of lines) await tx.update(orderLines).set({ receivedQty: sql`${orderLines.receivedQty} + ${g.qty}` }).where(eq(orderLines.id, l.id));
        await this.refreshStatus(tx, id);
        return this.receiptDetail(tx, ctx, rid);
      });
    } catch (err) {
      await this.inventory.cancelDocument(ctx, posted.documentId, 'The purchase receipt could not be saved').catch((e: Error) => this.log.error(`GRN ${posted.number} left without its receipt: ${e.message}`));
      throw err;
    }
  }

  private async refreshStatus(tx: Tx, orderId: string) {
    const ls = await tx.select().from(orderLines).where(eq(orderLines.orderId, orderId));
    const any = ls.some((l) => D(l.receivedQty).gt(0));
    const all = ls.every((l) => D(l.receivedQty).gte(l.qty));
    const [o] = await tx.select().from(orders).where(eq(orders.id, orderId));
    if (!o || o.status === 'closed' || o.status === 'cancelled') return;
    const status: OrderStatus = all ? 'received' : any ? 'partly_received' : 'open';
    if (status !== o.status) await tx.update(orders).set({ status, updatedAt: new Date() }).where(eq(orders.id, orderId));
  }

  /** Take back a receipt with nothing billed or returned on it: its stock document is cancelled. */
  async cancelReceipt(ctx: RequestContext, ability: AppAbility, id: string, reason: string) {
    const r = await this.db.withTenant(ctx, async (tx) => {
      const [r] = await tx.select().from(receipts).where(eq(receipts.id, id));
      if (!r) throw new NotFoundException('Receipt not found');
      if (!canOn(ability, 'purchase.receipt:create', placeOf(r))) throw new NotFoundException('Receipt not found');
      if (r.status !== 'posted') throw new ConflictException('This receipt is already cancelled');
      const ls = await tx.select().from(receiptLines).where(eq(receiptLines.receiptId, id));
      if (ls.some((l) => D(l.billedQty).gt(0) || D(l.returnedQty).gt(0) || D(l.debitedQty).gt(0))) throw new ConflictException('Goods on this receipt have been billed or returned: cancel those first');
      const [used] = (await tx.execute<{ n: number }>(sql`select count(*)::int as n from purchase.bill_lines bl join purchase.bills b on b.id = bl.bill_id
        where b.status = 'draft' and (bl.receipt_line_id in (select id from purchase.receipt_lines where receipt_id = ${id}) or ${id} = any(bl.receipt_ids))`)).rows;
      if (used && used.n > 0) throw new ConflictException('A draft bill uses this receipt: remove it from the bill first');
      return r;
    });
    await this.inventory.cancelDocument(ctx, r.documentId, reason);
    return this.db.withTenant(ctx, async (tx) => {
      await tx.update(receipts).set({ status: 'cancelled', cancelledBy: ctx.userId, cancelledAt: new Date(), cancelReason: reason }).where(eq(receipts.id, id));
      const ls = await tx.select().from(receiptLines).where(eq(receiptLines.receiptId, id));
      for (const l of ls) await tx.update(orderLines).set({ receivedQty: sql`greatest(${orderLines.receivedQty} - ${l.qty}, 0)` }).where(eq(orderLines.id, l.orderLineId));
      await this.refreshStatus(tx, r.orderId);
      return this.receiptDetail(tx, ctx, id);
    });
  }

  /** Goods sent back before they were billed: stock out to the supplier, nothing claimed, the order expects them again. */
  async returnUnbilled(ctx: RequestContext, ability: AppAbility, id: string, input: ReturnUnbilledInput) {
    const { r, ls } = await this.db.withTenant(ctx, async (tx) => {
      const [r] = await tx.select().from(receipts).where(eq(receipts.id, id));
      if (!r || !canOn(ability, 'purchase.receipt:create', placeOf(r))) throw new NotFoundException('Receipt not found');
      if (r.status !== 'posted') throw new ConflictException('This receipt is cancelled');
      return { r, ls: await tx.select().from(receiptLines).where(eq(receiptLines.receiptId, id)) };
    });
    if (input.date < r.date) throw fail(`Goods can't go back before they arrived (${r.date})`);
    const byId = new Map(ls.map((l) => [l.id, l]));
    const lines = input.lines.map((g) => {
      const l = byId.get(g.receiptLineId);
      if (!l) throw fail('A line is not on this receipt');
      const left = D(l.qty).minus(l.billedQty).minus(l.returnedQty);
      if (D(g.qty).gt(left)) throw fail(left.lte(0) ? `${l.itemName} is billed: send it back on a debit note` : `${l.itemName}: only ${q6(left)} ${l.unitCode} is not billed yet`);
      return { l, g };
    });
    const posted = await this.inventory.postSupplierReturn(ctx, {
      warehouseId: r.warehouseId, date: input.date, partyId: r.supplierId, partyName: r.supplierName, reference: `${r.number} returned`, notes: input.reason,
      lines: lines.map(({ l, g }) => ({ itemId: l.itemId, unitId: l.unitId, qty: g.qty, batchNo: l.batchNo, serials: g.serials })),
    });
    try {
      return await this.db.withTenant(ctx, async (tx) => {
        for (const { l, g } of lines) {
          await tx.update(receiptLines).set({ returnedQty: sql`${receiptLines.returnedQty} + ${g.qty}` }).where(eq(receiptLines.id, l.id));
          await tx.update(orderLines).set({ receivedQty: sql`greatest(${orderLines.receivedQty} - ${g.qty}, 0)` }).where(eq(orderLines.id, l.orderLineId));
        }
        await this.refreshStatus(tx, r.orderId);
        return { ...(await this.receiptDetail(tx, ctx, id)), returnDocument: { id: posted.documentId, number: posted.number, value: posted.value } };
      });
    } catch (err) {
      await this.inventory.cancelDocument(ctx, posted.documentId, 'The return could not be saved').catch((e: Error) => this.log.error(`${posted.number} left without its receipt: ${e.message}`));
      throw err;
    }
  }

  listReceipts(ctx: RequestContext, ability: AppAbility, q: ReceiptListQuery) {
    return this.db.withTenant(ctx, async (tx) => {
      const where: SQL[] = [];
      if (q.supplierId) where.push(eq(receipts.supplierId, q.supplierId));
      if (q.orderId) where.push(eq(receipts.orderId, q.orderId));
      if (q.from) where.push(sql`${receipts.date} >= ${q.from}`);
      if (q.to) where.push(sql`${receipts.date} <= ${q.to}`);
      if (q.unbilled) {
        where.push(eq(receipts.status, 'posted'));
        where.push(sql`exists (select 1 from purchase.receipt_lines l where l.receipt_id = purchase.receipts.id and l.billed_qty + l.returned_qty < l.qty)`);
      }
      if (q.search) {
        const s = `%${q.search.toLowerCase()}%`;
        where.push(sql`(lower(${receipts.number}) like ${s} or lower(${receipts.supplierName}) like ${s} or lower(coalesce(${receipts.reference}, '')) like ${s})`);
      }
      const rows = await tx.select({ r: receipts, orderNumber: orders.number }).from(receipts).innerJoin(orders, eq(orders.id, receipts.orderId))
        .where(where.length ? and(...where) : undefined).orderBy(desc(receipts.date), desc(receipts.createdAt));
      const visible = rows.filter((x) => canOn(ability, 'purchase.receipt:read', placeOf(x.r)) || canOn(ability, 'purchase.bill:create', placeOf(x.r)));
      const page = visible.slice(q.offset, q.offset + q.limit);
      const names = await this.storeNames(ctx, page.map((x) => x.r.warehouseId));
      const ls = page.length ? await tx.select().from(receiptLines).where(inArray(receiptLines.receiptId, page.map((x) => x.r.id))).orderBy(asc(receiptLines.lineNo)) : [];
      return {
        total: visible.length,
        rows: page.map(({ r, orderNumber }) => ({
          ...receiptDto(r), orderNumber, warehouseName: names.get(r.warehouseId) ?? '',
          lines: ls.filter((l) => l.receiptId === r.id).map(lineDto),
        })),
      };
    });
  }

  getReceipt(ctx: RequestContext, ability: AppAbility, id: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const [r] = await tx.select().from(receipts).where(eq(receipts.id, id));
      if (!r || !(canOn(ability, 'purchase.receipt:read', placeOf(r)) || canOn(ability, 'purchase.bill:create', placeOf(r)))) throw new NotFoundException('Receipt not found');
      return this.receiptDetail(tx, ctx, id);
    });
  }

  private async receiptDetail(tx: Tx, ctx: RequestContext, id: string) {
    const [r] = await tx.select().from(receipts).where(eq(receipts.id, id));
    const [o] = await tx.select({ number: orders.number }).from(orders).where(eq(orders.id, r!.orderId));
    const ls = await tx.select().from(receiptLines).where(eq(receiptLines.receiptId, id)).orderBy(asc(receiptLines.lineNo));
    const names = await this.storeNames(ctx, [r!.warehouseId]);
    return { ...receiptDto(r!), orderNumber: o?.number ?? '', warehouseName: names.get(r!.warehouseId) ?? '', lines: ls.map(lineDto) };
  }
}

function dto({ tenantId: _t, ...o }: Order) {
  return o;
}
function receiptDto({ tenantId: _t, ...r }: typeof receipts.$inferSelect) {
  return r;
}
export function lineDto({ tenantId: _t, ...l }: typeof receiptLines.$inferSelect) {
  return {
    ...l, qty: q6(l.qty), baseQty: q6(l.baseQty), billedQty: q6(l.billedQty), returnedQty: q6(l.returnedQty), debitedQty: q6(l.debitedQty), rate: D(l.rate).toString(),
    weight: l.weight === null ? null : q6(l.weight),
    billableQty: q6(Decimal.max(D(l.qty).minus(l.billedQty).minus(l.returnedQty), 0)),
  };
}
