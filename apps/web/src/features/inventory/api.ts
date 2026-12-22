import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type {
  AccountGroupInput, AccountGroupNature, CategoryInput, UpdateAccountGroupInput, UpdateCategoryInput,
  BusinessType, CountInput, CreateUnitInput, DocStatus, DocType, DocumentInput, IssuePurpose, ItemInput, ReceiveTransferInput, RecipeInput, RequestInput, RequestStatus,
  SaleMode, SettingsInput, ShortageAs, StockMode, VariantOption, VariantsInput, StoreItemsInput, Tracking, TransferReceipt, UnitCategory, UpdateDocumentInput, UpdateItemInput, UpdateRecipeInput, UpdateUnitInput,
} from '@erp/inventory-contracts';
import { api } from '@/lib/api';
import { useApiMutation } from '@/lib/query';

const base = '/v1/inventory';

/* ---------- response shapes ---------- */
export interface Unit { id: string; code: string; name: string; category: UnitCategory; ratio: string | null; decimals: number; isActive: boolean }
export interface Warehouse {
  id: string; code: string; name: string; address: string | null; isDefault: boolean; isActive: boolean;
  /** Where it sits in the organization. */
  kind: string; branchId: string | null; branchName: string | null; companyId: string | null; companyName: string | null;
}
/** One store, every store of a branch, or of a company. */
export interface StoreScope { warehouseId?: string; branchId?: string; companyId?: string }
export interface ItemUnit { unitId: string; code: string; name: string; factor: string; isBase: boolean }
export interface AccountGroup { id: string; code: string; name: string; nature: AccountGroupNature; description: string | null; sort: number; isActive: boolean; itemCount: number }
export interface Category {
  id: string; parentId: string | null; name: string; color: string | null; icon: string | null; sort: number; isActive: boolean;
  accountGroupId: string | null; baseUnitId: string | null; stockMode: StockMode | null; tracking: Tracking | null; hasExpiry: boolean | null; vatCode: string | null; makeIfShort: boolean | null;
  /** "Medicine › Tablets › Antibiotics" */
  path: string; depth: number; itemCount: number;
  /** Its own values, or the nearest parent's. */
  effective: { accountGroupId: string | null; baseUnitId: string | null; stockMode: StockMode | null; tracking: Tracking | null; hasExpiry: boolean | null; vatCode: string | null; makeIfShort: boolean | null; color: string | null; icon: string | null };
}
export interface Item {
  id: string; code: string; name: string;
  /** The category's path, for display. */
  category: string | null; categoryId: string | null; accountGroupId: string | null; accountGroupName: string | null; description: string | null; barcode: string | null; baseUnitId: string; baseUnitCode: string;
  tracking: Tracking; hasExpiry: boolean; shelfLifeDays: number | null; reorderLevel: string | null; purchaseUnitId: string | null; salesUnitId: string | null;
  stockMode: StockMode; genericName: string | null; weight: string | null;
  salePrice: string | null; vatCode: string | null; effectiveVatCode: string | null; makeIfShort: boolean;
  extraBarcodes: { barcode: string; unitId: string | null; qty: string | null }[];
  /** A product with sizes/colours: no stock of its own. */
  hasVariants: boolean; variantOptions: VariantOption[] | null; variantCount: number;
  /** A size/colour of a product. */
  parentId: string | null; parentName: string | null; variantValues: Record<string, string> | null; variantLabel: string | null;
  isActive: boolean; units: ItemUnit[]; conversions: { unitId: string; qty: string; perUnitId: string }[]; onHand: string; avgCost: string | null;
}
export interface Recipe {
  id: string; code: string; name: string; outputItemId: string; outputQty: string; outputUnitId: string; notes: string | null; isActive: boolean;
  components: { id: string; lineNo: number; itemId: string; qty: string; unitId: string; notes: string | null }[];
}
export interface Plan {
  recipeId: string; outputItemId: string; outputItemName: string; qty: string; unitId: string; unitCode: string; scale: string; estimatedCost: string;
  components: { itemId: string; itemCode: string; itemName: string; unitId: string; unitCode: string; qty: string; baseQty: string; baseUnitCode: string; available: string; short: boolean; estimatedCost: string }[];
}
export interface DocHeader {
  id: string; number: string | null; docType: DocType; status: DocStatus; date: string; warehouseId: string; warehouseName: string; toWarehouseId: string | null;
  toWarehouseName: string | null; purpose: IssuePurpose | null; partyId: string | null; partyName: string | null; reference: string | null; notes: string | null; recipeId: string | null;
  extraCost: string; valueIn: string; valueOut: string; createdAt: string; postedAt: string | null;
  transitLoss: string; requestId: string | null; countId: string | null; receivedAt: string | null;
}
export interface DocListRow extends DocHeader { items: string; lineCount: number }
export interface DocLine {
  id: string; lineNo: number; direction: 'in' | 'out'; itemId: string; itemCode: string; itemName: string; tracking: Tracking; unitId: string; unitCode: string; baseUnitCode: string;
  qty: string; baseQty: string; rate: string | null; amount: string | null; price: string | null; batchNo: string | null; expiryDate: string | null; mfgDate: string | null;
  serials: string[]; lotId: string | null; notes: string | null;
  lots: { lotId: string; itemId: string; itemName: string; warehouseId: string; warehouseName: string; qty: string; value: string; batchNo: string | null; serialNo: string | null; expiryDate: string | null }[];
  /** Transfers: what is still on the way, and what arrived (base units). */
  inTransitQty: string; inTransitSerials: string[]; receivedQty: string | null;
}
export interface Doc extends DocHeader { cancelledAt: string | null; cancelReason: string | null; receiptNote: string | null; lines: DocLine[] }

