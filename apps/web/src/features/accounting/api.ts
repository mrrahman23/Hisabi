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
  ItemAccountRole,
  SaveItemAccountsInput,
  SaveReportInput,
  UnpostedStatus,
  SetupInput,
  UpdateAccountInput,
  UpdateBookSettingsInput,
  VoucherInput,
  AgeingBucket,
  PartySide,
  SavePartyAccountsInput,
  SaveTaxAccountsInput,
  TaxCodeInput,
  TaxKind,
  TaxRole,
  UpdateTaxCodeInput,
  SaveWithholdingAccountsInput,
  UpdateWithholdingCodeInput,
  WithholdingBase,
  WithholdingCodeInput,
  WithholdingKind,
} from '@erp/accounting-contracts';
import { useActivePlace } from '@/features/org/active-place';
import { api, apiDownload } from '@/lib/api';
import { useApiMutation } from '@/lib/query';

/* ---------- response shapes ---------- */
export interface BookBranch { id: string; code: string; name: string; isActive: boolean }
export interface Book {
  id: string; name: string; baseCurrency: string; fiscalYearStartMonth: number; timeZone: string; isDefault: boolean; today: string; settings: BookSettings;
  /** The company the book belongs to, and the branches of it this user may see (`allBranches`: every one). */
  companyId: string | null; companyName: string | null; branches: BookBranch[]; allBranches: boolean;
}
export interface Account {
  id: string; bookId: string; code: string; name: string; nameLocal: string | null; type: AccountType; subtype: AccountSubtype | null;
  parentId: string | null; isGroup: boolean; isActive: boolean; allowManualEntries: boolean; currency: string | null;
  balanceSetting: BalanceSetting; balanceLimit: string;
  path: string; depth: number; balance: string | null;
}
export interface Period { id: string; bookId: string; name: string; fiscalYear: string; startDate: string; endDate: string; status: 'open' | 'closed'; closedBy: string | null; closedAt: string | null }
export interface JournalHeader {
  id: string; bookId: string; branchId: string | null; number: string | null; journalType: JournalType; series: string | null; date: string; status: JournalStatus; memo: string;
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
  /** cash: cash & bank at the month end (today for the current month) */
  months: { month: string; from: string; to: string; income: string; expense: string; cash: string }[];
  /** Expense accounts over the same six months, largest first. */
  topExpenses: { accountId: string; code: string; name: string; amount: string }[];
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

/** Which book a place works in: its company's book, else the default one. */
export function pickBook(books: Book[] | undefined, companyId: string | null | undefined): Book | null | undefined {
  if (!books) return undefined;
  return (companyId ? books.find((b) => b.companyId === companyId) : undefined) ?? books.find((b) => b.isDefault) ?? books[0] ?? null;
}

/**
 * The book accounting pages show (the active company's, else the default) and the branch they are narrowed
 * to (the active branch, when this user may see it; otherwise every branch they may see). null book: not set up.
 */
export function useBook() {
  const q = useBooks();
  const { active } = useActivePlace();
  const book = pickBook(q.data, active?.companyId);
  const wanted = active?.type === 'branch' ? active.id : active?.type === 'location' ? active.branchId : null;
  const branch = book && wanted ? book.branches.find((b) => b.id === wanted) ?? null : null;
  return { ...q, book, branch };
}

/** Branch names by id, across the books this user sees (inter-branch lines may name a branch they can't see). */
export function useBranchNames() {
  const q = useBooks();
  return (id: string | null | undefined) => {
    if (!id) return null;
    for (const b of q.data ?? []) { const x = b.branches.find((y) => y.id === id); if (x) return x.name; }
    return 'another branch';
  };
}

/** Query parameters every accounting call carries: the book, and the branch reports and lists narrow to. */
export function useAcScope(): { bookId?: string; branchId?: string } {
  const { book, branch } = useBook();
  return { bookId: book?.id, branchId: branch?.id };
}
const bookOnly = (s: { bookId?: string }) => ({ bookId: s.bookId });

/** Settings arrive with the book (`book.settings`); saving refreshes every accounting query. */
export const useUpdateSettings = () => {
  const s = useAcScope();
  return useApiMutation((body: UpdateBookSettingsInput) => api<BookSettings>(`${base}/settings`, { method: 'PUT', body, query: bookOnly(s) }), { invalidate: ALL, success: 'Settings saved' });
};
export const useSetup = () =>
  useApiMutation((body: SetupInput) => api<{ bookId: string; accounts: number; fiscalYear: string }>(`${base}/setup`, { method: 'POST', body }), {
    invalidate: ALL,
    success: (r) => `Accounting is ready: ${r.accounts} accounts, fiscal year ${r.fiscalYear}`,
  });

/* ---------- accounts ---------- */
export const useAccounts = (p: { balancesAsOf?: string; includeInactive?: boolean } = {}) => {
  const s = useAcScope();
  return useQuery({
    queryKey: acKeys.accounts({ ...p, ...s }),
    queryFn: () => api<Account[]>(`${base}/accounts`, { query: { ...s, balancesAsOf: p.balancesAsOf, includeInactive: p.includeInactive ? 'true' : undefined } }),
    enabled: !!s.bookId,
    placeholderData: keepPreviousData,
  });
};
export const useCreateAccount = () => {
  const s = useAcScope();
  return useApiMutation((body: CreateAccountInput) => api<Account>(`${base}/accounts`, { method: 'POST', body, query: bookOnly(s) }), { invalidate: ALL, success: (a) => `Account ${a.code} created` });
};
export const useUpdateAccount = () =>
  useApiMutation(({ id, ...body }: UpdateAccountInput & { id: string }) => api<Account>(`${base}/accounts/${id}`, { method: 'PATCH', body }), { invalidate: ALL, success: 'Account saved' });
export const useDeleteAccount = () =>
  useApiMutation((id: string) => api<void>(`${base}/accounts/${id}`, { method: 'DELETE' }), { invalidate: ALL, success: 'Account deleted' });

/* ---------- periods ---------- */
export const usePeriods = () => {
  const s = useAcScope();
  return useQuery({ queryKey: [...acKeys.periods, s.bookId], queryFn: () => api<Period[]>(`${base}/periods`, { query: bookOnly(s) }), enabled: !!s.bookId });
};
export const usePeriodAction = () =>
  useApiMutation(({ id, action }: { id: string; action: 'close' | 'reopen' }) => api<Period>(`${base}/periods/${id}/${action}`, { method: 'POST' }), {
    invalidate: ALL,
    success: (p) => `${p.name} is now ${p.status}`,
  });
export const useGenerateYear = () => {
  const s = useAcScope();
  return useApiMutation((startYear: number) => api<{ fiscalYear: string }>(`${base}/periods/generate-year`, { method: 'POST', body: { startYear }, query: bookOnly(s) }), {
    invalidate: ALL,
    success: (r) => `Fiscal year ${r.fiscalYear} created`,
  });
};

/* ---------- journals ---------- */
export interface JournalFilters { status?: JournalStatus; journalType?: JournalType; series?: string; from?: string; to?: string; search?: string; accountId?: string; limit?: number; offset?: number }
export const useJournals = (f: JournalFilters) => {
  const s = useAcScope();
  return useQuery({
    queryKey: acKeys.journals({ ...f, ...s }),
    queryFn: () => api<{ total: number; items: JournalHeader[] }>(`${base}/journals`, { query: { ...f, ...s } }),
    enabled: !!s.bookId,
    placeholderData: keepPreviousData,
  });
};
export const useJournal = (id: string | undefined) =>
  useQuery({ queryKey: acKeys.journal(id ?? ''), queryFn: () => api<Journal>(`${base}/journals/${id}`), enabled: !!id });
/** New journals go to the shown book; the branch comes with the body (the entry form's branch). */
export const useCreateJournal = () => {
  const s = useAcScope();
  return useApiMutation((body: JournalInput) => api<Journal>(`${base}/journals`, { method: 'POST', body: { bookId: s.bookId, ...body } }), { invalidate: ALL, success: journalToast });
};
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
export const useCostCenters = (enabled = true) => {
  const s = useAcScope();
  return useQuery({ queryKey: ['accounting', 'cost-centers', s.bookId], queryFn: () => api<CostCenter[]>(`${base}/cost-centers`, { query: bookOnly(s) }), enabled: enabled && !!s.bookId, staleTime: 5 * 60_000 });
};
export const useCreateVoucher = () => {
  const s = useAcScope();
  return useApiMutation((body: VoucherInput) => api<Journal>(`${base}/vouchers`, { method: 'POST', body: { bookId: s.bookId, ...body } }), { invalidate: [...ALL, ['iam', 'approvals']] });
};

/* ---------- posting rules ---------- */
export const useRules = () => {
  const s = useAcScope();
  return useQuery({ queryKey: [...acKeys.rules, s.bookId], queryFn: () => api<PostingRule[]>(`${base}/posting-rules`, { query: bookOnly(s) }), enabled: !!s.bookId });
};
export const useCreateRule = () => {
  const s = useAcScope();
  return useApiMutation((body: CreatePostingRuleInput) => api<PostingRule>(`${base}/posting-rules`, { method: 'POST', body: { bookId: s.bookId, ...body } }), {
    invalidate: ALL,
    success: (r) => `Rule saved (version ${r.version})`,
  });
};
export const useTestRule = () => {
  const s = useAcScope();
  return useApiMutation(
    (body: { definition: PostingRuleDefinition; payload: Record<string, unknown> }) => api<RulePreview>(`${base}/posting-rules/test`, { method: 'POST', body: { bookId: s.bookId, ...body } }),
    { meta: { silent: true } },
  );
};

/* ---------- reports ---------- */
export interface ReportParams { asOf?: string; branchId?: string; costCenterId?: string }
export const useReportList = () => {
  const s = useAcScope();
  return useQuery({ queryKey: [...acKeys.reports, s.bookId], queryFn: () => api<ReportInfo[]>(`${base}/reports`, { query: bookOnly(s) }), enabled: !!s.bookId });
};
export const useReport = (code: string, p: ReportParams) => {
  const s = useAcScope();
  const q = { ...s, ...p };
  return useQuery({ queryKey: acKeys.report(code, q), queryFn: () => api<ReportResult>(`${base}/reports/${code}/run`, { query: { ...q } }), enabled: !!s.bookId, placeholderData: keepPreviousData });
};
export const useAdHocReport = (definition: ReportDefinition | null, p: ReportParams) => {
  const s = useAcScope();
  const q = { ...s, ...p };
  return useQuery({
    queryKey: acKeys.adhoc({ definition, ...q }),
    queryFn: () => api<ReportResult>(`${base}/reports/run`, { method: 'POST', body: { definition, ...q } }),
    enabled: !!definition && !!s.bookId,
    placeholderData: keepPreviousData,
    retry: false,
  });
};
export const useSaveReport = () => {
  const s = useAcScope();
  return useApiMutation((body: SaveReportInput) => api<{ id: string; code: string }>(`${base}/reports`, { method: 'PUT', body: { bookId: s.bookId, ...body } }), { invalidate: ALL, success: 'Report saved' });
};
export const useDeleteReport = () => {
  const s = useAcScope();
  return useApiMutation((code: string) => api<void>(`${base}/reports/${code}`, { method: 'DELETE', query: bookOnly(s) }), { invalidate: ALL, success: 'Report deleted' });
};
/** `scope` from useAcScope(): downloads are started from event handlers, outside hooks. */
export const downloadReportCsv = (code: string, p: ReportParams, scope: { bookId?: string; branchId?: string }) =>
  apiDownload(`${base}/reports/${code}/run`, { ...scope, ...p, format: 'csv' }, `${code}-${p.asOf ?? 'today'}.csv`);

export interface RpParams { from: string; to: string; mode: 'all' | 'cash' | 'bank'; accountIds?: string[]; costCenterId?: string | undefined }
const rpQuery = (p: RpParams) => ({ from: p.from, to: p.to, mode: p.mode, accountIds: p.accountIds?.join(',') || undefined, costCenterId: p.costCenterId || undefined });
export const useReceiptsPayments = (p: RpParams) => {
  const s = useAcScope();
  return useQuery({ queryKey: acKeys.rp({ ...p, ...s }), queryFn: () => api<ReceiptsPaymentsResult>(`${base}/reports/receipts-payments`, { query: { ...s, ...rpQuery(p) } }), enabled: !!s.bookId, placeholderData: keepPreviousData });
};
export const downloadReceiptsPaymentsCsv = (p: RpParams, view: RpView, scope: { bookId?: string; branchId?: string }) =>
  apiDownload(`${base}/reports/receipts-payments`, { ...scope, ...rpQuery(p), view, format: 'csv' }, `receipts-payments-${view}-${p.from}-${p.to}.csv`);

export const useTrialBalance = (p: { from?: string; to?: string; hierarchy?: boolean; select?: AccountSelector }) => {
  const sc = useAcScope();
  return useQuery({
    queryKey: acKeys.tb({ ...p, ...sc }),
    queryFn: () => {
      const s = p.select ?? {};
      return api<TrialBalance>(`${base}/reports/trial-balance`, {
        query: {
          ...sc, from: p.from, to: p.to, hierarchy: p.hierarchy ? 'true' : undefined,
          types: s.types?.join(','), subtypes: s.subtypes?.join(','), excludeSubtypes: s.excludeSubtypes?.join(','),
          accountIds: s.accountIds?.join(','), codeFrom: s.codeFrom, codeTo: s.codeTo,
        },
      });
    },
    enabled: !!sc.bookId,
    placeholderData: keepPreviousData,
  });
};
export const useLedger = (p: { accountId?: string; from?: string; to?: string }) => {
  const s = useAcScope();
  return useQuery({
    queryKey: acKeys.ledger({ ...p, ...s }),
    queryFn: () => api<Ledger>(`${base}/reports/ledger`, { query: { ...s, ...p } }),
    enabled: !!p.accountId && !!s.bookId,
    placeholderData: keepPreviousData,
  });
};
export const useDashboard = (enabled = true) => {
  const s = useAcScope();
  return useQuery({ queryKey: [...acKeys.dashboard, s], queryFn: () => api<Dashboard>(`${base}/reports/dashboard`, { query: s }), enabled: enabled && !!s.bookId });
};

/* ---------- stock postings from inventory ---------- */
export interface ItemAccountCell { accountGroupId: string | null; role: ItemAccountRole; accountId: string }
export interface UnpostedRow {
  id: string; eventId: string; source: string; topic: string; documentId: string; documentNumber: string | null; documentDate: string | null; companyId: string | null;
  error: string; attempts: number; status: UnpostedStatus; journalId: string | null; createdAt: string; updatedAt: string; resolvedAt: string | null; note: string | null;
  docType: string | null; what: string;
}
export const useItemAccounts = () => {
  const s = useAcScope();
  return useQuery({ queryKey: ['accounting', 'item-accounts', s.bookId], queryFn: () => api<{ bookId: string; cells: ItemAccountCell[] }>(`${base}/item-accounts`, { query: bookOnly(s) }), enabled: !!s.bookId });
};
export const useSaveItemAccounts = () =>
  useApiMutation((body: SaveItemAccountsInput) => api<{ bookId: string; cells: ItemAccountCell[] }>(`${base}/item-accounts`, { method: 'PUT', body }), { invalidate: ALL, success: 'Item accounts saved' });
export const useFillItemAccounts = () => {
  const s = useAcScope();
  return useApiMutation(() => api<{ bookId: string; cells: ItemAccountCell[] }>(`${base}/item-accounts/fill-defaults`, { method: 'POST', query: bookOnly(s) }), { invalidate: ALL, success: 'Standard accounts filled in' });
};
export const useUnposted = (p: { status?: UnpostedStatus; limit?: number; offset?: number } = {}, enabled = true) =>
  useQuery({
    queryKey: ['accounting', 'unposted', p],
    queryFn: () => api<{ total: number; items: UnpostedRow[] }>(`${base}/unposted`, { query: { ...p } }),
    placeholderData: keepPreviousData, enabled, refetchInterval: 30_000,
  });
export const useRetryUnposted = () =>
  useApiMutation((id: string) => api<{ id: string; ok: boolean; error?: string }>(`${base}/unposted/${id}/retry`, { method: 'POST' }), {
    invalidate: ALL,
  });
export const useRetryAllUnposted = () =>
  useApiMutation(() => api<{ tried: number; posted: number; stillOpen: number }>(`${base}/unposted/retry`, { method: 'POST' }), {
    invalidate: ALL, success: (r) => `${r.posted} of ${r.tried} booked${r.stillOpen ? ` · ${r.stillOpen} still waiting` : ''}`,
  });
export const useDismissUnposted = () =>
  useApiMutation(({ id, note }: { id: string; note: string }) => api(`${base}/unposted/${id}/dismiss`, { method: 'POST', body: { note } }), { invalidate: ALL, success: 'Dismissed' });

/* ---------- customers & suppliers in the books ---------- */
export interface PartyAccountCell { kind: PartySide; groupId: string | null; accountId: string }
export interface PartyAccountsGrid { bookId: string; groups: { id: string; code: string; name: string; kind: PartySide; sort: number; isActive: boolean }[]; cells: PartyAccountCell[] }
export interface PartyBalanceRow {
  partyId: string; code: string; name: string; isActive: boolean; groupId: string | null; groupName: string | null;
  creditDays: number; creditLimit: string | null; overLimit: boolean; debit: string; credit: string; balance: string;
  ageing: Record<AgeingBucket, string>; lastDate: string | null;
}
export interface PartyBalances { bookId: string; kind: PartySide; asOf: string; currency: string; rows: PartyBalanceRow[]; totals: { balance: string; ageing: Record<AgeingBucket, string> } }
export interface PartyStatement {
  party: { id: string; code: string; name: string; isCustomer: boolean; isSupplier: boolean; creditDays: number; creditLimit: string | null };
  bookId: string; currency: string; from: string; to: string; balanceSide: 'debit' | 'credit';
  openingBalance: string; totalDebit: string; totalCredit: string; closingBalance: string; truncated: boolean;
  entries: { journalId: string; number: string; date: string; journalType: string; memo: string; reference: string | null; status: JournalStatus; accountCode: string; accountName: string; description: string | null; branchId: string | null; debit: string; credit: string; balance: string }[];
}

export const usePartyAccounts = () => {
  const s = useAcScope();
  return useQuery({ queryKey: ['accounting', 'party-accounts', s.bookId], queryFn: () => api<PartyAccountsGrid>(`${base}/party-accounts`, { query: bookOnly(s) }), enabled: !!s.bookId });
};
export const useSavePartyAccounts = () =>
  useApiMutation((body: SavePartyAccountsInput) => api<PartyAccountsGrid>(`${base}/party-accounts`, { method: 'PUT', body }), { invalidate: ALL, success: 'Control accounts saved' });
export const useFillPartyAccounts = () => {
  const s = useAcScope();
  return useApiMutation(() => api<PartyAccountsGrid>(`${base}/party-accounts/fill-defaults`, { method: 'POST', query: bookOnly(s) }), { invalidate: ALL, success: 'Standard accounts filled in' });
};
export const usePartyBalances = (p: { kind: PartySide; groupId?: string; partyId?: string; asOf?: string; all?: boolean; search?: string }, enabled = true) => {
  const s = useAcScope();
  return useQuery({
    queryKey: ['accounting', 'party-balances', p, s],
    queryFn: () => api<PartyBalances>(`${base}/party-balances`, { query: { ...s, kind: p.kind, groupId: p.groupId, partyId: p.partyId, asOf: p.asOf, all: p.all ? 'true' : undefined, search: p.search } }),
    enabled: enabled && !!s.bookId,
    placeholderData: keepPreviousData,
  });
};
export const usePartyStatement = (partyId: string | undefined, p: { from?: string; to?: string }, enabled = true) => {
  const s = useAcScope();
  return useQuery({
    queryKey: ['accounting', 'party-statement', partyId, p, s],
    queryFn: () => api<PartyStatement>(`${base}/parties/${partyId}/statement`, { query: { ...s, ...p } }),
    enabled: enabled && !!partyId && !!s.bookId,
    placeholderData: keepPreviousData,
  });
};

/* ---------- withholding (VDS, TDS) ---------- */
export interface WithholdingCode { id: string; code: string; name: string; kind: WithholdingKind; rate: string; base: WithholdingBase; section: string | null; description: string | null; sort: number; isActive: boolean }
export interface WithholdingAccountCell { codeId: string | null; kind: WithholdingKind; accountId: string }
export const useWithholdingCodes = () => useQuery({ queryKey: ['accounting', 'withholding-codes'], queryFn: () => api<WithholdingCode[]>(`${base}/withholding-codes`), staleTime: 5 * 60_000 });
export const useCreateWithholdingCode = () =>
  useApiMutation((body: WithholdingCodeInput) => api<WithholdingCode>(`${base}/withholding-codes`, { method: 'POST', body }), { invalidate: ALL, success: (t) => `${t.code} added` });
export const useUpdateWithholdingCode = () =>
  useApiMutation(({ id, ...body }: UpdateWithholdingCodeInput & { id: string }) => api<WithholdingCode>(`${base}/withholding-codes/${id}`, { method: 'PATCH', body }), { invalidate: ALL, success: (t) => `${t.code} saved` });
export const useWithholdingAccounts = () => {
  const s = useAcScope();
  return useQuery({ queryKey: ['accounting', 'withholding-accounts', s.bookId], queryFn: () => api<{ bookId: string; cells: WithholdingAccountCell[] }>(`${base}/withholding-codes/accounts`, { query: bookOnly(s) }), enabled: !!s.bookId });
};
export const useSaveWithholdingAccounts = () =>
  useApiMutation((body: SaveWithholdingAccountsInput) => api<{ bookId: string; cells: WithholdingAccountCell[] }>(`${base}/withholding-codes/accounts`, { method: 'PUT', body }), { invalidate: ALL, success: 'Withholding accounts saved' });

/* ---------- VAT codes ---------- */
export interface TaxCode { id: string; code: string; name: string; kind: TaxKind; rate: string; description: string | null; sort: number; isActive: boolean }
export interface TaxAccountCell { taxCodeId: string | null; role: TaxRole; accountId: string }
export const useTaxCodes = () => useQuery({ queryKey: ['accounting', 'tax-codes'], queryFn: () => api<TaxCode[]>(`${base}/tax-codes`), staleTime: 5 * 60_000 });
export const useCreateTaxCode = () =>
  useApiMutation((body: TaxCodeInput) => api<TaxCode>(`${base}/tax-codes`, { method: 'POST', body }), { invalidate: ALL, success: (t) => `${t.code} added` });
export const useUpdateTaxCode = () =>
  useApiMutation(({ id, ...body }: UpdateTaxCodeInput & { id: string }) => api<TaxCode>(`${base}/tax-codes/${id}`, { method: 'PATCH', body }), { invalidate: ALL, success: (t) => `${t.code} saved` });
export const useTaxAccounts = () => {
  const s = useAcScope();
  return useQuery({ queryKey: ['accounting', 'tax-accounts', s.bookId], queryFn: () => api<{ bookId: string; cells: TaxAccountCell[] }>(`${base}/tax-codes/accounts`, { query: bookOnly(s) }), enabled: !!s.bookId });
};
export const useSaveTaxAccounts = () =>
  useApiMutation((body: SaveTaxAccountsInput) => api<{ bookId: string; cells: TaxAccountCell[] }>(`${base}/tax-codes/accounts`, { method: 'PUT', body }), { invalidate: ALL, success: 'VAT accounts saved' });
export const useFillTaxAccounts = () => {
  const s = useAcScope();
  return useApiMutation(() => api<{ bookId: string; cells: TaxAccountCell[] }>(`${base}/tax-codes/accounts/fill-defaults`, { method: 'POST', query: bookOnly(s) }), { invalidate: ALL, success: 'Standard VAT accounts filled in' });
};
