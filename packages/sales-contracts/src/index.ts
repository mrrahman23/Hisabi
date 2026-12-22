import { Decimal } from 'decimal.js';
import { z } from 'zod';

/**
 * For an update (PATCH): every field optional and without its default, so only what is sent changes.
 * (zod keeps a field's default inside .partial(), which would reset fields the caller left out.)
 */
function patchOf<T extends z.ZodRawShape>(schema: z.ZodObject<T>): ReturnType<z.ZodObject<T>['partial']> {
  const shape: Record<string, z.ZodType> = {};
  for (const [k, v] of Object.entries(schema.shape)) shape[k] = (v instanceof z.ZodDefault ? (v.unwrap() as z.ZodType) : (v as z.ZodType)).optional();
  return z.object(shape) as unknown as ReturnType<z.ZodObject<T>['partial']>;
}

/* ---------------------------------------------------------------------------------------------
 * Point of sale: registers (tills), shifts, sales and returns.
 * Tills work offline: shifts, sales and cash moves get their ids (and receipt numbers) on the device
 * and reach the server through /v1/sales/sync, in order, as many times as needed (each is kept once).
 * ------------------------------------------------------------------------------------------- */

const decimal = (re: RegExp, msg: string) =>
  z.union([z.string(), z.number()]).transform((v) => (typeof v === 'number' ? v.toString() : v.trim())).refine((v) => re.test(v), msg);
export const Money = decimal(/^\d{1,15}(\.\d{1,4})?$/, 'Amount must be zero or more, with up to 4 decimals');
export const Qty = decimal(/^\d{1,14}(\.\d{1,6})?$/, 'Quantity must be a number with up to 6 decimals').refine((v) => Number(v) > 0, 'Quantity must be more than zero');
const Percent = decimal(/^\d{1,3}(\.\d{1,2})?$/, 'A percentage like 10 or 2.5').refine((v) => Number(v) <= 100, 'At most 100%');
const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const Code = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,11}$/, 'Letters, digits or dash (max 12)');
const optText = (max: number) => z.string().trim().max(max).nullish().transform((v) => (v ? v : null));

/* ----------------------------------------- registers ----------------------------------------- */

/**
 * cash: notes and coins in the drawer. card / wallet / bank: money that lands in that account.
 * account: the customer pays later (on their account; needs a customer).
 */
export const PAYMENT_KINDS = ['cash', 'card', 'wallet', 'bank', 'account'] as const;
export type PaymentKind = (typeof PAYMENT_KINDS)[number];
export const PAYMENT_KIND_LABELS: Record<PaymentKind, string> = { cash: 'Cash', card: 'Card', wallet: 'Mobile wallet', bank: 'Bank transfer', account: 'On account (pay later)' };

export const PaymentMethod = z.object({
  code: z.string().trim().regex(/^[A-Za-z0-9_-]{1,20}$/, 'Letters, digits, dash or underscore'),
  label: z.string().trim().min(1).max(40),
  kind: z.enum(PAYMENT_KINDS),
  /** Where the money goes in the books (card clearing, wallet, bank). Cash uses the register's cash account; "account" the customer's. */
  accountId: z.string().uuid().nullish(),
});
export type PaymentMethod = z.infer<typeof PaymentMethod>;

/** A reason to take cash out of (or put it into) the drawer, and the account on the other side. */
export const CashReason = z.object({ label: z.string().trim().min(1).max(40), accountId: z.string().uuid() });
export type CashReason = z.infer<typeof CashReason>;