export interface InvSettings { businessType: BusinessType; transferReceipt: TransferReceipt; itemDefaults: { tracking: Tracking; hasExpiry: boolean }; hint: string }

export interface RequestHeader {
  id: string; number: string | null; date: string; neededBy: string | null; status: RequestStatus; notes: string | null;
  warehouseId: string; warehouseName: string; fromWarehouseId: string; fromWarehouseName: string; createdAt: string; submittedAt: string | null; closedAt: string | null;
}
export interface RequestRow extends RequestHeader { lineCount: number; filled: number }
export interface StockRequest extends RequestHeader {
  decisionNote: string | null;
  lines: { id: string; lineNo: number; itemId: string; itemCode: string; itemName: string; unitId: string; unitCode: string; qty: string; baseQty: string; baseUnitCode: string; notes: string | null; sentQty: string; outstandingQty: string }[];
  transfers: { id: string; number: string | null; status: DocStatus; date: string }[];
}

export interface CountHeader {
  id: string; number: string | null; date: string; status: 'draft' | 'posted' | 'cancelled'; shortageAs: ShortageAs; notes: string | null; warehouseId: string; warehouseName: string;
  valueShort: string; valueExcess: string; createdAt: string; postedAt: string | null;
}
export interface CountRow extends CountHeader { lineCount: number }
export interface StockCount extends CountHeader {
  lines: {
    id: string; itemId: string; itemCode: string; itemName: string; baseUnitId: string; baseUnitCode: string; tracking: Tracking;
    entries: { unitId: string; qty: string; unitCode: string }[]; countedQty: string; expectedQty: string; difference: string; unitCost: string; differenceValue: string; notes: string | null;
  }[];
  documents: { id: string; number: string | null; docType: DocType; purpose: IssuePurpose | null; status: DocStatus; valueIn: string; valueOut: string }[];
}

