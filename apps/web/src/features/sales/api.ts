import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { PaymentKind, PaymentMethod, CashReason, RegisterInput, UpdateRegisterInput } from '@erp/sales-contracts';
import { api } from '@/lib/api';
import { useApiMutation } from '@/lib/query';

const base = '/v1/sales';

export interface Register {
  id: string; code: string; name: string; warehouseId: string; warehouseName: string; branchId: string | null; companyId: string | null;
  pricesIncludeVat: boolean; cashAccountId: string | null; paymentMethods: PaymentMethod[]; cashReasons: CashReason[];
  roundTo: string; serviceChargePct: string; maxDiscountPct: string; receiptHeader: string | null; receiptFooter: string | null; categoryIds: string[]; isActive: boolean;
}
export interface RegisterRow extends Register { canUse: boolean; openShift: { id: string; number: string; openedAt: string } | null }

export interface CatalogItem {
  id: string; code: string; name: string; categoryId: string | null; accountGroupId: string | null; stockMode: string; tracking: string; hasExpiry: boolean;
  salePrice: string | null; vatCode: string | null; barcode: string | null; barcodes: { barcode: string; unitId: string | null; qty: string | null }[];
  baseUnitId: string; baseUnitCode: string; salesUnitId: string | null; units: { unitId: string; code: string; factor: string }[];
  hasVariants: boolean; variantOptions: { name: string; values: string[] }[] | null; parentId: string | null; variantValues: Record<string, string> | null; variantLabel: string | null;
  onHand: string | null; saleMode: string;
}
export interface Bootstrap {
  register: Register;
  catalog: { warehouseId: string; categories: { id: string; parentId: string | null; name: string; color: string | null; icon: string | null; sort: number }[]; items: CatalogItem[]; at: string };
  taxCodes: { code: string; name: string; rate: string; isActive: boolean }[];
  openShift: { id: string; number: string; openedBy: string; openedAt: string; openingFloat: string; businessDate: string } | null;
  serverTime: string;
}

export interface SaleRow {
  id: string; number: string; kind: 'sale' | 'return'; returnOfId: string | null; registerId: string; registerCode: string; shiftId: string; soldAt: string; businessDate: string;
  partyId: string | null; customerName: string | null; customerPhone: string | null; pricesIncludeVat: boolean;
  gross: string; discount: string; serviceCharge: string; net: string; vat: string; total: string; rounding: string; due: string; paid: string; change: string;
  notes: string | null; cashierId: string; stockStatus: 'pending' | 'posted' | 'failed' | 'none'; stockDocId: string | null; stockDocNumber: string | null; stockError: string | null;
}
export interface SaleLine {
  id: string; lineNo: number; itemId: string; itemCode: string; itemName: string; unitId: string; unitCode: string; qty: string; price: string; discount: string; billDiscount: string;
  vatCode: string | null; vatRate: string; net: string; vat: string; total: string; serials: string[]; note: string | null; returnedQty: string;
}
export interface SaleDetail extends SaleRow {
  registerName: string; shiftNumber: string; returnOfNumber: string | null; receiptHeader: string | null; receiptFooter: string | null;
  lines: SaleLine[];
  payments: { method: string; label: string; kind: PaymentKind; amount: string; reference: string | null }[];
  returns: { id: string; number: string; due: string; soldAt: string }[];
}

export interface ShiftRow {
  id: string; number: string; status: 'open' | 'closed'; registerId: string; registerCode: string; registerName: string; openedBy: string; openedAt: string; closedAt: string | null;
  openDate: string; closeDate: string | null; sales: number; amount: string; expectedCash: string | null; countedCash: string | null; variance: string | null;
}
export interface ShiftReport {
  shiftId: string; number: string; registerCode: string; registerName: string; openedAt: string; closedAt: string | null; openingFloat: string;
  sales: { count: number; total: string }; returns: { count: number; total: string };
  gross: string; discount: string; serviceCharge: string; net: string; vat: string; total: string; rounding: string; due: string;
  byMethod: { method: string; label: string; kind: PaymentKind; amount: string; count: number }[];
  byGroup: { accountGroupId: string | null; net: string }[];
  byVat: { vatCode: string | null; rate: string; net: string; vat: string }[];
  receivables: { partyId: string; amount: string }[];
  items: { itemId: string; code: string; name: string; unitCode: string; qty: string; total: string }[];
  cashMoves: { id: string; direction: 'in' | 'out'; amount: string; reason: string; note: string | null; at: string }[];
  cash: { float: string; takings: string; in: string; out: string; expected: string; counted: string | null; variance: string | null };
  stockProblems: number;
}
export interface ShiftDetail { id: string; number: string; status: 'open' | 'closed'; openDate: string; closeDate: string | null; notes: string | null; report: ShiftReport }
export interface RejectedOp { id: string; opId: string; type: string; payload: Record<string, unknown>; error: string; deviceId: string; userId: string; createdAt: string }

