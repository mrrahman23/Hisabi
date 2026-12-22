import { ConflictException, Inject, Injectable, Logger, NotFoundException, type OnModuleInit, UnprocessableEntityException } from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, isNull, lte, gte, sql } from 'drizzle-orm';
import { Decimal } from 'decimal.js';
import { DATABASE, type Db, type DomainEvent, EVENT_BUS, type EventBus, newId, type RequestContext, type Tx } from '@erp/platform';
import {
  type DismissUnpostedInput,
  ITEM_ACCOUNT_ROLE_INFO,
  ITEM_ACCOUNT_ROLES,
  type ItemAccountRole,
  type SaveItemAccountsInput,
  type UnpostedListQuery,
} from '@erp/accounting-contracts';
import {
  DOC_TYPE_LABELS,
  type DocumentCancelledV1,
  type DocumentPostedV1,
  type IssuePurpose,
  ISSUE_PURPOSE_LABELS,
  InventoryTopics,
  type StockValueLineV1,
  type TransferReceivedV1,
} from '@erp/inventory-contracts';
import { type BillCancelledV1, type BillPostedV1, PurchaseTopics } from '@erp/purchase-contracts';
import { SalesTopics, type ShiftClosedV1 } from '@erp/sales-contracts';
import { type Book, BooksService } from './books.service.js';
import { accounts, books, fiscalPeriods, itemAccounts, taxCodes, unpostedEvents } from './db/schema.js';
import { type LineData, JournalsService } from './journals.service.js';
import { TaxService } from './tax.service.js';
import { WithholdingService } from './withholding.service.js';

const D = (v: Decimal.Value) => new Decimal(v);
const SYSTEM_USER = '00000000-0000-0000-0000-000000000000';
const SOURCE = 'inventory';
const SALES_SOURCE = 'sales';
const PURCHASE_SOURCE = 'purchase';
/** Till shifts are numbered PS-2026-000001. */
const SHIFT_SERIES = 'PS';
const sourceOf = (topic: string) => (topic.startsWith('sales.') ? SALES_SOURCE : topic.startsWith('purchase.') ? PURCHASE_SOURCE : SOURCE);

/** Accounts a closed shift needs that have no setting of their own: found by name, else created. */
const STANDARD = {
  cash: { codes: ['1110', '1111', '1115'], name: 'Cash in Hand', type: 'asset', subtype: 'cash', parent: '1100' },
  overShort: { codes: ['5280', '5281', '5282'], name: 'Cash Over / Short', type: 'expense', parent: '5200' },
  rounding: { codes: ['5283', '5284', '5288'], name: 'Rounding Differences', type: 'expense', parent: '5200' },
  priceDifference: { codes: ['5140', '5141', '5145'], name: 'Purchase Price Differences', type: 'expense', parent: '5000' },
} as const;
type StandardAccount = { codes: readonly string[]; name: string; type: 'asset' | 'liability' | 'equity' | 'income' | 'expense'; subtype?: string; parent: string };
/** Stock journals are numbered SJ-2026-000001 (SJ-CTG-… when numbering is per branch). */
const SERIES = 'SJ';
/** Rounding left over after costing (a few paisa) goes to count differences; more than this is an error. */
const ROUNDING_LIMIT = D('1');

/** Where a role's default account is found, or how it is created the first time it is needed. */
const ROLE_DEFAULTS: Record<ItemAccountRole, { subtype?: string; code?: string; create: { codes: string[]; name: string; type: 'asset' | 'liability' | 'equity' | 'income' | 'expense'; subtype?: string; parent: string } }> = {
  inventory: { subtype: 'inventory', create: { codes: ['1140', '1141', '1145'], name: 'Inventory', type: 'asset', subtype: 'inventory', parent: '1100' } },
  cogs: { subtype: 'cost_of_sales', create: { codes: ['5100', '5101', '5110'], name: 'Cost of Goods Sold', type: 'expense', subtype: 'cost_of_sales', parent: '5000' } },
  sales: { code: '4100', create: { codes: ['4100', '4110'], name: 'Sales Revenue', type: 'income', parent: '4000' } },
  sales_return: { code: '4200', create: { codes: ['4200', '4210'], name: 'Sales Returns & Discounts', type: 'income', parent: '4000' } },
  purchase: { create: { codes: ['5120', '5125', '5130'], name: 'Purchases - Services & Non-stock Items', type: 'expense', parent: '5000' } },
  consumption: { create: { codes: ['5285', '5286', '5287'], name: 'Stock Consumed (Kitchen, Workshop & Office)', type: 'expense', parent: '5200' } },
  damage: { create: { codes: ['5290', '5291', '5292'], name: 'Stock Damage & Expiry Write-off', type: 'expense', parent: '5200' } },
  adjustment: { create: { codes: ['5295', '5296'], name: 'Stock Count Differences', type: 'expense', parent: '5200' } },
  grni: { create: { codes: ['2145', '2146', '2148'], name: 'Goods Received, Not Invoiced', type: 'liability', parent: '2100' } },
  transit_loss: { create: { codes: ['5297', '5298'], name: 'Stock Lost in Transit', type: 'expense', parent: '5200' } },
  production_absorbed: { create: { codes: ['5150', '5155'], name: 'Production Overhead Absorbed', type: 'expense', parent: '5000' } },
  opening: { create: { codes: ['3900', '3910'], name: 'Opening Balance Equity', type: 'equity', parent: '3000' } },
};