export interface ReorderRow {
  itemId: string; code: string; name: string; category: string | null; baseUnitId: string; baseUnitCode: string; onHand: string; incoming: string;
  reorderLevel: string | null; storeReorderLevel: string | null; itemReorderLevel: string | null; reorderQty: string | null; maxQty: string | null; binLocation: string | null;
  saleMode: SaleMode | null; makeIfShort: boolean; low: boolean; suggestedQty: string | null;
}
export interface StockCheck {
  scanned: { itemId: string; unitId: string | null; qty: string | null };
  item: { id: string; code: string; name: string; barcode: string | null; salePrice: string | null; baseUnitCode: string; isProduct: boolean; stockMode: StockMode; tracking: Tracking; hasExpiry: boolean };
  product: { id: string; code: string; name: string; options: VariantOption[] } | null;
  variants: { itemId: string; code: string; name: string; label: string | null; values: Record<string, string> | null; barcode: string | null; salePrice: string | null; isActive: boolean; here: string | null; total: string; elsewhere: boolean }[];
  /** qty: per item of the family, a number where the user may see the store, otherwise only whether it has any. */
  stores: { warehouseId: string; name: string; kind: string; branchName: string | null; companyName: string | null; here: boolean; visible: boolean; qty: Record<string, string | boolean>; incoming: string | null }[];
  lots: { warehouseId: string; batchNo: string | null; serialNo: string | null; expiryDate: string | null; qty: string; expired: boolean }[];
}
export interface MatrixResult {
  stores: { id: string; code: string; name: string; kind: string; branchId: string | null; companyId: string | null }[];
  rows: { itemId: string; code: string; name: string; category: string | null; baseUnitCode: string; cells: Record<string, { qty: string; value: string; inTransit: string }>; total: string; totalValue: string }[];
}
export interface StockRow {
  itemId: string; code: string; name: string; category: string | null; categoryId: string | null; tracking: Tracking; hasExpiry: boolean; baseUnitId: string; baseUnitCode: string; salesUnitId: string | null;
  qty: string; value: string; avgCost: string | null; reorderLevel: string | null; low: boolean; expiringQty: string; firstExpiry: string | null;
}
export interface Lot {
  id: string; itemId: string; itemCode: string; itemName: string; warehouseId: string; warehouseName: string; batchNo: string | null; serialNo: string | null;
  expiryDate: string | null; mfgDate: string | null; receivedDate: string; qtyIn: string; qtyLeft: string; baseUnitCode: string; unitCost: string; value: string;
  documentId: string; documentNumber: string | null; daysLeft: number | null;
}
export interface LedgerResult {
  item: { id: string; code: string; name: string; baseUnitCode: string; tracking: Tracking; hasExpiry: boolean };
  openingQty: string; openingValue: string; closingQty: string; closingValue: string;
  rows: { date: string; documentId: string; number: string | null; docType: DocType; purpose: IssuePurpose | null; partyName: string | null; reference: string | null; warehouseName: string; batches: string | null; serialCount: number; qtyIn: string; qtyOut: string; value: string; balanceQty: string; balanceValue: string }[];
}
export interface SerialResult {
  itemId: string; itemCode: string; itemName: string; serialNo: string; inStock: boolean; warehouseName: string | null; expiryDate: string | null;
  lastOut: { date: string; number: string | null; docType: DocType; purpose: IssuePurpose | null; partyName: string | null } | null;
  history: { date: string; documentId: string; number: string | null; docType: DocType; purpose: IssuePurpose | null; partyName: string | null; warehouseName: string; direction: 'in' | 'out'; isReversal: boolean }[];
}

/* ---------- queries ---------- */
export const invKeys = {
  all: ['inventory'] as const,
  status: ['inventory', 'status'] as const,
  units: ['inventory', 'units'] as const,
  warehouses: ['inventory', 'warehouses'] as const,
  items: (p: object) => ['inventory', 'items', p] as const,
  recipes: ['inventory', 'recipes'] as const,
  docs: (p: object) => ['inventory', 'documents', p] as const,
  doc: (id: string) => ['inventory', 'document', id] as const,
  stock: (p: object) => ['inventory', 'stock', p] as const,
};
const ALL = [invKeys.all];

export const useInventoryStatus = () => useQuery({ queryKey: invKeys.status, queryFn: () => api<{ setUp: boolean; units: number; warehouses: number; items: number }>(`${base}/status`) });
export const useSetupInventory = () => useApiMutation((body: { warehouseName: string; companyName?: string; businessType?: BusinessType }) => api(`${base}/setup`, { method: 'POST', body }), { invalidate: ALL, success: 'Inventory is ready' });

