import { ForbiddenException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { and, asc, desc, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import { Decimal } from 'decimal.js';
import type { AppAbility } from '@erp/authz';
import { DATABASE, type Db, newId, type RequestContext, type Tx } from '@erp/platform';
import type { RequestDecisionInput, RequestInput, RequestListQuery } from '@erp/inventory-contracts';
import { CatalogService } from './catalog.service.js';
import { documentLines, documents, items, requestLines, requests, units, warehouses } from './db/schema.js';
import { toBase } from './engine/units.js';
import { nextNumber } from './numbering.js';
import { StoresService } from './stores.service.js';

type Req = typeof requests.$inferSelect;
const D = (v: Decimal.Value) => new Decimal(v);
const q6 = (d: Decimal) => d.toDecimalPlaces(6).toString();
const fail = (msg: string) => new UnprocessableEntityException(msg);

/**
 * How much of each requested item the transfers filling a request have sent (posted or still in transit),
 * in base units, spread over the request's lines in order.
 */
async function sentPerLine(tx: Tx, requestId: string) {
  const lines = await tx.select().from(requestLines).where(eq(requestLines.requestId, requestId)).orderBy(asc(requestLines.lineNo));
  const sent = await tx
    .select({ itemId: documentLines.itemId, qty: sql<string>`sum(${documentLines.baseQty})` })
    .from(documentLines)
    .innerJoin(documents, eq(documents.id, documentLines.documentId))
    .where(and(eq(documents.requestId, requestId), inArray(documents.status, ['in_transit', 'posted'])))
    .groupBy(documentLines.itemId);
  const left = new Map(sent.map((s) => [s.itemId, D(s.qty)]));
  return lines.map((l) => {
    const avail = left.get(l.itemId) ?? D(0);
    const take = Decimal.min(avail, l.baseQty);
    left.set(l.itemId, avail.minus(take));
    return { line: l, sent: take };
  });
}

/** After a transfer for the request is posted or cancelled: close it when everything is sent, reopen it otherwise. */
export async function refreshRequest(tx: Tx, _ctx: RequestContext, requestId: string) {
  const [r] = await tx.select().from(requests).where(eq(requests.id, requestId)).for('update');
  if (!r) return;
  const full = (await sentPerLine(tx, requestId)).every((x) => x.sent.gte(x.line.baseQty));
  if (full && r.status === 'open') await tx.update(requests).set({ status: 'closed', closedAt: new Date(), closedBy: null }).where(eq(requests.id, requestId));
  // reopened only if it was closed by being filled (closed_by is null), not closed by hand
  if (!full && r.status === 'closed' && !r.closedBy) await tx.update(requests).set({ status: 'open', closedAt: null }).where(eq(requests.id, requestId));
}

/**
 * Stock requests (internal requisitions): a store (shop, kitchen, branch) asks another store
 * (central warehouse, main store) for stock. The supplying store fills it with one or more transfers.
 *   draft -> open -> closed (all sent, or closed by hand) | rejected | cancelled
 */
@Injectable()
export class RequestsService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    private readonly catalog: CatalogService,
    private readonly stores: StoresService,
  ) {}

  list(ctx: RequestContext, ability: AppAbility, q: RequestListQuery) {
    return this.db.withTenant(ctx, async (tx) => {
      const ids = await this.stores.ids(tx, ability, 'inventory.request:read', q);
      if (ids && !ids.length) return { total: 0, rows: [] };
      const where: SQL[] = [];
      const asking = ids ? inArray(requests.warehouseId, ids) : sql`true`;
      const supplying = ids ? inArray(requests.fromWarehouseId, ids) : sql`true`;
      if (q.side === 'asking') where.push(asking);
      else if (q.side === 'supplying') where.push(supplying);
      else if (ids) where.push(or(asking, supplying)!);
      if (q.status) where.push(eq(requests.status, q.status));
      const cond = where.length ? and(...where) : undefined;
      const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(requests).where(cond);
      const rows = await tx.select().from(requests).where(cond).orderBy(desc(requests.date), desc(requests.createdAt)).limit(q.limit).offset(q.offset);
      const wh = await this.names(tx);
      const out = [];
      for (const r of rows) {
        const per = await sentPerLine(tx, r.id);
        const need = per.reduce((s, x) => s.plus(x.line.baseQty), D(0));
        const sent = per.reduce((s, x) => s.plus(x.sent), D(0));
        out.push({ ...this.header(r, wh), lineCount: per.length, filled: need.gt(0) ? Math.round(sent.div(need).times(100).toNumber()) : 0 });
      }
      return { total: n, rows: out };
    });
  }

  get(ctx: RequestContext, ability: AppAbility, id: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const r = await this.visible(tx, ctx, ability, id, 'inventory.request:read');
      return this.load(tx, r);
    });
  }

  create(ctx: RequestContext, ability: AppAbility, input: RequestInput) {
    return this.db.withTenant(ctx, async (tx) => {
      await this.checkStores(tx, ctx, ability, input);
      const id = newId();
      await tx.insert(requests).values({
        id, tenantId: ctx.tenantId, date: input.date, neededBy: input.neededBy ?? null, warehouseId: input.warehouseId, fromWarehouseId: input.fromWarehouseId,
        status: 'draft', notes: input.notes, createdBy: ctx.userId,
      });
      await this.writeLines(tx, ctx, id, input);
      if (input.submit) await this.submitInTx(tx, ctx, id);
      return this.load(tx, (await tx.select().from(requests).where(eq(requests.id, id)))[0]!);
    });
  }

  update(ctx: RequestContext, ability: AppAbility, id: string, input: RequestInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const r = await this.visible(tx, ctx, ability, id, 'inventory.request:create');
      if (r.status !== 'draft') throw fail('Only drafts can be changed');
      await this.checkStores(tx, ctx, ability, input);
      await tx.update(requests).set({ date: input.date, neededBy: input.neededBy ?? null, warehouseId: input.warehouseId, fromWarehouseId: input.fromWarehouseId, notes: input.notes }).where(eq(requests.id, id));
      await tx.delete(requestLines).where(eq(requestLines.requestId, id));
      await this.writeLines(tx, ctx, id, input);
      if (input.submit) await this.submitInTx(tx, ctx, id);
      return this.load(tx, (await tx.select().from(requests).where(eq(requests.id, id)))[0]!);
    });
  }

  remove(ctx: RequestContext, ability: AppAbility, id: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const r = await this.visible(tx, ctx, ability, id, 'inventory.request:create');
      if (r.status !== 'draft') throw fail('Only drafts can be deleted; cancel an open request instead');
      await tx.delete(requests).where(eq(requests.id, id));
    });
  }

  /** The asking store withdraws it (nothing sent yet), or closes it as "enough". */
  cancel(ctx: RequestContext, ability: AppAbility, id: string, input: RequestDecisionInput) {
    return this.decide(ctx, ability, id, 'asking', async (tx, r) => {
      if (r.status !== 'open') throw fail(`This request is ${r.status}`);
      const sent = (await sentPerLine(tx, id)).some((x) => x.sent.gt(0));
      return sent ? { status: 'closed' as const, decisionNote: input.note ?? 'Closed: no more needed' } : { status: 'cancelled' as const, decisionNote: input.note };
    });
  }

  /** The supplying store refuses it, or closes a partly sent request ("can't send more"). */
  reject(ctx: RequestContext, ability: AppAbility, id: string, input: RequestDecisionInput) {
    return this.decide(ctx, ability, id, 'supplying', async (tx, r) => {
      if (r.status !== 'open') throw fail(`This request is ${r.status}`);
      if (!input.note) throw fail('Say why');
      const sent = (await sentPerLine(tx, id)).some((x) => x.sent.gt(0));
      return { status: sent ? ('closed' as const) : ('rejected' as const), decisionNote: input.note };
    });
  }

  private decide(
    ctx: RequestContext, ability: AppAbility, id: string, side: 'asking' | 'supplying',
    fn: (tx: Tx, r: Req) => Promise<{ status: Req['status']; decisionNote: string | null | undefined }>,
  ) {
    return this.db.withTenant(ctx, async (tx) => {
      const r = await this.visible(tx, ctx, ability, id, 'inventory.request:read');
      const store = await this.stores.get(tx, ctx, side === 'asking' ? r.warehouseId : r.fromWarehouseId);
      this.stores.assert(ability, side === 'asking' ? 'inventory.request:create' : 'inventory.request:fulfil', store);
      const [locked] = await tx.select().from(requests).where(eq(requests.id, id)).for('update');
      const next = await fn(tx, locked!);
      await tx.update(requests).set({ status: next.status, decisionNote: next.decisionNote ?? null, closedBy: ctx.userId, closedAt: new Date() }).where(eq(requests.id, id));
      return this.load(tx, (await tx.select().from(requests).where(eq(requests.id, id)))[0]!);
    });
  }

  /* ------------------------------ helpers ------------------------------ */

  private async submitInTx(tx: Tx, ctx: RequestContext, id: string) {
    const [r] = await tx.select().from(requests).where(eq(requests.id, id));
    await tx.update(requests).set({ status: 'open', number: await nextNumber(tx, ctx.tenantId, 'REQ', r!.date), submittedAt: new Date() }).where(eq(requests.id, id));
  }

  private async checkStores(tx: Tx, ctx: RequestContext, ability: AppAbility, input: RequestInput) {
    if (input.warehouseId === input.fromWarehouseId) throw fail('A store can\'t request stock from itself');
    const asking = await this.stores.get(tx, ctx, input.warehouseId);
    const from = await this.stores.get(tx, ctx, input.fromWarehouseId);
    if (!asking.isActive) throw fail(`${asking.name} is not active`);
    if (!from.isActive) throw fail(`${from.name} is not active`);
    this.stores.assert(ability, 'inventory.request:create', asking);
  }

  private async writeLines(tx: Tx, ctx: RequestContext, id: string, input: RequestInput) {
    const rows = await tx.select().from(items).where(inArray(items.id, [...new Set(input.lines.map((l) => l.itemId))]));
    const byId = new Map(rows.map((r) => [r.id, r]));
    const book = await this.catalog.unitBook(tx, rows);
    await tx.insert(requestLines).values(input.lines.map((l, i) => {
      const it = byId.get(l.itemId);
      if (!it) throw fail(`Line ${i + 1}: item not found`);
      if (it.stockMode !== 'stocked') throw fail(`Line ${i + 1}: ${it.name} is not kept in stock; request its ingredients instead`);
      return { id: newId(), tenantId: ctx.tenantId, requestId: id, lineNo: i + 1, itemId: l.itemId, unitId: l.unitId, qty: l.qty, baseQty: q6(toBase(l.qty, book.factor(it, l.unitId))), notes: l.notes };
    }));
  }

  private async visible(tx: Tx, ctx: RequestContext, ability: AppAbility, id: string, key: string) {
    const [r] = await tx.select().from(requests).where(eq(requests.id, id));
    if (!r) throw new NotFoundException('Request not found');
    const a = await this.stores.get(tx, ctx, r.warehouseId);
    const b = await this.stores.get(tx, ctx, r.fromWarehouseId);
    const readable = this.stores.can(ability, 'inventory.request:read', a) || this.stores.can(ability, 'inventory.request:read', b);
    if (!readable) throw new NotFoundException('Request not found');
    if (key !== 'inventory.request:read' && !this.stores.can(ability, key, a)) throw new ForbiddenException(`You can't do this for ${a.name}`);
    return r;
  }

  private async load(tx: Tx, r: Req) {
    const wh = await this.names(tx);
    const per = await sentPerLine(tx, r.id);
    const its = per.length ? await tx.select({ id: items.id, code: items.code, name: items.name, baseUnitId: items.baseUnitId }).from(items).where(inArray(items.id, per.map((p) => p.line.itemId))) : [];
    const byId = new Map(its.map((i) => [i.id, i]));
    const codes = new Map((await tx.select({ id: units.id, code: units.code }).from(units)).map((u) => [u.id, u.code]));
    const transfers = await tx.select({ id: documents.id, number: documents.number, status: documents.status, date: documents.date })
      .from(documents).where(eq(documents.requestId, r.id)).orderBy(asc(documents.createdAt));
    return {
      ...this.header(r, wh),
      decisionNote: r.decisionNote,
      lines: per.map(({ line, sent }) => {
        const it = byId.get(line.itemId)!;
        const ratio = D(line.baseQty).div(line.qty);
        const sentInUnit = sent.div(ratio).toDecimalPlaces(6);
        return {
          id: line.id, lineNo: line.lineNo, itemId: line.itemId, itemCode: it.code, itemName: it.name, unitId: line.unitId, unitCode: codes.get(line.unitId) ?? '',
          qty: D(line.qty).toString(), baseQty: D(line.baseQty).toString(), baseUnitCode: codes.get(it.baseUnitId) ?? '', notes: line.notes,
          sentQty: sentInUnit.toString(), outstandingQty: Decimal.max(D(line.qty).minus(sentInUnit), 0).toString(),
        };
      }),
      transfers,
    };
  }

  private header(r: Req, wh: Map<string, string>) {
    return {
      id: r.id, number: r.number, date: r.date, neededBy: r.neededBy, status: r.status, notes: r.notes,
      warehouseId: r.warehouseId, warehouseName: wh.get(r.warehouseId) ?? '', fromWarehouseId: r.fromWarehouseId, fromWarehouseName: wh.get(r.fromWarehouseId) ?? '',
      createdBy: r.createdBy, createdAt: r.createdAt, submittedAt: r.submittedAt, closedAt: r.closedAt,
    };
  }

  private async names(tx: Tx) {
    return new Map((await tx.select({ id: warehouses.id, name: warehouses.name }).from(warehouses)).map((w) => [w.id, w.name]));
  }
}
