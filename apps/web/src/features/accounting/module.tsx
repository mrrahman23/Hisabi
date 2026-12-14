import { ArrowDownToLine, ArrowUpFromLine, BookOpen, CalendarRange, FileSpreadsheet, LayoutDashboard, ListTree, Settings2, Workflow } from 'lucide-react';
import { Guard, lazyPage } from '@/app/guard';
import type { AppModule } from '@/app/types';

const AccountingHomePage = lazyPage(() => import('./home/AccountingHomePage'), 'AccountingHomePage');
const AccountsPage = lazyPage(() => import('./accounts/AccountsPage'), 'AccountsPage');
const JournalsPage = lazyPage(() => import('./journals/JournalsPage'), 'JournalsPage');
const JournalEditorPage = lazyPage(() => import('./journals/JournalEditorPage'), 'JournalEditorPage');
const JournalDetailPage = lazyPage(() => import('./journals/JournalDetailPage'), 'JournalDetailPage');
const PeriodsPage = lazyPage(() => import('./periods/PeriodsPage'), 'PeriodsPage');
const PostingRulesPage = lazyPage(() => import('./rules/PostingRulesPage'), 'PostingRulesPage');
const ReportsPage = lazyPage(() => import('./reports/ReportsPage'), 'ReportsPage');
const ReportViewerPage = lazyPage(() => import('./reports/ReportViewerPage'), 'ReportViewerPage');
const ReportBuilderPage = lazyPage(() => import('./reports/ReportBuilderPage'), 'ReportBuilderPage');
const TrialBalancePage = lazyPage(() => import('./reports/TrialBalancePage'), 'TrialBalancePage');
const VoucherPage = lazyPage(() => import('./vouchers/VoucherPage'), 'VoucherPage');
const VoucherPrintPage = lazyPage(() => import('./vouchers/VoucherPrintPage'), 'VoucherPrintPage');
const ReceiptsPaymentsPage = lazyPage(() => import('./reports/ReceiptsPaymentsPage'), 'ReceiptsPaymentsPage');
const SettingsPage = lazyPage(() => import('./settings/SettingsPage'), 'SettingsPage');
const LedgerPage = lazyPage(() => import('./reports/LedgerPage'), 'LedgerPage');

