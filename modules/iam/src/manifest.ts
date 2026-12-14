import type { PermissionManifest } from '@erp/authz';

const tenantOnly = ['tenant'] as const;

/** IAM's own permissions. Administering access is always tenant-wide, never branch-scoped. */
export const iamManifest: PermissionManifest = {
  module: 'iam',
  permissions: [
    { key: 'iam.permission:read', description: 'View the permission catalog', scopes: tenantOnly },
    { key: 'iam.role:read', description: 'View roles', scopes: tenantOnly },
    { key: 'iam.role:create', description: 'Create roles', scopes: tenantOnly, sensitive: true },
    { key: 'iam.role:update', description: 'Edit roles and their permissions', scopes: tenantOnly, sensitive: true },
    { key: 'iam.role:delete', description: 'Delete roles', scopes: tenantOnly, sensitive: true },
    { key: 'iam.user:read', description: 'View users and their access', scopes: tenantOnly },
    { key: 'iam.user:create', description: 'Link a new user', scopes: tenantOnly, sensitive: true },
    { key: 'iam.user:update', description: 'Edit or suspend users', scopes: tenantOnly, sensitive: true },
    { key: 'iam.assignment:manage', description: 'Assign and remove roles', scopes: tenantOnly, sensitive: true },
    { key: 'iam.policy:read', description: 'View access policies', scopes: tenantOnly },
    { key: 'iam.policy:manage', description: 'Create and delete access policies', scopes: tenantOnly, sensitive: true },
    { key: 'iam.workflow:read', description: 'View approval workflows', scopes: tenantOnly },
    { key: 'iam.workflow:manage', description: 'Create and retire approval workflows', scopes: tenantOnly, sensitive: true },
    { key: 'iam.approval:read', description: 'See approval requests (deciding also requires being an approver of the step)' },
    { key: 'iam.approval:submit', description: 'Submit documents for approval over the API (integrations)' },
    { key: 'iam.audit:read', description: 'Read and verify the audit log', scopes: tenantOnly },
  ],
  roleTemplates: [
    { code: 'owner', name: 'Owner', description: 'Full access to everything', permissions: ['*'] },
    { code: 'administrator', name: 'Administrator', description: 'Manages users, roles, policies and workflows', permissions: ['iam.*'] },
    { code: 'auditor', name: 'Auditor', description: 'Read-only access to all modules', permissions: ['*:read'] },
    { code: 'approver', name: 'Approver', description: 'Can see approval requests', permissions: ['iam.approval:read'] },
  ],
};