const RegisterFields = z.object({
  name: z.string().trim().min(1).max(80),
  /** The store stock is sold from (a location that holds stock). */
  warehouseId: z.string().uuid(),
  /** Shelf and menu prices include VAT (retail, MRP) or VAT is added on top (restaurants). */
  pricesIncludeVat: z.boolean(),
  /** The drawer's account; blank: the book's first cash account. */
  cashAccountId: z.string().uuid().nullish(),
  paymentMethods: z.array(PaymentMethod).min(1).max(12)
    .refine((m) => new Set(m.map((x) => x.code.toLowerCase())).size === m.length, 'Each payment code once')
    .refine((m) => m.filter((x) => x.kind === 'cash').length === 1, 'Exactly one cash method')
    .refine((m) => m.every((x) => x.kind === 'cash' || x.kind === 'account' || !!x.accountId), 'Card, wallet and bank methods need the account the money goes to'),
  cashReasons: z.array(CashReason).max(20),
  /** Round the amount due to this (cash rounding), e.g. 1 for whole taka; 0 for none. */
  roundTo: Money,
  /** Service charge added to the bill (restaurants), as a percentage; 0 for none. */
  serviceChargePct: Percent,
  /** Largest discount a cashier may give on a bill without a manager, as a percentage. */
  maxDiscountPct: Percent,
  receiptHeader: optText(500),
  receiptFooter: optText(500),
  /** The categories on the till's screen (with everything under them); empty: every item with a price. */
  categoryIds: z.array(z.string().uuid()).max(100),
});
const F = RegisterFields.shape;
export const RegisterInput = RegisterFields.extend({
  code: Code,
  pricesIncludeVat: F.pricesIncludeVat.default(true),
  cashReasons: F.cashReasons.default([]),
  roundTo: F.roundTo.default('0'),
  serviceChargePct: F.serviceChargePct.default('0'),
  maxDiscountPct: F.maxDiscountPct.default('100'),
  categoryIds: F.categoryIds.default([]),
});
export type RegisterInput = z.infer<typeof RegisterInput>;
/** Only what is sent changes (no defaults here: a partial update must not reset the rest). */
export const UpdateRegisterInput = patchOf(RegisterFields).extend({ isActive: z.boolean().optional() });
export type UpdateRegisterInput = z.infer<typeof UpdateRegisterInput>;

/* ----------------------------------------- shifts and cash ----------------------------------------- */

export const OpenShiftInput = z.object({
  id: z.string().uuid(),
  registerId: z.string().uuid(),
  openingFloat: Money.default('0'),
  openedAt: z.iso.datetime({ offset: true }),
  /** The day's date at the till. */
  businessDate: IsoDate,
});
export type OpenShiftInput = z.infer<typeof OpenShiftInput>;
export const CloseShiftInput = z.object({
  shiftId: z.string().uuid(),
  countedCash: Money,
  closedAt: z.iso.datetime({ offset: true }),
  businessDate: IsoDate,
  notes: optText(500),
});
export type CloseShiftInput = z.infer<typeof CloseShiftInput>;
export const CashMoveInput = z.object({
  id: z.string().uuid(),
  shiftId: z.string().uuid(),
  direction: z.enum(['in', 'out']),
  amount: Money.refine((v) => Number(v) > 0, 'More than zero'),
  /** One of the register's cash reasons. */
  reason: z.string().trim().min(1).max(40),
  note: optText(200),
  at: z.iso.datetime({ offset: true }),
});
export type CashMoveInput = z.infer<typeof CashMoveInput>;

/* ----------------------------------------- sales ----------------------------------------- */

export const SaleLineInput = z.object({
  itemId: z.string().uuid(),
  unitId: z.string().uuid(),
  qty: Qty,
  /** Price of one unit as charged (with VAT when the register's prices include it). */
  price: Money,
  /** Discount on the whole line, in money. */
  discount: Money.default('0'),
  serials: z.array(z.string().trim().min(1).max(80)).max(500).default([]),
  note: optText(200),
});
export type SaleLineInput = z.infer<typeof SaleLineInput>;
export const SalePaymentInput = z.object({
  /** The register's payment method code. */
  method: z.string().trim().min(1).max(20),
  amount: Money.refine((v) => Number(v) > 0, 'More than zero'),
  reference: optText(80),
});
export type SalePaymentInput = z.infer<typeof SalePaymentInput>;