export const accountingModule: AppModule = {
  id: 'accounting',
  nav: [
    {
      id: 'accounting',
      label: 'nav.accounting',
      items: [
        { to: '/accounting', label: 'Overview', icon: LayoutDashboard, permission: 'accounting.report:read', end: true },
        { to: '/accounting/vouchers/payment', label: 'Payment voucher', icon: ArrowUpFromLine, permission: 'accounting.journal:create' },
        { to: '/accounting/vouchers/receipt', label: 'Receipt voucher', icon: ArrowDownToLine, permission: 'accounting.journal:create' },
        { to: '/accounting/journals', label: 'Journals', icon: BookOpen, permission: 'accounting.journal:read', mobile: true },
        { to: '/accounting/reports', label: 'Reports', icon: FileSpreadsheet, permission: 'accounting.report:read', mobile: true },
        { to: '/accounting/accounts', label: 'Chart of accounts', icon: ListTree, permission: 'accounting.account:read' },
        { to: '/accounting/periods', label: 'Periods', icon: CalendarRange, permission: 'accounting.period:read' },
        { to: '/accounting/posting-rules', label: 'Integrations', icon: Workflow, permission: 'accounting.posting_rule:read' },
        { to: '/accounting/settings', label: 'Settings', icon: Settings2, permission: 'accounting.book:read' },
      ],
    },
  ],
  commands: [
    { id: 'ac.cp', group: 'Actions', label: 'Cash payment voucher', to: '/accounting/vouchers/payment', permission: 'accounting.journal:create', keywords: ['cp', 'pay', 'expense'] },
    { id: 'ac.bp', group: 'Actions', label: 'Bank payment voucher', to: '/accounting/vouchers/payment?mode=bank', permission: 'accounting.journal:create', keywords: ['bp', 'cheque'] },
    { id: 'ac.cr', group: 'Actions', label: 'Cash receipt voucher', to: '/accounting/vouchers/receipt', permission: 'accounting.journal:create', keywords: ['cr', 'collection'] },
    { id: 'ac.br', group: 'Actions', label: 'Bank receipt voucher', to: '/accounting/vouchers/receipt?mode=bank', permission: 'accounting.journal:create', keywords: ['br', 'deposit'] },
    { id: 'ac.new-journal', group: 'Actions', label: 'New journal entry', to: '/accounting/journals/new', permission: 'accounting.journal:create', keywords: ['voucher', 'entry', 'jv'] },
    { id: 'ac.tb', group: 'Reports', label: 'Trial balance', to: '/accounting/reports/trial-balance', permission: 'accounting.report:read', keywords: ['tb'] },
    { id: 'ac.pl', group: 'Reports', label: 'Income statement (profit & loss)', to: '/accounting/reports/view/income_statement', permission: 'accounting.report:read', keywords: ['pl', 'p&l', 'profit'] },
    { id: 'ac.bs', group: 'Reports', label: 'Balance sheet', to: '/accounting/reports/view/balance_sheet', permission: 'accounting.report:read', keywords: ['bs', 'financial position'] },
    { id: 'ac.rp', group: 'Reports', label: 'Receipts & payments', to: '/accounting/reports/receipts-payments', permission: 'accounting.report:read', keywords: ['cash flow', 'cash book', 'r&p'] },
    { id: 'ac.settings', group: 'Actions', label: 'Accounting settings', to: '/accounting/settings', permission: 'accounting.book:read', keywords: ['rules', 'defaults', 'negative cash'] },
    { id: 'ac.ledger', group: 'Reports', label: 'Account ledger', to: '/accounting/reports/ledger', permission: 'accounting.report:read', keywords: ['statement'] },
    { id: 'ac.builder', group: 'Actions', label: 'Build a custom report', to: '/accounting/reports/builder', permission: 'accounting.report:manage', keywords: ['report builder'] },
    { id: 'ac.drafts', group: 'Actions', label: 'Draft journals', to: '/accounting/journals?status=draft', permission: 'accounting.journal:read' },
  ],
  routes: [
    {
      path: 'accounting',
      handle: { crumb: 'Accounting' },
      children: [
        { index: true, element: <Guard permission="accounting.report:read"><AccountingHomePage /></Guard> },
        { path: 'accounts', handle: { crumb: 'Chart of accounts' }, element: <Guard permission="accounting.account:read"><AccountsPage /></Guard> },
        {
          path: 'journals',
          handle: { crumb: 'Journals' },
          children: [
            { index: true, element: <Guard permission="accounting.journal:read"><JournalsPage /></Guard> },
            { path: 'new', handle: { crumb: 'New' }, element: <Guard permission="accounting.journal:create"><JournalEditorPage /></Guard> },
            { path: ':id', handle: { crumb: 'Journal' }, element: <Guard permission="accounting.journal:read"><JournalDetailPage /></Guard> },
            { path: ':id/print', handle: { crumb: 'Print' }, element: <Guard permission="accounting.journal:read"><VoucherPrintPage /></Guard> },
            { path: ':id/edit', handle: { crumb: 'Edit' }, element: <Guard permission="accounting.journal:create"><JournalEditorPage /></Guard> },
          ],
        },
        {
          path: 'vouchers/:kind',
          handle: { crumb: 'Voucher' },
          element: <Guard permission="accounting.journal:create"><VoucherPage /></Guard>,
        },
        { path: 'periods', handle: { crumb: 'Periods' }, element: <Guard permission="accounting.period:read"><PeriodsPage /></Guard> },
        { path: 'settings', handle: { crumb: 'Settings' }, element: <Guard permission="accounting.book:read"><SettingsPage /></Guard> },
        { path: 'posting-rules', handle: { crumb: 'Integrations' }, element: <Guard permission="accounting.posting_rule:read"><PostingRulesPage /></Guard> },
        {
          path: 'reports',
          handle: { crumb: 'Reports' },
          children: [
            { index: true, element: <Guard permission="accounting.report:read"><ReportsPage /></Guard> },
            { path: 'trial-balance', handle: { crumb: 'Trial balance' }, element: <Guard permission="accounting.report:read"><TrialBalancePage /></Guard> },
            { path: 'group', handle: { crumb: 'Group ledger' }, element: <Guard permission="accounting.report:read"><TrialBalancePage /></Guard> },
            { path: 'receipts-payments', handle: { crumb: 'Receipts & payments' }, element: <Guard permission="accounting.report:read"><ReceiptsPaymentsPage /></Guard> },
            { path: 'ledger', handle: { crumb: 'Ledger' }, element: <Guard permission="accounting.report:read"><LedgerPage /></Guard> },
            { path: 'builder', handle: { crumb: 'Builder' }, element: <Guard permission="accounting.report:manage"><ReportBuilderPage /></Guard> },
            { path: 'view/:code', handle: { crumb: 'Report' }, element: <Guard permission="accounting.report:read"><ReportViewerPage /></Guard> },
          ],
        },
      ],
    },
  ],
};
