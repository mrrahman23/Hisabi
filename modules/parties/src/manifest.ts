import type { PermissionManifest } from '@erp/authz';

export const partiesManifest: PermissionManifest = {
  module: 'parties',
  permissions: [
    { key: 'parties.party:read', description: 'View customers, suppliers and their groups' },
    { key: 'parties.party:manage', description: 'Add and change customers and suppliers (contact details, credit terms)' },
    { key: 'parties.group:manage', description: 'Add and change customer and supplier groups', scopes: ['tenant'], sensitive: true },
  ],
  roleTemplates: [
    { code: 'parties_manager', name: 'Customer & Supplier Manager', description: 'Maintains customers, suppliers and their groups', permissions: ['parties.*'] },
  ],
};
