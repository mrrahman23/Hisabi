import { Decimal } from 'decimal.js';
import { z } from 'zod';

/* ---------------------------------------------------------------------------------------------
 * Purchasing: orders to suppliers (approved through IAM's approval workflows), goods received against
 * them, supplier bills matched to what was received (price differences and landed costs restate the
 * stock's cost), VAT and income tax withheld at source, and debit notes (goods back, price allowances).
 * ------------------------------------------------------------------------------------------- */

const decimal = (re: RegExp, msg: string) =>
  z.union([z.string(), z.number()]).transform((v) => (typeof v === 'number' ? v.toString() : v.trim())).refine((v) => re.test(v), msg);
export const Money = decimal(/^\d{1,15}(\.\d{1,4})?$/, 'Amount must be zero or more, with up to 4 decimals');
export const Qty = decimal(/^\d{1,14}(\.\d{1,6})?$/, 'Quantity must be a number with up to 6 decimals').refine((v) => Number(v) > 0, 'Quantity must be more than zero');
const Percent = decimal(/^\d{1,3}(\.\d{1,2})?$/, 'A percentage like 10 or 2.5').refine((v) => Number(v) <= 100, 'At most 100%');
const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const optText = (max: number) => z.string().trim().max(max).nullish().transform((v) => (v ? v : null));
const optCode = z.string().trim().max(20).nullish().transform((v) => (v ? v : null));

export const PURCHASE_DOCUMENT_TYPE = 'purchase.order';

/* ----------------------------------------- orders ----------------------------------------- */

/**
 * draft -> (submit) pending_approval -> open, or straight to open when no workflow applies.
 * open -> partly_received -> received as goods arrive; closed: nothing more is expected; cancelled before anything arrived.
 */
export const ORDER_STATUSES = ['draft', 'pending_approval', 'open', 'partly_received', 'received', 'closed', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  draft: 'Draft', pending_approval: 'Waiting for approval', open: 'Open', partly_received: 'Partly received', received: 'Received', closed: 'Closed', cancelled: 'Cancelled',
};

export const OrderLineInput = z.object({
  itemId: z.string().uuid(),
  unitId: z.string().uuid(),
  qty: Qty,
  /** Price per unit before VAT. */
  rate: Money,
  discountPct: Percent.default('0'),
  /** Blank: the item's VAT code, else the supplier's. */
  vatCode: optCode,
  notes: optText(300),
});
export type OrderLineInput = z.infer<typeof OrderLineInput>;

export const OrderInput = z.object({
  supplierId: z.string().uuid(),
  date: IsoDate,
  expectedDate: IsoDate.nullish(),
  /** The store the goods are delivered to. */
  warehouseId: z.string().uuid(),
  reference: optText(100),
  notes: optText(1000),
  /** Payment and delivery terms printed on the order. */
  terms: optText(2000),
  lines: z.array(OrderLineInput).min(1).max(300),
});
export type OrderInput = z.infer<typeof OrderInput>;