export const SALE_KINDS = ['sale', 'return'] as const;
export type SaleKind = (typeof SALE_KINDS)[number];
export const SaleInput = z.object({
  id: z.string().uuid(),
  registerId: z.string().uuid(),
  shiftId: z.string().uuid(),
  /** Receipt number given by the till, e.g. GUL1-261215-0042. */
  number: z.string().trim().min(1).max(40),
  kind: z.enum(SALE_KINDS).default('sale'),
  /** A return: the sale it brings back. */
  returnOfId: z.string().uuid().nullish(),
  soldAt: z.iso.datetime({ offset: true }),
  businessDate: IsoDate,
  partyId: z.string().uuid().nullish(),
  customerName: optText(120),
  customerPhone: optText(30),
  lines: z.array(SaleLineInput).min(1).max(300),
  /** Discount on the whole bill, in money (spread over the lines). */
  discount: Money.default('0'),
  /** Money taken (a sale) or paid back (a return). */
  payments: z.array(SalePaymentInput).max(10).default([]),
  notes: optText(500),
}).refine((s) => s.kind === 'sale' || !!s.returnOfId, { path: ['returnOfId'], message: 'A return names the sale it brings back' });
export type SaleInput = z.infer<typeof SaleInput>;

/** What a till sends to the server, oldest first. */
export const SyncOp = z.discriminatedUnion('type', [
  z.object({ type: z.literal('open_shift'), data: OpenShiftInput }),
  z.object({ type: z.literal('cash_move'), data: CashMoveInput }),
  z.object({ type: z.literal('sale'), data: SaleInput }),
  z.object({ type: z.literal('close_shift'), data: CloseShiftInput }),
]);
export type SyncOp = z.infer<typeof SyncOp>;
export const SyncInput = z.object({ deviceId: z.string().trim().min(1).max(64), ops: z.array(SyncOp).min(1).max(100) });
export type SyncInput = z.infer<typeof SyncInput>;
/**
 * done: kept (or was already). rejected: can't be kept as sent (the till shows it to the manager and
 * stops sending it). Network errors and 5xx mean "try again later".
 */
export interface SyncResult { results: { type: SyncOp['type']; id: string; status: 'done' | 'rejected'; error?: string; number?: string }[] }

export const SaleListQuery = z.object({
  registerId: z.string().uuid().optional(),
  shiftId: z.string().uuid().optional(),
  from: IsoDate.optional(),
  to: IsoDate.optional(),
  kind: z.enum(SALE_KINDS).optional(),
  /** Receipt number, customer name or phone. */
  search: z.string().trim().max(60).optional(),
  stock: z.enum(['pending', 'posted', 'failed', 'none']).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});
