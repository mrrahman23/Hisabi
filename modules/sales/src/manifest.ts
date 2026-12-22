import type { PermissionManifest } from '@erp/authz';

const tenantOnly = ['tenant'] as const;

/**
 * Selling is scoped like stock: a cashier given the role for one shop (location) or branch sells
 * only on the registers there.
 */
export const salesManifest: PermissionManifest = {
  module: 'sales',
  permissions: [
    { key: 'sales.register:manage', description: 'Set up registers (tills): store, payment methods, receipts', scopes: [...tenantOnly], sensitive: true },
    { key: 'sales.pos:use', description: 'Sell on a register: open and close own shift, take payments, put cash in or out' },
    { key: 'sales.sale:read', description: 'View sales, receipts, shifts and Z-reports' },
    { key: 'sales.sale:return', description: 'Take goods back and refund (returns against a receipt)', sensitive: true },
    { key: 'sales.discount:any', description: 'Give discounts above the register limit' },
    { key: 'sales.shift:manage', description: "Close other cashiers' shifts, retry stock for sales, deal with what a till could not send", sensitive: true },
  ],
  roleTemplates: [
    { code: 'cashier', name: 'Cashier', description: 'Sells on the registers of a shop or branch; give it for one location or branch',
      permissions: ['sales.pos:use', 'sales.sale:read', 'inventory.stock:read', 'parties.party:read'] },
    { code: 'sales_manager', name: 'Sales / Shop Manager', description: 'Runs the shops: registers, shifts, returns, discounts and sales reports',
      permissions: ['sales.*', 'inventory.stock:read', 'inventory.report:read', 'parties.party:read', 'parties.party:manage'] },
  ],
};
