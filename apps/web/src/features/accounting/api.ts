import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type {
  BalanceSetting,
  AccountSelector,
  AccountSubtype,
  AccountType,
  BookSettings,
  CreateAccountInput,
  CreatePostingRuleInput,
  JournalInput,
  JournalStatus,
  JournalType,
  PostingRuleDefinition,
  ReceiptsPaymentsResult,
  RpView,
  ReportDefinition,
  ReportResult,
  SaveReportInput,
  SetupInput,
  UpdateAccountInput,
  UpdateBookSettingsInput,
  VoucherInput,
} from '@erp/accounting-contracts';
import { api, apiDownload } from '@/lib/api';
import { useApiMutation } from '@/lib/query';

/* ---------- response shapes ---------- */
export interface Book { id: string; name: string; baseCurrency: string; fiscalYearStartMonth: number; timeZone: string; isDefault: boolean; today: string; settings: BookSettings }
export interface Account {
  id: string; bookId: string; code: string; name: string; nameLocal: string | null; type: AccountType; subtype: AccountSubtype | null;
  parentId: string | null; isGroup: boolean; isActive: boolean; allowManualEntries: boolean; currency: string | null;
  balanceSetting: BalanceSetting; balanceLimit: string;
  path: string; depth: number; balance: string | null;
}
export interface Period { id: string; bookId: string; name: string; fiscalYear: string; startDate: string; endDate: string; status: 'open' | 'closed'; closedBy: string | null; closedAt: string | null }
export interface JournalHeader {
  id: string; bookId: string; number: string | null; journalType: JournalType; series: string | null; date: string; status: JournalStatus; memo: string;
  reference: string | null; currency: string; total: string; sourceModule: string | null; sourceType: string | null; sourceId: string | null;
  externalSystem: string | null; externalId: string | null; approvalRequestId: string | null; reversalOf: string | null; reversedBy: string | null;
  createdBy: string; createdAt: string; postedBy: string | null; postedAt: string | null;
}
export interface JournalLine {
  id: string; lineNo: number; accountId: string; accountCode: string; accountName: string; debit: string; credit: string;
  description: string | null; costCenterId: string | null; costCenterCode: string | null; branchId: string | null; partyId: string | null;
}
export interface Journal extends JournalHeader { totalDebit: string; totalCredit: string; lines: JournalLine[] }
export interface PostingRule { id: string; bookId: string; eventType: string; name: string; version: number; definition: PostingRuleDefinition; isActive: boolean; createdAt: string }
export interface RulePreview { journalType: string; date: string; memo: string; reference: string | null; lines: { accountId: string; accountCode?: string; accountName?: string; debit: string; credit: string; description: string | null }[] }
export interface ReportInfo { id: string | null; code: string; name: string; description: string; system: boolean; definition: ReportDefinition }
export interface TrialBalanceRow {
  accountId: string; code: string; name: string; type: AccountType; isGroup: boolean; level: number;
  openingDebit: string; openingCredit: string; debit: string; credit: string; closingDebit: string; closingCredit: string;
}
export interface TrialBalance {
  currency: string; from: string; to: string; rows: TrialBalanceRow[]; balanced: boolean;
  totals: { openingDebit: string; openingCredit: string; debit: string; credit: string; closingDebit: string; closingCredit: string };
}
export interface LedgerEntry {
  journalId: string; number: string; date: string; journalType: string; memo: string; reference: string | null; status: string;
  accountCode: string; accountName: string; description: string | null; debit: string; credit: string; balance: string;
}
export interface Ledger {
  account: { id: string; code: string; name: string; type: AccountType; isGroup: boolean };
  currency: string; from: string; to: string; openingBalance: string; totalDebit: string; totalCredit: string; closingBalance: string;
  entries: LedgerEntry[]; truncated: boolean;
}
export interface Dashboard {
  currency: string; asOf: string; cashAndBank: string; receivables: string; payables: string;
  months: { month: string; from: string; to: string; income: string; expense: string }[];
}
export type { ReportResult };

/* ---------- query keys: ['accounting', resource, params?] ---------- */
export const acKeys = {
  all: ['accounting'] as const,
  books: ['accounting', 'books'] as const,
  accounts: (p: object) => ['accounting', 'accounts', p] as const,
  periods: ['accounting', 'periods'] as const,
  journals: (p: object) => ['accounting', 'journals', p] as const,
  journal: (id: string) => ['accounting', 'journals', id] as const,
  rules: ['accounting', 'posting-rules'] as const,
  reports: ['accounting', 'reports'] as const,
  report: (code: string, p: object) => ['accounting', 'reports', code, p] as const,
  adhoc: (p: object) => ['accounting', 'reports', 'adhoc', p] as const,
  tb: (p: object) => ['accounting', 'trial-balance', p] as const,
  ledger: (p: object) => ['accounting', 'ledger', p] as const,
  dashboard: ['accounting', 'dashboard'] as const,
  rp: (p: object) => ['accounting', 'receipts-payments', p] as const,
};
const ALL = [acKeys.all] as const;
const base = '/v1/accounting';

