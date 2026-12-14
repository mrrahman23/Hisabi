import { z } from 'zod';
import { isValidPattern, SCOPE_TYPES } from '@erp/authz';

export const PermissionPattern = z.string().refine(isValidPattern, 'Invalid permission or pattern');
export const ScopeTypeSchema = z.enum(SCOPE_TYPES);

/* ---------- roles ---------- */
export const CreateRoleInput = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(500).default(''),
  permissions: z.array(PermissionPattern).max(2000).default([]),
});
export type CreateRoleInput = z.infer<typeof CreateRoleInput>;

export const UpdateRoleInput = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  description: z.string().trim().max(500).optional(),
  /** When present, replaces the role's permission set. */
  permissions: z.array(PermissionPattern).max(2000).optional(),
});
export type UpdateRoleInput = z.infer<typeof UpdateRoleInput>;

/* ---------- users ---------- */
export const CreateUserInput = z.object({
  /** Subject id from the OIDC provider (Zitadel/Keycloak). Accounts are created there, linked here. */
  idpSubject: z.string().trim().min(1).max(255),
  email: z.string().trim().toLowerCase().email(),
  displayName: z.string().trim().min(1).max(120),
  kind: z.enum(['human', 'service']).default('human'),
  locale: z.string().trim().min(2).max(10).default('en'),
});
export type CreateUserInput = z.infer<typeof CreateUserInput>;

export const UpdateUserInput = z.object({
  displayName: z.string().trim().min(1).max(120).optional(),
  locale: z.string().trim().min(2).max(10).optional(),
  status: z.enum(['active', 'suspended']).optional(),
});
export type UpdateUserInput = z.infer<typeof UpdateUserInput>;

/* ---------- role assignments ---------- */
export const CreateAssignmentInput = z
  .object({
    roleId: z.string().uuid(),
    scopeType: ScopeTypeSchema.default('tenant'),
    scopeId: z.string().uuid().nullish(),
    validFrom: z.coerce.date().nullish(),
    validTo: z.coerce.date().nullish(),
  })
  .refine((v) => (v.scopeType === 'tenant') === !v.scopeId, {
    message: 'scopeId is required for company/branch/location scope and must be empty for tenant scope',
    path: ['scopeId'],
  })
  .refine((v) => !v.validFrom || !v.validTo || v.validTo > v.validFrom, {
    message: 'validTo must be after validFrom',
    path: ['validTo'],
  });
export type CreateAssignmentInput = z.infer<typeof CreateAssignmentInput>;

/* ---------- access policies ---------- */
const ConditionValue: z.ZodType<unknown> = z.lazy(() =>
  z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(ConditionValue), z.record(z.string(), ConditionValue)]),
);
/** Only safe Mongo operators; CASL evaluates these. No $where / functions. */
const ALLOWED_OPS = new Set(['$eq', '$ne', '$in', '$nin', '$lt', '$lte', '$gt', '$gte', '$exists', '$and', '$or', '$not', '$all', '$size', '$elemMatch']);
function opsAllowed(v: unknown): boolean {
  if (Array.isArray(v)) return v.every(opsAllowed);
  if (v && typeof v === 'object') {
    return Object.entries(v).every(([k, x]) => (!k.startsWith('$') || ALLOWED_OPS.has(k)) && opsAllowed(x));
  }
  return true;
}
export const Conditions = z.record(z.string(), ConditionValue).refine(opsAllowed, 'Unsupported operator in conditions');

export const CreatePolicyInput = z.object({
    subjectType: z.enum(['user', 'role']),
    subjectId: z.string().uuid(),
    effect: z.enum(['allow', 'deny']),
    permission: PermissionPattern,
    conditions: Conditions.nullish(),
    fields: z.array(z.string().regex(/^[a-z][a-z0-9_]*$/)).max(100).nullish(),
    description: z.string().trim().max(500).default(''),
  });
export type CreatePolicyInput = z.infer<typeof CreatePolicyInput>;

/* ---------- approval workflows ---------- */
export const DocumentType = z.string().regex(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/, 'Use <module>.<document>, e.g. accounting.journal');

export const WorkflowStepInput = z.object({
  name: z.string().trim().min(1).max(80),
  approverType: z.enum(['role', 'user']),
  approverRef: z.string().uuid(),
  requiredApprovals: z.number().int().min(1).max(20).default(1),
  slaHours: z.number().int().positive().max(24 * 90).nullish(),
});

export const CreateWorkflowInput = z.object({
  /** Stable identifier; editing a workflow creates a new version under the same code. */
  code: z.string().regex(/^[a-z][a-z0-9_-]{1,59}$/),
  name: z.string().trim().min(1).max(120),
  documentType: DocumentType,
  /** When the workflow applies, matched against the submitted snapshot, e.g. {"amount":{"$gt":100000}}. */
  condition: Conditions.nullish(),
  priority: z.number().int().min(0).max(10000).default(100),
  allowSelfApproval: z.boolean().default(false),
  steps: z.array(WorkflowStepInput).min(1).max(10),
});
export type CreateWorkflowInput = z.infer<typeof CreateWorkflowInput>;

export const DecisionInput = z
  .object({
    decision: z.enum(['approve', 'reject']),
    comment: z.string().trim().max(1000).optional(),
  })
  .refine((d) => d.decision === 'approve' || (d.comment && d.comment.length > 0), {
    message: 'A comment is required when rejecting',
    path: ['comment'],
  });
export type DecisionInput = z.infer<typeof DecisionInput>;

export const SubmitForApprovalInput = z.object({
  documentType: DocumentType,
  documentId: z.string().min(1).max(100),
  /** Fields the workflow conditions and approver scoping look at, e.g. amount, branch_id. */
  snapshot: z.record(z.string(), z.unknown()),
});
export type SubmitForApprovalInput = z.infer<typeof SubmitForApprovalInput>;

export const ListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

/* ---------- the signed-in user's UI preferences ---------- */
export type Preferences = Record<string, unknown>;

const PREF_KEY = /^[a-zA-Z][a-zA-Z0-9_.-]{0,49}$/;
const JsonValue: z.ZodType<unknown> = z.lazy(() =>
  z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(JsonValue), z.record(z.string(), JsonValue)]),
);

/** Shallow patch: each key replaces the stored value; `null` deletes the key. */
export const UpdatePreferencesInput = z
  .record(z.string().regex(PREF_KEY, 'Preference keys: letters, digits, _ . - (max 50)'), JsonValue)
  .refine((v) => Object.keys(v).length >= 1 && Object.keys(v).length <= 20, 'Send 1 to 20 keys at a time')
  .refine((v) => JSON.stringify(v).length <= 8192, 'Preferences patch is too large (max 8 KB)');
export type UpdatePreferencesInput = z.infer<typeof UpdatePreferencesInput>;
