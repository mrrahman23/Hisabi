// Typed view of the sales schema. migrations/*.sql is the source of truth.
import { boolean, date, integer, jsonb, numeric, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { CashReason, PaymentKind, PaymentMethod } from '@erp/sales-contracts';

export const sales = pgSchema('sales');
const ts = (n: string) => timestamp(n, { withTimezone: true });
const money = (n: string) => numeric(n, { precision: 19, scale: 4 });

export const registers = sales.table('registers', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  warehouseId: uuid('warehouse_id').notNull(),
  branchId: uuid('branch_id'),
  companyId: uuid('company_id'),
  pricesIncludeVat: boolean('prices_include_vat').notNull(),
  cashAccountId: uuid('cash_account_id'),
  paymentMethods: jsonb('payment_methods').$type<PaymentMethod[]>().notNull(),
  cashReasons: jsonb('cash_reasons').$type<CashReason[]>().notNull(),
  roundTo: money('round_to').notNull(),
  serviceChargePct: numeric('service_charge_pct', { precision: 5, scale: 2 }).notNull(),
  maxDiscountPct: numeric('max_discount_pct', { precision: 5, scale: 2 }).notNull(),
  receiptHeader: text('receipt_header'),
  receiptFooter: text('receipt_footer'),
  categoryIds: uuid('category_ids').array().notNull().default([]),
  isActive: boolean('is_active').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const shifts = sales.table('shifts', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  registerId: uuid('register_id').notNull(),
  number: text('number').notNull(),
  status: text('status', { enum: ['open', 'closed'] }).notNull(),
  openedBy: uuid('opened_by').notNull(),
  openedAt: ts('opened_at').notNull(),
  openDate: date('open_date').notNull(),
  openingFloat: money('opening_float').notNull(),
  closedBy: uuid('closed_by'),
  closedAt: ts('closed_at'),
  closeDate: date('close_date'),
  expectedCash: money('expected_cash'),
  countedCash: money('counted_cash'),
  notes: text('notes'),
  totals: jsonb('totals'),
  deviceId: text('device_id'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const cashMoves = sales.table('cash_moves', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  shiftId: uuid('shift_id').notNull(),
  direction: text('direction', { enum: ['in', 'out'] }).notNull(),
  amount: money('amount').notNull(),
  reason: text('reason').notNull(),
  accountId: uuid('account_id').notNull(),
  note: text('note'),
  at: ts('at').notNull(),
  userId: uuid('user_id').notNull(),
});

export const saleList = sales.table('sales', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  registerId: uuid('register_id').notNull(),
  shiftId: uuid('shift_id').notNull(),
  number: text('number').notNull(),
  kind: text('kind', { enum: ['sale', 'return'] }).notNull(),
  returnOfId: uuid('return_of_id'),
  soldAt: ts('sold_at').notNull(),
  businessDate: date('business_date').notNull(),
  partyId: uuid('party_id'),
  customerName: text('customer_name'),
  customerPhone: text('customer_phone'),
  pricesIncludeVat: boolean('prices_include_vat').notNull(),
  gross: money('gross').notNull(),
  discount: money('discount').notNull(),
  serviceCharge: money('service_charge').notNull(),
  net: money('net').notNull(),
  vat: money('vat').notNull(),
  total: money('total').notNull(),
  rounding: money('rounding').notNull(),
  due: money('due').notNull(),
  paid: money('paid').notNull(),
  change: money('change').notNull(),
  notes: text('notes'),
  cashierId: uuid('cashier_id').notNull(),
  deviceId: text('device_id'),
  stockStatus: text('stock_status', { enum: ['pending', 'posted', 'failed', 'none'] }).notNull(),
  stockDocId: uuid('stock_doc_id'),
  stockDocNumber: text('stock_doc_number'),
  stockError: text('stock_error'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const saleLines = sales.table('sale_lines', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  saleId: uuid('sale_id').notNull(),
  lineNo: integer('line_no').notNull(),
  itemId: uuid('item_id').notNull(),
  itemCode: text('item_code').notNull(),
  itemName: text('item_name').notNull(),
  accountGroupId: uuid('account_group_id'),
  unitId: uuid('unit_id').notNull(),
  unitCode: text('unit_code').notNull(),
  qty: numeric('qty', { precision: 20, scale: 6 }).notNull(),
  price: money('price').notNull(),
  discount: money('discount').notNull(),
  billDiscount: money('bill_discount').notNull(),
  vatCode: text('vat_code'),
  vatRate: numeric('vat_rate', { precision: 7, scale: 4 }).notNull(),
  net: money('net').notNull(),
  vat: money('vat').notNull(),
  total: money('total').notNull(),
  serials: text('serials').array().notNull(),
  note: text('note'),
  returnOfLineId: uuid('return_of_line_id'),
});

export const salePayments = sales.table('sale_payments', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  saleId: uuid('sale_id').notNull(),
  method: text('method').notNull(),
  label: text('label').notNull(),
  kind: text('kind').$type<PaymentKind>().notNull(),
  accountId: uuid('account_id'),
  amount: money('amount').notNull(),
  reference: text('reference'),
});

export const rejectedOps = sales.table('rejected_ops', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  opId: uuid('op_id').notNull(),
  type: text('type').notNull(),
  payload: jsonb('payload').notNull(),
  error: text('error').notNull(),
  deviceId: text('device_id'),
  userId: uuid('user_id').notNull(),
  status: text('status', { enum: ['open', 'dismissed', 'done'] }).notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const goals = sales.table('goals', {
  tenantId: uuid('tenant_id').notNull(),
  month: date('month').notNull(),
  amount: money('amount').notNull(),
  updatedBy: uuid('updated_by').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});
