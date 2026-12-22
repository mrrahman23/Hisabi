import { ConflictException, ForbiddenException, HttpException, Inject, Injectable, Logger, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, lte, or, sql, type SQL } from 'drizzle-orm';
import { Decimal } from 'decimal.js';
import { type AppAbility, canOn } from '@erp/authz';
import { DATABASE, type Db, newId, type RequestContext, type Tx, writeOutbox } from '@erp/platform';
import { INVENTORY_API, type InventoryApi } from '@erp/inventory-contracts';
import { PARTIES_API, type PartiesApi } from '@erp/parties-contracts';
import { TAX_API, type TaxApi } from '@erp/accounting-contracts';
import {
  type CashMoveInput, type CloseShiftInput, type OpenShiftInput, priceSale, type SaleInput, type SaleListQuery, SalesTopics, type ShiftClosedV1,
  type ShiftListQuery, type SyncInput, type SyncOp, type SyncResult,
} from '@erp/sales-contracts';
import { cashMoves, goals, registers, rejectedOps, saleLines, saleList, salePayments, shifts } from './db/schema.js';
import { placeOf, type Register, RegistersService } from './registers.service.js';

const D = (v: Decimal.Value | null | undefined) => new Decimal(v ?? 0);
const m2 = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
type Shift = typeof shifts.$inferSelect;
type Sale = typeof saleList.$inferSelect;

/** A till sent something that can't be kept as it is: shown to a manager, not sent again. */
class Rejected extends Error {}

/**
 * The till's work: shifts, sales and returns, cash in and out, and closing with a Z-report.
 * Everything arrives through `sync` (also when online), in the order it happened on the till; each
 * piece has its id from the device and is kept once, however often it is sent.
 * Stock goes out through INVENTORY_API right after a sale is kept; if that fails (an offline sale of
 * stock that isn't there) the sale is kept anyway and marked, to retry once stock is in.
 */