export const useUnits = () => useQuery({ queryKey: invKeys.units, queryFn: () => api<Unit[]>(`${base}/units`), staleTime: 60_000 });
export const useCreateUnit = () => useApiMutation((body: CreateUnitInput) => api<Unit>(`${base}/units`, { method: 'POST', body }), { invalidate: ALL, success: (u) => `Unit ${u.code} added` });
export const useUpdateUnit = () => useApiMutation(({ id, ...body }: UpdateUnitInput & { id: string }) => api<Unit>(`${base}/units/${id}`, { method: 'PATCH', body }), { invalidate: ALL, success: 'Unit saved' });

export const useWarehouses = () => useQuery({ queryKey: invKeys.warehouses, queryFn: () => api<Warehouse[]>(`${base}/warehouses`), staleTime: 60_000 });
export const useSetDefaultStore = () => useApiMutation((id: string) => api(`${base}/warehouses/${id}/default`, { method: 'POST' }), { invalidate: ALL, success: 'Default store changed' });

export const useItems = (p: { search?: string; includeInactive?: boolean; categoryId?: string; accountGroupId?: string; parentId?: string; products?: 'include' | 'exclude' | 'only' } = {}, enabled = true) =>
  useQuery({
    queryKey: invKeys.items(p),
    queryFn: () => api<Item[]>(`${base}/items`, { query: { search: p.search, includeInactive: p.includeInactive ? 'true' : undefined, categoryId: p.categoryId, accountGroupId: p.accountGroupId, parentId: p.parentId, products: p.products } }),
    placeholderData: keepPreviousData, enabled,
  });
export const useItem = (id: string | undefined) => useQuery({ queryKey: invKeys.items({ id }), queryFn: () => api<Item>(`${base}/items/${id}`), enabled: !!id });
export const usePlan = (id: string | undefined, p: { qty: string; unitId?: string; warehouseId?: string }, enabled = true) =>
  useQuery({ queryKey: [...invKeys.recipes, 'plan', id, p], queryFn: () => fetchPlan(id ?? '', p), enabled: enabled && !!id });
export const useCreateVariants = () =>
  useApiMutation(({ id, ...body }: VariantsInput & { id: string }) => api<Item[]>(`${base}/items/${id}/variants`, { method: 'POST', body }), {
    invalidate: ALL, success: (v) => `${v.length} variant${v.length === 1 ? '' : 's'} added`,
  });
/** Stock checker: by scanned code or item id. */
export const useStockCheck = (p: { code?: string; itemId?: string; warehouseId?: string }) =>
  useQuery({
    queryKey: invKeys.stock({ check: p }),
    queryFn: () => api<StockCheck>(`${base}/stock/check`, { query: p }),
    enabled: !!(p.code || p.itemId), retry: false, placeholderData: keepPreviousData,
  });

/* ---------- categories and account groups ---------- */
export const useCategories = () => useQuery({ queryKey: ['inventory', 'categories'], queryFn: () => api<Category[]>(`${base}/categories`), staleTime: 60_000 });
export const useCreateCategory = () => useApiMutation((body: CategoryInput) => api<Category>(`${base}/categories`, { method: 'POST', body }), { invalidate: ALL, success: (c) => `${c.name} added` });
export const useUpdateCategory = () =>
  useApiMutation(({ id, ...body }: UpdateCategoryInput & { id: string }) => api<Category>(`${base}/categories/${id}`, { method: 'PATCH', body }), { invalidate: ALL, success: (c) => `${c.name} saved` });
export const useDeleteCategory = () => useApiMutation((id: string) => api<void>(`${base}/categories/${id}`, { method: 'DELETE' }), { invalidate: ALL, success: 'Category deleted' });
export const useAccountGroups = (enabled = true) => useQuery({ queryKey: ['inventory', 'account-groups'], queryFn: () => api<AccountGroup[]>(`${base}/account-groups`), staleTime: 60_000, enabled });
export const useCreateAccountGroup = () =>
  useApiMutation((body: AccountGroupInput) => api<AccountGroup>(`${base}/account-groups`, { method: 'POST', body }), { invalidate: ALL, success: (g) => `${g.name} added` });
