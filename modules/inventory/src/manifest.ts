import type { PermissionManifest } from '@erp/authz';

const tenantOnly = ['tenant'] as const;

export const inventoryManifest: PermissionManifest = {
  module: 'inventory',
  permissions: [
    { key: 'inventory.setup:manage', description: 'Set up inventory, units and stores', scopes: tenantOnly, sensitive: true },
    { key: 'inventory.item:read', description: 'View items, units and stores' },
    { key: 'inventory.item:manage', description: 'Create and edit items and their unit conversions', scopes: tenantOnly },
    { key: 'inventory.recipe:read', description: 'View recipes (bills of materials)' },
    { key: 'inventory.recipe:manage', description: 'Create and edit recipes', scopes: tenantOnly },
    { key: 'inventory.document:read', description: 'View stock documents' },
    { key: 'inventory.document:create', description: 'Create and edit draft stock documents' },
    { key: 'inventory.document:post', description: 'Post stock documents (moves stock)', sensitive: true },
    { key: 'inventory.document:cancel', description: 'Cancel posted stock documents', sensitive: true },
    { key: 'inventory.report:read', description: 'View stock, batches, expiry and serial reports' },
    { key: 'inventory.stock:read', description: 'Stock checker: scan an item to see its stock and its other sizes/colours in every store (stores outside your access show only in stock or not)' },
    { key: 'inventory.store:manage', description: 'Set reorder levels and shelf / rack locations of items in a store' },
    { key: 'inventory.request:read', description: 'View stock requests between stores' },
    { key: 'inventory.request:create', description: 'Ask another store for stock (stock request)' },
    { key: 'inventory.request:fulfil', description: 'Answer stock requests made to a store: send or refuse' },
    { key: 'inventory.count:read', description: 'View stock counts' },
    { key: 'inventory.count:create', description: 'Enter stock counts' },
    { key: 'inventory.count:post', description: 'Post stock counts (writes off or adds the difference)', sensitive: true },
  ],
  roleTemplates: [
    { code: 'inventory_manager', name: 'Inventory Manager', description: 'Full control of inventory: setup, items, recipes, all documents', permissions: ['inventory.*', 'parties.party:read'] },
    {
      code: 'storekeeper', name: 'Storekeeper', description: 'Receives, issues and transfers stock, runs production',
      permissions: ['inventory.*:read', 'parties.party:read', 'inventory.document:create', 'inventory.document:post', 'inventory.request:create', 'inventory.request:fulfil', 'inventory.count:create'],
    },
    {
      code: 'outlet_manager', name: 'Outlet / Branch Manager', description: 'Runs the stock of a branch, showroom or kitchen: requests, receives, counts and posts counts. Give it for one branch or location.',
      permissions: ['inventory.*:read', 'parties.party:read', 'inventory.document:create', 'inventory.document:post', 'inventory.request:create', 'inventory.request:fulfil', 'inventory.count:create', 'inventory.count:post', 'inventory.store:manage'],
    },
    { code: 'inventory_viewer', name: 'Inventory Viewer', description: 'Read-only access to stock and reports', permissions: ['inventory.*:read', 'parties.party:read'] },
  ],
};
