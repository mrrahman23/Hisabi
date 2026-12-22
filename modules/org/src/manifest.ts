import type { PermissionManifest } from '@erp/authz';

export const orgManifest: PermissionManifest = {
  module: 'org',
  permissions: [
    { key: 'org.structure:read', description: 'View companies, branches and locations' },
    { key: 'org.structure:manage', description: 'Add and change companies, branches, showrooms, warehouses and other locations', scopes: ['tenant'], sensitive: true },
  ],
  roleTemplates: [
    { code: 'org_admin', name: 'Organization Admin', description: 'Maintains companies, branches and locations', permissions: ['org.*'] },
  ],
};
