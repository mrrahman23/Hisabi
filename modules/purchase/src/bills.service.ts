import { ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { Decimal } from 'decimal.js';
import { type AppAbility, canOn } from '@erp/authz';
import { DATABASE, type Db, newId, type RequestContext, type Tx, writeOutbox } from '@erp/platform';
import { type CostAdjusted, INVENTORY_API, type InventoryApi, type PostedStock } from '@erp/inventory-contracts';
import { PARTIES_API, type PartiesApi, type PartyInfo } from '@erp/parties-contracts';
import { TAX_API, type TaxApi } from '@erp/accounting-contracts';
import { ORG_API, type OrgApi } from '@erp/org-contracts';
import {
  type BillCancelledV1, type BillInput, BillInput as BillSchema, type BillKind, type BillLegV1, type BillLineInput, type BillListQuery, type BillPostedV1,
  type DepositInput, lineNet, lineTax, PurchaseTopics, spread, type WithholdingListQuery,
} from '@erp/purchase-contracts';
import { billAllocations, billLines, bills, receiptLines, receipts, withholdings } from './db/schema.js';
import { nextNumber } from './numbering.js';
import { lineDto, supplierOf } from './orders.service.js';

type Bill = typeof bills.$inferSelect;
type BillLineRow = typeof billLines.$inferSelect;
type ReceiptLine = typeof receiptLines.$inferSelect;
type Receipt = typeof receipts.$inferSelect;
const D = (v: Decimal.Value) => new Decimal(v);
const r4 = (d: Decimal) => d.toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
const q6 = (d: Decimal.Value) => D(d).toDecimalPlaces(6).toString();
const fail = (msg: string) => new UnprocessableEntityException(msg);
const today = () => new Date().toISOString().slice(0, 10);
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
const placeOfBill = (b: { branchId: string | null; companyId: string | null }) => ({ branch_id: b.branchId, company_id: b.companyId });

/** A line worked out: amounts, VAT, withholding, and how it changes the cost of received goods. */
interface BuiltLine {
  input: BillLineInput;
  row: Omit<BillLineRow, 'id' | 'tenantId' | 'billId' | 'lineNo'>;
  /** Cost change per receipt line (price difference, share of landed cost, allowance). */
  allocations: { receiptLineId: string; branchId: string | null; amount: Decimal }[];
  receiptLine: ReceiptLine | null;
  receipt: Receipt | null;
  vdsBase: Decimal; tdsBase: Decimal; vdsRate: string | null; tdsRate: string | null; vdsSection: string | null; tdsSection: string | null;
  vdsBaseKind: string | null; tdsBaseKind: string | null;
}
interface Built {
  supplier: PartyInfo;
  branchId: string | null;
  companyId: string | null;
  dueDate: string | null;
  lines: BuiltLine[];
  totals: { net: Decimal; vat: Decimal; gross: Decimal; vds: Decimal; tds: Decimal; payable: Decimal };
}

/**
 * Supplier bills and debit notes.
 * A bill matches goods received (at the billed price: a difference restates their cost), adds expenses and
 * landed costs (spread over receipts by value, quantity or weight; they raise the goods' cost), charges VAT
 * (input VAT) and withholds VDS and TDS, which get certificates (VDS: Mushak 6.6).
 * A debit note sends goods back (stock out), gives a price allowance on received goods (lowers their cost) or
 * refunds an expense. Inventory changes come first through INVENTORY_API; if saving the bill then fails they
 * are undone.
 */
@Injectable()
export class BillsService {
  private readonly log = new Logger('PurchaseBills');

  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(INVENTORY_API) private readonly inventory: InventoryApi,
    @Inject(PARTIES_API) private readonly parties: PartiesApi,
    @Inject(TAX_API) private readonly tax: TaxApi,
    @Inject(ORG_API) private readonly org: OrgApi,
  ) {}

  /* ------------------------------------------------------------------ read */

  list(ctx: RequestContext, ability: AppAbility, q: BillListQuery) {
    return this.db.withTenant(ctx, async (tx) => {
      const where: SQL[] = [];
      if (q.kind) where.push(eq(bills.kind, q.kind));
      if (q.status) where.push(eq(bills.status, q.status));
      if (q.supplierId) where.push(eq(bills.supplierId, q.supplierId));
      if (q.from) where.push(sql`${bills.date} >= ${q.from}`);
      if (q.to) where.push(sql`${bills.date} <= ${q.to}`);
      if (q.search) {
        const s = `%${q.search.toLowerCase()}%`;
        where.push(sql`(lower(coalesce(${bills.number}, '')) like ${s} or lower(${bills.supplierName}) like ${s} or lower(coalesce(${bills.supplierInvoiceNo}, '')) like ${s})`);
      }
      const rows = (await tx.select().from(bills).where(where.length ? and(...where) : undefined).orderBy(desc(bills.date), desc(bills.createdAt)))
        .filter((b) => canOn(ability, 'purchase.bill:read', placeOfBill(b)));
      return { total: rows.length, rows: rows.slice(q.offset, q.offset + q.limit).map(dto) };
    });
  }

  get(ctx: RequestContext, ability: AppAbility, id: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const b = await this.load(tx, id);
      if (!canOn(ability, 'purchase.bill:read', placeOfBill(b))) throw new NotFoundException('Bill not found');
      return this.detail(tx, b);
    });
  }

  private async detail(tx: Tx, b: Bill) {
    const ls = await tx.select().from(billLines).where(eq(billLines.billId, b.id)).orderBy(asc(billLines.lineNo));
    const rlIds = [...new Set(ls.map((l) => l.receiptLineId).filter((x): x is string => !!x))];
    const allocs = await tx.select().from(billAllocations).where(eq(billAllocations.billId, b.id));
    const allRl = [...new Set([...rlIds, ...allocs.map((a) => a.receiptLineId)])];
    const rls = allRl.length ? await tx.select({ l: receiptLines, number: receipts.number, date: receipts.date }).from(receiptLines).innerJoin(receipts, eq(receipts.id, receiptLines.receiptId)).where(inArray(receiptLines.id, allRl)) : [];
    const rl = new Map(rls.map((x) => [x.l.id, x]));
    const rIds = [...new Set(ls.flatMap((l) => l.receiptIds))];
    const rs = rIds.length ? await tx.select({ id: receipts.id, number: receipts.number }).from(receipts).where(inArray(receipts.id, rIds)) : [];
    const wh = await tx.select().from(withholdings).where(eq(withholdings.billId, b.id)).orderBy(asc(withholdings.kind), asc(withholdings.code));
    const [against] = b.againstBillId ? await tx.select({ number: bills.number }).from(bills).where(eq(bills.id, b.againstBillId)) : [];
    const notes = b.status === 'posted' ? await tx.select({ id: bills.id, number: bills.number, status: bills.status }).from(bills).where(eq(bills.againstBillId, b.id)) : [];
    return {
      ...dto(b), againstBillNumber: against?.number ?? null, debitNotes: notes,
      lines: ls.map(({ tenantId: _t, billId: _b, ...l }) => {
        const r = l.receiptLineId ? rl.get(l.receiptLineId) : undefined;
        return {
          ...l, qty: l.qty === null ? null : q6(l.qty), rate: l.rate === null ? null : D(l.rate).toString(), vatRate: D(l.vatRate).toString(),
          receiptNumber: r?.number ?? null, receiptDate: r?.date ?? null, receiptRate: r ? D(r.l.rate).toString() : null,
          receiptNumbers: l.receiptIds.map((x) => rs.find((y) => y.id === x)?.number ?? ''),
          allocations: allocs.filter((a) => a.billLineId === l.id).map((a) => {
            const x = rl.get(a.receiptLineId);
            return { receiptLineId: a.receiptLineId, receiptNumber: x?.number ?? '', itemName: x?.l.itemName ?? '', qty: x ? q6(x.l.qty) : '', unitCode: x?.l.unitCode ?? '', amount: a.amount };
          }),
        };
      }),
      withholdings: wh.map(({ tenantId: _t, ...w }) => ({ ...w, rate: D(w.rate).toString() })),
    };
  }

  private async load(tx: Tx, id: string, lock = false): Promise<Bill> {
    const q = tx.select().from(bills).where(eq(bills.id, id));
    const [b] = lock ? await q.for('update') : await q;
    if (!b) throw new NotFoundException('Bill not found');
    return b;
  }

  /* ------------------------------------------------------------------ build */

  /** Works out every line. `lock`: when posting, the receipt lines are locked and quantities checked for real. */
  private async build(tx: Tx, ctx: RequestContext, kind: BillKind, input: { date: string; dueDate?: string | null; branchId?: string | null; lines: BillLineInput[] }, supplier: PartyInfo, lock: boolean): Promise<Built> {
    const rlIds = [...new Set(input.lines.map((l) => l.receiptLineId).filter((x): x is string => !!x))];
    const rlRows = rlIds.length ? await (lock ? tx.select().from(receiptLines).where(inArray(receiptLines.id, rlIds)).for('update') : tx.select().from(receiptLines).where(inArray(receiptLines.id, rlIds))) : [];
    const rl = new Map(rlRows.map((r) => [r.id, r]));
    const rIds = [...new Set([...rlRows.map((r) => r.receiptId), ...input.lines.flatMap((l) => l.receiptIds)])];
    const rRows = rIds.length ? await tx.select().from(receipts).where(inArray(receipts.id, rIds)) : [];
    const rc = new Map(rRows.map((r) => [r.id, r]));
    const landedTargets = new Map<string, ReceiptLine[]>();
    const landedIds = [...new Set(input.lines.flatMap((l) => l.receiptIds))];
    if (landedIds.length) {
      const ls = await tx.select().from(receiptLines).where(inArray(receiptLines.receiptId, landedIds)).orderBy(asc(receiptLines.lineNo));
      for (const id of landedIds) landedTargets.set(id, ls.filter((l) => l.receiptId === id));
    }
    const vatCodes = new Map((await this.tax.codes(ctx)).map((c) => [c.code.toLowerCase(), c]));
    const whCodes = new Map((await this.tax.withholdingCodes(ctx)).map((c) => [c.code.toLowerCase(), c]));
    const vatOf = (code: string | null, n: number) => {
      if (!code) return null;
      const c = vatCodes.get(code.toLowerCase());
      if (!c) throw fail(`Line ${n}: VAT code ${code} not found`);
      return c;
    };
    const whOf = (code: string | null, kind: 'vds' | 'tds', n: number) => {
      if (!code) return null;
      const c = whCodes.get(code.toLowerCase());
      if (!c) throw fail(`Line ${n}: withholding code ${code} not found`);
      if (c.kind !== kind) throw fail(`Line ${n}: ${c.code} is a ${c.kind.toUpperCase()} code, not ${kind.toUpperCase()}`);
      if (!c.isActive && lock) throw fail(`Line ${n}: ${c.code} is no longer used`);
      return c;
    };
    const usedBill = new Map<string, Decimal>();
    const usedReturn = new Map<string, Decimal>();
    const companies = new Set<string | null>();
    const branches: (string | null)[] = [];
    const receiptOf = (r: ReceiptLine, n: number, ownSupplier: boolean) => {
      const rec = rc.get(r.receiptId)!;
      if (rec.status !== 'posted') throw fail(`Line ${n}: receipt ${rec.number} is cancelled`);
      if (ownSupplier && rec.supplierId !== supplier.id) throw fail(`Line ${n}: ${rec.number} was received from ${rec.supplierName}, not ${supplier.name}`);
      companies.add(rec.companyId);
      branches.push(rec.branchId);
      return rec;
    };

    const lines: BuiltLine[] = input.lines.map((l, i) => {
      const n = i + 1;
      const vc = vatOf(l.vatCode ?? null, n);
      const vds = kind === 'bill' ? whOf(l.vdsCode ?? null, 'vds', n) : null;
      const tds = kind === 'bill' ? whOf(l.tdsCode ?? null, 'tds', n) : null;
      let net: Decimal;
      let costChange = D(0);
      let receiptLine: ReceiptLine | null = null;
      let receipt: Receipt | null = null;
      const allocations: BuiltLine['allocations'] = [];
      let itemId: string | null = null;
      let itemName: string | null = null;
      let unitCode: string | null = null;
      if (l.kind === 'goods' || l.kind === 'return' || l.kind === 'price') {
        receiptLine = rl.get(l.receiptLineId!) ?? null;
        if (!receiptLine) throw fail(`Line ${n}: the received line was not found`);
        receipt = receiptOf(receiptLine, n, true);
        itemId = receiptLine.itemId; itemName = receiptLine.itemName; unitCode = receiptLine.unitCode;
      }
      switch (l.kind) {
        case 'goods': {
          const rlx = receiptLine!;
          const want = (usedBill.get(rlx.id) ?? D(0)).plus(l.qty!);
          usedBill.set(rlx.id, want);
          const billable = Decimal.max(D(rlx.qty).minus(rlx.billedQty).minus(rlx.returnedQty), 0);
          if (want.gt(billable)) throw fail(`Line ${n}: ${rlx.itemName} on ${receipt!.number}: ${q6(want)} ${rlx.unitCode} is more than the ${q6(billable)} ${rlx.unitCode} not yet billed`);
          net = lineNet(l.qty!, l.rate!);
          // what these goods came into stock at
          const received = r4(D(rlx.value).times(l.qty!).div(rlx.qty));
          costChange = net.minus(received);
          if (!costChange.isZero()) allocations.push({ receiptLineId: rlx.id, branchId: receipt!.branchId, amount: costChange });
          break;
        }
        case 'return': {
          const rlx = receiptLine!;
          const want = (usedReturn.get(rlx.id) ?? D(0)).plus(l.qty!);
          usedReturn.set(rlx.id, want);
          // a debit note takes back billed goods; unbilled goods are returned from the receipt
          const left = D(rlx.billedQty).minus(rlx.debitedQty);
          if (want.gt(left)) {
            throw fail(left.lte(0) && D(rlx.qty).minus(rlx.billedQty).minus(rlx.returnedQty).gt(0)
              ? `Line ${n}: ${rlx.itemName} on ${receipt!.number} is not billed yet: return it from the receipt instead (no debit note needed)`
              : `Line ${n}: ${rlx.itemName} on ${receipt!.number}: only ${q6(left)} ${rlx.unitCode} billed and not yet returned`);
          }
          net = lineNet(l.qty!, l.rate!);
          break;
        }
        case 'price':
          net = D(l.amount!);
          costChange = net.neg();
          allocations.push({ receiptLineId: receiptLine!.id, branchId: receipt!.branchId, amount: costChange });
          break;
        case 'landed': {
          net = D(l.amount!);
          const targets: { key: string; weight: Decimal; branchId: string | null }[] = [];
          for (const rid of l.receiptIds) {
            const rec = rc.get(rid);
            if (!rec) throw fail(`Line ${n}: a receipt to spread the charge over was not found`);
            if (rec.status !== 'posted') throw fail(`Line ${n}: receipt ${rec.number} is cancelled`);
            companies.add(rec.companyId);
            branches.push(rec.branchId);
            for (const t of landedTargets.get(rid) ?? []) {
              const kept = D(t.qty).minus(t.returnedQty).minus(t.debitedQty).div(t.qty);
              if (kept.lte(0)) continue;
              let w: Decimal;
              if (l.basis === 'value') w = D(t.value).times(kept);
              else if (l.basis === 'qty') w = D(t.baseQty).times(kept);
              else {
                if (t.weight === null) throw fail(`Line ${n}: ${t.itemName} has no weight; set it on the item (before receiving) or spread this charge by value or quantity`);
                w = D(t.weight).times(kept);
              }
              targets.push({ key: t.id, weight: w, branchId: rec.branchId });
            }
          }
          if (!targets.length) throw fail(`Line ${n}: nothing left on those receipts to carry the charge`);
          const shares = spread(net, targets);
          for (const t of targets) {
            const a = shares.get(t.key);
            if (a && !a.isZero()) allocations.push({ receiptLineId: t.key, branchId: t.branchId, amount: a });
          }
          costChange = net;
          break;
        }
        case 'expense':
          net = D(l.amount!);
          break;
      }
      const tax = lineTax(net, vc?.rate ?? 0, vds, tds);
      const baseAmt = (w: { base: string } | null) => (!w ? D(0) : w.base === 'net' ? net : w.base === 'vat' ? tax.vat : net.plus(tax.vat));
      return {
        input: l, receiptLine, receipt, allocations,
        vdsBase: baseAmt(vds), tdsBase: baseAmt(tds), vdsRate: vds?.rate ?? null, tdsRate: tds?.rate ?? null,
        vdsSection: vds?.section ?? null, tdsSection: tds?.section ?? null, vdsBaseKind: vds?.base ?? null, tdsBaseKind: tds?.base ?? null,
        row: {
          kind: l.kind, receiptLineId: receiptLine?.id ?? null, receiptIds: l.kind === 'landed' ? l.receiptIds : [], basis: l.basis,
          description: l.description ?? null, accountId: l.kind === 'expense' ? l.accountId ?? null : null, itemId, itemName, unitCode,
          qty: l.qty ?? null, rate: l.rate ?? null, net: net.toFixed(4), vatCode: vc?.code ?? null, vatRate: vc?.rate ?? '0', vat: tax.vat.toFixed(4),
          vdsCode: vds?.code ?? null, vds: tax.vds.toFixed(4), tdsCode: tds?.code ?? null, tds: tax.tds.toFixed(4),
          costChange: r4(costChange).toFixed(4), stockValue: null, serials: l.serials,
        },
      };
    });
    if (companies.size > 1) throw fail('These receipts belong to different companies: make one bill per company');
    let companyId = companies.size ? [...companies][0]! : null;
    let branchId = input.branchId ?? branches[0] ?? null;
    if (input.branchId) {
      const b = (await this.org.branches(ctx)).find((x) => x.id === input.branchId);
      if (!b) throw fail('Branch not found');
      if (companies.size && b.companyId !== companyId) throw fail(`${b.name} belongs to another company than the receipts`);
      companyId = b.companyId;
      branchId = b.id;
    }
    const sum = (k: 'net' | 'vat' | 'vds' | 'tds') => lines.reduce((s, l) => s.plus(l.row[k]), D(0));
    const net = sum('net'); const vat = sum('vat'); const vds = sum('vds'); const tds = sum('tds');
    const gross = net.plus(vat);
    return {
      supplier, branchId, companyId, lines,
      dueDate: kind === 'bill' ? input.dueDate ?? addDays(input.date, supplier.creditDays) : null,
      totals: { net, vat, gross, vds, tds, payable: kind === 'bill' ? gross.minus(vds).minus(tds) : gross },
    };
  }

  /* ------------------------------------------------------------------ drafts */

  async create(ctx: RequestContext, ability: AppAbility, input: BillInput) {
    const id = await this.save(ctx, ability, null, input);
    return BillSchema.parse(input).post ? this.post(ctx, ability, id) : this.get(ctx, ability, id);
  }

  async update(ctx: RequestContext, ability: AppAbility, id: string, input: BillInput) {
    await this.save(ctx, ability, id, input);
    return BillSchema.parse(input).post ? this.post(ctx, ability, id) : this.get(ctx, ability, id);
  }

  private async save(ctx: RequestContext, ability: AppAbility, id: string | null, raw: BillInput): Promise<string> {
    const input = BillSchema.parse(raw);
    const supplier = await supplierOf(this.parties, ctx, input.supplierId);
    if (!supplier.isActive && !id) throw fail(`${supplier.name} is inactive`);
    return this.db.withTenant(ctx, async (tx) => {
      const built = await this.build(tx, ctx, input.kind, input, supplier, false);
      if (!canOn(ability, 'purchase.bill:create', placeOfBill(built))) throw new ForbiddenException('You can\'t enter bills for this branch');
      if (input.supplierInvoiceNo && input.kind === 'bill') {
        const [dup] = await tx.select({ id: bills.id, number: bills.number }).from(bills)
          .where(and(eq(bills.supplierId, supplier.id), eq(bills.kind, 'bill'), sql`lower(${bills.supplierInvoiceNo}) = lower(${input.supplierInvoiceNo})`, sql`${bills.status} <> 'cancelled'`, id ? sql`${bills.id} <> ${id}` : sql`true`));
        if (dup) throw new ConflictException(`Invoice ${input.supplierInvoiceNo} from ${supplier.name} is already entered${dup.number ? ` on ${dup.number}` : ' (a draft)'}`);
      }
      if (input.againstBillId) {
        const [a] = await tx.select().from(bills).where(eq(bills.id, input.againstBillId));
        if (!a || a.kind !== 'bill' || a.supplierId !== supplier.id) throw fail('The bill this corrects is not a bill from this supplier');
        if (a.status !== 'posted') throw fail(`Bill ${a.number ?? ''} is not posted`);
      }
      const head = {
        kind: input.kind, supplierId: supplier.id, supplierName: supplier.name, supplierTaxId: supplier.taxId, supplierInvoiceNo: input.supplierInvoiceNo,
        supplierInvoiceDate: input.supplierInvoiceDate ?? null, date: input.date, dueDate: built.dueDate, branchId: built.branchId, companyId: built.companyId,
        againstBillId: input.againstBillId ?? null, notes: input.notes,
        net: built.totals.net.toFixed(4), vat: built.totals.vat.toFixed(4), gross: built.totals.gross.toFixed(4), vds: built.totals.vds.toFixed(4), tds: built.totals.tds.toFixed(4),
        payable: built.totals.payable.toFixed(4), updatedAt: new Date(),
      };
      let billId = id;
      if (billId) {
        const b = await this.load(tx, billId, true);
        if (!canOn(ability, 'purchase.bill:create', placeOfBill(b))) throw new NotFoundException('Bill not found');
        if (b.status !== 'draft') throw new ConflictException('Only drafts can be changed');
        if (b.kind !== input.kind) throw fail(`This is a ${b.kind === 'bill' ? 'bill' : 'debit note'}`);
        await tx.update(bills).set(head).where(eq(bills.id, billId));
        await tx.delete(billLines).where(eq(billLines.billId, billId));
      } else {
        billId = newId();
        await tx.insert(bills).values({ id: billId, tenantId: ctx.tenantId, status: 'draft', number: null, createdBy: ctx.userId, ...head });
      }
      await tx.insert(billLines).values(built.lines.map((l, i) => ({ ...l.row, id: newId(), tenantId: ctx.tenantId, billId: billId!, lineNo: i + 1 })));
      return billId;
    });
  }

  remove(ctx: RequestContext, ability: AppAbility, id: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const b = await this.load(tx, id, true);
      if (!canOn(ability, 'purchase.bill:create', placeOfBill(b))) throw new NotFoundException('Bill not found');
      if (b.status !== 'draft') throw new ConflictException('Only drafts can be deleted; cancel it instead');
      await tx.delete(bills).where(eq(bills.id, id));
    });
  }

  /* ------------------------------------------------------------------ posting */

  async post(ctx: RequestContext, ability: AppAbility, id: string) {
    const first = await this.db.withTenant(ctx, async (tx) => {
      const b = await this.load(tx, id);
      if (!canOn(ability, 'purchase.bill:post', placeOfBill(b))) throw new ForbiddenException('You can\'t post bills for this branch');
      if (b.status !== 'draft') throw new ConflictException(`This ${b.kind === 'bill' ? 'bill' : 'debit note'} is ${b.status}`);
      const ls = await tx.select().from(billLines).where(eq(billLines.billId, id)).orderBy(asc(billLines.lineNo));
      return { b, inputs: ls.map(inputOf) };
    });
    const { b } = first;
    if (b.date > addDays(today(), 31)) throw fail('The date is more than a month ahead');
    const supplier = await supplierOf(this.parties, ctx, b.supplierId);
    const built = await this.db.withTenant(ctx, (tx) => this.build(tx, ctx, b.kind, { date: b.date, dueDate: b.dueDate, branchId: b.branchId, lines: first.inputs }, supplier, false));
    const number = await this.db.withTenant(ctx, (tx) => nextNumber(tx, ctx.tenantId, b.kind === 'bill' ? 'PB' : 'DN', b.date));
    const reference = `${number}${b.supplierInvoiceNo ? ` / ${b.supplierInvoiceNo}` : ''}`;

    // inventory first: goods back to the supplier, then the cost changes
    const stock: { doc: PostedStock; lines: number[] }[] = [];
    let cost: CostAdjusted | null = null;
    try {
      const returns = built.lines.map((l, i) => ({ l, i })).filter((x) => x.l.input.kind === 'return');
      const byStore = new Map<string, typeof returns>();
      for (const r of returns) byStore.set(r.l.receipt!.warehouseId, [...(byStore.get(r.l.receipt!.warehouseId) ?? []), r]);
      for (const [warehouseId, rs] of byStore) {
        const doc = await this.inventory.postSupplierReturn(ctx, {
          warehouseId, date: b.date, partyId: supplier.id, partyName: supplier.name, reference, notes: b.notes,
          lines: rs.map(({ l }) => ({ itemId: l.receiptLine!.itemId, unitId: l.receiptLine!.unitId, qty: l.input.qty!, batchNo: l.receiptLine!.batchNo, serials: l.input.serials })),
        });
        stock.push({ doc, lines: rs.map((r) => r.i) });
      }
      const adjust = new Map<string, Decimal>();
      for (const l of built.lines) for (const a of l.allocations) adjust.set(a.receiptLineId, (adjust.get(a.receiptLineId) ?? D(0)).plus(a.amount));
      cost = adjust.size
        ? await this.inventory.adjustCost(ctx, { date: b.date, partyId: supplier.id, partyName: supplier.name, reference, notes: `${b.kind === 'bill' ? 'Supplier bill' : 'Debit note'} ${number}`, lines: [...adjust].map(([receiptLineId, amount]) => ({ receiptLineId, amount: amount.toFixed(4) })) })
        : null;

      return await this.db.withTenant(ctx, async (tx) => {
        const cur = await this.load(tx, id, true);
        if (cur.status !== 'draft') throw new ConflictException('This was posted or changed meanwhile');
        // checked again with the receipt lines locked
        const again = await this.build(tx, ctx, b.kind, { date: b.date, dueDate: b.dueDate, branchId: b.branchId, lines: first.inputs }, supplier, true);
        const stockValue = new Map<number, string>();
        for (const s of stock) s.lines.forEach((i, k) => stockValue.set(i, s.doc.lines[k]!.amount));
        const ls = await tx.select().from(billLines).where(eq(billLines.billId, id)).orderBy(asc(billLines.lineNo));
        for (const [i, l] of again.lines.entries()) {
          const row = ls[i]!;
          await tx.update(billLines).set({ costChange: l.row.costChange, stockValue: stockValue.get(i) ?? null }).where(eq(billLines.id, row.id));
          if (l.allocations.length) await tx.insert(billAllocations).values(l.allocations.map((a) => ({ tenantId: ctx.tenantId, billId: id, billLineId: row.id, receiptLineId: a.receiptLineId, branchId: a.branchId, amount: r4(a.amount).toFixed(4) })));
          if (l.input.kind === 'goods') await tx.update(receiptLines).set({ billedQty: sql`${receiptLines.billedQty} + ${l.input.qty!}` }).where(eq(receiptLines.id, l.receiptLine!.id));
          if (l.input.kind === 'return') await tx.update(receiptLines).set({ debitedQty: sql`${receiptLines.debitedQty} + ${l.input.qty!}` }).where(eq(receiptLines.id, l.receiptLine!.id));
        }
        await this.certificates(tx, ctx, cur, again, b.date);
        await tx.update(bills).set({
          status: 'posted', number, postedBy: ctx.userId, postedAt: new Date(), updatedAt: new Date(),
          supplierName: supplier.name, supplierTaxId: supplier.taxId, branchId: again.branchId, companyId: again.companyId,
          net: again.totals.net.toFixed(4), vat: again.totals.vat.toFixed(4), gross: again.totals.gross.toFixed(4), vds: again.totals.vds.toFixed(4), tds: again.totals.tds.toFixed(4), payable: again.totals.payable.toFixed(4),
          costDocumentId: cost?.documentId ?? null, costNumber: cost?.number ?? null,
          stockDocumentIds: stock.map((s) => s.doc.documentId), stockNumbers: stock.map((s) => s.doc.number),
        }).where(eq(bills.id, id));
        const event: BillPostedV1 = {
          documentId: id, number, kind: b.kind, date: b.date, dueDate: again.dueDate, supplierId: supplier.id, supplierName: supplier.name,
          supplierInvoiceNo: b.supplierInvoiceNo, branchId: again.branchId, companyId: again.companyId, userId: ctx.userId,
          legs: legsOf(b.kind, again, stockValue),
        };
        await writeOutbox(tx, 'purchase', { tenantId: ctx.tenantId, topic: PurchaseTopics.BillPosted, payload: event });
        return this.detail(tx, await this.load(tx, id));
      });
    } catch (err) {
      await this.undo(ctx, number, cost, stock.map((s) => s.doc));
      throw err;
    }
  }

  /** Undo inventory's part of a bill that could not be saved or was cancelled. */
  private async undo(ctx: RequestContext, number: string, cost: { lines: { receiptLineId: string; amount: string }[] } | null, docs: { documentId: string; number: string }[]) {
    if (cost?.lines.length) {
      await this.inventory.adjustCost(ctx, {
        date: today(), reference: `${number} undone`, notes: `Reverses the cost change of ${number}`,
        lines: cost.lines.map((l) => ({ receiptLineId: l.receiptLineId, amount: D(l.amount).neg().toFixed(4) })),
      }).catch((e: Error) => this.log.error(`Cost change of ${number} not reversed: ${e.message}`));
    }
    for (const d of docs) await this.inventory.cancelDocument(ctx, d.documentId, `${number} was not saved`).catch((e: Error) => this.log.error(`${d.number} of ${number} not cancelled: ${e.message}`));
  }

  /** One VDS and one TDS certificate per bill, a row per code. */
  private async certificates(tx: Tx, ctx: RequestContext, b: Bill, built: Built, date: string) {
    if (b.kind !== 'bill') return;
    for (const kind of ['vds', 'tds'] as const) {
      const by = new Map<string, { code: string; rate: string; base: string; section: string | null; baseAmount: Decimal; value: Decimal; vat: Decimal; amount: Decimal }>();
      for (const l of built.lines) {
        const code = kind === 'vds' ? l.row.vdsCode : l.row.tdsCode;
        if (!code) continue;
        const amt = D(kind === 'vds' ? l.row.vds : l.row.tds);
        const cur = by.get(code) ?? { code, rate: (kind === 'vds' ? l.vdsRate : l.tdsRate)!, base: (kind === 'vds' ? l.vdsBaseKind : l.tdsBaseKind)!, section: kind === 'vds' ? l.vdsSection : l.tdsSection, baseAmount: D(0), value: D(0), vat: D(0), amount: D(0) };
        cur.baseAmount = cur.baseAmount.plus(kind === 'vds' ? l.vdsBase : l.tdsBase);
        cur.value = cur.value.plus(l.row.net);
        cur.vat = cur.vat.plus(l.row.vat);
        cur.amount = cur.amount.plus(amt);
        by.set(code, cur);
      }
      const rows = [...by.values()].filter((r) => !r.amount.isZero());
      if (!rows.length) continue;
      const certificateNo = await nextNumber(tx, ctx.tenantId, kind.toUpperCase(), date);
      await tx.insert(withholdings).values(rows.map((r) => ({
        id: newId(), tenantId: ctx.tenantId, billId: b.id, kind, certificateNo, code: r.code, rate: r.rate, base: r.base, section: r.section, date,
        supplierId: built.supplier.id, supplierName: built.supplier.name, supplierTaxId: built.supplier.taxId,
        baseAmount: r.baseAmount.toFixed(4), value: r.value.toFixed(4), vat: r.vat.toFixed(4), amount: r.amount.toFixed(4), status: 'active' as const,
      })));
    }
  }

  /* ------------------------------------------------------------------ cancel */

  async cancel(ctx: RequestContext, ability: AppAbility, id: string, reason: string) {
    const { b, allocs } = await this.db.withTenant(ctx, async (tx) => {
      const b = await this.load(tx, id);
      if (!canOn(ability, 'purchase.bill:cancel', placeOfBill(b))) throw new ForbiddenException('You can\'t cancel bills for this branch');
      if (b.status !== 'posted') throw new ConflictException(b.status === 'draft' ? 'A draft is deleted, not cancelled' : 'Already cancelled');
      const paid = await tx.select({ n: withholdings.certificateNo }).from(withholdings).where(and(eq(withholdings.billId, id), eq(withholdings.status, 'active'), sql`${withholdings.challanNo} is not null`));
      if (paid.length) throw new ConflictException(`Withholding certificate ${paid[0]!.n} is already deposited with the government; it can't be cancelled`);
      const notes = await tx.select({ number: bills.number }).from(bills).where(and(eq(bills.againstBillId, id), eq(bills.status, 'posted')));
      if (notes.length) throw new ConflictException(`Cancel debit note ${notes.map((n) => n.number).join(', ')} first`);
      // goods on it sent back since on a debit note: that note has to go first
      if (b.kind === 'bill') {
        const [ret] = (await tx.execute<{ number: string }>(sql`
          select distinct d.number from purchase.bill_lines dl join purchase.bills d on d.id = dl.bill_id
           where d.kind = 'debit_note' and d.status = 'posted' and dl.kind in ('return', 'price')
             and dl.receipt_line_id in (select receipt_line_id from purchase.bill_lines where bill_id = ${id} and kind = 'goods')
             and d.posted_at > ${b.postedAt}`)).rows;
        if (ret) throw new ConflictException(`Goods on this bill were returned or allowed on ${ret.number} afterwards: cancel that first`);
      }
      const allocs = await tx.select().from(billAllocations).where(eq(billAllocations.billId, id));
      return { b, allocs };
    });
    const sums = new Map<string, Decimal>();
    for (const a of allocs) sums.set(a.receiptLineId, (sums.get(a.receiptLineId) ?? D(0)).plus(a.amount));
    if (sums.size) {
      await this.inventory.adjustCost(ctx, {
        date: today(), partyId: b.supplierId, partyName: b.supplierName, reference: `${b.number} cancelled`, notes: reason,
        lines: [...sums].map(([receiptLineId, amount]) => ({ receiptLineId, amount: amount.neg().toFixed(4) })),
      });
    }
    for (const docId of b.stockDocumentIds) await this.inventory.cancelDocument(ctx, docId, `${b.number} cancelled: ${reason}`);
    return this.db.withTenant(ctx, async (tx) => {
      const ls = await tx.select().from(billLines).where(eq(billLines.billId, id));
      for (const l of ls) {
        if (l.kind === 'goods' && l.receiptLineId) await tx.update(receiptLines).set({ billedQty: sql`greatest(${receiptLines.billedQty} - ${l.qty}, 0)` }).where(eq(receiptLines.id, l.receiptLineId));
        if (l.kind === 'return' && l.receiptLineId) await tx.update(receiptLines).set({ debitedQty: sql`greatest(${receiptLines.debitedQty} - ${l.qty}, 0)` }).where(eq(receiptLines.id, l.receiptLineId));
      }
      await tx.update(withholdings).set({ status: 'void' }).where(eq(withholdings.billId, id));
      await tx.update(bills).set({ status: 'cancelled', cancelledBy: ctx.userId, cancelledAt: new Date(), cancelReason: reason, updatedAt: new Date() }).where(eq(bills.id, id));
      const event: BillCancelledV1 = { documentId: id, number: b.number!, kind: b.kind, date: today(), userId: ctx.userId };
      await writeOutbox(tx, 'purchase', { tenantId: ctx.tenantId, topic: PurchaseTopics.BillCancelled, payload: event });
      return this.detail(tx, await this.load(tx, id));
    });
  }

  /* ------------------------------------------------------------------ withholding register */

  withholdingList(ctx: RequestContext, ability: AppAbility, q: WithholdingListQuery) {
    return this.db.withTenant(ctx, async (tx) => {
      const where: SQL[] = [eq(withholdings.status, 'active')];
      if (q.kind) where.push(eq(withholdings.kind, q.kind));
      if (q.supplierId) where.push(eq(withholdings.supplierId, q.supplierId));
      if (q.from) where.push(sql`${withholdings.date} >= ${q.from}`);
      if (q.to) where.push(sql`${withholdings.date} <= ${q.to}`);
      if (q.deposited === 'true') where.push(sql`${withholdings.challanNo} is not null`);
      if (q.deposited === 'false') where.push(sql`${withholdings.challanNo} is null`);
      const rows = (await tx.select({ w: withholdings, number: bills.number, invoiceNo: bills.supplierInvoiceNo, invoiceDate: bills.supplierInvoiceDate, branchId: bills.branchId, companyId: bills.companyId })
        .from(withholdings).innerJoin(bills, eq(bills.id, withholdings.billId)).where(and(...where))
        .orderBy(asc(withholdings.date), asc(withholdings.certificateNo)))
        .filter((r) => canOn(ability, 'purchase.bill:read', placeOfBill(r)));
      const total = rows.reduce((s, r) => s.plus(r.w.amount), D(0));
      return {
        total: rows.length, amount: total.toFixed(4),
        rows: rows.slice(q.offset, q.offset + q.limit).map(({ w: { tenantId: _t, ...w }, number, invoiceNo, invoiceDate }) => ({ ...w, rate: D(w.rate).toString(), billNumber: number, supplierInvoiceNo: invoiceNo, supplierInvoiceDate: invoiceDate })),
      };
    });
  }

  /** A certificate to print: the bill's rows of one kind (VDS: Mushak 6.6). */
  certificate(ctx: RequestContext, ability: AppAbility, billId: string, kind: 'vds' | 'tds') {
    return this.db.withTenant(ctx, async (tx) => {
      const b = await this.load(tx, billId);
      if (!canOn(ability, 'purchase.bill:read', placeOfBill(b))) throw new NotFoundException('Bill not found');
      const rows = await tx.select().from(withholdings).where(and(eq(withholdings.billId, billId), eq(withholdings.kind, kind), eq(withholdings.status, 'active'))).orderBy(asc(withholdings.code));
      if (!rows.length) throw new NotFoundException(`No ${kind.toUpperCase()} on this bill`);
      const company = b.companyId ? (await this.org.companies(ctx)).find((c) => c.id === b.companyId) ?? null : null;
      return {
        kind, certificateNo: rows[0]!.certificateNo, date: rows[0]!.date, bill: dto(b), company,
        rows: rows.map(({ tenantId: _t, ...w }) => ({ ...w, rate: D(w.rate).toString() })),
        amount: rows.reduce((s, r) => s.plus(r.amount), D(0)).toFixed(4),
      };
    });
  }

  /** Record the treasury challan the withheld money was paid with. */
  deposit(ctx: RequestContext, input: DepositInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const rows = await tx.select().from(withholdings).where(inArray(withholdings.id, input.ids));
      if (rows.length !== input.ids.length) throw new NotFoundException('A certificate was not found');
      const bad = rows.find((r) => r.status !== 'active');
      if (bad) throw new ConflictException(`${bad.certificateNo} is void`);
      if (rows.some((r) => input.challanDate < r.date)) throw fail('The challan is dated before a certificate');
      await tx.update(withholdings).set({ challanNo: input.challanNo, challanDate: input.challanDate }).where(inArray(withholdings.id, input.ids));
      return { updated: rows.length };
    });
  }

  /** Lines a debit note can take back or allow on: the supplier's billed lines, with what is left to send back. */
  returnable(ctx: RequestContext, supplierId: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const rows = await tx.select({ l: receiptLines, r: receipts }).from(receiptLines).innerJoin(receipts, eq(receipts.id, receiptLines.receiptId))
        .where(and(eq(receipts.supplierId, supplierId), eq(receipts.status, 'posted'), sql`${receiptLines.billedQty} > 0`))
        .orderBy(desc(receipts.date), asc(receiptLines.lineNo));
      // what the supplier charged for it: the latest posted bill's rate (a return is claimed back at that)
      const billed = new Map<string, string>();
      if (rows.length) {
        const rates = await tx.select({ id: billLines.receiptLineId, rate: billLines.rate }).from(billLines).innerJoin(bills, eq(bills.id, billLines.billId))
          .where(and(inArray(billLines.receiptLineId, rows.map(({ l }) => l.id)), eq(billLines.kind, 'goods'), eq(bills.status, 'posted')))
          .orderBy(asc(bills.postedAt));
        for (const x of rates) if (x.id && x.rate) billed.set(x.id, x.rate);
      }
      return rows.map(({ l, r }) => ({ ...lineDto(l), receiptNumber: r.number, receiptDate: r.date, returnableQty: q6(D(l.billedQty).minus(l.debitedQty)), billedRate: billed.get(l.id) ?? l.rate }));
    });
  }
}