/* ---------- books & setup ---------- */
export const useBooks = () => useQuery({ queryKey: acKeys.books, queryFn: () => api<Book[]>(`${base}/books`), staleTime: 5 * 60_000 });
/** The default book, or null when accounting has not been set up yet. */
export function useBook() {
  const q = useBooks();
  return { ...q, book: q.data ? (q.data.find((b) => b.isDefault) ?? q.data[0] ?? null) : undefined };
}
/** Settings arrive with the book (`book.settings`); saving refreshes every accounting query. */
export const useUpdateSettings = () =>
  useApiMutation((body: UpdateBookSettingsInput) => api<BookSettings>(`${base}/settings`, { method: 'PUT', body }), { invalidate: ALL, success: 'Settings saved' });
export const useSetup = () =>
  useApiMutation((body: SetupInput) => api<{ bookId: string; accounts: number; fiscalYear: string }>(`${base}/setup`, { method: 'POST', body }), {
    invalidate: ALL,
    success: (r) => `Accounting is ready: ${r.accounts} accounts, fiscal year ${r.fiscalYear}`,
  });

/* ---------- accounts ---------- */
export const useAccounts = (p: { balancesAsOf?: string; includeInactive?: boolean } = {}) =>
  useQuery({
    queryKey: acKeys.accounts(p),
    queryFn: () => api<Account[]>(`${base}/accounts`, { query: { balancesAsOf: p.balancesAsOf, includeInactive: p.includeInactive ? 'true' : undefined } }),
    placeholderData: keepPreviousData,
  });
export const useCreateAccount = () =>
  useApiMutation((body: CreateAccountInput) => api<Account>(`${base}/accounts`, { method: 'POST', body }), { invalidate: ALL, success: (a) => `Account ${a.code} created` });
export const useUpdateAccount = () =>
  useApiMutation(({ id, ...body }: UpdateAccountInput & { id: string }) => api<Account>(`${base}/accounts/${id}`, { method: 'PATCH', body }), { invalidate: ALL, success: 'Account saved' });
export const useDeleteAccount = () =>
  useApiMutation((id: string) => api<void>(`${base}/accounts/${id}`, { method: 'DELETE' }), { invalidate: ALL, success: 'Account deleted' });

/* ---------- periods ---------- */
export const usePeriods = () => useQuery({ queryKey: acKeys.periods, queryFn: () => api<Period[]>(`${base}/periods`) });
export const usePeriodAction = () =>
  useApiMutation(({ id, action }: { id: string; action: 'close' | 'reopen' }) => api<Period>(`${base}/periods/${id}/${action}`, { method: 'POST' }), {
    invalidate: ALL,
    success: (p) => `${p.name} is now ${p.status}`,
  });
export const useGenerateYear = () =>
  useApiMutation((startYear: number) => api<{ fiscalYear: string }>(`${base}/periods/generate-year`, { method: 'POST', body: { startYear } }), {
    invalidate: ALL,
    success: (r) => `Fiscal year ${r.fiscalYear} created`,
  });

/* ---------- journals ---------- */
export interface JournalFilters { status?: JournalStatus; journalType?: JournalType; series?: string; from?: string; to?: string; search?: string; accountId?: string; limit?: number; offset?: number }
export const useJournals = (f: JournalFilters) =>
  useQuery({
    queryKey: acKeys.journals(f),
    queryFn: () => api<{ total: number; items: JournalHeader[] }>(`${base}/journals`, { query: { ...f } }),
    placeholderData: keepPreviousData,
  });
export const useJournal = (id: string | undefined) =>
  useQuery({ queryKey: acKeys.journal(id ?? ''), queryFn: () => api<Journal>(`${base}/journals/${id}`), enabled: !!id });
export const useCreateJournal = () =>
  useApiMutation((body: JournalInput) => api<Journal>(`${base}/journals`, { method: 'POST', body }), { invalidate: ALL, success: journalToast });
export const useUpdateJournal = (id: string) =>
  useApiMutation((body: Omit<JournalInput, 'post' | 'bookId' | 'externalSystem' | 'externalId'>) => api<Journal>(`${base}/journals/${id}`, { method: 'PATCH', body }), {
    invalidate: ALL,
    success: 'Draft saved',
  });
export const usePostJournal = () =>
  useApiMutation((id: string) => api<Journal>(`${base}/journals/${id}/post`, { method: 'POST' }), { invalidate: [...ALL, ['iam', 'approvals']], success: journalToast });
export const useReverseJournal = () =>
  useApiMutation(({ id, date, memo }: { id: string; date?: string; memo?: string }) => api<Journal>(`${base}/journals/${id}/reverse`, { method: 'POST', body: { date, memo } }), {
    invalidate: ALL,
    success: (j) => `Reversed by ${j.number}`,
  });
export const useDeleteJournal = () =>
  useApiMutation((id: string) => api<void>(`${base}/journals/${id}`, { method: 'DELETE' }), { invalidate: ALL, success: 'Draft deleted' });

function journalToast(j: Journal) {
  if (j.status === 'posted') return `Posted as ${j.number}`;
  if (j.status === 'pending_approval') return 'Sent for approval';
  return 'Saved as draft';
}