const PURPOSE_ROLE: Record<IssuePurpose, ItemAccountRole> = { sale: 'cogs', consumption: 'consumption', damage: 'damage', return: 'grni', other: 'adjustment', customer_return: 'cogs' };

/** One side of the entry before it is turned into journal lines: + debit, - credit. */
interface Leg { role: ItemAccountRole; groupId: string | null; groupName: string | null; branchId: string | null; companyId: string | null; amount: Decimal }

class PostingError extends Error {}

/**
 * Books stock documents from Inventory as they happen (perpetual inventory):
 *   stock in           Dr Stock               Cr Goods received, not invoiced (opening: Opening balance equity)
 *   stock out          Dr Cost of sales / Consumption / Damage / Count differences (return: GRNI)   Cr Stock
 *   adjustment, count  Dr/Cr Stock            Cr/Dr Count differences
 *   production         Dr Stock (finished)    Cr Stock (components), Production overhead absorbed (extra cost)
 *   transfer           Dr Stock (receiving branch)   Cr Stock (sending branch); nothing within one branch
 *   transfer received  Dr Transit loss        Cr Stock (what did not arrive)
 *   cancel             the journals above are reversed
 * Accounts come from the item's account group, mapped per book (Accounting › Settings › Item accounts).
 * What cannot be booked is kept in unposted_events, to fix and retry; events are never thrown back
 * (the relay would retry them every second).
 */