export const useUpdateAccountGroup = () =>
  useApiMutation(({ id, ...body }: UpdateAccountGroupInput & { id: string }) => api<AccountGroup>(`${base}/account-groups/${id}`, { method: 'PATCH', body }), { invalidate: ALL, success: (g) => `${g.name} saved` });
export const useCreateItem = () => useApiMutation((body: ItemInput) => api<Item>(`${base}/items`, { method: 'POST', body }), { invalidate: ALL, success: (i) => `${i.name} added` });
export const useUpdateItem = () => useApiMutation(({ id, ...body }: UpdateItemInput & { id: string }) => api<Item>(`${base}/items/${id}`, { method: 'PATCH', body }), { invalidate: ALL, success: (i) => `${i.name} saved` });

export const useRecipes = () => useQuery({ queryKey: invKeys.recipes, queryFn: () => api<Recipe[]>(`${base}/recipes`) });
export const useCreateRecipe = () => useApiMutation((body: RecipeInput) => api<Recipe>(`${base}/recipes`, { method: 'POST', body }), { invalidate: ALL, success: (r) => `Recipe ${r.name} saved` });
export const useUpdateRecipe = () => useApiMutation(({ id, ...body }: UpdateRecipeInput & { id: string }) => api<Recipe>(`${base}/recipes/${id}`, { method: 'PUT', body }), { invalidate: ALL, success: (r) => `Recipe ${r.name} saved` });
export const fetchPlan = (id: string, p: { qty: string; unitId?: string; warehouseId?: string }) => api<Plan>(`${base}/recipes/${id}/plan`, { query: p });

export interface DocFilters extends StoreScope { docType?: DocType; status?: DocStatus; partyId?: string; from?: string; to?: string; search?: string; limit?: number; offset?: number }
export const useDocuments = (f: DocFilters, enabled = true) =>
  useQuery({ queryKey: invKeys.docs(f), queryFn: () => api<{ total: number; rows: DocListRow[] }>(`${base}/documents`, { query: { ...f } }), placeholderData: keepPreviousData, enabled });
export const useDocument = (id: string | undefined) => useQuery({ queryKey: invKeys.doc(id ?? ''), queryFn: () => api<Doc>(`${base}/documents/${id}`), enabled: !!id });
export const useCreateDocument = () =>
  useApiMutation((body: DocumentInput) => api<Doc>(`${base}/documents`, { method: 'POST', body }), { invalidate: ALL, success: (d) => (d.number ? `${d.number} posted` : 'Draft saved') });
export const useUpdateDocument = () =>
  useApiMutation(({ id, ...body }: UpdateDocumentInput & { id: string }) => api<Doc>(`${base}/documents/${id}`, { method: 'PUT', body }), { invalidate: ALL, success: (d) => (d.number ? `${d.number} posted` : 'Draft saved') });
export const usePostDocument = () => useApiMutation((id: string) => api<Doc>(`${base}/documents/${id}/post`, { method: 'POST' }), { invalidate: ALL, success: (d) => `${d.number} posted` });
export const useCancelDocument = () =>
  useApiMutation(({ id, reason }: { id: string; reason: string }) => api<Doc>(`${base}/documents/${id}/cancel`, { method: 'POST', body: { reason } }), { invalidate: ALL, success: (d) => `${d.number} cancelled` });
export const useDeleteDocument = () => useApiMutation((id: string) => api<void>(`${base}/documents/${id}`, { method: 'DELETE' }), { invalidate: ALL, success: 'Draft deleted' });

export const useStock = (p: StoreScope & { asOf?: string; search?: string; includeZero?: boolean; categoryId?: string }) =>
  useQuery({
    queryKey: invKeys.stock(p),
    queryFn: () => api<{ asOf: string | null; rows: StockRow[]; totalValue: string }>(`${base}/stock`, { query: { ...p, includeZero: p.includeZero ? 'true' : undefined } }),
    placeholderData: keepPreviousData,
  });
