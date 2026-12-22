import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { AllocationBasis, BillInput, BillKind, BillLineKind, BillStatus, DepositInput, OrderInput, OrderStatus, ReceiveInput, ReturnUnbilledInput } from '@erp/purchase-contracts';
import { api } from '@/lib/api';
import { useApiMutation } from '@/lib/query';

const base = '/v1/purchase';

export interface OrderRow {
  id: string; number: string; status: OrderStatus; supplierId: string; supplierName: string; date: string; expectedDate: string | null; warehouseId: string; warehouseName: string;
  branchId: string | null; companyId: string | null; reference: string | null; notes: string | null; terms: string | null; net: string; vat: string; total: string;
  approvalRequestId: string | null; createdBy: string; submittedAt: string | null; approvedBy: string | null; approvedAt: string | null;
  cancelledAt: string | null; cancelReason: string | null; closedAt: string | null; createdAt: string; receivedPct?: number;
}
export interface OrderLine {
  id: string; lineNo: number; itemId: string; itemCode: string; itemName: string; unitId: string; unitCode: string; factor: string; qty: string; rate: string; discountPct: string;
  vatCode: string | null; vatRate: string; net: string; vat: string; receivedQty: string; remainingQty: string; notes: string | null;
}
export interface Order extends OrderRow {
  supplierTaxId: string | null;
  lines: OrderLine[];
  receipts: { id: string; number: string; documentId: string; date: string; status: 'posted' | 'cancelled'; value: string; reference: string | null; warehouseName: string }[];
}
export interface ReceiptLine {
  id: string; receiptId: string; orderLineId: string; lineNo: number; itemId: string; itemName: string; unitId: string; unitCode: string; qty: string; baseQty: string; rate: string; value: string;
  vatCode: string | null; weight: string | null; batchNo: string | null; billedQty: string; returnedQty: string; debitedQty: string; billableQty: string;
}
export interface Receipt {
  id: string; documentId: string; number: string; status: 'posted' | 'cancelled'; orderId: string; orderNumber: string; supplierId: string; supplierName: string; date: string;
  warehouseId: string; warehouseName: string; branchId: string | null; companyId: string | null; reference: string | null; notes: string | null; value: string;
  cancelledAt: string | null; cancelReason: string | null; lines: ReceiptLine[];
}
export interface ReturnableLine extends ReceiptLine { receiptNumber: string; receiptDate: string; returnableQty: string; /** what the supplier billed it at */ billedRate: string }

export interface BillRow {
  id: string; kind: BillKind; number: string | null; status: BillStatus; supplierId: string; supplierName: string; supplierTaxId: string | null; supplierInvoiceNo: string | null;
  supplierInvoiceDate: string | null; date: string; dueDate: string | null; branchId: string | null; companyId: string | null; againstBillId: string | null; notes: string | null;
  net: string; vat: string; gross: string; vds: string; tds: string; payable: string; costDocumentId: string | null; costNumber: string | null;
  stockDocumentIds: string[]; stockNumbers: string[]; createdAt: string; postedAt: string | null; cancelledAt: string | null; cancelReason: string | null;
}
export interface BillLine {
  id: string; lineNo: number; kind: BillLineKind; receiptLineId: string | null; receiptIds: string[]; basis: AllocationBasis; description: string | null; accountId: string | null;
  itemId: string | null; itemName: string | null; unitCode: string | null; qty: string | null; rate: string | null; net: string; vatCode: string | null; vatRate: string; vat: string;
  vdsCode: string | null; vds: string; tdsCode: string | null; tds: string; costChange: string; stockValue: string | null; serials: string[];
  receiptNumber: string | null; receiptDate: string | null; receiptRate: string | null; receiptNumbers: string[];
  allocations: { receiptLineId: string; receiptNumber: string; itemName: string; qty: string; unitCode: string; amount: string }[];
}
export interface Withholding {
  id: string; billId: string; kind: 'vds' | 'tds'; certificateNo: string; code: string; rate: string; base: string; section: string | null; date: string;
  supplierId: string; supplierName: string; supplierTaxId: string | null; baseAmount: string; value: string; vat: string; amount: string; status: 'active' | 'void';
  challanNo: string | null; challanDate: string | null;
}
export interface Bill extends BillRow {
  againstBillNumber: string | null; debitNotes: { id: string; number: string | null; status: BillStatus }[];
  lines: BillLine[]; withholdings: Withholding[];
}
export interface WithholdingRow extends Withholding { billNumber: string | null; supplierInvoiceNo: string | null; supplierInvoiceDate: string | null }
export interface Certificate {
  kind: 'vds' | 'tds'; certificateNo: string; date: string; bill: BillRow; amount: string;
  company: { id: string; name: string; legalName?: string | null; taxId?: string | null; address?: string | null } | null;
  rows: Withholding[];
}