@Injectable()
export class PosService {
  private readonly log = new Logger('Pos');

  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(INVENTORY_API) private readonly inventory: InventoryApi,
    @Inject(PARTIES_API) private readonly parties: PartiesApi,
    @Inject(TAX_API) private readonly tax: TaxApi,
    private readonly registersSvc: RegistersService,
  ) {}

  /* ------------------------------------------------------------------ sync */

  async sync(ctx: RequestContext, ability: AppAbility, input: SyncInput): Promise<SyncResult> {
    const results: SyncResult['results'] = [];
    for (const op of input.ops) {
      const id = op.type === 'close_shift' ? op.data.shiftId : op.data.id;
      try {
        const out = await this.apply(ctx, ability, input.deviceId, op);
        results.push({ type: op.type, id, status: 'done', ...(out ? { number: out } : {}) });
      } catch (err) {
        const message = err instanceof Rejected ? err.message : err instanceof HttpException && err.getStatus() < 500 ? httpMessage(err) : null;
        if (message === null) throw err; // the server is in trouble: the till sends it again later
        await this.reject(ctx, input.deviceId, op, id, message);
        results.push({ type: op.type, id, status: 'rejected', error: message });
      }
    }
    // stock for the sales just kept (outside their transactions: a short item must not lose the sale)
    for (const r of results) if (r.type === 'sale' && r.status === 'done') await this.postStock(ctx, r.id);
    return { results };
  }

  private async apply(ctx: RequestContext, ability: AppAbility, deviceId: string, op: SyncOp): Promise<string | null> {
    switch (op.type) {
      case 'open_shift': return this.openShift(ctx, ability, deviceId, op.data);
      case 'cash_move': await this.cashMove(ctx, ability, op.data); return null;
      case 'sale': return this.recordSale(ctx, ability, deviceId, op.data);
      case 'close_shift': return this.closeShift(ctx, ability, op.data);
    }
  }

  private async reject(ctx: RequestContext, deviceId: string, op: SyncOp, opId: string, error: string) {
    this.log.warn(`Till ${deviceId}: ${op.type} ${opId} rejected: ${error}`);
    await this.db.withTenant(ctx, async (tx) => {
      await tx.insert(rejectedOps).values({ id: newId(), tenantId: ctx.tenantId, opId, type: op.type, payload: op.data, error, deviceId, userId: ctx.userId, status: 'open' })
        .onConflictDoUpdate({ target: [rejectedOps.tenantId, rejectedOps.opId], set: { error, payload: op.data, status: 'open' } });
    });
  }

  /* ------------------------------------------------------------------ shifts */

  private async openShift(ctx: RequestContext, ability: AppAbility, deviceId: string, s: OpenShiftInput): Promise<string> {
    return this.db.withTenant(ctx, async (tx) => {
      const [had] = await tx.select().from(shifts).where(eq(shifts.id, s.id));
      if (had) return had.number;
      const r = await this.registersSvc.load(tx, s.registerId);
      this.registersSvc.assertUse(ability, r);
      const [open] = await tx.select().from(shifts).where(and(eq(shifts.registerId, r.id), eq(shifts.status, 'open')));
      if (open) throw new Rejected(`Shift ${open.number} is still open on ${r.code}; close it before opening another`);
      const number = `${r.code}-S${String(await this.next(tx, ctx, `S|${r.id}`)).padStart(4, '0')}`;
      await tx.insert(shifts).values({
        id: s.id, tenantId: ctx.tenantId, registerId: r.id, number, status: 'open', openedBy: ctx.userId, openedAt: new Date(s.openedAt), openDate: s.businessDate,
        openingFloat: s.openingFloat, deviceId,
      });
      return number;
    });
  }

  /** Open a shift from the screen (online): the same as a till sending it. */
  async open(ctx: RequestContext, ability: AppAbility, s: OpenShiftInput) {
    const number = await this.openShift(ctx, ability, 'web', s).catch(rethrow);
    return { id: s.id, number };
  }

  private async cashMove(ctx: RequestContext, ability: AppAbility, m: CashMoveInput) {
    await this.db.withTenant(ctx, async (tx) => {
      const [had] = await tx.select({ id: cashMoves.id }).from(cashMoves).where(eq(cashMoves.id, m.id));
      if (had) return;
      const { shift, register } = await this.shiftAndRegister(tx, m.shiftId);
      this.registersSvc.assertUse(ability, register);
      if (shift.status !== 'open') throw new Rejected(`Shift ${shift.number} is closed`);
      const reason = register.cashReasons.find((x) => x.label.toLowerCase() === m.reason.toLowerCase());
      if (!reason) throw new Rejected(`${m.reason} is not one of the register's reasons for cash in or out`);
      await tx.insert(cashMoves).values({
        id: m.id, tenantId: ctx.tenantId, shiftId: shift.id, direction: m.direction, amount: m.amount, reason: reason.label, accountId: reason.accountId,
        note: m.note, at: new Date(m.at), userId: ctx.userId,
      });
    });
  }

  private async closeShift(ctx: RequestContext, ability: AppAbility, c: CloseShiftInput): Promise<string> {
    return this.db.withTenant(ctx, async (tx) => {
      const [shift] = await tx.select().from(shifts).where(eq(shifts.id, c.shiftId)).for('update');
      if (!shift) throw new Rejected('Shift not found: it was never sent');
      if (shift.status === 'closed') return shift.number;
      const register = await this.registersSvc.load(tx, shift.registerId);
      if (shift.openedBy !== ctx.userId && !canOn(ability, 'sales.shift:manage', placeOf(register))) throw new ForbiddenException('Only the cashier who opened the shift, or a manager, can close it');
      const z = await this.zReport(tx, shift, register);
      const expected = D(z.cash.expected);
      const variance = D(c.countedCash).minus(expected);
      const totals = { ...z, closedAt: new Date(c.closedAt), cash: { ...z.cash, counted: m2(D(c.countedCash)), variance: m2(variance) } };
      await tx.update(shifts).set({
        status: 'closed', closedBy: ctx.userId, closedAt: new Date(c.closedAt), closeDate: c.businessDate, expectedCash: expected.toFixed(4), countedCash: c.countedCash,
        notes: c.notes, totals,
      }).where(eq(shifts.id, shift.id));
      const event: ShiftClosedV1 = {
        documentId: shift.id, number: shift.number, date: c.businessDate, registerId: register.id, registerName: register.name, warehouseId: register.warehouseId,
        companyId: register.companyId, branchId: register.branchId, userId: ctx.userId,
        sales: z.byGroup.map((g) => ({ accountGroupId: g.accountGroupId, amount: g.net })),
        serviceCharge: z.serviceCharge, vat: z.byVat.map((v) => ({ vatCode: v.vatCode, amount: v.vat })), rounding: z.rounding,
        payments: z.byMethod.filter((p) => p.kind !== 'cash' && p.kind !== 'account').map((p) => ({ code: p.method, label: p.label, kind: p.kind, accountId: p.accountId, amount: p.amount })),
        receivables: z.receivables,
        cash: {
          accountId: register.cashAccountId, takings: z.cash.takings, variance: m2(variance),
          moves: z.cashMoves.map((mv) => ({ direction: mv.direction, label: mv.reason, accountId: mv.accountId, amount: mv.amount })),
        },
      };
      await writeOutbox(tx, 'sales', { tenantId: ctx.tenantId, topic: SalesTopics.ShiftClosed, payload: event });
      return shift.number;
    });
  }

  /** Close from the screen (online). */
  async close(ctx: RequestContext, ability: AppAbility, c: CloseShiftInput) {
    await this.closeShift(ctx, ability, c).catch(rethrow);
    return this.shift(ctx, ability, c.shiftId);
  }

  private async shiftAndRegister(tx: Tx, shiftId: string) {
    const [shift] = await tx.select().from(shifts).where(eq(shifts.id, shiftId));
    if (!shift) throw new Rejected('Shift not found: open it on this till first');
    return { shift, register: await this.registersSvc.load(tx, shift.registerId) };
  }

  /**
   * The shift's totals (X-report while open, Z-report once closed): sales and returns, by payment
   * method, item account group and VAT code, and the cash that should be in the drawer.
   */
  private async zReport(tx: Tx, shift: Shift, register: Register) {
    const ss = await tx.select().from(saleList).where(eq(saleList.shiftId, shift.id)).orderBy(asc(saleList.soldAt));
    const ids = ss.map((s) => s.id);
    const ls = ids.length ? await tx.select().from(saleLines).where(inArray(saleLines.saleId, ids)) : [];
    const ps = ids.length ? await tx.select().from(salePayments).where(inArray(salePayments.saleId, ids)) : [];
    const moves = await tx.select().from(cashMoves).where(eq(cashMoves.shiftId, shift.id)).orderBy(asc(cashMoves.at));
    const sign = (s: Sale) => (s.kind === 'return' ? -1 : 1);
    const byId = new Map(ss.map((s) => [s.id, s]));
    const sum = (rows: Sale[], k: keyof Pick<Sale, 'gross' | 'discount' | 'serviceCharge' | 'net' | 'vat' | 'total' | 'rounding' | 'due'>) => rows.reduce((t, s) => t.plus(D(s[k]).times(sign(s))), D(0));
    const sales = ss.filter((s) => s.kind === 'sale');
    const returns = ss.filter((s) => s.kind === 'return');

    const groups = new Map<string, Decimal>();
    const vat = new Map<string, { rate: string; net: Decimal; vat: Decimal }>();
    for (const l of ls) {
      const s = byId.get(l.saleId)!;
      const k = l.accountGroupId ?? '';
      groups.set(k, (groups.get(k) ?? D(0)).plus(D(l.net).times(sign(s))));
      const v = vat.get(l.vatCode ?? '') ?? { rate: D(l.vatRate).toString(), net: D(0), vat: D(0) };
      v.net = v.net.plus(D(l.net).times(sign(s)));
      v.vat = v.vat.plus(D(l.vat).times(sign(s)));
      vat.set(l.vatCode ?? '', v);
    }
    // VAT on the service charge goes with the bill's highest VAT rate
    for (const s of ss) {
      const extra = D(s.vat).minus(ls.filter((l) => l.saleId === s.id).reduce((t, l) => t.plus(l.vat), D(0)));
      if (extra.isZero()) continue;
      const top = ls.filter((l) => l.saleId === s.id).sort((a, b) => D(b.vatRate).cmp(a.vatRate))[0];
      const v = vat.get(top?.vatCode ?? '') ?? { rate: D(top?.vatRate).toString(), net: D(0), vat: D(0) };
      v.vat = v.vat.plus(extra.times(sign(s)));
      v.net = v.net.plus(D(s.serviceCharge).times(sign(s)));
      vat.set(top?.vatCode ?? '', v);
    }

    const methods = new Map<string, { method: string; label: string; kind: string; accountId: string | null; amount: Decimal; count: number }>();
    const receivables = new Map<string, Decimal>();
    for (const p of ps) {
      const s = byId.get(p.saleId)!;
      // change is given in cash
      const amount = D(p.amount).minus(p.kind === 'cash' ? s.change : 0).times(sign(s));
      const m = methods.get(p.method) ?? { method: p.method, label: p.label, kind: p.kind, accountId: p.accountId, amount: D(0), count: 0 };
      m.amount = m.amount.plus(amount);
      m.count += 1;
      methods.set(p.method, m);
      if (p.kind === 'account' && s.partyId) receivables.set(s.partyId, (receivables.get(s.partyId) ?? D(0)).plus(amount));
    }
    const cashTakings = [...methods.values()].filter((m) => m.kind === 'cash').reduce((t, m) => t.plus(m.amount), D(0));
    const movesIn = moves.filter((m) => m.direction === 'in').reduce((t, m) => t.plus(m.amount), D(0));
    const movesOut = moves.filter((m) => m.direction === 'out').reduce((t, m) => t.plus(m.amount), D(0));
    const expected = D(shift.openingFloat).plus(cashTakings).plus(movesIn).minus(movesOut);

    const items = new Map<string, { itemId: string; code: string; name: string; unitCode: string; qty: Decimal; total: Decimal }>();
    for (const l of ls) {
      const s = byId.get(l.saleId)!;
      const k = `${l.itemId}|${l.unitId}`;
      const it = items.get(k) ?? { itemId: l.itemId, code: l.itemCode, name: l.itemName, unitCode: l.unitCode, qty: D(0), total: D(0) };
      it.qty = it.qty.plus(D(l.qty).times(sign(s)));
      it.total = it.total.plus(D(l.total).times(sign(s)));
      items.set(k, it);
    }
    return {
      shiftId: shift.id, number: shift.number, registerId: register.id, registerCode: register.code, registerName: register.name,
      openedAt: shift.openedAt, openedBy: shift.openedBy, closedAt: shift.closedAt, openingFloat: m2(D(shift.openingFloat)),
      sales: { count: sales.length, total: m2(sum(sales, 'due')) },
      returns: { count: returns.length, total: m2(sum(returns, 'due').neg()) },
      gross: m2(sum(ss, 'gross')), discount: m2(sum(ss, 'discount')), serviceCharge: m2(sum(ss, 'serviceCharge')), net: m2(sum(ss, 'net')),
      vat: m2(sum(ss, 'vat')), total: m2(sum(ss, 'total')), rounding: m2(sum(ss, 'rounding')), due: m2(sum(ss, 'due')),
      byMethod: [...methods.values()].map((m) => ({ method: m.method, label: m.label, kind: m.kind as ShiftClosedV1['payments'][number]['kind'], accountId: m.accountId, amount: m2(m.amount), count: m.count })),
      byGroup: [...groups.entries()].map(([k, v]) => ({ accountGroupId: k || null, net: m2(v) })),
      byVat: [...vat.entries()].map(([k, v]) => ({ vatCode: k || null, rate: v.rate, net: m2(v.net), vat: m2(v.vat) })),
      receivables: [...receivables.entries()].map(([partyId, v]) => ({ partyId, amount: m2(v) })),
      items: [...items.values()].sort((a, b) => b.total.cmp(a.total)).map((i) => ({ ...i, qty: i.qty.toString(), total: m2(i.total) })),
      cashMoves: moves.map((m) => ({ id: m.id, direction: m.direction, amount: m2(D(m.amount)), reason: m.reason, accountId: m.accountId, note: m.note, at: m.at })),
      cash: { float: m2(D(shift.openingFloat)), takings: m2(cashTakings), in: m2(movesIn), out: m2(movesOut), expected: m2(expected), counted: null as string | null, variance: null as string | null },
      stockProblems: ss.filter((s) => s.stockStatus === 'failed').length,
    };
  }

  /* ------------------------------------------------------------------ sales */

  private async recordSale(ctx: RequestContext, ability: AppAbility, deviceId: string, s: SaleInput): Promise<string> {
    // other modules first (they have their own transactions)
    const items = new Map((await this.inventory.items(ctx, s.lines.map((l) => l.itemId))).map((i) => [i.id, i]));
    const rates = new Map((await this.tax.codes(ctx)).map((t) => [t.code.toLowerCase(), t.rate]));
    const party = s.partyId ? (await this.parties.get(ctx, [s.partyId]))[0] : undefined;
    if (s.partyId && !party) throw new Rejected('Customer not found');
    if (party && !party.isCustomer) throw new Rejected(`${party.name} is not a customer`);

    return this.db.withTenant(ctx, async (tx) => {
      const [had] = await tx.select({ number: saleList.number }).from(saleList).where(eq(saleList.id, s.id));
      if (had) return had.number;
      const { shift, register } = await this.shiftAndRegister(tx, s.shiftId);
      if (shift.registerId !== s.registerId) throw new Rejected('The shift belongs to another register');
      this.registersSvc.assertUse(ability, register);
      if (shift.status !== 'open') throw new Rejected(`Shift ${shift.number} was closed before this sale arrived`);

      const lines = s.lines.map((l, i) => {
        const it = items.get(l.itemId);
        if (!it) throw new Rejected(`Line ${i + 1}: item not found`);
        if (it.hasVariants) throw new Rejected(`Line ${i + 1}: ${it.name}: choose the size or colour`);
        const unit = it.units.find((u) => u.unitId === l.unitId);
        if (!unit) throw new Rejected(`Line ${i + 1}: ${it.name} isn't sold in that unit`);
        if (D(l.discount).gt(D(l.qty).times(l.price))) throw new Rejected(`Line ${i + 1}: the discount is more than the line`);
        const rate = it.vatCode ? rates.get(it.vatCode.toLowerCase()) ?? '0' : '0';
        return { input: l, item: it, unit, vatCode: it.vatCode, vatRate: rate };
      });

      let priced: { total: string; net: string; vat: string; billDiscount: string }[];
      let totals: { gross: string; discount: string; serviceCharge: string; net: string; vat: string; total: string; rounding: string; due: string };
      const returnOf: Map<number, string | null> = new Map();
      if (s.kind === 'return') {
        if (!canOn(ability, 'sales.sale:return', placeOf(register))) throw new ForbiddenException('You may not take returns');
        const r = await this.priceReturn(tx, s, lines.map((l) => l.input), register);
        priced = r.lines;
        totals = r.totals;
        r.lines.forEach((l, i) => returnOf.set(i, l.returnOfLineId));
      } else {
        const p = priceSale(lines.map((l) => ({ qty: l.input.qty, price: l.input.price, discount: l.input.discount, vatCode: l.vatCode, vatRate: l.vatRate })), {
          pricesIncludeVat: register.pricesIncludeVat, discount: s.discount, serviceChargePct: register.serviceChargePct,
          serviceVatRate: lines.reduce((mx, l) => Decimal.max(mx, l.vatRate), D(0)).toString(), roundTo: register.roundTo,
        });
        priced = p.lines;
        totals = p;
        // the register's discount limit; above it only someone allowed may give it
        const limit = D(p.gross).times(register.maxDiscountPct).div(100);
        if (D(p.discount).gt(limit.plus('0.005')) && !canOn(ability, 'sales.discount:any', placeOf(register))) {
          throw new Rejected(`A discount of ${p.discount} is more than the register allows (${D(register.maxDiscountPct).toString()}%)`);
        }
      }

      // payments: methods of this register; change only from cash; on account needs a customer
      const due = D(totals.due);
      let paid = D(0);
      let cash = D(0);
      const pays = s.payments.map((p) => {
        const m = register.paymentMethods.find((x) => x.code.toLowerCase() === p.method.toLowerCase());
        if (!m) throw new Rejected(`${p.method} is not a payment method of ${register.code}`);
        if (m.kind === 'account' && !party) throw new Rejected('Choose the customer to sell on account');
        paid = paid.plus(p.amount);
        if (m.kind === 'cash') cash = cash.plus(p.amount);
        return { m, p };
      });
      if (paid.lt(due)) throw new Rejected(`Paid ${m2(paid)} of ${m2(due)}`);
      const change = paid.minus(due);
      if (change.gt(cash)) throw new Rejected('Change can only be given from cash');
      if (s.kind === 'return' && change.gt(0)) throw new Rejected('A refund pays back exactly what is due');

      // two devices on one register can give the same number: the later sale gets the device as a suffix
      const [clash] = await tx.select({ id: saleList.id }).from(saleList).where(and(eq(saleList.registerId, register.id), eq(saleList.number, s.number)));
      const number = clash ? `${s.number}-${deviceId.replace(/[^A-Za-z0-9]/g, '').slice(0, 6).toUpperCase()}` : s.number;
      await tx.insert(saleList).values({
        id: s.id, tenantId: ctx.tenantId, registerId: register.id, shiftId: shift.id, number, kind: s.kind, returnOfId: s.returnOfId ?? null,
        soldAt: new Date(s.soldAt), businessDate: s.businessDate, partyId: party?.id ?? null, customerName: s.customerName ?? party?.name ?? null, customerPhone: s.customerPhone,
        pricesIncludeVat: register.pricesIncludeVat, ...totals, paid: m2(paid), change: m2(change), notes: s.notes, cashierId: ctx.userId, deviceId,
        stockStatus: 'pending',
      });
      await tx.insert(saleLines).values(lines.map((l, i) => ({
        id: newId(), tenantId: ctx.tenantId, saleId: s.id, lineNo: i + 1, itemId: l.item.id, itemCode: l.item.code, itemName: l.item.name, accountGroupId: l.item.accountGroupId,
        unitId: l.unit.unitId, unitCode: l.unit.code, qty: l.input.qty, price: l.input.price, discount: l.input.discount, billDiscount: priced[i]!.billDiscount,
        vatCode: l.vatCode, vatRate: l.vatRate, net: priced[i]!.net, vat: priced[i]!.vat, total: priced[i]!.total, serials: l.input.serials, note: l.input.note,
        returnOfLineId: returnOf.get(i) ?? null,
      })));
      if (pays.length) {
        await tx.insert(salePayments).values(pays.map(({ m, p }) => ({
          id: newId(), tenantId: ctx.tenantId, saleId: s.id, method: m.code, label: m.label, kind: m.kind, accountId: m.accountId ?? null, amount: p.amount, reference: p.reference,
        })));
      }
      const [row] = await tx.select({ number: saleList.number }).from(saleList).where(eq(saleList.id, s.id));
      return row!.number;
    });
  }

  /**
   * A return takes each line back at what the customer paid for it (its share of discounts and VAT
   * included), and never more than was sold less what came back already.
   */
  private async priceReturn(tx: Tx, s: SaleInput, lines: SaleInput['lines'], register: Register) {
    const [orig] = await tx.select().from(saleList).where(eq(saleList.id, s.returnOfId!));
    if (!orig || orig.kind !== 'sale') throw new Rejected('The sale being returned was not found');
    const origLines = await tx.select().from(saleLines).where(eq(saleLines.saleId, orig.id)).orderBy(asc(saleLines.lineNo));
    const back = await tx.select({ lineId: saleLines.returnOfLineId, qty: sql<string>`sum(${saleLines.qty})` }).from(saleLines)
      .innerJoin(saleList, eq(saleList.id, saleLines.saleId)).where(and(eq(saleList.returnOfId, orig.id))).groupBy(saleLines.returnOfLineId);
    const already = new Map(back.map((b) => [b.lineId, D(b.qty)]));
    const used = new Map<string, Decimal>();
    const out = lines.map((l, i) => {
      // the first line of the sale with this item and unit that still has something to give back
      const o = origLines.find((x) => x.itemId === l.itemId && x.unitId === l.unitId && D(x.qty).minus(already.get(x.id) ?? 0).minus(used.get(x.id) ?? 0).gte(l.qty));
      if (!o) throw new Rejected(`Line ${i + 1}: more than was sold on ${orig.number} (less what came back already)`);
      used.set(o.id, (used.get(o.id) ?? D(0)).plus(l.qty));
      const f = D(l.qty).div(o.qty);
      return { total: m2(D(o.total).times(f)), net: m2(D(o.net).times(f)), vat: m2(D(o.vat).times(f)), billDiscount: m2(D(o.billDiscount).times(f)), returnOfLineId: o.id, gross: D(o.qty).times(o.price).times(f), disc: D(o.discount).times(f) };
    });
    const total = out.reduce((t, l) => t.plus(l.total), D(0));
    const step = D(register.roundTo);
    const due = step.gt(0) ? total.div(step).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).times(step) : total;
    return {
      lines: out,
      totals: {
        gross: m2(out.reduce((t, l) => t.plus(l.gross), D(0))), discount: m2(out.reduce((t, l) => t.plus(l.disc).plus(l.billDiscount), D(0))), serviceCharge: '0.00',
        net: m2(out.reduce((t, l) => t.plus(l.net), D(0))), vat: m2(out.reduce((t, l) => t.plus(l.vat), D(0))), total: m2(total), rounding: m2(due.minus(total)), due: m2(due),
      },
    };
  }

  /** Take a sale's stock out (or a return's back in). Failures are kept on the sale, not thrown. */
  async postStock(ctx: RequestContext, saleId: string): Promise<void> {
    const loaded = await this.db.withTenant(ctx, async (tx) => {
      const [s] = await tx.select().from(saleList).where(eq(saleList.id, saleId));
      if (!s || s.stockStatus === 'posted' || s.stockStatus === 'none') return null;
      const ls = await tx.select().from(saleLines).where(eq(saleLines.saleId, saleId)).orderBy(asc(saleLines.lineNo));
      const r = await this.registersSvc.load(tx, s.registerId);
      const orig = s.returnOfId ? (await tx.select().from(saleList).where(eq(saleList.id, s.returnOfId)))[0] : undefined;
      return { s, ls, r, orig };
    });
    if (!loaded) return;
    const { s, ls, r, orig } = loaded;
    let result: { documentId: string; number: string } | null = null;
    let error: string | null = null;
    try {
      const input = {
        warehouseId: r.warehouseId, date: s.businessDate, partyId: s.partyId, partyName: s.customerName ?? 'Walk-in customer', reference: s.number,
        notes: `${s.kind === 'return' ? 'Return' : 'Sale'} ${s.number} on ${r.code}`,
        lines: ls.map((l) => ({ itemId: l.itemId, unitId: l.unitId, qty: D(l.qty).toString(), price: D(l.total).div(l.qty).toDecimalPlaces(4).toString(), serials: l.serials })),
      };
      result = s.kind === 'return'
        ? await this.inventory.postCustomerReturn(ctx, { ...input, saleDocumentId: orig?.stockDocId ?? null })
        : await this.inventory.postSale(ctx, input);
    } catch (err) {
      error = err instanceof HttpException ? httpMessage(err) : err instanceof Error ? err.message : String(err);
      if (!(err instanceof HttpException) || err.getStatus() >= 500) this.log.error(`Stock for ${s.number}: ${error}`);
    }
    await this.db.withTenant(ctx, async (tx) => {
      await tx.update(saleList).set(error
        ? { stockStatus: 'failed', stockError: error }
        : { stockStatus: result ? 'posted' : 'none', stockDocId: result?.documentId ?? null, stockDocNumber: result?.number ?? null, stockError: null })
        .where(eq(saleList.id, s.id));
    });
  }

  async retryStock(ctx: RequestContext, ability: AppAbility, saleId: string) {
    const s = await this.sale(ctx, ability, saleId);
    const r = await this.db.withTenant(ctx, async (tx) => this.registersSvc.load(tx, s.registerId));
    if (!canOn(ability, 'sales.shift:manage', placeOf(r))) throw new ForbiddenException("You can't retry stock for this register");
    if (s.stockStatus !== 'failed' && s.stockStatus !== 'pending') throw new ConflictException(`Stock for ${s.number} is already ${s.stockStatus}`);
    await this.postStock(ctx, saleId);
    return this.sale(ctx, ability, saleId);
  }

  /* ------------------------------------------------------------------ reading */

  /** Register ids this user may see sales of (null: all). */
  private async visibleRegisters(tx: Tx, ability: AppAbility): Promise<string[] | null> {
    const all = await tx.select().from(registers);
    const ok = all.filter((r) => canOn(ability, 'sales.sale:read', placeOf(r)));
    return ok.length === all.length ? null : ok.map((r) => r.id);
  }

  listSales(ctx: RequestContext, ability: AppAbility, q: SaleListQuery) {
    return this.db.withTenant(ctx, async (tx) => {
      const where: SQL[] = [];
      const vis = await this.visibleRegisters(tx, ability);
      if (vis) where.push(vis.length ? inArray(saleList.registerId, vis) : sql`false`);
      if (q.registerId) where.push(eq(saleList.registerId, q.registerId));
      if (q.shiftId) where.push(eq(saleList.shiftId, q.shiftId));
      if (q.from) where.push(gte(saleList.businessDate, q.from));
      if (q.to) where.push(lte(saleList.businessDate, q.to));
      if (q.kind) where.push(eq(saleList.kind, q.kind));
      if (q.stock) where.push(eq(saleList.stockStatus, q.stock));
      if (q.search) {
        const s = `%${q.search.toLowerCase()}%`;
        where.push(or(sql`lower(${saleList.number}) like ${s}`, sql`lower(coalesce(${saleList.customerName}, '')) like ${s}`, sql`coalesce(${saleList.customerPhone}, '') like ${s}`)!);
      }
      const cond = where.length ? and(...where) : undefined;
      const rows = await tx.select().from(saleList).where(cond).orderBy(desc(saleList.soldAt)).limit(q.limit).offset(q.offset);
      const [n] = await tx.select({ n: sql<number>`count(*)::int`, total: sql<string>`coalesce(sum(case when ${saleList.kind} = 'return' then -${saleList.due} else ${saleList.due} end), 0)` }).from(saleList).where(cond);
      const regs = new Map((await tx.select({ id: registers.id, code: registers.code }).from(registers)).map((r) => [r.id, r.code]));
      return { total: n!.n, amount: m2(D(n!.total)), rows: rows.map((r) => ({ ...saleDto(r), registerCode: regs.get(r.registerId) ?? '' })) };
    });
  }

  /**
   * Sales over a period against the period before it of the same length: by day, by register, the best-selling
   * items, top customers, and when sales happen (hourly buckets; the browser places them in its own time zone).
   * Amounts are what customers were charged (returns take away).
   */
  analytics(ctx: RequestContext, ability: AppAbility, q: { from: string; to: string; registerId?: string }) {
    return this.db.withTenant(ctx, async (tx) => {
      const day = 86_400_000;
      const t0 = Date.parse(`${q.from}T00:00:00Z`), t1 = Date.parse(`${q.to}T00:00:00Z`);
      const span = Math.round((t1 - t0) / day) + 1;
      const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
      const pFrom = iso(t0 - span * day), pTo = iso(t0 - day);
      const vis = await this.visibleRegisters(tx, ability);
      const regs = (vis ? vis : null);
      const scope = sql.join([
        regs ? (regs.length ? sql`s.register_id in (${sql.join(regs.map((r) => sql`${r}`), sql`, `)})` : sql`false`) : sql`true`,
        q.registerId ? sql`s.register_id = ${q.registerId}` : sql`true`,
      ], sql` and `);
      const signed = (col: SQL) => sql`case when s.kind = 'return' then -${col} else ${col} end`;
      const inPeriod = sql`s.business_date between ${q.from} and ${q.to}`;

      const daily = await tx.execute<{ d: string; amount: string; n: number }>(sql`
        select s.business_date::text as d, sum(${signed(sql`s.due`)})::text as amount, (count(*) filter (where s.kind = 'sale'))::int as n
        from sales.sales s where s.business_date between ${pFrom} and ${q.to} and ${scope} group by 1`);
      const byReg = await tx.execute<{ register_id: string; amount: string; n: number }>(sql`
        select s.register_id, sum(${signed(sql`s.due`)})::text as amount, (count(*) filter (where s.kind = 'sale'))::int as n
        from sales.sales s where ${inPeriod} and ${scope} group by 1`);
      const top = await tx.execute<{ item_id: string; item_name: string; item_code: string; unit_code: string; qty: string; amount: string }>(sql`
        select l.item_id, l.item_name, l.item_code, l.unit_code, sum(${signed(sql`l.qty`)})::text as qty, sum(${signed(sql`l.total`)})::text as amount
        from sales.sale_lines l join sales.sales s on s.id = l.sale_id where ${inPeriod} and ${scope}
        group by 1, 2, 3, 4 order by sum(${signed(sql`l.total`)}) desc limit 12`);
      const hours = await tx.execute<{ h: string; n: number }>(sql`
        select to_char(date_trunc('hour', s.sold_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:00:00"Z"') as h, count(*)::int as n
        from sales.sales s where s.kind = 'sale' and ${inPeriod} and ${scope} group by 1`);
      const customers = await tx.execute<{ name: string; phone: string | null; party_id: string | null; amount: string; n: number; last: string }>(sql`
        select max(s.customer_name) as name, max(s.customer_phone) as phone, s.party_id, sum(${signed(sql`s.due`)})::text as amount,
          (count(*) filter (where s.kind = 'sale'))::int as n, max(s.sold_at)::text as last
        from sales.sales s where ${inPeriod} and ${scope} and s.customer_name is not null
        group by s.party_id, case when s.party_id is null then lower(s.customer_name) end
        order by sum(${signed(sql`s.due`)}) desc limit 8`);
      const [ret] = (await tx.execute<{ amount: string | null; n: number }>(sql`
        select sum(s.due)::text as amount, count(*)::int as n from sales.sales s where s.kind = 'return' and ${inPeriod} and ${scope}`)).rows;

      const names = new Map((await tx.select({ id: registers.id, code: registers.code, name: registers.name }).from(registers)).map((r) => [r.id, r]));
      const byDay = new Map(daily.rows.map((r) => [r.d, r]));
      const days = Array.from({ length: span }, (_, k) => {
        const d = iso(t0 + k * day), p = iso(t0 + (k - span) * day);
        return { date: d, amount: m2(D(byDay.get(d)?.amount)), sales: byDay.get(d)?.n ?? 0, prevDate: p, prevAmount: m2(D(byDay.get(p)?.amount)), prevSales: byDay.get(p)?.n ?? 0 };
      });
      const sum = (k: 'amount' | 'prevAmount') => days.reduce((t, d) => t.plus(d[k]), D(0));
      const count = (k: 'sales' | 'prevSales') => days.reduce((t, d) => t + d[k], 0);
      const revenue = sum('amount'), prevRevenue = sum('prevAmount');
      const n = count('sales'), pn = count('prevSales');
      return {
        from: q.from, to: q.to, prevFrom: pFrom, prevTo: pTo,
        totals: {
          revenue: m2(revenue), prevRevenue: m2(prevRevenue), sales: n, prevSales: pn,
          average: n ? m2(revenue.div(n)) : '0.00', prevAverage: pn ? m2(prevRevenue.div(pn)) : '0.00',
          returns: m2(D(ret?.amount)), returnCount: ret?.n ?? 0,
        },
        days,
        registers: byReg.rows.map((r) => ({ registerId: r.register_id, code: names.get(r.register_id)?.code ?? '', name: names.get(r.register_id)?.name ?? '—', amount: m2(D(r.amount)), sales: r.n }))
          .sort((a, b) => D(b.amount).cmp(a.amount)),
        items: top.rows.map((r) => ({ itemId: r.item_id, code: r.item_code, name: r.item_name, unitCode: r.unit_code, qty: D(r.qty).toString(), amount: m2(D(r.amount)) })),
        hours: hours.rows.map((r) => ({ hour: r.h, sales: r.n })),
        customers: customers.rows.map((r) => ({ partyId: r.party_id, name: r.name, phone: r.phone, amount: m2(D(r.amount)), sales: r.n, last: r.last })),
      };
    });
  }

  /** The month's sales goal ('YYYY-MM'), or null. */
  goal(ctx: RequestContext, month: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const [g] = await tx.select().from(goals).where(eq(goals.month, `${month}-01`));
      return { month, amount: g ? m2(D(g.amount)) : null };
    });
  }

  /** Set (or clear, with null) the month's sales goal. */
  setGoal(ctx: RequestContext, month: string, amount: string | null) {
    return this.db.withTenant(ctx, async (tx) => {
      const m = `${month}-01`;
      if (amount === null) await tx.delete(goals).where(eq(goals.month, m));
      else await tx.insert(goals).values({ tenantId: ctx.tenantId, month: m, amount, updatedBy: ctx.userId })
        .onConflictDoUpdate({ target: [goals.tenantId, goals.month], set: { amount, updatedBy: ctx.userId, updatedAt: new Date() } });
      return { month, amount: amount === null ? null : m2(D(amount)) };
    });
  }

  async sale(ctx: RequestContext, ability: AppAbility, id: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const [s] = await tx.select().from(saleList).where(eq(saleList.id, id));
      if (!s) throw new NotFoundException('Sale not found');
      const r = await this.registersSvc.load(tx, s.registerId);
      if (!canOn(ability, 'sales.sale:read', placeOf(r)) && !canOn(ability, 'sales.pos:use', placeOf(r))) throw new NotFoundException('Sale not found');
      const ls = await tx.select().from(saleLines).where(eq(saleLines.saleId, id)).orderBy(asc(saleLines.lineNo));
      const ps = await tx.select().from(salePayments).where(eq(salePayments.saleId, id));
      const returns = s.kind === 'sale' ? await tx.select({ id: saleList.id, number: saleList.number, due: saleList.due, soldAt: saleList.soldAt }).from(saleList).where(eq(saleList.returnOfId, id)) : [];
      const back = returns.length ? await tx.select({ lineId: saleLines.returnOfLineId, qty: sql<string>`sum(${saleLines.qty})` }).from(saleLines)
        .where(inArray(saleLines.saleId, returns.map((x) => x.id))).groupBy(saleLines.returnOfLineId) : [];
      const returned = new Map(back.map((b) => [b.lineId, D(b.qty)]));
      const [shift] = await tx.select({ number: shifts.number }).from(shifts).where(eq(shifts.id, s.shiftId));
      const orig = s.returnOfId ? (await tx.select({ number: saleList.number }).from(saleList).where(eq(saleList.id, s.returnOfId)))[0] : undefined;
      return {
        ...saleDto(s), registerCode: r.code, registerName: r.name, shiftNumber: shift?.number ?? '', returnOfNumber: orig?.number ?? null,
        receiptHeader: r.receiptHeader, receiptFooter: r.receiptFooter,
        lines: ls.map((l) => ({
          id: l.id, lineNo: l.lineNo, itemId: l.itemId, itemCode: l.itemCode, itemName: l.itemName, unitId: l.unitId, unitCode: l.unitCode, qty: D(l.qty).toString(),
          price: m2(D(l.price)), discount: m2(D(l.discount)), billDiscount: m2(D(l.billDiscount)), vatCode: l.vatCode, vatRate: D(l.vatRate).toString(),
          net: m2(D(l.net)), vat: m2(D(l.vat)), total: m2(D(l.total)), serials: l.serials, note: l.note, returnedQty: (returned.get(l.id) ?? D(0)).toString(),
        })),
        payments: ps.map((p) => ({ method: p.method, label: p.label, kind: p.kind, amount: m2(D(p.amount)), reference: p.reference })),
        returns: returns.map((x) => ({ ...x, due: m2(D(x.due)) })),
      };
    });
  }

  /** A receipt by its number (to take goods back). */
  async findByNumber(ctx: RequestContext, ability: AppAbility, number: string) {
    const id = await this.db.withTenant(ctx, async (tx) => (await tx.select({ id: saleList.id }).from(saleList).where(and(sql`lower(${saleList.number}) = ${number.toLowerCase()}`, eq(saleList.kind, 'sale'))))[0]?.id);
    if (!id) throw new NotFoundException(`No sale ${number}`);
    return this.sale(ctx, ability, id);
  }

  listShifts(ctx: RequestContext, ability: AppAbility, q: ShiftListQuery) {
    return this.db.withTenant(ctx, async (tx) => {
      const where: SQL[] = [];
      const vis = await this.visibleRegisters(tx, ability);
      if (vis) where.push(vis.length ? inArray(shifts.registerId, vis) : sql`false`);
      if (q.registerId) where.push(eq(shifts.registerId, q.registerId));
      if (q.status) where.push(eq(shifts.status, q.status));
      if (q.from) where.push(gte(shifts.openDate, q.from));
      if (q.to) where.push(lte(shifts.openDate, q.to));
      const rows = await tx.select().from(shifts).where(where.length ? and(...where) : undefined).orderBy(desc(shifts.openedAt)).limit(q.limit);
      const regs = new Map((await tx.select().from(registers)).map((r) => [r.id, r]));
      const counts = rows.length ? await tx.select({ shiftId: saleList.shiftId, n: sql<number>`count(*)::int`, due: sql<string>`sum(case when ${saleList.kind} = 'return' then -${saleList.due} else ${saleList.due} end)` })
        .from(saleList).where(inArray(saleList.shiftId, rows.map((r) => r.id))).groupBy(saleList.shiftId) : [];
      const c = new Map(counts.map((x) => [x.shiftId, x]));
      return rows.map((s) => ({
        id: s.id, number: s.number, status: s.status, registerId: s.registerId, registerCode: regs.get(s.registerId)?.code ?? '', registerName: regs.get(s.registerId)?.name ?? '',
        openedBy: s.openedBy, openedAt: s.openedAt, closedAt: s.closedAt, openDate: s.openDate, closeDate: s.closeDate,
        sales: c.get(s.id)?.n ?? 0, amount: m2(D(c.get(s.id)?.due)), expectedCash: s.expectedCash === null ? null : m2(D(s.expectedCash)),
        countedCash: s.countedCash === null ? null : m2(D(s.countedCash)), variance: s.countedCash === null ? null : m2(D(s.countedCash).minus(s.expectedCash ?? 0)),
      }));
    });
  }

  /** A shift with its X-report (open) or Z-report (closed). */
  shift(ctx: RequestContext, ability: AppAbility, id: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const [s] = await tx.select().from(shifts).where(eq(shifts.id, id));
      if (!s) throw new NotFoundException('Shift not found');
      const r = await this.registersSvc.load(tx, s.registerId);
      if (!canOn(ability, 'sales.sale:read', placeOf(r)) && !(s.openedBy === ctx.userId && canOn(ability, 'sales.pos:use', placeOf(r)))) throw new NotFoundException('Shift not found');
      const report = s.status === 'closed' && s.totals ? (s.totals as Awaited<ReturnType<PosService['zReport']>>) : await this.zReport(tx, s, r);
      return { id: s.id, number: s.number, status: s.status, openDate: s.openDate, closeDate: s.closeDate, notes: s.notes, report };
    });
  }

  rejected(ctx: RequestContext) {
    return this.db.withTenant(ctx, async (tx) => (await tx.select().from(rejectedOps).where(eq(rejectedOps.status, 'open')).orderBy(desc(rejectedOps.createdAt)).limit(200))
      .map(({ tenantId: _t, ...r }) => r));
  }

  dismissRejected(ctx: RequestContext, id: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const [r] = await tx.update(rejectedOps).set({ status: 'dismissed' }).where(eq(rejectedOps.id, id)).returning();
      if (!r) throw new NotFoundException('Not found');
    });
  }

  private async next(tx: Tx, ctx: RequestContext, prefix: string): Promise<number> {
    const r = await tx.execute<{ n: string }>(sql`
      insert into sales.number_sequences as s (tenant_id, prefix, next_value) values (${ctx.tenantId}, ${prefix}, 2)
      on conflict (tenant_id, prefix) do update set next_value = s.next_value + 1
      returning next_value - 1 as n`);
    return Number(r.rows[0]!.n);
  }
}

