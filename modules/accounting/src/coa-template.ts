import type { AccountSubtype, AccountType } from '@erp/accounting-contracts';

export interface TemplateAccount {
  code: string;
  name: string;
  type: AccountType;
  subtype?: AccountSubtype;
  group?: boolean;
  parent?: string;
}

/** A general-purpose chart of accounts, suitable for trading and service businesses in Bangladesh/KSA. */
/** Accounts the standard chart prefills in book settings (vouchers). */
export const STANDARD_DEFAULTS = { cashAccountId: '1110', bankAccountId: '1121', discountReceivedAccountId: '4400', discountAllowedAccountId: '5280' } as const;

export const STANDARD_COA: TemplateAccount[] = [
  { code: '1000', name: 'Assets', type: 'asset', group: true },
  { code: '1100', name: 'Current Assets', type: 'asset', group: true, parent: '1000' },
  { code: '1110', name: 'Cash in Hand', type: 'asset', subtype: 'cash', parent: '1100' },
  { code: '1120', name: 'Bank Accounts', type: 'asset', group: true, parent: '1100' },
  { code: '1121', name: 'Bank - Main Account', type: 'asset', subtype: 'bank', parent: '1120' },
  { code: '1130', name: 'Accounts Receivable', type: 'asset', subtype: 'receivable', parent: '1100' },
  { code: '1140', name: 'Inventory', type: 'asset', subtype: 'inventory', parent: '1100' },
  { code: '1150', name: 'Advances, Deposits & Prepayments', type: 'asset', parent: '1100' },
  { code: '1160', name: 'VAT Current Account (Input VAT)', type: 'asset', subtype: 'tax_receivable', parent: '1100' },
  { code: '1170', name: 'Advance Income Tax (AIT)', type: 'asset', subtype: 'tax_receivable', parent: '1100' },
  { code: '1200', name: 'Non-current Assets', type: 'asset', group: true, parent: '1000' },
  { code: '1210', name: 'Property, Plant & Equipment', type: 'asset', subtype: 'fixed_asset', parent: '1200' },
  { code: '1220', name: 'Accumulated Depreciation', type: 'asset', subtype: 'accumulated_depreciation', parent: '1200' },

  { code: '2000', name: 'Liabilities', type: 'liability', group: true },
  { code: '2100', name: 'Current Liabilities', type: 'liability', group: true, parent: '2000' },
  { code: '2110', name: 'Accounts Payable', type: 'liability', subtype: 'payable', parent: '2100' },
  { code: '2120', name: 'VAT Payable (Output VAT)', type: 'liability', subtype: 'tax_payable', parent: '2100' },
  { code: '2130', name: 'TDS / VDS Payable', type: 'liability', subtype: 'tax_payable', parent: '2100' },
  { code: '2140', name: 'Accrued Expenses', type: 'liability', parent: '2100' },
  { code: '2150', name: 'Salaries Payable', type: 'liability', parent: '2100' },
  { code: '2200', name: 'Non-current Liabilities', type: 'liability', group: true, parent: '2000' },
  { code: '2210', name: 'Long-term Loans', type: 'liability', parent: '2200' },

  { code: '3000', name: 'Equity', type: 'equity', group: true },
  { code: '3100', name: "Owner's Capital", type: 'equity', parent: '3000' },
  { code: '3200', name: 'Retained Earnings', type: 'equity', subtype: 'retained_earnings', parent: '3000' },
  { code: '3300', name: 'Drawings', type: 'equity', parent: '3000' },

  { code: '4000', name: 'Income', type: 'income', group: true },
  { code: '4100', name: 'Sales Revenue', type: 'income', parent: '4000' },
  { code: '4200', name: 'Sales Returns & Discounts', type: 'income', parent: '4000' },
  { code: '4300', name: 'Service Revenue', type: 'income', parent: '4000' },
  { code: '4400', name: 'Discount Received', type: 'income', parent: '4000' },
  { code: '4900', name: 'Other Income', type: 'income', parent: '4000' },

  { code: '5000', name: 'Expenses', type: 'expense', group: true },
  { code: '5100', name: 'Cost of Goods Sold', type: 'expense', subtype: 'cost_of_sales', parent: '5000' },
  { code: '5200', name: 'Operating Expenses', type: 'expense', group: true, parent: '5000' },
  { code: '5210', name: 'Salaries & Wages', type: 'expense', parent: '5200' },
  { code: '5220', name: 'Rent', type: 'expense', parent: '5200' },
  { code: '5230', name: 'Utilities', type: 'expense', parent: '5200' },
  { code: '5240', name: 'Depreciation Expense', type: 'expense', subtype: 'depreciation', parent: '5200' },
  { code: '5250', name: 'Office & Administrative Expenses', type: 'expense', parent: '5200' },
  { code: '5260', name: 'Selling & Distribution Expenses', type: 'expense', parent: '5200' },
  { code: '5270', name: 'Bank Charges', type: 'expense', parent: '5200' },
  { code: '5280', name: 'Discount Allowed', type: 'expense', parent: '5200' },
  { code: '5300', name: 'Finance Costs', type: 'expense', parent: '5000' },
  { code: '5400', name: 'Income Tax Expense', type: 'expense', subtype: 'income_tax', parent: '5000' },
];