/** Inventory dashboard: six months of flow in/out by value, value at each month end, where it came from/went, value per store. */
export interface InvDashboard {
  asOf: string;
  months: { month: string; from: string; to: string; in: string; out: string; closingValue: string }[];
  inBy: Partial<Record<'opening' | 'purchased' | 'produced' | 'transfer_in' | 'customer_return' | 'adjusted', string>>;
  outBy: Partial<Record<'sold' | 'used' | 'damaged' | 'supplier_return' | 'transfer_out' | 'adjusted' | 'other', string>>;
  byStore: { warehouseId: string; name: string; value: string }[];
}
export const useInvDashboard = (p: StoreScope) =>
  useQuery({ queryKey: invKeys.stock({ dashboard: p }), queryFn: () => api<InvDashboard>(`${base}/stock/dashboard`, { query: { ...p } }), placeholderData: keepPreviousData });
/** Stock health: cover per item, stock not selling, sell-through, expiry exposure, count accuracy. */
export interface StockHealth {
  asOf: string;
  totals: { value: string; items: number; medianCover: number | null; turns: number | null; idleValue: string; expiring90: string };
  items: { itemId: string; code: string; name: string; category: string; unitCode: string; qty: string; value: string; sold30: string; cover: number | null; status: 'critical' | 'watch' | 'healthy' | 'idle' }[];
  categories: { name: string; value: string; sold30: string; sellThrough: number }[];
  expiry: { bucket: 'expired' | 'd30' | 'd60' | 'd90'; value: string; lots: number }[];
  counts: { counts: number; lines: number; exact: number; variance: string };
}
export const useStockHealth = (p: StoreScope) =>
  useQuery({ queryKey: invKeys.stock({ health: p }), queryFn: () => api<StockHealth>(`${base}/stock/health`, { query: { ...p } }), placeholderData: keepPreviousData });
export const useLots = (p: StoreScope & { itemId?: string; expiringWithinDays?: number; search?: string }, enabled = true) =>
  useQuery({ queryKey: invKeys.stock({ lots: p }), queryFn: () => api<Lot[]>(`${base}/stock/lots`, { query: { ...p } }), enabled, placeholderData: keepPreviousData });
export const useItemLedger = (p: StoreScope & { itemId?: string; from?: string; to?: string }) =>
  useQuery({ queryKey: invKeys.stock({ ledger: p }), queryFn: () => api<LedgerResult>(`${base}/stock/ledger`, { query: { ...p } }), enabled: !!p.itemId, placeholderData: keepPreviousData });
export const useSerial = (serial: string) =>
  useQuery({ queryKey: invKeys.stock({ serial }), queryFn: () => api<SerialResult[]>(`${base}/stock/serial`, { query: { serial } }), enabled: serial.length > 0 });

/* ---------- settings ---------- */
export const useInvSettings = () => useQuery({ queryKey: ['inventory', 'settings'], queryFn: () => api<InvSettings>(`${base}/settings`), staleTime: 300_000 });
export const useUpdateInvSettings = () => useApiMutation((body: SettingsInput) => api<InvSettings & { unitsAdded: number }>(`${base}/settings`, { method: 'PATCH', body }), {
  invalidate: ALL, success: (r) => `Settings saved${r.unitsAdded ? ` · ${r.unitsAdded} units added` : ''}`,
});

/* ---------- transfers in transit ---------- */
export const useReceiveTransfer = () =>
  useApiMutation(({ id, ...body }: ReceiveTransferInput & { id: string }) => api<Doc>(`${base}/documents/${id}/receive`, { method: 'POST', body }), { invalidate: ALL, success: (d) => `${d.number} received` });

/* ---------- stock requests ---------- */
export interface RequestFilters { status?: RequestStatus; side?: 'asking' | 'supplying'; warehouseId?: string; branchId?: string; companyId?: string; limit?: number; offset?: number }
export const useRequests = (p: RequestFilters, enabled = true) =>
  useQuery({ queryKey: ['inventory', 'requests', p], queryFn: () => api<{ total: number; rows: RequestRow[] }>(`${base}/requests`, { query: { ...p } }), placeholderData: keepPreviousData, enabled });