@Injectable()
export class InventoryPostingService implements OnModuleInit {
  private readonly log = new Logger('InventoryPosting');

  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(EVENT_BUS) private readonly bus: EventBus,
    private readonly books: BooksService,
    private readonly journals: JournalsService,
    private readonly tax: TaxService,
    private readonly withholding: WithholdingService,
  ) {}

  onModuleInit(): void {
    for (const topic of [...Object.values(InventoryTopics), ...Object.values(SalesTopics), ...Object.values(PurchaseTopics)]) this.bus.subscribe(topic, (e) => this.onEvent(e));
  }

  private async onEvent(e: DomainEvent): Promise<void> {
    const p = e.payload as { userId?: string };
    const ctx: RequestContext = { tenantId: e.tenantId, userId: p.userId ?? SYSTEM_USER, requestId: `event:${e.id}` };
    await this.handle(ctx, e.id, e.topic, e.payload as Record<string, unknown>);
  }

  /** Book one event; on failure keep it as unposted. Returns the journal id, if one was booked. */
  private async handle(ctx: RequestContext, eventId: string, topic: string, payload: Record<string, unknown>): Promise<{ ok: boolean; error?: string; journalId?: string | null }> {
    try {
      const journalId = await this.db.withTenant(ctx, async (tx) => {
        if (!(await tx.select({ id: books.id }).from(books).limit(1)).length) return null; // accounting not set up: nothing to book
        let id: string | null = null;
        if (topic === InventoryTopics.DocumentPosted) id = await this.posted(tx, ctx, payload as unknown as DocumentPostedV1);
        else if (topic === InventoryTopics.TransferReceived) id = await this.received(tx, ctx, payload as unknown as TransferReceivedV1);
        else if (topic === InventoryTopics.DocumentCancelled) await this.cancelled(tx, ctx, payload as unknown as DocumentCancelledV1);
        else if (topic === SalesTopics.ShiftClosed) id = await this.shiftClosed(tx, ctx, payload as unknown as ShiftClosedV1);
        else if (topic === PurchaseTopics.BillPosted) id = await this.billPosted(tx, ctx, payload as unknown as BillPostedV1);
        else if (topic === PurchaseTopics.BillCancelled) await this.cancelled(tx, ctx, payload as unknown as BillCancelledV1, PURCHASE_SOURCE);
        await tx.update(unpostedEvents)
          .set({ status: 'posted', journalId: id, resolvedBy: ctx.userId, resolvedAt: new Date(), updatedAt: new Date() })
          .where(and(eq(unpostedEvents.eventId, eventId), eq(unpostedEvents.status, 'open')));
        return id;
      });
      return { ok: true, journalId };
    } catch (err) {
      const message = err instanceof PostingError ? err.message
        : err instanceof UnprocessableEntityException || err instanceof ConflictException || err instanceof NotFoundException ? httpMessage(err)
        : dbMessage(err);
      this.log.warn(`Event ${topic} ${String(payload.number ?? payload.documentId)} not booked: ${message}`);
      await this.park(ctx, eventId, topic, payload, message);
      return { ok: false, error: message };
    }
  }

  private async park(ctx: RequestContext, eventId: string, topic: string, payload: Record<string, unknown>, error: string) {
    await this.db.withTenant(ctx, async (tx) => {
      await tx.insert(unpostedEvents).values({
        id: newId(), tenantId: ctx.tenantId, eventId, source: sourceOf(topic), topic, documentId: String(payload.documentId),
        documentNumber: (payload.number as string | null) ?? null, documentDate: (payload.date as string | undefined) ?? null,
        companyId: (payload.companyId as string | null | undefined) ?? null, payload, error, attempts: 1, status: 'open',
      }).onConflictDoUpdate({
        target: [unpostedEvents.tenantId, unpostedEvents.eventId],
        set: { error, attempts: sql`${unpostedEvents.attempts} + 1`, status: 'open', updatedAt: new Date() },
      });
    });
  }

  /* ------------------------------------------------------------------ events */

  private async posted(tx: Tx, ctx: RequestContext, p: DocumentPostedV1): Promise<string | null> {
    if (!p.lines) return null; // sent before documents carried their values
    const legs: Leg[] = [];
    const leg = (role: ItemAccountRole, l: StockValueLineV1, amount: Decimal, line = false, place?: { branchId: string | null; companyId: string | null }) =>
      legs.push({
        role, groupId: line ? l.lineGroupId : l.groupId, groupName: line ? l.lineGroupName : l.groupName,
        branchId: place ? place.branchId : l.branchId, companyId: place ? place.companyId : l.companyId, amount,
      });
    for (const l of p.lines) {
      const v = D(l.value);
      switch (p.docType) {
        case 'opening': leg('inventory', l, v); leg('opening', l, v.neg()); break;
        // goods back from a customer: the cost of sale is undone, no supplier bill is expected
        case 'receipt': leg('inventory', l, v); if (p.purpose === 'customer_return') leg('cogs', l, v.neg(), true); else leg('grni', l, v.neg()); break;
        case 'issue': leg('inventory', l, v); leg(PURPOSE_ROLE[p.purpose ?? 'other'] ?? 'adjustment', l, v.neg(), true); break;
        case 'adjustment': leg('inventory', l, v); leg('adjustment', l, v.neg(), true); break;
        case 'production': leg('inventory', l, v); break;
        // a bill changed what goods cost: stock on hand is revalued against what the bill cleared from GRNI
        case 'cost': leg('inventory', l, v); leg('grni', l, v.neg(), false, { branchId: p.branchId ?? null, companyId: p.companyId ?? null }); break;
        case 'transfer':
          leg('inventory', l, v);
          // on its way: it belongs to the receiving branch from now; a shortage is booked on arrival
          if (p.inTransit && v.lt(0)) leg('inventory', l, v.neg(), false, { branchId: p.toBranchId ?? null, companyId: p.toCompanyId ?? null });
          break;
      }
    }
    // ...and what had already gone is cost of sales
    for (const e of p.expensed ?? []) {
      const v = D(e.value);
      leg('cogs', e, v, true);
      leg('grni', e, v.neg(), false, { branchId: p.branchId ?? null, companyId: p.companyId ?? null });
    }
    if (p.docType === 'production' && D(p.extraCost).gt(0)) {
      legs.push({ role: 'production_absorbed', groupId: null, groupName: null, branchId: p.branchId ?? null, companyId: p.companyId ?? null, amount: D(p.extraCost).neg() });
    }
    const what = p.purpose ? `${DOC_TYPE_LABELS.issue}: ${ISSUE_PURPOSE_LABELS[p.purpose].toLowerCase()}` : DOC_TYPE_LABELS[p.docType];
    return this.book(tx, ctx, legs, {
      externalId: p.documentId, documentId: p.documentId, date: p.date, branchId: p.branchId ?? null, companyId: p.companyId ?? null,
      journalType: p.docType === 'opening' ? 'opening' : 'adjustment',
      memo: `${what} ${p.number}${p.partyName ? ` - ${p.partyName}` : ''}`,
      reference: p.number,
    });
  }

  private async received(tx: Tx, ctx: RequestContext, p: TransferReceivedV1): Promise<string | null> {
    if (!p.lines?.length) return null; // everything arrived: booked in full when it was sent
    const legs: Leg[] = [];
    for (const l of p.lines) {
      const v = D(l.value);
      legs.push({ role: 'inventory', groupId: l.groupId, groupName: l.groupName, branchId: l.branchId, companyId: l.companyId, amount: v });
      legs.push({ role: 'transit_loss', groupId: l.groupId, groupName: l.groupName, branchId: l.branchId, companyId: l.companyId, amount: v.neg() });
    }
    return this.book(tx, ctx, legs, {
      externalId: `${p.documentId}:receive`, documentId: p.documentId, date: p.date, branchId: p.lines[0]!.branchId, companyId: p.lines[0]!.companyId,
      journalType: 'adjustment', memo: `Transfer ${p.number} received short`, reference: p.number,
    });
  }

  /** Reverse what the document booked: on its own date while that period is open, else on the day it was cancelled. */
  private async cancelled(tx: Tx, ctx: RequestContext, p: Pick<DocumentCancelledV1, 'documentId' | 'date'>, source = SOURCE): Promise<void> {
    const js = await this.journals.byExternal(tx, source, [p.documentId, `${p.documentId}:receive`]);
    for (const j of js.filter((x) => x.status === 'posted')) {
      const [open] = await tx.select({ id: fiscalPeriods.id }).from(fiscalPeriods)
        .where(and(eq(fiscalPeriods.bookId, j.bookId), lte(fiscalPeriods.startDate, j.date), gte(fiscalPeriods.endDate, j.date), eq(fiscalPeriods.status, 'open')));
      const date = open ? j.date : p.date ?? new Date().toISOString().slice(0, 10);
      await this.journals.reverseInTx(tx, ctx, j.id, { date, memo: `Cancelled in ${source}: ${j.memo}` }, { keepSeries: true });
    }
    // anything still waiting to be booked for it no longer needs booking
    await tx.update(unpostedEvents)
      .set({ status: 'dismissed', note: 'The document was cancelled', resolvedBy: ctx.userId, resolvedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(unpostedEvents.documentId, p.documentId), eq(unpostedEvents.status, 'open')));
  }

  /**
   * One journal for a closed till shift (sales less returns):
   *   Dr Cash (takings), card/wallet/bank accounts, customers (on account)
   *   Cr Sales by item account group, service charge, VAT by code, rounding
   *   Dr/Cr Cash against Cash over/short (the count), and against each cash in/out account.
   * The cost of what was sold is booked from the stock documents as they are posted.
   */
  private async shiftClosed(tx: Tx, ctx: RequestContext, p: ShiftClosedV1): Promise<string | null> {
    const book = await this.bookOf(tx, ctx, p.companyId);
    const map = await this.accountMap(tx, ctx, book);
    const sums = new Map<string, { accountId: string; partyId: string | null; desc: string; amount: Decimal }>();
    const add = (accountId: string, desc: string, amount: Decimal.Value, partyId: string | null = null) => {
      const key = `${accountId}|${partyId ?? ''}`;
      const cur = sums.get(key) ?? { accountId, partyId, desc, amount: D(0) };
      cur.amount = cur.amount.plus(amount);
      sums.set(key, cur);
    };

    const cash = p.cash.accountId ?? (await this.standard(tx, ctx, book, STANDARD.cash));
    add(cash, `Cash - ${p.registerName}`, p.cash.takings);
    for (const m of p.payments) {
      if (D(m.amount).isZero()) continue;
      if (!m.accountId) throw new PostingError(`${m.label} on ${p.registerName} has no account: set it on the register, then retry`);
      add(m.accountId, m.label, m.amount);
    }
    // a party line without an account goes to the customer's control account
    for (const r of p.receivables) add('', 'Sold on account', r.amount, r.partyId);

    for (const g of p.sales) add(await map('sales', g.accountGroupId), ITEM_ACCOUNT_ROLE_INFO.sales.label, D(g.amount).neg());
    if (!D(p.serviceCharge).isZero()) add(await map('sales', null), 'Service charge', D(p.serviceCharge).neg());
    const codes = new Map((await tx.select({ id: taxCodes.id, code: taxCodes.code }).from(taxCodes)).map((c) => [c.code, c.id]));
    for (const v of p.vat) {
      if (D(v.amount).isZero()) continue;
      add(await this.tax.accountFor(tx, ctx, book, v.vatCode ? codes.get(v.vatCode) ?? null : null, 'output'), `VAT${v.vatCode ? ` ${v.vatCode}` : ''}`, D(v.amount).neg());
    }
    if (!D(p.rounding).isZero()) add(await this.standard(tx, ctx, book, STANDARD.rounding), 'Rounding', D(p.rounding).neg());

    if (!D(p.cash.variance).isZero()) {
      add(cash, `Cash - ${p.registerName}`, p.cash.variance);
      add(await this.standard(tx, ctx, book, STANDARD.overShort), D(p.cash.variance).gt(0) ? 'Cash over' : 'Cash short', D(p.cash.variance).neg());
    }
    for (const mv of p.cash.moves) {
      const v = D(mv.amount).times(mv.direction === 'in' ? 1 : -1);
      add(cash, `Cash - ${p.registerName}`, v);
      add(mv.accountId, mv.label, v.neg());
    }

    const rows = [...sums.values()].map((r) => ({ ...r, amount: r.amount.toDecimalPlaces(2, Decimal.ROUND_HALF_UP) })).filter((r) => !r.amount.isZero());
    if (!rows.length) return null;
    const diff = rows.reduce((t, r) => t.plus(r.amount), D(0));
    if (!diff.isZero()) {
      if (diff.abs().gt(ROUNDING_LIMIT)) throw new PostingError(`The shift totals do not balance (off by ${diff.toFixed(2)})`);
      rows.push({ accountId: await this.standard(tx, ctx, book, STANDARD.rounding), partyId: null, desc: 'Rounding', amount: diff.neg() });
    }
    const lines: LineData[] = rows
      .sort((a, b) => b.amount.cmp(a.amount))
      .map((r) => ({
        accountId: r.accountId, partyId: r.partyId, branchId: p.branchId, description: r.desc,
        debit: r.amount.gt(0) ? r.amount.toFixed(4) : '0', credit: r.amount.lt(0) ? r.amount.neg().toFixed(4) : '0',
      }));
    const res = await this.journals.createInTx(tx, ctx, book, {
      journalType: 'sales', series: SHIFT_SERIES, branchId: p.branchId, date: p.date, memo: `Till sales ${p.number} - ${p.registerName}`, reference: p.number, lines,
      externalSystem: SALES_SOURCE, externalId: p.documentId, sourceModule: SALES_SOURCE, sourceType: 'sales.shift', sourceId: p.documentId,
    }, { manual: false });
    await this.journals.postSystem(tx, ctx, res.id);
    return res.id;
  }

  /**
   * A supplier bill or debit note, from its legs:
   *   bill        Dr GRNI (goods and landed costs), expenses, input VAT   Cr supplier (less withholding), VDS and TDS payable
   *   debit note  Dr supplier   Cr GRNI (goods back, allowances), expenses, input VAT; price differences on returns
   * Cost changes to the goods are booked by inventory's cost adjustment (Dr stock / cost of sales, Cr GRNI).
   */
  private async billPosted(tx: Tx, ctx: RequestContext, p: BillPostedV1): Promise<string | null> {
    const book = await this.bookOf(tx, ctx, p.companyId);
    const map = await this.accountMap(tx, ctx, book);
    const codes = new Map((await tx.select({ id: taxCodes.id, code: taxCodes.code }).from(taxCodes)).map((c) => [c.code.toLowerCase(), c.id]));
    const sums = new Map<string, { accountId: string; partyId: string | null; branchId: string | null; desc: string; amount: Decimal }>();
    for (const l of p.legs) {
      let accountId: string;
      let partyId: string | null = null;
      switch (l.role) {
        case 'grni': accountId = await map('grni', null); break;
        case 'expense':
          if (!l.accountId) throw new PostingError(`${l.description}: no account`);
          accountId = l.accountId; break;
        case 'vat': accountId = await this.tax.accountFor(tx, ctx, book, l.code ? codes.get(l.code.toLowerCase()) ?? null : null, 'input'); break;
        case 'vds': case 'tds': accountId = await this.withholding.accountFor(tx, ctx, book, l.code ?? null, l.role); break;
        case 'price_difference': accountId = await this.standard(tx, ctx, book, STANDARD.priceDifference); break;
        case 'supplier': accountId = ''; partyId = p.supplierId; break;
      }
      const branchId = l.branchId ?? p.branchId;
      // withheld VAT and income tax stay apart even on one account (they are paid and reported apart)
      const key = `${accountId}|${partyId ?? ''}|${branchId ?? ''}|${l.role === 'expense' || l.role === 'vds' || l.role === 'tds' ? `${l.role}:${l.code ?? l.description}` : ''}`;
      const cur = sums.get(key) ?? { accountId, partyId, branchId, desc: l.description, amount: D(0) };
      cur.amount = cur.amount.plus(l.amount);
      sums.set(key, cur);
    }
    const rows = [...sums.values()].map((r) => ({ ...r, amount: r.amount.toDecimalPlaces(2, Decimal.ROUND_HALF_UP) })).filter((r) => !r.amount.isZero());
    if (!rows.length) return null;
    const diff = rows.reduce((t, r) => t.plus(r.amount), D(0));
    if (!diff.isZero()) {
      if (diff.abs().gt(ROUNDING_LIMIT)) throw new PostingError(`The bill does not balance (off by ${diff.toFixed(2)})`);
      rows.push({ accountId: await this.standard(tx, ctx, book, STANDARD.rounding), partyId: null, branchId: p.branchId, desc: 'Rounding', amount: diff.neg() });
    }
    const lines: LineData[] = rows
      .sort((a, b) => b.amount.cmp(a.amount))
      .map((r) => ({
        accountId: r.accountId, partyId: r.partyId, branchId: r.branchId, description: r.desc,
        debit: r.amount.gt(0) ? r.amount.toFixed(4) : '0', credit: r.amount.lt(0) ? r.amount.neg().toFixed(4) : '0',
      }));
    const what = p.kind === 'bill' ? 'Supplier bill' : 'Debit note';
    const res = await this.journals.createInTx(tx, ctx, book, {
      journalType: 'purchase', series: p.kind === 'bill' ? 'PB' : 'DN', branchId: p.branchId, date: p.date,
      memo: `${what} ${p.number} - ${p.supplierName}${p.supplierInvoiceNo ? ` (invoice ${p.supplierInvoiceNo})` : ''}`, reference: p.supplierInvoiceNo ?? p.number, lines,
      externalSystem: PURCHASE_SOURCE, externalId: p.documentId, sourceModule: PURCHASE_SOURCE, sourceType: `purchase.${p.kind}`, sourceId: p.documentId,
    }, { manual: false });
    await this.journals.postSystem(tx, ctx, res.id);
    return res.id;
  }

  /** An account with no setting of its own: an active one of the subtype or name, else created under its parent. */
  private async standard(tx: Tx, ctx: RequestContext, book: Book, def: StandardAccount): Promise<string> {
    const all = await tx.select({ id: accounts.id, code: accounts.code, name: accounts.name, isGroup: accounts.isGroup, isActive: accounts.isActive, subtype: accounts.subtype })
      .from(accounts).where(eq(accounts.bookId, book.id)).orderBy(asc(accounts.code));
    const usable = all.filter((a) => !a.isGroup && a.isActive);
    const found = (def.subtype && usable.find((a) => a.subtype === def.subtype)) || usable.find((a) => a.name.toLowerCase() === def.name.toLowerCase());
    if (found) return found.id;
    const taken = new Set(all.map((a) => a.code));
    const id = newId();
    await tx.insert(accounts).values({
      id, tenantId: ctx.tenantId, bookId: book.id, code: def.codes.find((c) => !taken.has(c)) ?? `${def.codes[0]}-${newId().slice(-3)}`, name: def.name,
      type: def.type, subtype: def.subtype ?? null, parentId: all.find((a) => a.code === def.parent && a.isGroup)?.id ?? null,
      isGroup: false, isActive: true, allowManualEntries: true, path: '', depth: 0,
    });
    return id;
  }

  /* ------------------------------------------------------------------ building the journal */

  private async book(
    tx: Tx, ctx: RequestContext, legs: Leg[],
    h: { externalId: string; documentId: string; date: string; branchId: string | null; companyId: string | null; journalType: 'opening' | 'adjustment'; memo: string; reference: string },
  ): Promise<string | null> {
    if (!legs.length) return null;
    const companies = [...new Set(legs.map((l) => l.companyId ?? h.companyId))];
    if (companies.length > 1) throw new PostingError('Stock moved between two companies: book it as a sale from one company to the other; it is not booked automatically');
    const book = await this.bookOf(tx, ctx, companies[0] ?? null);
    const map = await this.accountMap(tx, ctx, book);

    // one line per account, branch and group; what cancels out (a transfer within a branch) disappears
    const sums = new Map<string, { accountId: string; branchId: string | null; desc: string; amount: Decimal }>();
    for (const l of legs) {
      const accountId = await map(l.role, l.groupId);
      // accounts set once for the book (GRNI, opening equity...) get one line per branch
      const byGroup = ITEM_ACCOUNT_ROLE_INFO[l.role].perGroup;
      const key = `${accountId}|${l.branchId ?? ''}|${byGroup ? l.groupId ?? '' : ''}`;
      const cur = sums.get(key) ?? { accountId, branchId: l.branchId, desc: `${ITEM_ACCOUNT_ROLE_INFO[l.role].label}${byGroup && l.groupName ? ` - ${l.groupName}` : ''}`, amount: D(0) };
      cur.amount = cur.amount.plus(l.amount);
      sums.set(key, cur);
    }
    const rows = [...sums.values()].map((s) => ({ ...s, amount: s.amount.toDecimalPlaces(2, Decimal.ROUND_HALF_UP) })).filter((s) => !s.amount.isZero());
    const diff = rows.reduce((t, r) => t.plus(r.amount), D(0));
    if (!diff.isZero()) {
      if (diff.abs().gt(ROUNDING_LIMIT)) throw new PostingError(`The stock values do not balance (off by ${diff.toFixed(2)})`);
      rows.push({ accountId: await map('adjustment', null), branchId: h.branchId, desc: 'Rounding', amount: diff.neg() });
    }
    if (!rows.some((r) => !r.amount.isZero())) return null;
    const lines: LineData[] = rows
      .sort((a, b) => b.amount.cmp(a.amount))
      .map((r) => ({
        accountId: r.accountId, branchId: r.branchId, description: r.desc,
        debit: r.amount.gt(0) ? r.amount.toFixed(4) : '0', credit: r.amount.lt(0) ? r.amount.neg().toFixed(4) : '0',
      }));
    const res = await this.journals.createInTx(tx, ctx, book, {
      journalType: h.journalType, series: h.journalType === 'opening' ? null : SERIES, branchId: h.branchId, date: h.date, memo: h.memo, reference: h.reference, lines,
      externalSystem: SOURCE, externalId: h.externalId, sourceModule: SOURCE, sourceType: 'inventory.document', sourceId: h.documentId,
    }, { manual: false });
    await this.journals.postSystem(tx, ctx, res.id);
    return res.id;
  }

  private async bookOf(tx: Tx, ctx: RequestContext, companyId: string | null): Promise<Book> {
    if (!companyId) return this.books.resolve(tx, null);
    let [b] = await tx.select().from(books).where(eq(books.companyId, companyId));
    if (!b) {
      await this.books.sync(tx, ctx);
      [b] = await tx.select().from(books).where(eq(books.companyId, companyId));
    }
    if (!b) throw new PostingError('The company has no book of accounts');
    return b;
  }

  /**
   * Account for a role and group: the group's cell, else the book's default cell, else a standard
   * account (found, or created and saved as the default).
   */
  private async accountMap(tx: Tx, ctx: RequestContext, book: Book) {
    const rows = await tx.select().from(itemAccounts).where(eq(itemAccounts.bookId, book.id));
    const cell = new Map(rows.map((r) => [`${r.accountGroupId ?? ''}|${r.role}`, r.accountId]));
    return async (role: ItemAccountRole, groupId: string | null): Promise<string> => {
      const hit = (groupId && cell.get(`${groupId}|${role}`)) || cell.get(`|${role}`);
      if (hit) return hit;
      const id = await this.ensureDefault(tx, ctx, book, role);
      cell.set(`|${role}`, id);
      return id;
    };
  }

  private async ensureDefault(tx: Tx, ctx: RequestContext, book: Book, role: ItemAccountRole): Promise<string> {
    const def = ROLE_DEFAULTS[role];
    const usable = and(eq(accounts.bookId, book.id), eq(accounts.isActive, true), eq(accounts.isGroup, false));
    let [found] = def.subtype
      ? await tx.select({ id: accounts.id }).from(accounts).where(and(usable, eq(accounts.subtype, def.subtype))).orderBy(asc(accounts.code)).limit(1)
      : def.code ? await tx.select({ id: accounts.id }).from(accounts).where(and(usable, eq(accounts.code, def.code))).limit(1) : [];
    if (!found) {
      const all = await tx.select({ id: accounts.id, code: accounts.code, name: accounts.name, isGroup: accounts.isGroup }).from(accounts).where(eq(accounts.bookId, book.id));
      const same = all.find((a) => !a.isGroup && a.name.toLowerCase() === def.create.name.toLowerCase());
      if (same) found = { id: same.id };
      else {
        const taken = new Set(all.map((a) => a.code));
        const code = def.create.codes.find((c) => !taken.has(c)) ?? `${def.create.codes[0]}-${newId().slice(-3)}`;
        const parent = all.find((a) => a.code === def.create.parent && a.isGroup);
        found = { id: newId() };
        await tx.insert(accounts).values({
          id: found.id, tenantId: ctx.tenantId, bookId: book.id, code, name: def.create.name, type: def.create.type, subtype: def.create.subtype ?? null,
          parentId: parent?.id ?? null, isGroup: false, isActive: true, allowManualEntries: true, path: '', depth: 0,
        });
      }
    }
    await tx.insert(itemAccounts).values({ tenantId: ctx.tenantId, bookId: book.id, accountGroupId: null, role, accountId: found.id }).onConflictDoNothing();
    return found.id;
  }

  /* ------------------------------------------------------------------ setup grid */

  /** The book's cells: the default row (accountGroupId null) and any group overrides. */
  itemAccounts(ctx: RequestContext, bookId?: string | null) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, bookId);
      const rows = await tx.select().from(itemAccounts).where(eq(itemAccounts.bookId, book.id));
      return { bookId: book.id, cells: rows.map((r) => ({ accountGroupId: r.accountGroupId, role: r.role as ItemAccountRole, accountId: r.accountId })) };
    });
  }

  saveItemAccounts(ctx: RequestContext, input: SaveItemAccountsInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, input.bookId);
      const ids = [...new Set(input.cells.map((c) => c.accountId).filter((x): x is string => !!x))];
      const accs = ids.length ? await tx.select().from(accounts).where(and(eq(accounts.bookId, book.id), inArray(accounts.id, ids))) : [];
      const byId = new Map(accs.map((a) => [a.id, a]));
      for (const c of input.cells) {
        const at = (c.accountGroupId ? sql`${itemAccounts.accountGroupId} = ${c.accountGroupId}` : isNull(itemAccounts.accountGroupId));
        if (!c.accountId) {
          await tx.delete(itemAccounts).where(and(eq(itemAccounts.bookId, book.id), eq(itemAccounts.role, c.role), at));
          continue;
        }
        const a = byId.get(c.accountId);
        if (!a) throw new UnprocessableEntityException('An account is not in this book');
        if (a.isGroup) throw new UnprocessableEntityException(`${a.code} ${a.name} is a group; pick an account under it`);
        if (!a.isActive) throw new UnprocessableEntityException(`${a.code} ${a.name} is inactive`);
        if (c.accountGroupId && !ITEM_ACCOUNT_ROLE_INFO[c.role].perGroup) throw new UnprocessableEntityException(`${ITEM_ACCOUNT_ROLE_INFO[c.role].label} is set once for the book`);
        await tx.delete(itemAccounts).where(and(eq(itemAccounts.bookId, book.id), eq(itemAccounts.role, c.role), at));
        await tx.insert(itemAccounts).values({ tenantId: ctx.tenantId, bookId: book.id, accountGroupId: c.accountGroupId, role: c.role, accountId: c.accountId });
      }
      const rows = await tx.select().from(itemAccounts).where(eq(itemAccounts.bookId, book.id));
      return { bookId: book.id, cells: rows.map((r) => ({ accountGroupId: r.accountGroupId, role: r.role as ItemAccountRole, accountId: r.accountId })) };
    });
  }

  /** Fill every blank default with the standard account (creating the ones the chart lacks). */
  fillDefaults(ctx: RequestContext, bookId?: string | null) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, bookId);
      const have = new Set((await tx.select().from(itemAccounts).where(and(eq(itemAccounts.bookId, book.id), isNull(itemAccounts.accountGroupId)))).map((r) => r.role));
      for (const role of ITEM_ACCOUNT_ROLES) if (!have.has(role)) await this.ensureDefault(tx, ctx, book, role);
      const rows = await tx.select().from(itemAccounts).where(eq(itemAccounts.bookId, book.id));
      return { bookId: book.id, cells: rows.map((r) => ({ accountGroupId: r.accountGroupId, role: r.role as ItemAccountRole, accountId: r.accountId })) };
    });
  }

  /* ------------------------------------------------------------------ unposted */

  listUnposted(ctx: RequestContext, q: UnpostedListQuery) {
    return this.db.withTenant(ctx, async (tx) => {
      const where = eq(unpostedEvents.status, q.status);
      const [total] = await tx.select({ n: count() }).from(unpostedEvents).where(where);
      const rows = await tx.select().from(unpostedEvents).where(where).orderBy(desc(unpostedEvents.createdAt)).limit(q.limit).offset(q.offset);
      return {
        total: total?.n ?? 0,
        items: rows.map(({ tenantId: _t, payload, ...r }) => ({
          ...r,
          docType: (payload as { docType?: string }).docType ?? (r.topic === InventoryTopics.TransferReceived ? 'transfer' : null),
          what: describe(r.topic, payload),
        })),
      };
    });
  }

  async retry(ctx: RequestContext, id: string) {
    const row = await this.db.withTenant(ctx, async (tx) => (await tx.select().from(unpostedEvents).where(eq(unpostedEvents.id, id)))[0]);
    if (!row) throw new NotFoundException('Not found');
    if (row.status !== 'open') throw new ConflictException(`This was already ${row.status}`);
    const r = await this.handle(ctx, row.eventId, row.topic, row.payload);
    return { id, ...r };
  }

  async retryAll(ctx: RequestContext) {
    const rows = await this.db.withTenant(ctx, (tx) => tx.select().from(unpostedEvents).where(eq(unpostedEvents.status, 'open')).orderBy(asc(unpostedEvents.createdAt)));
    let posted = 0;
    for (const row of rows) if ((await this.handle(ctx, row.eventId, row.topic, row.payload)).ok) posted++;
    return { tried: rows.length, posted, stillOpen: rows.length - posted };
  }

  dismiss(ctx: RequestContext, id: string, input: DismissUnpostedInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const [row] = await tx.update(unpostedEvents)
        .set({ status: 'dismissed', note: input.note, resolvedBy: ctx.userId, resolvedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(unpostedEvents.id, id), eq(unpostedEvents.status, 'open'))).returning();
      if (!row) throw new NotFoundException('Not found or already resolved');
      return { id, status: row.status };
    });
  }
}