export const puKeys = {
  all: ['purchase'] as const,
  orders: (q: object) => ['purchase', 'orders', q] as const,
  order: (id: string) => ['purchase', 'order', id] as const,
  receipts: (q: object) => ['purchase', 'receipts', q] as const,
  bills: (q: object) => ['purchase', 'bills', q] as const,
  bill: (id: string) => ['purchase', 'bill', id] as const,
  withholding: (q: object) => ['purchase', 'withholding', q] as const,
};
const ALL = [puKeys.all, ['inventory'], ['accounting']] as const;

export interface OrderQuery { status?: string; supplierId?: string; search?: string; from?: string; to?: string; limit?: number; offset?: number }
export const useOrders = (q: OrderQuery) => useQuery({ queryKey: puKeys.orders(q), queryFn: () => api<{ total: number; rows: OrderRow[] }>(`${base}/orders`, { query: { ...q } }), placeholderData: keepPreviousData });
export const useOrder = (id: string | undefined) => useQuery({ queryKey: puKeys.order(id ?? ''), queryFn: () => api<Order>(`${base}/orders/${id}`), enabled: !!id });
/** The latest supplier, unit and rate each item was ordered at (none for items never ordered). */
export interface LastPrice { itemId: string; supplierId: string; supplierName: string; unitId: string; unitCode: string; factor: string; rate: string; date: string; orderNumber: string }
export const useLastPrices = (itemIds: string[], enabled = true) =>
  useQuery({ queryKey: ['purchase', 'last-prices', [...itemIds].sort()], queryFn: () => api<LastPrice[]>(`${base}/orders/last-prices`, { query: { items: itemIds.join(',') } }), enabled: enabled && itemIds.length > 0 });
/** What a store still has on order for one item, in base units; drafts included and also given apart. */
export interface OnOrder { itemId: string; qty: string; draftQty: string; orders: { id: string; number: string; status: string; expectedDate: string | null; qty: string }[] }
export const useOnOrder = (warehouseId: string | undefined, enabled = true) =>
  useQuery({ queryKey: [...puKeys.all, 'on-order', warehouseId], queryFn: () => api<OnOrder[]>(`${base}/orders/on-order`, { query: { warehouseId } }), enabled: enabled && !!warehouseId });
export const createOrder = (b: OrderInput) => api<Order>(`${base}/orders`, { method: 'POST', body: b });
export const useCreateOrder = () => useApiMutation((b: OrderInput) => api<Order>(`${base}/orders`, { method: 'POST', body: b }), { invalidate: ALL, success: (o) => `${o.number} saved` });
export const useUpdateOrder = () => useApiMutation(({ id, ...b }: OrderInput & { id: string }) => api<Order>(`${base}/orders/${id}`, { method: 'PUT', body: b }), { invalidate: ALL, success: (o) => `${o.number} saved` });
export const useDeleteOrder = () => useApiMutation((id: string) => api(`${base}/orders/${id}`, { method: 'DELETE' }), { invalidate: ALL, success: 'Draft deleted' });
export const useSubmitOrder = () => useApiMutation((id: string) => api<Order>(`${base}/orders/${id}/submit`, { method: 'POST' }), { invalidate: ALL, success: (o) => (o.status === 'pending_approval' ? `${o.number} sent for approval` : `${o.number} is open`) });
export const useCancelOrder = () => useApiMutation(({ id, reason }: { id: string; reason: string }) => api<Order>(`${base}/orders/${id}/cancel`, { method: 'POST', body: { reason } }), { invalidate: ALL, success: (o) => `${o.number} cancelled` });
export const useCloseOrder = () => useApiMutation((id: string) => api<Order>(`${base}/orders/${id}/close`, { method: 'POST' }), { invalidate: ALL, success: (o) => `${o.number} closed` });
export const useReceive = () => useApiMutation(({ id, ...b }: ReceiveInput & { id: string }) => api<Receipt>(`${base}/orders/${id}/receive`, { method: 'POST', body: b }), { invalidate: ALL, success: (r) => `${r.number} received` });