export const useRequest = (id: string | undefined) => useQuery({ queryKey: ['inventory', 'requests', id], queryFn: () => api<StockRequest>(`${base}/requests/${id}`), enabled: !!id });
export const useCreateRequest = () =>
  useApiMutation((body: RequestInput) => api<StockRequest>(`${base}/requests`, { method: 'POST', body }), { invalidate: ALL, success: (r) => (r.number ? `${r.number} sent to ${r.fromWarehouseName}` : 'Draft saved') });
export const useUpdateRequest = () =>
  useApiMutation(({ id, ...body }: RequestInput & { id: string }) => api<StockRequest>(`${base}/requests/${id}`, { method: 'PUT', body }), { invalidate: ALL, success: (r) => (r.number ? `${r.number} sent to ${r.fromWarehouseName}` : 'Draft saved') });
export const useDeleteRequest = () => useApiMutation((id: string) => api<void>(`${base}/requests/${id}`, { method: 'DELETE' }), { invalidate: ALL, success: 'Draft deleted' });
export const useDecideRequest = () =>
  useApiMutation(({ id, action, note }: { id: string; action: 'cancel' | 'reject'; note?: string }) => api<StockRequest>(`${base}/requests/${id}/${action}`, { method: 'POST', body: { note } }), {
    invalidate: ALL, success: (r) => `${r.number} ${r.status}`,
  });

/* ---------- stock counts ---------- */
export const useCounts = (p: StoreScope & { status?: string; limit?: number; offset?: number }) =>
  useQuery({ queryKey: ['inventory', 'counts', p], queryFn: () => api<{ total: number; rows: CountRow[] }>(`${base}/counts`, { query: { ...p } }), placeholderData: keepPreviousData });
export const useCount = (id: string | undefined) => useQuery({ queryKey: ['inventory', 'counts', id], queryFn: () => api<StockCount>(`${base}/counts/${id}`), enabled: !!id });
export const useCreateCount = () =>
  useApiMutation((body: CountInput) => api<StockCount>(`${base}/counts`, { method: 'POST', body }), { invalidate: ALL, success: (c) => (c.number ? `${c.number} posted` : 'Count saved') });
export const useUpdateCount = () =>
  useApiMutation(({ id, ...body }: CountInput & { id: string }) => api<StockCount>(`${base}/counts/${id}`, { method: 'PUT', body }), { invalidate: ALL, success: (c) => (c.number ? `${c.number} posted` : 'Count saved') });
export const usePostCount = () => useApiMutation((id: string) => api<StockCount>(`${base}/counts/${id}/post`, { method: 'POST' }), { invalidate: ALL, success: (c) => `${c.number} posted` });
export const useDeleteCount = () => useApiMutation((id: string) => api<void>(`${base}/counts/${id}`, { method: 'DELETE' }), { invalidate: ALL, success: 'Count deleted' });

/* ---------- reorder, per-store settings, stock by location ---------- */
export const useReorder = (warehouseId: string | undefined, all: boolean) =>
  useQuery({
    queryKey: invKeys.stock({ reorder: warehouseId, all }),
    queryFn: () => api<{ warehouseId: string; warehouseName: string; rows: ReorderRow[] }>(`${base}/stock/reorder`, { query: { warehouseId, all: all ? 'true' : undefined } }),
    enabled: !!warehouseId, placeholderData: keepPreviousData,
  });
export const useSaveStoreItems = () =>
  useApiMutation(({ warehouseId, ...body }: StoreItemsInput & { warehouseId: string }) => api<{ saved: number }>(`${base}/stock/stores/${warehouseId}/items`, { method: 'PUT', body }), {
    invalidate: ALL, success: (r) => `${r.saved} item setting${r.saved === 1 ? '' : 's'} saved`,
  });
export const useStockMatrix = (p: StoreScope & { search?: string; asOf?: string; includeZero?: boolean; categoryId?: string }) =>
  useQuery({
    queryKey: invKeys.stock({ matrix: p }),
    queryFn: () => api<MatrixResult>(`${base}/stock/matrix`, { query: { ...p, includeZero: p.includeZero ? 'true' : undefined } }),
    placeholderData: keepPreviousData,
  });
