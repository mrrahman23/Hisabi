// Typed view of the parties schema. migrations/*.sql is the source of truth.
import { boolean, integer, numeric, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const parties = pgSchema('parties');
const ts = (n: string) => timestamp(n, { withTimezone: true });

export const partyGroups = parties.table('groups', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  kind: text('kind', { enum: ['customer', 'supplier'] }).notNull(),
  description: text('description'),
  sort: integer('sort').notNull(),
  isActive: boolean('is_active').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const partyList = parties.table('parties', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  nameLocal: text('name_local'),
  isCustomer: boolean('is_customer').notNull(),
  isSupplier: boolean('is_supplier').notNull(),
  customerGroupId: uuid('customer_group_id'),
  supplierGroupId: uuid('supplier_group_id'),
  contactName: text('contact_name'),
  phone: text('phone'),
  email: text('email'),
  address: text('address'),
  city: text('city'),
  taxId: text('tax_id'),
  creditDays: integer('credit_days').notNull(),
  creditLimit: numeric('credit_limit', { precision: 19, scale: 4 }),
  vatCode: text('vat_code'),
  vdsCode: text('vds_code'),
  tdsCode: text('tds_code'),
  notes: text('notes'),
  isActive: boolean('is_active').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});