/** The journal legs of a posted bill (+ debit, - credit). */
function legsOf(kind: BillKind, b: Built, stockValue: Map<number, string>): BillLegV1[] {
  const legs: BillLegV1[] = [];
  const sign = kind === 'bill' ? 1 : -1;
  const grni = 'Goods received, not invoiced';
  b.lines.forEach((l, i) => {
    const net = D(l.row.net);
    switch (l.input.kind) {
      case 'goods': legs.push({ role: 'grni', amount: net.toFixed(4), branchId: l.receipt!.branchId, description: grni }); break;
      case 'landed': {
        // each receipt's branch carries its share
        for (const a of l.allocations) legs.push({ role: 'grni', amount: a.amount.toFixed(4), branchId: a.branchId, description: grni });
        break;
      }
      case 'expense': legs.push({ role: 'expense', amount: net.times(sign).toFixed(4), accountId: l.row.accountId, description: l.row.description ?? 'Expense' }); break;
      case 'price': legs.push({ role: 'grni', amount: net.neg().toFixed(4), branchId: l.receipt!.branchId, description: grni }); break;
      case 'return': {
        const sv = D(stockValue.get(i) ?? 0);
        legs.push({ role: 'grni', amount: sv.neg().toFixed(4), branchId: l.receipt!.branchId, description: grni });
        if (!net.minus(sv).isZero()) legs.push({ role: 'price_difference', amount: sv.minus(net).toFixed(4), branchId: l.receipt!.branchId, description: `Returned ${l.row.itemName} charged back at another value than its cost` });
        break;
      }
    }
    if (!D(l.row.vat).isZero()) legs.push({ role: 'vat', amount: D(l.row.vat).times(sign).toFixed(4), code: l.row.vatCode, description: `Input VAT${l.row.vatCode ? ` ${l.row.vatCode}` : ''}` });
    if (!D(l.row.vds).isZero()) legs.push({ role: 'vds', amount: D(l.row.vds).neg().toFixed(4), code: l.row.vdsCode, description: `VDS ${l.row.vdsCode}` });
    if (!D(l.row.tds).isZero()) legs.push({ role: 'tds', amount: D(l.row.tds).neg().toFixed(4), code: l.row.tdsCode, description: `TDS ${l.row.tdsCode}` });
  });
  legs.push({ role: 'supplier', amount: b.totals.payable.times(-sign).toFixed(4), description: kind === 'bill' ? 'Supplier bill' : 'Debit note' });
  return legs;
}

function inputOf(l: BillLineRow): BillLineInput {
  return {
    kind: l.kind, receiptLineId: l.receiptLineId, receiptIds: l.receiptIds, basis: l.basis, description: l.description, accountId: l.accountId,
    qty: l.qty === null ? null : q6(l.qty), rate: l.rate === null ? null : D(l.rate).toString(),
    amount: l.kind === 'expense' || l.kind === 'landed' || l.kind === 'price' ? D(l.net).toString() : null,
    vatCode: l.vatCode, vdsCode: l.vdsCode, tdsCode: l.tdsCode, serials: l.serials,
  };
}

function dto({ tenantId: _t, ...b }: Bill) {
  return b;
}