function describe(topic: string, p: Record<string, unknown>): string {
  if (topic === PurchaseTopics.BillPosted) return `${p.kind === 'debit_note' ? 'Debit note' : 'Supplier bill'} ${String(p.number)} (${String(p.supplierName)})`;
  if (topic === PurchaseTopics.BillCancelled) return `${String(p.number)} cancelled`;
  if (topic === SalesTopics.ShiftClosed) return `Till shift ${String(p.number)} (${String(p.registerName)})`;
  if (topic === InventoryTopics.TransferReceived) return `Transfer ${String(p.number)} received`;
  if (topic === InventoryTopics.DocumentCancelled) return `${String(p.number)} cancelled`;
  const t = p.docType as keyof typeof DOC_TYPE_LABELS;
  return `${DOC_TYPE_LABELS[t] ?? t}${p.purpose ? ` (${ISSUE_PURPOSE_LABELS[p.purpose as IssuePurpose].toLowerCase()})` : ''} ${String(p.number)}`;
}

/** The message with its details ("Invalid journal lines: account 5109 is inactive"). */
function httpMessage(err: UnprocessableEntityException | ConflictException | NotFoundException): string {
  const r = err.getResponse() as { message?: string; issues?: string[] } | string;
  if (typeof r === 'string') return r;
  return r.issues?.length ? `${r.message ?? err.message}: ${r.issues.map((x) => x.replace(/^line \d+: /, '')).join('; ')}` : r.message ?? err.message;
}

/** A readable reason from a database refusal (closed period, inactive account...). */
function dbMessage(err: unknown): string {
  let e: unknown = err;
  for (let i = 0; i < 4 && e && typeof e === 'object'; i++) {
    const m = (e as { message?: string; code?: string }).message;
    if ((e as { code?: string }).code === 'P0001' && m) return m;
    e = (e as { cause?: unknown }).cause;
  }
  return (err as Error)?.message ?? String(err);
}