export const salesKeys = {
  all: ['sales'] as const,
  registers: ['sales', 'registers'] as const,
  sales: (q: object) => ['sales', 'list', q] as const,
  sale: (id: string) => ['sales', 'sale', id] as const,
  shifts: (q: object) => ['sales', 'shifts', q] as const,
  shift: (id: string) => ['sales', 'shift', id] as const,
  rejected: ['sales', 'rejected'] as const,
};

export const useRegisters = () => useQuery({ queryKey: salesKeys.registers, queryFn: () => api<RegisterRow[]>(`${base}/registers`) });
export const useCreateRegister = () => useApiMutation((b: RegisterInput) => api<Register>(`${base}/registers`, { method: 'POST', body: b }), { invalidate: [salesKeys.registers], success: (r) => `Register ${r.code} added` });
export const useUpdateRegister = () => useApiMutation(({ id, ...b }: UpdateRegisterInput & { id: string }) => api<Register>(`${base}/registers/${id}`, { method: 'PATCH', body: b }), { invalidate: [salesKeys.registers], success: 'Register saved' });

export interface SaleQuery { registerId?: string; shiftId?: string; from?: string; to?: string; kind?: string; search?: string; stock?: string; limit?: number; offset?: number }
export const useSales = (q: SaleQuery) => useQuery({ queryKey: salesKeys.sales(q), queryFn: () => api<{ total: number; amount: string; rows: SaleRow[] }>(`${base}/sales`, { query: { ...q } }) });
export const useSale = (id: string | undefined) => useQuery({ queryKey: salesKeys.sale(id ?? ''), queryFn: () => api<SaleDetail>(`${base}/sales/${id}`), enabled: !!id });
export const useRetryStock = () => useApiMutation((id: string) => api<SaleDetail>(`${base}/sales/${id}/retry-stock`, { method: 'POST' }), { invalidate: [salesKeys.all], success: (s) => (s.stockStatus === 'posted' ? `Stock for ${s.number} taken out` : `Still short: ${s.stockError ?? ''}`) });

export interface SalesAnalytics {
  from: string; to: string; prevFrom: string; prevTo: string;
  totals: { revenue: string; prevRevenue: string; sales: number; prevSales: number; average: string; prevAverage: string; returns: string; returnCount: number };
  days: { date: string; amount: string; sales: number; prevDate: string; prevAmount: string; prevSales: number }[];
  registers: { registerId: string; code: string; name: string; amount: string; sales: number }[];
  items: { itemId: string; code: string; name: string; unitCode: string; qty: string; amount: string }[];
  /** Sales per clock hour (UTC instants), to be placed in the browser's time zone. */
  hours: { hour: string; sales: number }[];
  customers: { partyId: string | null; name: string; phone: string | null; amount: string; sales: number; last: string }[];
}
export const useSalesAnalytics = (q: { from: string; to: string; registerId?: string }, enabled = true) =>
  useQuery({ queryKey: [...salesKeys.all, 'analytics', q], queryFn: () => api<SalesAnalytics>(`${base}/analytics`, { query: { ...q } }), placeholderData: keepPreviousData, enabled });
export const useSalesGoal = (month: string, enabled = true) =>
  useQuery({ queryKey: [...salesKeys.all, 'goal', month], queryFn: () => api<{ month: string; amount: string | null }>(`${base}/goals/${month}`), enabled });
export const useSetSalesGoal = () =>
  useApiMutation(({ month, amount }: { month: string; amount: string | null }) => api<{ month: string; amount: string | null }>(`${base}/goals/${month}`, { method: 'PUT', body: { amount } }),
    { invalidate: [salesKeys.all], success: (g) => (g.amount ? 'Sales goal saved' : 'Sales goal cleared') });
export const useShifts = (q: { registerId?: string; status?: string; from?: string; to?: string }) =>
  useQuery({ queryKey: salesKeys.shifts(q), queryFn: () => api<ShiftRow[]>(`${base}/shifts`, { query: { ...q } }) });
export const useShift = (id: string | undefined) => useQuery({ queryKey: salesKeys.shift(id ?? ''), queryFn: () => api<ShiftDetail>(`${base}/shifts/${id}`), enabled: !!id });

export const useRejected = (enabled = true) => useQuery({ queryKey: salesKeys.rejected, queryFn: () => api<RejectedOp[]>(`${base}/rejected`), enabled });
export const useDismissRejected = () => useApiMutation((id: string) => api(`${base}/rejected/${id}`, { method: 'DELETE' }), { invalidate: [salesKeys.rejected], success: 'Dismissed' });