export interface ReceiptQuery { supplierId?: string; orderId?: string; unbilled?: 'true'; search?: string; from?: string; to?: string; limit?: number; offset?: number }
export const useReceipts = (q: ReceiptQuery, enabled = true) => useQuery({ queryKey: puKeys.receipts(q), queryFn: () => api<{ total: number; rows: Receipt[] }>(`${base}/receipts`, { query: { ...q } }), enabled, placeholderData: keepPreviousData });
export const useCancelReceipt = () => useApiMutation(({ id, reason }: { id: string; reason: string }) => api<Receipt>(`${base}/receipts/${id}/cancel`, { method: 'POST', body: { reason } }), { invalidate: ALL, success: (r) => `${r.number} cancelled` });
export const useReturnUnbilled = () => useApiMutation(({ id, ...b }: ReturnUnbilledInput & { id: string }) => api<Receipt & { returnDocument: { number: string } }>(`${base}/receipts/${id}/return`, { method: 'POST', body: b }), { invalidate: ALL, success: (r) => `Sent back on ${r.returnDocument.number}` });

export interface BillQuery { kind?: BillKind; status?: string; supplierId?: string; search?: string; from?: string; to?: string; limit?: number; offset?: number }
export const useBills = (q: BillQuery) => useQuery({ queryKey: puKeys.bills(q), queryFn: () => api<{ total: number; rows: BillRow[] }>(`${base}/bills`, { query: { ...q } }), placeholderData: keepPreviousData });
export const useBill = (id: string | undefined) => useQuery({ queryKey: puKeys.bill(id ?? ''), queryFn: () => api<Bill>(`${base}/bills/${id}`), enabled: !!id });
export const useReturnable = (supplierId: string | null) => useQuery({ queryKey: ['purchase', 'returnable', supplierId], queryFn: () => api<ReturnableLine[]>(`${base}/bills/returnable`, { query: { supplierId } }), enabled: !!supplierId });
const billWord = (b: BillRow) => (b.kind === 'bill' ? 'Bill' : 'Debit note');
export const useCreateBill = () => useApiMutation((b: BillInput) => api<Bill>(`${base}/bills`, { method: 'POST', body: b }), { invalidate: ALL, success: (b) => (b.number ? `${b.number} posted` : `${billWord(b)} saved as draft`) });
export const useUpdateBill = () => useApiMutation(({ id, ...b }: BillInput & { id: string }) => api<Bill>(`${base}/bills/${id}`, { method: 'PUT', body: b }), { invalidate: ALL, success: (b) => (b.number ? `${b.number} posted` : 'Draft saved') });
export const useDeleteBill = () => useApiMutation((id: string) => api(`${base}/bills/${id}`, { method: 'DELETE' }), { invalidate: ALL, success: 'Draft deleted' });
export const usePostBill = () => useApiMutation((id: string) => api<Bill>(`${base}/bills/${id}/post`, { method: 'POST' }), { invalidate: ALL, success: (b) => `${b.number} posted` });
export const useCancelBill = () => useApiMutation(({ id, reason }: { id: string; reason: string }) => api<Bill>(`${base}/bills/${id}/cancel`, { method: 'POST', body: { reason } }), { invalidate: ALL, success: (b) => `${b.number} cancelled` });
export const fetchCertificate = (id: string, kind: 'vds' | 'tds') => api<Certificate>(`${base}/bills/${id}/certificate`, { query: { kind } });

export interface WithholdingQuery { kind?: 'vds' | 'tds'; supplierId?: string; from?: string; to?: string; deposited?: 'true' | 'false'; limit?: number; offset?: number }
export const useWithholdingRegister = (q: WithholdingQuery) =>
  useQuery({ queryKey: puKeys.withholding(q), queryFn: () => api<{ total: number; amount: string; rows: WithholdingRow[] }>(`${base}/withholding`, { query: { ...q } }), placeholderData: keepPreviousData });
export const useDeposit = () => useApiMutation((b: DepositInput) => api<{ updated: number }>(`${base}/withholding/deposit`, { method: 'POST', body: b }), { invalidate: ALL, success: (r) => `Challan recorded on ${r.updated} certificate${r.updated === 1 ? '' : 's'}` });
