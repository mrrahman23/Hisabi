// Typed view of the iam schema. migrations/*.sql is the source of truth; keep this in step.
import { bigint, boolean, customType, integer, jsonb, pgSchema, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });
const inet = customType<{ data: string }>({ dataType: () => 'inet' });

export const iam = pgSchema('iam');
const ts = (name: string) => timestamp(name, { withTimezone: true });

export const permissions = iam.table('permissions', {
  key: text('key').primaryKey(),
  module: text('module').notNull(),
  description: text('description').notNull(),
  scopes: text('scopes').array().notNull(),
  isSensitive: boolean('is_sensitive').notNull().default(false),
  deprecatedAt: ts('deprecated_at'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const users = iam.table('users', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  idpSubject: text('idp_subject').notNull(),
  email: text('email').notNull(),
  displayName: text('display_name').notNull(),
  kind: text('kind', { enum: ['human', 'service'] }).notNull(),
  locale: text('locale').notNull(),
  /** UI preferences, only exposed to the user themself via /me. */
  preferences: jsonb('preferences').$type<Record<string, unknown>>().notNull().default({}),
  status: text('status', { enum: ['active', 'suspended'] }).notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const roles = iam.table('roles', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id'),
  code: text('code'),
  name: text('name').notNull(),
  description: text('description').notNull(),
  isSystem: boolean('is_system').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const rolePermissions = iam.table(
  'role_permissions',
  {
    roleId: uuid('role_id').notNull(),
    tenantId: uuid('tenant_id'),
    permission: text('permission').notNull(),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.permission] })],
);

export const roleAssignments = iam.table('role_assignments', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  userId: uuid('user_id').notNull(),
  roleId: uuid('role_id').notNull(),
  scopeType: text('scope_type', { enum: ['tenant', 'company', 'branch', 'location'] }).notNull(),
  scopeId: uuid('scope_id'),
  validFrom: ts('valid_from'),
  validTo: ts('valid_to'),
  createdBy: uuid('created_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const accessPolicies = iam.table('access_policies', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  subjectType: text('subject_type', { enum: ['user', 'role'] }).notNull(),
  subjectId: uuid('subject_id').notNull(),
  effect: text('effect', { enum: ['allow', 'deny'] }).notNull(),
  permission: text('permission').notNull(),
  conditions: jsonb('conditions').$type<Record<string, unknown> | null>(),
  fields: text('fields').array(),
  description: text('description').notNull(),
  createdBy: uuid('created_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const workflowDefinitions = iam.table('workflow_definitions', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  code: text('code').notNull(),
  version: integer('version').notNull(),
  name: text('name').notNull(),
  documentType: text('document_type').notNull(),
  condition: jsonb('condition').$type<Record<string, unknown> | null>(),
  priority: integer('priority').notNull(),
  allowSelfApproval: boolean('allow_self_approval').notNull(),
  isActive: boolean('is_active').notNull(),
  createdBy: uuid('created_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const workflowSteps = iam.table('workflow_steps', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  definitionId: uuid('definition_id').notNull(),
  seq: integer('seq').notNull(),
  name: text('name').notNull(),
  approverType: text('approver_type', { enum: ['role', 'user'] }).notNull(),
  approverRef: uuid('approver_ref').notNull(),
  requiredApprovals: integer('required_approvals').notNull(),
  slaHours: integer('sla_hours'),
});

export const approvalRequests = iam.table('approval_requests', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  documentType: text('document_type').notNull(),
  documentId: text('document_id').notNull(),
  definitionId: uuid('definition_id').notNull(),
  snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull(),
  requestedBy: uuid('requested_by').notNull(),
  currentSeq: integer('current_seq').notNull(),
  status: text('status', { enum: ['pending', 'approved', 'rejected', 'cancelled'] }).notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  decidedAt: ts('decided_at'),
});

export const approvalActions = iam.table('approval_actions', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  requestId: uuid('request_id').notNull(),
  seq: integer('seq').notNull(),
  actorId: uuid('actor_id').notNull(),
  decision: text('decision', { enum: ['approve', 'reject'] }).notNull(),
  comment: text('comment'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const auditLog = iam.table('audit_log', {
  seq: bigint('seq', { mode: 'number' }).primaryKey(),
  id: uuid('id').notNull(),
  tenantId: uuid('tenant_id').notNull(),
  actorId: uuid('actor_id'),
  action: text('action').notNull(),
  entityType: text('entity_type').notNull(),
  entityId: text('entity_id'),
  before: jsonb('before'),
  after: jsonb('after'),
  ip: inet('ip'),
  requestId: text('request_id'),
  createdAt: ts('created_at').notNull(),
  prevHash: bytea('prev_hash'),
  hash: bytea('hash').notNull(),
});
