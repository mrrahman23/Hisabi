import type { PermissionManifest } from '@erp/authz';

const tenantOnly = ['tenant'] as const;

export const accountingManifest: PermissionManifest = {
  module: 'accounting',
  permissions: [
    { key: 'accounting.book:read', description: 'View books (company ledgers) and their settings' },
    { key: 'accounting.book:manage', description: 'Set up books and the chart of accounts template', scopes: tenantOnly, sensitive: true },
    { key: 'accounting.account:read', description: 'View the chart of accounts' },
    { key: 'accounting.account:manage', description: 'Create, edit and deactivate accounts', scopes: tenantOnly, sensitive: true },
    { key: 'accounting.cost_center:read', description: 'View cost centers' },
    { key: 'accounting.cost_center:manage', description: 'Create and edit cost centers', scopes: tenantOnly },
    { key: 'accounting.period:read', description: 'View fiscal periods' },
    { key: 'accounting.period:close', description: 'Open fiscal years, close and reopen periods', scopes: tenantOnly, sensitive: true },
    { key: 'accounting.journal:read', description: 'View journals and vouchers' },
    { key: 'accounting.journal:create', description: 'Create and edit draft journals' },
    { key: 'accounting.journal:post', description: 'Post journals to the ledger', sensitive: true },
    { key: 'accounting.journal:reverse', description: 'Reverse posted journals', sensitive: true },
    { key: 'accounting.event:post', description: 'Send business events that post via posting rules (integrations)', sensitive: true },
    { key: 'accounting.posting_rule:read', description: 'View posting rules' },
    { key: 'accounting.posting_rule:manage', description: 'Create and change posting rules', scopes: tenantOnly, sensitive: true },
    { key: 'accounting.report:read', description: 'Run financial reports' },
    { key: 'accounting.report:manage', description: 'Create and edit custom reports', scopes: tenantOnly },
  ],
  roleTemplates: [
    { code: 'chief_accountant', name: 'Chief Accountant', description: 'Full control of accounting, including setup, period close and posting rules', permissions: ['accounting.*', 'parties.*'] },
    {
      code: 'accountant', name: 'Accountant', description: 'Records and posts journals and runs reports',
      permissions: ['accounting.*:read', 'accounting.journal:create', 'accounting.journal:post', 'accounting.journal:reverse', 'accounting.report:manage', 'parties.party:read', 'parties.party:manage'],
    },
    { code: 'bookkeeper', name: 'Bookkeeper', description: 'Prepares draft journals for review', permissions: ['accounting.*:read', 'accounting.journal:create', 'parties.party:read'] },
    { code: 'accounting_viewer', name: 'Accounting Viewer', description: 'Read-only access to accounting and reports', permissions: ['accounting.*:read', 'parties.party:read'] },
    { code: 'accounting_integration', name: 'Accounting Integration', description: 'For other software: send events, read accounts', permissions: ['accounting.event:post', 'accounting.account:read', 'accounting.journal:read'] },
  ],
};