export const OrderListQuery = z.object({
  status: z.enum([...ORDER_STATUSES, 'to_receive'] as const).optional(),
  supplierId: z.string().uuid().optional(),
  search: z.string().trim().max(100).optional(),
  from: IsoDate.optional(),
  to: IsoDate.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type OrderListQuery = z.infer<typeof OrderListQuery>;

export const ReasonInput = z.object({ reason: z.string().trim().min(1).max(300) });
export type ReasonInput = z.infer<typeof ReasonInput>;

/* ----------------------------------------- receiving ----------------------------------------- */

export const ReceiveInput = z.object({
  date: IsoDate,
  /** Blank: the order's store. */
  warehouseId: z.string().uuid().nullish(),
  /** The supplier's delivery challan number. */
  reference: optText(100),
  notes: optText(500),
  lines: z.array(z.object({
    orderLineId: z.string().uuid(),
    /** In the order line's unit. */
    qty: Qty,
    batchNo: optText(60),
    expiryDate: IsoDate.nullish(),
    mfgDate: IsoDate.nullish(),
    serials: z.array(z.string().trim().min(1).max(80)).max(10000).default([]),
  })).min(1).max(300),
});
export type ReceiveInput = z.infer<typeof ReceiveInput>;

/** Goods sent back before they are billed (rejected on arrival): stock goes out, nothing is claimed from the supplier. */
export const ReturnUnbilledInput = z.object({
  date: IsoDate,
  reason: z.string().trim().min(1).max(300),
  lines: z.array(z.object({
    receiptLineId: z.string().uuid(),
    qty: Qty,
    serials: z.array(z.string().trim().min(1).max(80)).max(10000).default([]),
  })).min(1).max(300),
});
export type ReturnUnbilledInput = z.infer<typeof ReturnUnbilledInput>;

export const ReceiptListQuery = z.object({
  supplierId: z.string().uuid().optional(),
  orderId: z.string().uuid().optional(),
  /** Only receipts with something not yet billed. */
  unbilled: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
  search: z.string().trim().max(100).optional(),
  from: IsoDate.optional(),
  to: IsoDate.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ReceiptListQuery = z.infer<typeof ReceiptListQuery>;

/* ----------------------------------------- bills and debit notes ----------------------------------------- */

/** bill: what the supplier charges. debit_note: what they owe back (goods returned, a price allowance). */
export const BILL_KINDS = ['bill', 'debit_note'] as const;
export type BillKind = (typeof BILL_KINDS)[number];
export const BILL_KIND_LABELS: Record<BillKind, string> = { bill: 'Supplier bill', debit_note: 'Debit note' };
export const BILL_STATUSES = ['draft', 'posted', 'cancelled'] as const;
export type BillStatus = (typeof BILL_STATUSES)[number];

/**
 * Bill lines:
 *   goods    received goods (a receipt line), at the billed price; a different price restates their cost
 *   expense  a service or charge straight to an account (rent, repairs, transport not tied to goods)
 *   landed   freight, duty, C&F, LC charges spread over receipts (by value, quantity or weight); raises their cost
 * Debit-note lines:
 *   return   goods sent back (a receipt line), stock goes out
 *   price    an allowance on received goods (a receipt line); lowers their cost
 *   expense  a refund of a charge
 */
export const BILL_LINE_KINDS = ['goods', 'expense', 'landed', 'return', 'price'] as const;
export type BillLineKind = (typeof BILL_LINE_KINDS)[number];
export const BILL_LINE_KIND_LABELS: Record<BillLineKind, string> = {
  goods: 'Goods received', expense: 'Expense / service', landed: 'Freight, duty & landed cost', return: 'Goods returned', price: 'Price allowance',
};
export const LINE_KINDS_OF: Record<BillKind, readonly BillLineKind[]> = { bill: ['goods', 'expense', 'landed'], debit_note: ['return', 'price', 'expense'] };

export const ALLOCATION_BASES = ['value', 'qty', 'weight'] as const;
export type AllocationBasis = (typeof ALLOCATION_BASES)[number];
export const ALLOCATION_BASIS_LABELS: Record<AllocationBasis, string> = { value: 'By value', qty: 'By quantity', weight: 'By weight' };

export const BillLineInput = z.object({
  kind: z.enum(BILL_LINE_KINDS),
  /** goods, return, price: the received line. */
  receiptLineId: z.string().uuid().nullish(),
  /** landed: the receipts it is spread over. */
  receiptIds: z.array(z.string().uuid()).max(100).default([]),
  basis: z.enum(ALLOCATION_BASES).default('value'),
  description: optText(300),
  /** expense: the account charged (Accounting). */
  accountId: z.string().uuid().nullish(),
  /** goods, return: in the receipt line's unit. */
  qty: Qty.nullish(),
  /** goods, return: price per unit before VAT. */
  rate: Money.nullish(),
  /** expense, landed, price: amount before VAT. */
  amount: Money.nullish(),
  vatCode: optCode,
  /** Bills: withheld at source (blank: none). */
  vdsCode: optCode,
  tdsCode: optCode,
  /** return: serial numbers going back. */
  serials: z.array(z.string().trim().min(1).max(80)).max(10000).default([]),
}).superRefine((l, c) => {
  const need = (k: keyof typeof l, msg: string) => { if (l[k] === null || l[k] === undefined) c.addIssue({ code: 'custom', path: [k], message: msg }); };
  if (l.kind === 'goods' || l.kind === 'return' || l.kind === 'price') need('receiptLineId', 'Choose the received line');
  if (l.kind === 'goods' || l.kind === 'return') { need('qty', 'Enter the quantity'); need('rate', 'Enter the price'); }
  if (l.kind === 'expense' || l.kind === 'landed' || l.kind === 'price') need('amount', 'Enter the amount');
  if (l.kind === 'expense') need('accountId', 'Choose the account');
  if (l.kind === 'landed' && !l.receiptIds.length) c.addIssue({ code: 'custom', path: ['receiptIds'], message: 'Choose the receipts the charge is spread over' });
});
export type BillLineInput = z.infer<typeof BillLineInput>;

export const BillInput = z.object({
  kind: z.enum(BILL_KINDS).default('bill'),
  supplierId: z.string().uuid(),
  /** Posting date. */
  date: IsoDate,
  supplierInvoiceNo: optText(60),
  supplierInvoiceDate: IsoDate.nullish(),
  /** Blank: date + the supplier's credit days. */
  dueDate: IsoDate.nullish(),
  /** Bills with only expense lines: the branch they belong to (else the receipts' branch). */
  branchId: z.string().uuid().nullish(),
  /** Debit notes: the bill they correct. */
  againstBillId: z.string().uuid().nullish(),
  notes: optText(1000),
  lines: z.array(BillLineInput).min(1).max(300),
  post: z.boolean().default(false),
}).superRefine((b, c) => {
  b.lines.forEach((l, i) => {
    if (!LINE_KINDS_OF[b.kind].includes(l.kind)) c.addIssue({ code: 'custom', path: ['lines', i, 'kind'], message: `A ${BILL_KIND_LABELS[b.kind].toLowerCase()} can't have ${BILL_LINE_KIND_LABELS[l.kind].toLowerCase()} lines` });
    if (b.kind === 'debit_note' && (l.vdsCode || l.tdsCode)) c.addIssue({ code: 'custom', path: ['lines', i, 'vdsCode'], message: 'Debit notes carry no withholding' });
  });
});
export type BillInput = z.input<typeof BillInput>;
export type BillInputParsed = z.infer<typeof BillInput>;

export const BillListQuery = z.object({
  kind: z.enum(BILL_KINDS).optional(),
  status: z.enum(BILL_STATUSES).optional(),
  supplierId: z.string().uuid().optional(),
  search: z.string().trim().max(100).optional(),
  from: IsoDate.optional(),
  to: IsoDate.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type BillListQuery = z.infer<typeof BillListQuery>;

/* ----------------------------------------- withholding register ----------------------------------------- */

export const WithholdingListQuery = z.object({
  kind: z.enum(['vds', 'tds']).optional(),
  supplierId: z.string().uuid().optional(),
  from: IsoDate.optional(),
  to: IsoDate.optional(),
  /** deposited: a treasury challan is recorded. */
  deposited: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(2000).default(200),
  offset: z.coerce.number().int().min(0).default(0),
});
export type WithholdingListQuery = z.infer<typeof WithholdingListQuery>;

/** Paid to the government: the treasury challan (or e-payment) for one or more certificates. */
export const DepositInput = z.object({
  ids: z.array(z.string().uuid()).min(1).max(500),
  challanNo: z.string().trim().min(1).max(60),
  challanDate: IsoDate,
});
export type DepositInput = z.infer<typeof DepositInput>;

/* ----------------------------------------- arithmetic (shared by the server and the screens) ----------------------------------------- */

const D = (v: Decimal.Value) => new Decimal(v);
const r4 = (d: Decimal) => d.toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
const r2 = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

/** Net of an order or bill line: qty x rate less the discount, to the paisa. */
export function lineNet(qty: Decimal.Value, rate: Decimal.Value, discountPct: Decimal.Value = 0): Decimal {
  return r2(D(qty).times(rate).times(D(100).minus(discountPct)).div(100));
}

export interface RateBase { rate: Decimal.Value; base: 'net' | 'vat' | 'gross' }
/** VAT on a net amount and what is withheld from it. VDS is never more than the VAT. */
export function lineTax(net: Decimal.Value, vatRate: Decimal.Value, vds?: RateBase | null, tds?: RateBase | null) {
  const n = D(net);
  const vat = r2(n.times(vatRate).div(100));
  const on = (w: RateBase) => (w.base === 'net' ? n : w.base === 'vat' ? vat : n.plus(vat));
  const vdsAmt = vds ? Decimal.min(r2(on(vds).times(vds.rate).div(100)), vat) : D(0);
  const tdsAmt = tds ? r2(on(tds).times(tds.rate).div(100)) : D(0);
  return { vat, vds: vdsAmt, tds: tdsAmt };
}

/** Spread `amount` over targets in proportion to their weight; the last takes what rounding leaves. */
export function spread<T extends { key: string; weight: Decimal.Value }>(amount: Decimal.Value, targets: T[]): Map<string, Decimal> {
  const total = targets.reduce((s, t) => s.plus(t.weight), D(0));
  const out = new Map<string, Decimal>();
  if (total.lte(0)) return out;
  let left = D(amount);
  targets.forEach((t, i) => {
    const share = i === targets.length - 1 ? left : r4(D(amount).times(t.weight).div(total));
    out.set(t.key, (out.get(t.key) ?? D(0)).plus(share));
    left = left.minus(share);
  });
  return out;
}

/* ----------------------------------------- events ----------------------------------------- */

export const PurchaseTopics = {
  BillPosted: 'purchase.bill.posted.v1',
  BillCancelled: 'purchase.bill.cancelled.v1',
} as const;

/**
 * One leg of the bill's journal: + debit, - credit (base currency).
 *   grni      Goods received, not invoiced (cleared at receipt value; cost changes clear through stock)
 *   expense   an account chosen on the line
 *   vat       input VAT of a code
 *   vds, tds  withheld at source, payable to the government (by code)
 *   supplier  what is owed to (credit) or by (debit) the supplier
 *   price_difference  a return charged back at another value than the stock that left
 */
export interface BillLegV1 {
  role: 'grni' | 'expense' | 'vat' | 'vds' | 'tds' | 'supplier' | 'price_difference';
  amount: string;
  accountId?: string | null;
  code?: string | null;
  branchId?: string | null;
  description: string;
}

export interface BillPostedV1 {
  documentId: string;
  number: string;
  kind: BillKind;
  date: string;
  dueDate: string | null;
  supplierId: string;
  supplierName: string;
  supplierInvoiceNo: string | null;
  branchId: string | null;
  companyId: string | null;
  userId: string;
  legs: BillLegV1[];
}

export interface BillCancelledV1 {
  documentId: string;
  number: string;
  kind: BillKind;
  /** The day it was cancelled. */
  date: string;
  userId: string;
}
