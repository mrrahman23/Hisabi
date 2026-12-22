// Typed view of the accounting schema. migrations/*.sql is the source of truth.
import { boolean, date, integer, jsonb, numeric, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const acc = pgSchema('accounting');
const ts = (n: string) => timestamp(n, { withTimezone: true });
const money = (n: string) => numeric(n, { precision: 19, scale: 4 });

export const books = acc.table('books', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  companyId: uuid('company_id'),
  name: text('name').notNull(),
  baseCurrency: text('base_currency').notNull(),
  fiscalYearStartMonth: integer('fiscal_year_start_month').notNull(),
  timeZone: text('time_zone').notNull(),
  isDefault: boolean('is_default').notNull(),
  settings: jsonb('settings').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const accounts = acc.table('accounts', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  bookId: uuid('book_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  nameLocal: text('name_local'),
  type: text('type', { enum: ['asset', 'liability', 'equity', 'income', 'expense'] }).notNull(),
  subtype: text('subtype'),
  parentId: uuid('parent_id'),
  isGroup: boolean('is_group').notNull(),
  isActive: boolean('is_active').notNull(),
  allowManualEntries: boolean('allow_manual_entries').notNull(),
  balanceSetting: text('balance_setting', { enum: ['default', 'show', 'hide', 'show_restrict', 'hide_restrict'] }).notNull().default('default'),
  balanceLimit: numeric('balance_limit', { precision: 20, scale: 4 }).notNull().default('0'),
  currency: text('currency'),
  path: text('path').notNull(),
  depth: integer('depth').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const costCenters = acc.table('cost_centers', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  bookId: uuid('book_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  parentId: uuid('parent_id'),
  isActive: boolean('is_active').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const fiscalPeriods = acc.table('fiscal_periods', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  bookId: uuid('book_id').notNull(),
  name: text('name').notNull(),
  fiscalYear: text('fiscal_year').notNull(),
  startDate: date('start_date').notNull(),
  endDate: date('end_date').notNull(),
  status: text('status', { enum: ['open', 'closed'] }).notNull(),
  closedBy: uuid('closed_by'),
  closedAt: ts('closed_at'),
});

export const journals = acc.table('journals', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  bookId: uuid('book_id').notNull(),
  branchId: uuid('branch_id'),
  number: text('number'),
  numberTag: text('number_tag'),
  journalType: text('journal_type').notNull(),
  series: text('series'),
  date: date('date').notNull(),
  status: text('status', { enum: ['draft', 'pending_approval', 'posted', 'reversed'] }).notNull(),
  memo: text('memo').notNull(),
  reference: text('reference'),
  currency: text('currency').notNull(),
  total: money('total').notNull().default('0'),
  sourceModule: text('source_module'),
  sourceType: text('source_type'),
  sourceId: text('source_id'),
  externalSystem: text('external_system'),
  externalId: text('external_id'),
  approvalRequestId: uuid('approval_request_id'),
  reversalOf: uuid('reversal_of'),
  reversedBy: uuid('reversed_by'),
  createdBy: uuid('created_by').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  postedBy: uuid('posted_by'),
  postedAt: ts('posted_at'),
});

export const journalLines = acc.table('journal_lines', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  journalId: uuid('journal_id').notNull(),
  lineNo: integer('line_no').notNull(),
  accountId: uuid('account_id').notNull(),
  debit: money('debit').notNull(),
  credit: money('credit').notNull(),
  description: text('description'),
  costCenterId: uuid('cost_center_id'),
  branchId: uuid('branch_id'),
  partyId: uuid('party_id'),
  currency: text('currency'),
  amountCurrency: money('amount_currency'),
  fxRate: numeric('fx_rate', { precision: 19, scale: 8 }),
});

export const postingRules = acc.table('posting_rules', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  bookId: uuid('book_id').notNull(),
  eventType: text('event_type').notNull(),
  name: text('name').notNull(),
  version: integer('version').notNull(),
  definition: jsonb('definition').notNull(),
  isActive: boolean('is_active').notNull(),
  createdBy: uuid('created_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const reportDefinitions = acc.table('report_definitions', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  bookId: uuid('book_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull(),
  definition: jsonb('definition').notNull(),
  createdBy: uuid('created_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const itemAccounts = acc.table('item_accounts', {
  tenantId: uuid('tenant_id').notNull(),
  bookId: uuid('book_id').notNull(),
  accountGroupId: uuid('account_group_id'),
  role: text('role').notNull(),
  accountId: uuid('account_id').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const unpostedEvents = acc.table('unposted_events', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  eventId: uuid('event_id').notNull(),
  source: text('source').notNull(),
  topic: text('topic').notNull(),
  documentId: text('document_id').notNull(),
  documentNumber: text('document_number'),
  documentDate: date('document_date'),
  companyId: uuid('company_id'),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
  error: text('error').notNull(),
  attempts: integer('attempts').notNull(),
  status: text('status', { enum: ['open', 'posted', 'dismissed'] }).notNull(),
  journalId: uuid('journal_id'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  resolvedBy: uuid('resolved_by'),
  resolvedAt: ts('resolved_at'),
  note: text('note'),
});

export const partyAccounts = acc.table('party_accounts', {
  tenantId: uuid('tenant_id').notNull(),
  bookId: uuid('book_id').notNull(),
  kind: text('kind', { enum: ['customer', 'supplier'] }).notNull(),
  partyGroupId: uuid('party_group_id'),
  accountId: uuid('account_id').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const taxCodes = acc.table('tax_codes', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  kind: text('kind', { enum: ['standard', 'reduced', 'truncated', 'zero', 'exempt', 'out_of_scope'] }).notNull(),
  rate: numeric('rate', { precision: 7, scale: 4 }).notNull(),
  description: text('description'),
  sort: integer('sort').notNull(),
  isActive: boolean('is_active').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const withholdingCodes = acc.table('withholding_codes', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  kind: text('kind', { enum: ['vds', 'tds'] }).notNull(),
  rate: numeric('rate', { precision: 7, scale: 4 }).notNull(),
  base: text('base', { enum: ['net', 'vat', 'gross'] }).notNull(),
  section: text('section'),
  description: text('description'),
  sort: integer('sort').notNull(),
  isActive: boolean('is_active').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const withholdingAccounts = acc.table('withholding_accounts', {
  tenantId: uuid('tenant_id').notNull(),
  bookId: uuid('book_id').notNull(),
  codeId: uuid('code_id'),
  kind: text('kind', { enum: ['vds', 'tds'] }).notNull(),
  accountId: uuid('account_id').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const taxAccounts = acc.table('tax_accounts', {
  tenantId: uuid('tenant_id').notNull(),
  bookId: uuid('book_id').notNull(),
  taxCodeId: uuid('tax_code_id'),
  role: text('role', { enum: ['output', 'input'] }).notNull(),
  accountId: uuid('account_id').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});
