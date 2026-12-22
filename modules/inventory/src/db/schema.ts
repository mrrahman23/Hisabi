// Typed view of the inventory schema. migrations/*.sql is the source of truth.
import { boolean, date, integer, jsonb, numeric, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const inv = pgSchema('inventory');
const ts = (n: string) => timestamp(n, { withTimezone: true });
const qty = (n: string) => numeric(n, { precision: 20, scale: 6 });
const money = (n: string) => numeric(n, { precision: 19, scale: 4 });
const cost = (n: string) => numeric(n, { precision: 24, scale: 10 });

export const units = inv.table('units', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  category: text('category', { enum: ['mass', 'volume', 'count', 'length', 'pack'] }).notNull(),
  ratio: cost('ratio'),
  decimals: integer('decimals').notNull(),
  isActive: boolean('is_active').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const warehouses = inv.table('warehouses', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  address: text('address'),
  isDefault: boolean('is_default').notNull(),
  isActive: boolean('is_active').notNull(),
  kind: text('kind').notNull().default('warehouse'),
  branchId: uuid('branch_id'),
  companyId: uuid('company_id'),
  syncedAt: ts('synced_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const items = inv.table('items', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  categoryId: uuid('category_id'),
  accountGroupId: uuid('account_group_id'),
  description: text('description'),
  barcode: text('barcode'),
  baseUnitId: uuid('base_unit_id').notNull(),
  tracking: text('tracking', { enum: ['none', 'batch', 'serial'] }).notNull(),
  hasExpiry: boolean('has_expiry').notNull(),
  shelfLifeDays: integer('shelf_life_days'),
  reorderLevel: qty('reorder_level'),
  purchaseUnitId: uuid('purchase_unit_id'),
  salesUnitId: uuid('sales_unit_id'),
  stockMode: text('stock_mode', { enum: ['stocked', 'made_on_sale', 'service'] }).notNull().default('stocked'),
  genericName: text('generic_name'),
  /** Variants: the product this item is a size/colour of. */
  parentId: uuid('parent_id'),
  /** On a product: its options, e.g. [{ name: 'Size', values: ['S', 'M'] }]. */
  variantOptions: jsonb('variant_options').$type<{ name: string; values: string[] }[]>(),
  /** On a variant: its value for each option, e.g. { Size: 'M', Colour: 'Red' }. */
  variantValues: jsonb('variant_values').$type<Record<string, string>>(),
  salePrice: money('sale_price'),
  vatCode: text('vat_code'),
  makeIfShort: boolean('make_if_short').notNull().default(false),
  /** kg per base unit (to spread freight and duty by weight). */
  weight: numeric('weight', { precision: 14, scale: 6 }),
  isActive: boolean('is_active').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const itemBarcodes = inv.table('item_barcodes', {
  tenantId: uuid('tenant_id').notNull(),
  barcode: text('barcode').notNull(),
  itemId: uuid('item_id').notNull(),
  unitId: uuid('unit_id'),
  qty: qty('qty'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const accountGroups = inv.table('account_groups', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  nature: text('nature', { enum: ['goods', 'service'] }).notNull(),
  description: text('description'),
  sort: integer('sort').notNull(),
  isActive: boolean('is_active').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const categories = inv.table('categories', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  parentId: uuid('parent_id'),
  name: text('name').notNull(),
  color: text('color'),
  icon: text('icon'),
  sort: integer('sort').notNull(),
  accountGroupId: uuid('account_group_id'),
  baseUnitId: uuid('base_unit_id'),
  stockMode: text('stock_mode', { enum: ['stocked', 'made_on_sale', 'service'] }),
  tracking: text('tracking', { enum: ['none', 'batch', 'serial'] }),
  hasExpiry: boolean('has_expiry'),
  vatCode: text('vat_code'),
  makeIfShort: boolean('make_if_short'),
  isActive: boolean('is_active').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const itemUnits = inv.table('item_units', {
  tenantId: uuid('tenant_id').notNull(),
  itemId: uuid('item_id').notNull(),
  unitId: uuid('unit_id').notNull(),
  perQty: cost('per_qty').notNull(),
  perUnitId: uuid('per_unit_id').notNull(),
  factor: numeric('factor', { precision: 30, scale: 12 }).notNull(),
  sort: integer('sort').notNull(),
});

export const recipes = inv.table('recipes', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  outputItemId: uuid('output_item_id').notNull(),
  outputQty: qty('output_qty').notNull(),
  outputUnitId: uuid('output_unit_id').notNull(),
  notes: text('notes'),
  isActive: boolean('is_active').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const recipeComponents = inv.table('recipe_components', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  recipeId: uuid('recipe_id').notNull(),
  lineNo: integer('line_no').notNull(),
  itemId: uuid('item_id').notNull(),
  qty: qty('qty').notNull(),
  unitId: uuid('unit_id').notNull(),
  notes: text('notes'),
});

export const numberSequences = inv.table('number_sequences', {
  tenantId: uuid('tenant_id').notNull(),
  prefix: text('prefix').notNull(),
  year: integer('year').notNull(),
  nextValue: numeric('next_value').notNull(),
});

export const documents = inv.table('documents', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  number: text('number'),
  docType: text('doc_type', { enum: ['opening', 'receipt', 'issue', 'transfer', 'adjustment', 'production', 'cost'] }).notNull(),
  status: text('status', { enum: ['draft', 'in_transit', 'posted', 'cancelled'] }).notNull(),
  date: date('date').notNull(),
  warehouseId: uuid('warehouse_id').notNull(),
  toWarehouseId: uuid('to_warehouse_id'),
  purpose: text('purpose', { enum: ['sale', 'consumption', 'damage', 'return', 'other', 'customer_return'] }),
  partyName: text('party_name'),
  partyId: uuid('party_id'),
  reference: text('reference'),
  notes: text('notes'),
  recipeId: uuid('recipe_id'),
  extraCost: money('extra_cost').notNull(),
  valueIn: money('value_in').notNull(),
  valueOut: money('value_out').notNull(),
  createdBy: uuid('created_by').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  postedBy: uuid('posted_by'),
  postedAt: ts('posted_at'),
  cancelledBy: uuid('cancelled_by'),
  cancelledAt: ts('cancelled_at'),
  cancelReason: text('cancel_reason'),
  receivedBy: uuid('received_by'),
  receivedAt: ts('received_at'),
  receiptNote: text('receipt_note'),
  transitLoss: money('transit_loss').notNull().default('0'),
  requestId: uuid('request_id'),
  countId: uuid('count_id'),
});

export const documentLines = inv.table('document_lines', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  documentId: uuid('document_id').notNull(),
  lineNo: integer('line_no').notNull(),
  direction: text('direction', { enum: ['in', 'out'] }).notNull(),
  itemId: uuid('item_id').notNull(),
  unitId: uuid('unit_id').notNull(),
  qty: qty('qty').notNull(),
  baseQty: qty('base_qty').notNull(),
  rate: cost('rate'),
  amount: money('amount'),
  price: money('price'),
  batchNo: text('batch_no'),
  expiryDate: date('expiry_date'),
  mfgDate: date('mfg_date'),
  serials: text('serials').array().notNull(),
  lotId: uuid('lot_id'),
  notes: text('notes'),
  /** Cost adjustment: the receipt line whose cost it changes. */
  sourceLineId: uuid('source_line_id'),
  /** Cost adjustment: the part booked to cost of sales (the stock had gone). */
  expensed: money('expensed'),
});

export const lots = inv.table('lots', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  itemId: uuid('item_id').notNull(),
  warehouseId: uuid('warehouse_id').notNull(),
  batchNo: text('batch_no'),
  serialNo: text('serial_no'),
  expiryDate: date('expiry_date'),
  mfgDate: date('mfg_date'),
  unitCost: cost('unit_cost').notNull(),
  qtyIn: qty('qty_in').notNull(),
  qtyLeft: qty('qty_left').notNull(),
  receivedDate: date('received_date').notNull(),
  documentId: uuid('document_id').notNull(),
  originLotId: uuid('origin_lot_id'),
  inTransit: boolean('in_transit').notNull().default(false),
  transitLineId: uuid('transit_line_id'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const moves = inv.table('moves', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  documentId: uuid('document_id').notNull(),
  lineId: uuid('line_id').notNull(),
  itemId: uuid('item_id').notNull(),
  warehouseId: uuid('warehouse_id').notNull(),
  lotId: uuid('lot_id').notNull(),
  date: date('date').notNull(),
  qty: qty('qty').notNull(),
  value: money('value').notNull(),
  isReversal: boolean('is_reversal').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const settings = inv.table('settings', {
  tenantId: uuid('tenant_id').primaryKey(),
  businessType: text('business_type', { enum: ['trading', 'pharmacy', 'restaurant', 'bar', 'manufacturing'] }).notNull(),
  transferReceipt: text('transfer_receipt', { enum: ['never', 'between_branches', 'always'] }).notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const storeItems = inv.table('store_items', {
  tenantId: uuid('tenant_id').notNull(),
  warehouseId: uuid('warehouse_id').notNull(),
  itemId: uuid('item_id').notNull(),
  reorderLevel: qty('reorder_level'),
  reorderQty: qty('reorder_qty'),
  maxQty: qty('max_qty'),
  binLocation: text('bin_location'),
  saleMode: text('sale_mode', { enum: ['stock', 'recipe', 'stock_then_recipe'] }),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const requests = inv.table('requests', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  number: text('number'),
  date: date('date').notNull(),
  neededBy: date('needed_by'),
  warehouseId: uuid('warehouse_id').notNull(),
  fromWarehouseId: uuid('from_warehouse_id').notNull(),
  status: text('status', { enum: ['draft', 'open', 'closed', 'rejected', 'cancelled'] }).notNull(),
  notes: text('notes'),
  decisionNote: text('decision_note'),
  createdBy: uuid('created_by').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  submittedAt: ts('submitted_at'),
  closedBy: uuid('closed_by'),
  closedAt: ts('closed_at'),
});

export const requestLines = inv.table('request_lines', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  requestId: uuid('request_id').notNull(),
  lineNo: integer('line_no').notNull(),
  itemId: uuid('item_id').notNull(),
  unitId: uuid('unit_id').notNull(),
  qty: qty('qty').notNull(),
  baseQty: qty('base_qty').notNull(),
  notes: text('notes'),
});

export const counts = inv.table('counts', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  number: text('number'),
  date: date('date').notNull(),
  warehouseId: uuid('warehouse_id').notNull(),
  status: text('status', { enum: ['draft', 'posted', 'cancelled'] }).notNull(),
  shortageAs: text('shortage_as', { enum: ['loss', 'consumption', 'sale'] }).notNull(),
  notes: text('notes'),
  valueShort: money('value_short').notNull().default('0'),
  valueExcess: money('value_excess').notNull().default('0'),
  createdBy: uuid('created_by').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  postedBy: uuid('posted_by'),
  postedAt: ts('posted_at'),
});

export const countLines = inv.table('count_lines', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  countId: uuid('count_id').notNull(),
  lineNo: integer('line_no').notNull(),
  itemId: uuid('item_id').notNull(),
  entries: jsonb('entries').$type<{ unitId: string; qty: string }[]>().notNull(),
  countedQty: qty('counted_qty').notNull(),
  expectedQty: qty('expected_qty'),
  unitCost: cost('unit_cost'),
  notes: text('notes'),
});