export type SaleListQuery = z.infer<typeof SaleListQuery>;
export const ShiftListQuery = z.object({
  registerId: z.string().uuid().optional(),
  status: z.enum(['open', 'closed']).optional(),
  from: IsoDate.optional(),
  to: IsoDate.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type ShiftListQuery = z.infer<typeof ShiftListQuery>;

/* ----------------------------------------- pricing (the till and the server use the same) ----------------------------------------- */

export interface PricedLine {
  /** Line total as charged, after its discount and its share of the bill discount (VAT included). */
  total: string;
  /** Without VAT. */
  net: string;
  vat: string;
  /** Its share of the bill discount. */
  billDiscount: string;
  vatCode: string | null;
  vatRate: string;
}
export interface PricedSale {
  lines: PricedLine[];
  /** Before any discount. */
  gross: string;
  discount: string;
  serviceCharge: string;
  /** VAT on the service charge is included in vat. */
  net: string;
  vat: string;
  total: string;
  /** Cash rounding: due - total. */
  rounding: string;
  /** What the customer pays (or gets back, for a return). */
  due: string;
}
const D = (v: Decimal.Value) => new Decimal(v);
const r2 = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

/**
 * Works out a bill. Prices may include VAT (shelf prices) or not (VAT added). The bill discount is
 * spread over the lines by their value (the last line takes what rounding leaves). Service charge is
 * a percentage of the lines after discount, with VAT at `serviceVatRate`. Everything is rounded to
 * paisa per line; `roundTo` rounds the amount due (cash rounding).
 */
export function priceSale(
  lines: { qty: string; price: string; discount?: string | null; vatCode?: string | null; vatRate?: string | null }[],
  opts: { pricesIncludeVat: boolean; discount?: string | null; serviceChargePct?: string | null; serviceVatRate?: string | null; roundTo?: string | null },
): PricedSale {
  const after = lines.map((l) => Decimal.max(r2(D(l.qty).times(l.price)).minus(l.discount ?? 0), 0));
  const gross = lines.reduce((s, l) => s.plus(r2(D(l.qty).times(l.price))), D(0));
  const lineDisc = lines.reduce((s, l) => s.plus(l.discount ?? 0), D(0));
  const base = after.reduce((s, a) => s.plus(a), D(0));
  const billDisc = Decimal.min(D(opts.discount ?? 0), base);
  let left = billDisc;
  const priced = lines.map((l, i) => {
    const share = i === lines.length - 1 ? left : base.isZero() ? D(0) : r2(billDisc.times(after[i]!).div(base));
    left = left.minus(share);
    const amount = after[i]!.minus(share);
    const rate = D(l.vatRate ?? 0);
    let net: Decimal; let vat: Decimal; let total: Decimal;
    if (opts.pricesIncludeVat) { total = amount; vat = r2(amount.times(rate).div(rate.plus(100))); net = total.minus(vat); }
    else { net = amount; vat = r2(amount.times(rate).div(100)); total = net.plus(vat); }
    return { total: total.toFixed(2), net: net.toFixed(2), vat: vat.toFixed(2), billDiscount: share.toFixed(2), vatCode: l.vatCode ?? null, vatRate: rate.toString() };
  });
  const netLines = priced.reduce((s, l) => s.plus(l.net), D(0));
  const sc = r2(netLines.times(opts.serviceChargePct ?? 0).div(100));
  const scVat = r2(sc.times(opts.serviceVatRate ?? 0).div(100));
  const net = netLines.plus(sc);
  const vat = priced.reduce((s, l) => s.plus(l.vat), D(0)).plus(scVat);
  const total = net.plus(vat);
  const step = D(opts.roundTo ?? 0);
  const due = step.gt(0) ? total.div(step).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).times(step) : total;
  return {
    lines: priced, gross: gross.toFixed(2), discount: lineDisc.plus(billDisc).toFixed(2), serviceCharge: sc.toFixed(2),
    net: net.toFixed(2), vat: vat.toFixed(2), total: total.toFixed(2), rounding: due.minus(total).toFixed(2), due: due.toFixed(2),
  };
}

/* ----------------------------------------- events ----------------------------------------- */

export const SalesTopics = {
  ShiftClosed: 'sales.shift.closed.v1',
} as const;

/**
 * A shift is closed: what Accounting books in one journal. Amounts are for the whole shift, sales
 * minus returns (a shift with more returns than sales has negative amounts).
 */
export interface ShiftClosedV1 {
  /** The shift id and number (documentId / number, like stock documents, for the Unposted list). */
  documentId: string;
  number: string;
  date: string;
  registerId: string;
  registerName: string;
  warehouseId: string;
  companyId: string | null;
  branchId: string | null;
  userId?: string;
  /** Sales without VAT, by item account group (null: no group). */
  sales: { accountGroupId: string | null; amount: string }[];
  serviceCharge: string;
  /** VAT collected, by VAT code (null: no code). */
  vat: { vatCode: string | null; amount: string }[];
  rounding: string;
  /** Money in (card, wallet, bank), by account. Cash is in `cash`. */
  payments: { code: string; label: string; kind: PaymentKind; accountId: string | null; amount: string }[];
  /** Sold on account, by customer. */
  receivables: { partyId: string; amount: string }[];
  cash: {
    accountId: string | null;
    /** Cash taken for sales less cash paid back for returns. */
    takings: string;
    /** Counted minus expected: + over, - short. */
    variance: string;
    /** Money put in or taken out, with the account on the other side. */
    moves: { direction: 'in' | 'out'; label: string; accountId: string; amount: string }[];
  };
}
