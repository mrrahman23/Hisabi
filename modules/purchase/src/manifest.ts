import type { PermissionManifest } from '@erp/authz';

/**
 * Orders and receipts are scoped like stock (a store, branch or company); bills by branch or company.
 * Approving orders is not a permission here: IAM's approval workflows (document type purchase.order) decide who approves.
 */
export const purchaseManifest: PermissionManifest = {
  module: 'purchase',
  permissions: [
    { key: 'purchase.order:read', description: 'View purchase orders' },
    { key: 'purchase.order:create', description: 'Write purchase orders, send them for approval, cancel or close them' },
    { key: 'purchase.receipt:read', description: 'View goods received from suppliers' },
    { key: 'purchase.receipt:create', description: 'Receive goods against purchase orders, send unbilled goods back' },
    { key: 'purchase.bill:read', description: 'View supplier bills, debit notes and withholding certificates' },
    { key: 'purchase.bill:create', description: 'Enter supplier bills and debit notes (drafts)' },
    { key: 'purchase.bill:post', description: 'Post supplier bills and debit notes (books them, restates stock cost)', sensitive: true },
    { key: 'purchase.bill:cancel', description: 'Cancel posted bills and debit notes', sensitive: true },
    { key: 'purchase.withholding:manage', description: 'Record treasury challans for VDS and TDS', sensitive: true },
  ],
  roleTemplates: [
    { code: 'purchase_officer', name: 'Purchase Officer', description: 'Orders from suppliers and follows deliveries',
      permissions: ['purchase.order:*', 'purchase.receipt:read', 'purchase.bill:read', 'parties.party:read', 'parties.party:manage', 'inventory.stock:read', 'inventory.item:read'] },
    { code: 'receiving_clerk', name: 'Receiving Clerk', description: 'Receives goods against orders at a store; give it for one store or branch',
      permissions: ['purchase.order:read', 'purchase.receipt:*', 'inventory.stock:read', 'inventory.document:read'] },
    { code: 'payables_accountant', name: 'Payables Accountant', description: 'Enters and posts supplier bills, debit notes and withholding',
      permissions: ['purchase.bill:*', 'purchase.withholding:manage', 'purchase.order:read', 'purchase.receipt:read', 'parties.party:read', 'accounting.book:read'] },
  ],
};
