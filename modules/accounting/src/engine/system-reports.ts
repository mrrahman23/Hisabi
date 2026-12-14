import type { ReportDefinition } from '@erp/accounting-contracts';

/** Built-in statements. Users can copy them into saved reports and change anything. */
export const SYSTEM_REPORTS: Record<string, { name: string; description: string; definition: ReportDefinition }> = {
  income_statement: {
    name: 'Income Statement (Profit & Loss)',
    description: 'Revenue, cost of sales, gross profit, expenses and net profit, this fiscal year vs last.',
    definition: {
      title: 'Income Statement',
      monthly: false,
      columns: [
        { kind: 'period', key: 'current', label: 'This FY to date', period: { preset: 'fy_to_date' } },
        { kind: 'period', key: 'previous', label: 'Last FY to date', period: { preset: 'last_fy_to_date' } },
        { kind: 'formula', key: 'change', label: 'Change', formula: 'current - previous', format: 'amount' },
      ],
      rows: [
        { kind: 'accounts', key: 'revenue', label: 'Revenue', select: { types: ['income'] }, measure: 'movement', sign: 'credit', expand: 'leaf', hideZero: true },
        { kind: 'accounts', key: 'cogs', label: 'Cost of sales', select: { types: ['expense'], subtypes: ['cost_of_sales'] }, measure: 'movement', sign: 'debit', expand: 'leaf', hideZero: true },
        { kind: 'formula', key: 'gross_profit', label: 'Gross profit', formula: 'revenue - cogs', format: 'amount', emphasis: true },
        { kind: 'formula', key: 'gross_margin', label: 'Gross margin', formula: 'gross_profit / revenue', format: 'percent', emphasis: false },
        { kind: 'accounts', key: 'opex', label: 'Operating expenses', select: { types: ['expense'], excludeSubtypes: ['cost_of_sales', 'income_tax'] }, measure: 'movement', sign: 'debit', expand: 'leaf', hideZero: true },
        { kind: 'formula', key: 'operating_profit', label: 'Profit before tax', formula: 'gross_profit - opex', format: 'amount', emphasis: true },
        { kind: 'accounts', key: 'tax', label: 'Income tax', select: { types: ['expense'], subtypes: ['income_tax'] }, measure: 'movement', sign: 'debit', expand: 'none', hideZero: true },
        { kind: 'formula', key: 'net_profit', label: 'Net profit', formula: 'operating_profit - tax', format: 'amount', emphasis: true },
      ],
    },
  },
  balance_sheet: {
    name: 'Balance Sheet',
    description: 'Assets, liabilities and equity as at the report date vs the end of last fiscal year.',
    definition: {
      title: 'Balance Sheet',
      monthly: false,
      columns: [
        { kind: 'period', key: 'current', label: 'As at report date', period: { preset: 'all_to_date' } },
        { kind: 'period', key: 'previous', label: 'End of last FY', period: { preset: 'last_fy' } },
      ],
      rows: [
        { kind: 'accounts', key: 'assets', label: 'Assets', select: { types: ['asset'] }, measure: 'closing', sign: 'debit', expand: 'top', hideZero: true },
        { kind: 'accounts', key: 'liabilities', label: 'Liabilities', select: { types: ['liability'] }, measure: 'closing', sign: 'credit', expand: 'top', hideZero: true },
        { kind: 'accounts', key: 'equity', label: 'Equity', select: { types: ['equity'] }, measure: 'closing', sign: 'credit', expand: 'leaf', hideZero: true },
        { kind: 'accounts', key: 'unclosed_profit', label: 'Profit / loss not yet closed to equity', select: { types: ['income', 'expense'] }, measure: 'closing', sign: 'credit', expand: 'none', hideZero: false, drillTo: 'income_statement' },
        { kind: 'formula', key: 'total_le', label: 'Total liabilities and equity', formula: 'liabilities + equity + unclosed_profit', format: 'amount', emphasis: true },
        { kind: 'formula', key: 'difference', label: 'Difference (must be zero)', formula: 'assets - total_le', format: 'amount', emphasis: false },
      ],
    },
  },
};