const saleDto = (s: Sale) => ({
  id: s.id, number: s.number, kind: s.kind, returnOfId: s.returnOfId, registerId: s.registerId, shiftId: s.shiftId, soldAt: s.soldAt, businessDate: s.businessDate,
  partyId: s.partyId, customerName: s.customerName, customerPhone: s.customerPhone, pricesIncludeVat: s.pricesIncludeVat,
  gross: m2(D(s.gross)), discount: m2(D(s.discount)), serviceCharge: m2(D(s.serviceCharge)), net: m2(D(s.net)), vat: m2(D(s.vat)), total: m2(D(s.total)),
  rounding: m2(D(s.rounding)), due: m2(D(s.due)), paid: m2(D(s.paid)), change: m2(D(s.change)), notes: s.notes, cashierId: s.cashierId,
  stockStatus: s.stockStatus, stockDocId: s.stockDocId, stockDocNumber: s.stockDocNumber, stockError: s.stockError,
});

function httpMessage(err: HttpException): string {
  const r = err.getResponse();
  if (typeof r === 'string') return r;
  const m = (r as { message?: unknown }).message;
  if (Array.isArray(m)) return m.join('; ');
  const issues = (r as { issues?: unknown }).issues;
  if (Array.isArray(issues) && issues.length) return `${String(m ?? 'Invalid')}: ${issues.map((i) => (typeof i === 'string' ? i : JSON.stringify(i))).join('; ')}`;
  return typeof m === 'string' ? m : err.message;
}

/** On the screen (not a till), what a till would get as "rejected" is an ordinary 422. */
function rethrow(err: unknown): never {
  if (err instanceof Rejected) throw new UnprocessableEntityException(err.message);
  throw err;
}