/* ---------- vouchers & cost centres ---------- */
export interface CostCenter { id: string; code: string; name: string; parentId: string | null; isActive: boolean }
export const useCostCenters = (enabled = true) =>
  useQuery({ queryKey: ['accounting', 'cost-centers'], queryFn: () => api<CostCenter[]>(`${base}/cost-centers`), enabled, staleTime: 5 * 60_000 });
export const useCreateVoucher = () =>
  useApiMutation((body: VoucherInput) => api<Journal>(`${base}/vouchers`, { method: 'POST', body }), { invalidate: [...ALL, ['iam', 'approvals']] });

/* ---------- posting rules ---------- */
export const useRules = () => useQuery({ queryKey: acKeys.rules, queryFn: () => api<PostingRule[]>(`${base}/posting-rules`) });
export const useCreateRule = () =>
  useApiMutation((body: CreatePostingRuleInput) => api<PostingRule>(`${base}/posting-rules`, { method: 'POST', body }), {
    invalidate: ALL,
    success: (r) => `Rule saved (version ${r.version})`,
  });
export const useTestRule = () =>
  useApiMutation(
    (body: { definition: PostingRuleDefinition; payload: Record<string, unknown> }) => api<RulePreview>(`${base}/posting-rules/test`, { method: 'POST', body }),
    { meta: { silent: true } },
  );

/* ---------- reports ---------- */
export interface ReportParams { asOf?: string; branchId?: string; costCenterId?: string }
export const useReportList = () => useQuery({ queryKey: acKeys.reports, queryFn: () => api<ReportInfo[]>(`${base}/reports`) });
export const useReport = (code: string, p: ReportParams) =>
  useQuery({ queryKey: acKeys.report(code, p), queryFn: () => api<ReportResult>(`${base}/reports/${code}/run`, { query: { ...p } }), placeholderData: keepPreviousData });
export const useAdHocReport = (definition: ReportDefinition | null, p: ReportParams) =>
  useQuery({
    queryKey: acKeys.adhoc({ definition, ...p }),
    queryFn: () => api<ReportResult>(`${base}/reports/run`, { method: 'POST', body: { definition, ...p } }),
    enabled: !!definition,
    placeholderData: keepPreviousData,
    retry: false,
  });
export const useSaveReport = () =>
  useApiMutation((body: SaveReportInput) => api<{ id: string; code: string }>(`${base}/reports`, { method: 'PUT', body }), { invalidate: ALL, success: 'Report saved' });
export const useDeleteReport = () =>
  useApiMutation((code: string) => api<void>(`${base}/reports/${code}`, { method: 'DELETE' }), { invalidate: ALL, success: 'Report deleted' });
export const downloadReportCsv = (code: string, p: ReportParams) =>
  apiDownload(`${base}/reports/${code}/run`, { ...p, format: 'csv' }, `${code}-${p.asOf ?? 'today'}.csv`);

export interface RpParams { from: string; to: string; mode: 'all' | 'cash' | 'bank'; accountIds?: string[]; costCenterId?: string | undefined }
const rpQuery = (p: RpParams) => ({ from: p.from, to: p.to, mode: p.mode, accountIds: p.accountIds?.join(',') || undefined, costCenterId: p.costCenterId || undefined });
export const useReceiptsPayments = (p: RpParams) =>
  useQuery({ queryKey: acKeys.rp(p), queryFn: () => api<ReceiptsPaymentsResult>(`${base}/reports/receipts-payments`, { query: rpQuery(p) }), placeholderData: keepPreviousData });
export const downloadReceiptsPaymentsCsv = (p: RpParams, view: RpView) =>
  apiDownload(`${base}/reports/receipts-payments`, { ...rpQuery(p), view, format: 'csv' }, `receipts-payments-${view}-${p.from}-${p.to}.csv`);

export const useTrialBalance = (p: { from?: string; to?: string; hierarchy?: boolean; select?: AccountSelector }) =>
  useQuery({
    queryKey: acKeys.tb(p),
    queryFn: () => {
      const s = p.select ?? {};
      return api<TrialBalance>(`${base}/reports/trial-balance`, {
        query: {
          from: p.from, to: p.to, hierarchy: p.hierarchy ? 'true' : undefined,
          types: s.types?.join(','), subtypes: s.subtypes?.join(','), excludeSubtypes: s.excludeSubtypes?.join(','),
          accountIds: s.accountIds?.join(','), codeFrom: s.codeFrom, codeTo: s.codeTo,
        },
      });
    },
    placeholderData: keepPreviousData,
  });
export const useLedger = (p: { accountId?: string; from?: string; to?: string }) =>
  useQuery({
    queryKey: acKeys.ledger(p),
    queryFn: () => api<Ledger>(`${base}/reports/ledger`, { query: { ...p } }),
    enabled: !!p.accountId,
    placeholderData: keepPreviousData,
  });
export const useDashboard = (enabled = true) =>
  useQuery({ queryKey: acKeys.dashboard, queryFn: () => api<Dashboard>(`${base}/reports/dashboard`), enabled });
