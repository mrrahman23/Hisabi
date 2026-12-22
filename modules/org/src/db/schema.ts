// Typed view of the org schema. migrations/*.sql is the source of truth.
import { boolean, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const org = pgSchema('org');
const ts = (n: string) => timestamp(n, { withTimezone: true });

export const companies = org.table('companies', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  legalName: text('legal_name'),
  taxId: text('tax_id'),
  address: text('address'),
  phone: text('phone'),
  email: text('email'),
  isActive: boolean('is_active').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const branches = org.table('branches', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  companyId: uuid('company_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  address: text('address'),
  phone: text('phone'),
  isActive: boolean('is_active').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const locations = org.table('locations', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  kind: text('kind', { enum: ['warehouse', 'showroom', 'shop', 'factory', 'kitchen', 'office', 'other'] }).notNull(),
  holdsStock: boolean('holds_stock').notNull(),
  address: text('address'),
  isActive: boolean('is_active').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});
